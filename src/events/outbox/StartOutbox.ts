import { randomBytes } from "crypto";
import { hostname } from "os";
import { CLOUDEVENTS_CONTENT_TYPE } from "../envelope";
import type { EventEnvelope } from "../envelope";
import { webHookRegistry } from "../../hooks/WebHooks";
import { StartPipeline } from "../../pipelines/PipelineDelivery";
import { messageBusService } from "../../messageBusService";
import {
  ActiveSecrets,
  Decrypt,
  SecretKeys,
  SignedHeaders,
} from "../subscriptions/Signing";
import type { EventSubscriptionDoc } from "../subscriptions/SubscriptionModel";
import { MZingaLogger } from "../../utils/MZingaLogger";
import { DEFAULT_RELAY_OPTIONS, OutboxRelay } from "./OutboxRelay";
import type { Deliver, DeliveryResult } from "./OutboxRelay";
import {
  DEFAULT_RETENTION_DAYS,
  OUTBOX_COLLECTION,
  Outbox,
  OutboxStore,
} from "./OutboxStore";
import type { OutboxCollection } from "./OutboxStore";

export const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

type Env = Record<string, unknown>;

type MongoDb = {
  collection: (name: string) => OutboxCollection;
  admin: () => { command: (cmd: object) => Promise<Record<string, unknown>> };
};

type PayloadLike = { db: unknown };

const positive = (value: unknown, fallback: number, max?: number) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return max ? Math.min(Math.floor(n), max) : Math.floor(n);
};

/** True unless the variable is set to a false-like value. */
const enabled = (value: unknown) =>
  !["false", "0", "no", "off"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );

const mongoDb = (payload: PayloadLike): MongoDb =>
  (payload.db as { connection: { db: MongoDb } }).connection.db;

/** Delivers one destination of a record, with the exact bodies stored at write time. */
/** How the relay finds the current state of an event subscription. */
export type SubscriptionLookup = {
  /** False until the subscriptions have been loaded once. */
  HasSubscriptionDocuments(): boolean;
  GetSubscriptionDocument(id: string): EventSubscriptionDoc | undefined;
};

export const CreateDeliver =
  (
    env: Env,
    fetchFn: typeof fetch = fetch,
    subscriptions: SubscriptionLookup = webHookRegistry,
  ): Deliver =>
  async (record, destination): Promise<DeliveryResult> => {
    let subscription: EventSubscriptionDoc | undefined;
    if (destination.source === "subscription" && destination.subscriptionId) {
      if (!subscriptions.HasSubscriptionDocuments()) {
        return {
          ok: false,
          error: "Subscriptions not loaded yet",
          attempted: false,
        };
      }
      subscription = subscriptions.GetSubscriptionDocument(
        destination.subscriptionId,
      );
      if (!subscription || subscription.enabled === false) {
        return {
          ok: false,
          error: "Subscription disabled or deleted",
          cancelled: true,
        };
      }
    }
    if (destination.target.type === "pipeline") {
      return StartPipeline(record, destination, env, fetchFn);
    }
    const v2 = destination.envelopeVersion === 2;
    const body = v2 ? record.v2Body : record.v1Body;
    if (!body) {
      return {
        ok: false,
        error: `No v${destination.envelopeVersion} body stored`,
      };
    }
    if (destination.target.type === "rabbitmq") {
      if (!messageBusService.isConnected()) {
        return { ok: false, error: "RabbitMQ not connected", attempted: false };
      }
      // Publisher confirms: resolved only when the broker has the message.
      if (v2) {
        await messageBusService.publishEnvelopeConfirmed(
          JSON.parse(body) as EventEnvelope,
        );
      } else {
        // Same exchange, routing key, body and properties as the direct v1 path.
        await messageBusService.publishEventConfirmed({
          type: record.type,
          data: JSON.parse(body),
        });
      }
      return { ok: true };
    }
    const headers: Record<string, string> = {
      "Content-Type": v2 ? CLOUDEVENTS_CONTENT_TYPE : "application/json",
    };
    // Only v2 is signed: the v1 request stays byte-identical in 1.x (ES2).
    if (v2) {
      const secrets = SigningSecrets(env, destination, subscription);
      if (secrets.length) {
        Object.assign(
          headers,
          SignedHeaders(secrets, record.eventId, body, new Date()),
        );
      }
    }
    const response = await fetchFn(destination.target.url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(
        positive(env.OUTBOX_HTTP_TIMEOUT_MS, DEFAULT_HTTP_TIMEOUT_MS),
      ),
    });
    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status,
        error: `HTTP ${response.status} ${response.statusText}`.trim(),
      };
    }
    return { ok: true, statusCode: response.status };
  };

/**
 * Secrets that sign a v2 HTTP delivery, newest first: the subscription's
 * (decrypted), or HOOKS_SIGNING_SECRET for env subscriptions. Throws when a
 * secret can't be decrypted (key missing): the attempt fails and is retried.
 */
export const SigningSecrets = (
  env: Env,
  destination: { source: string },
  subscription?: EventSubscriptionDoc,
): string[] => {
  if (destination.source === "env") {
    const secret = String(env.HOOKS_SIGNING_SECRET ?? "").trim();
    return secret ? [secret] : [];
  }
  if (destination.source !== "subscription" || !subscription?.signingEnabled) {
    return [];
  }
  const keys = SecretKeys(env);
  return ActiveSecrets(subscription.signingSecrets, new Date()).map((s) =>
    Decrypt(s, keys),
  );
};

export const RelayOptionsFromEnv = (env: Env, owner: string) => ({
  owner,
  leaseMs: positive(env.OUTBOX_LEASE_MS, DEFAULT_RELAY_OPTIONS.leaseMs),
  pollMs: positive(env.OUTBOX_POLL_MS, DEFAULT_RELAY_OPTIONS.pollMs),
  concurrency: positive(
    env.OUTBOX_RELAY_CONCURRENCY,
    DEFAULT_RELAY_OPTIONS.concurrency,
    32,
  ),
  maxAttempts: positive(
    env.OUTBOX_MAX_ATTEMPTS,
    DEFAULT_RELAY_OPTIONS.maxAttempts,
  ),
  retryBaseMs: positive(
    env.OUTBOX_RETRY_BASE_MS,
    DEFAULT_RELAY_OPTIONS.retryBaseMs,
  ),
  retryMaxMs: positive(
    env.OUTBOX_RETRY_MAX_MS,
    DEFAULT_RELAY_OPTIONS.retryMaxMs,
  ),
  unavailableDelayMs: DEFAULT_RELAY_OPTIONS.unavailableDelayMs,
});

/**
 * Sets the process-wide outbox store and, unless OUTBOX_RELAY_ENABLED=false,
 * starts the in-process relay. Never throws: a failure is logged and v2
 * events then wait in the outbox until a relay runs.
 */
export const StartOutbox = async (
  payload: PayloadLike,
  env: Env,
): Promise<OutboxRelay | null> => {
  const store = new OutboxStore(
    () => mongoDb(payload).collection(OUTBOX_COLLECTION),
    positive(env.OUTBOX_RETENTION_DAYS, DEFAULT_RETENTION_DAYS),
  );
  Outbox.store = store;
  try {
    await store.EnsureIndexes();
  } catch (error) {
    MZingaLogger.Instance?.error(`[OUTBOX] Could not create indexes: ${error}`);
  }
  try {
    const hello = await mongoDb(payload).admin().command({ hello: 1 });
    if (!hello.setName && hello.msg !== "isdbgrid") {
      MZingaLogger.Instance?.warn(
        "[OUTBOX] MongoDB is not a replica set: outbox records are not written atomically with their changes. Use a replica set in production.",
      );
    }
  } catch (error) {
    MZingaLogger.Instance?.debug(
      `[OUTBOX] Could not check the MongoDB topology: ${error}`,
    );
  }
  if (!enabled(env.OUTBOX_RELAY_ENABLED)) {
    MZingaLogger.Instance?.info(
      "[OUTBOX] In-process relay disabled (OUTBOX_RELAY_ENABLED=false).",
    );
    return null;
  }
  const owner = `${hostname()}:${process.pid}:${randomBytes(4).toString("hex")}`;
  const relay = new OutboxRelay(
    store,
    CreateDeliver(env),
    RelayOptionsFromEnv(env, owner),
  );
  relay.Start();
  MZingaLogger.Instance?.debug(`[OUTBOX] Relay ${owner} started`);
  return relay;
};
