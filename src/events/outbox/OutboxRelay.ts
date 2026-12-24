import type {
  OutboxChangeStream,
  OutboxDestination,
  OutboxRecord,
  OutboxStore,
} from "./OutboxStore";
import { MZingaLogger } from "../../utils/MZingaLogger";

export type DeliveryResult =
  | { ok: true; statusCode?: number }
  | {
      ok: false;
      error: string;
      statusCode?: number;
      /**
       * False when nothing was sent (e.g. RabbitMQ not connected): the
       * destination is retried later without using up an attempt.
       */
      attempted?: boolean;
      /** With `attempted: false`: when to try again, instead of the default. */
      retryAfterMs?: number;
      /** The subscription was disabled or deleted: never retried (ES5). */
      cancelled?: boolean;
    };

export type Deliver = (
  record: OutboxRecord,
  destination: OutboxDestination,
) => Promise<DeliveryResult>;

export type RelayOptions = {
  owner: string;
  /** Records leased by a relay are invisible to the others for this long. */
  leaseMs: number;
  /** Poll interval when there is no change stream event. */
  pollMs: number;
  /** Records processed in parallel. */
  concurrency: number;
  maxAttempts: number;
  retryBaseMs: number;
  retryMaxMs: number;
  /** Delay when nothing could be sent (broker not connected). */
  unavailableDelayMs: number;
};

export const DEFAULT_RELAY_OPTIONS: Omit<RelayOptions, "owner"> = {
  leaseMs: 60_000,
  pollMs: 1_000,
  concurrency: 4,
  maxAttempts: 12,
  retryBaseMs: 1_000,
  retryMaxMs: 5 * 60_000,
  unavailableDelayMs: 5_000,
};

const MAX_ERROR_LENGTH = 500;
/** Records claimed per worker in one round, so a stop is never delayed long. */
const MAX_RECORDS_PER_ROUND = 100;

/**
 * Delivers outbox records at least once.
 *
 * Several relays can run at the same time (one per pod): each record is
 * leased with an atomic findOneAndUpdate, and a crashed relay's lease
 * expires so another relay takes the record over. A change stream on the
 * outbox wakes the relay as soon as a record commits; polling is the
 * fallback (standalone MongoDB, or a lost stream).
 */
export class OutboxRelay {
  private running = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private stream: OutboxChangeStream | null = null;

  constructor(
    private readonly store: OutboxStore,
    private readonly deliver: Deliver,
    private readonly options: RelayOptions,
    private readonly now: () => Date = () => new Date(),
    private readonly random: () => number = Math.random,
  ) {}

  Start(): void {
    if (this.running) return;
    this.running = true;
    this.Watch();
    this.loop = this.Loop();
  }

  async Stop(): Promise<void> {
    this.running = false;
    this.Wake();
    const stream = this.stream;
    this.stream = null;
    await stream?.close().catch(() => undefined);
    await this.loop;
    this.loop = null;
  }

  Wake(): void {
    this.wake?.();
  }

  /** Processes every due record once; returns how many were processed. */
  async RunOnce(): Promise<number> {
    let processed = 0;
    const worker = async () => {
      for (let i = 0; i < MAX_RECORDS_PER_ROUND; i++) {
        if (!this.running && this.loop) return;
        const record = await this.store.Claim(
          this.options.owner,
          this.options.leaseMs,
        );
        if (!record) return;
        await this.Process(record);
        processed++;
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, this.options.concurrency) }, worker),
    );
    return processed;
  }

  /** Delivers the due destinations of a leased record and saves the outcome. */
  async Process(record: OutboxRecord): Promise<void> {
    const now = this.now();
    const destinations = await Promise.all(
      record.destinations.map(async (destination) => {
        if (
          destination.status !== "pending" ||
          new Date(destination.nextAttemptAt).getTime() > now.getTime()
        ) {
          return destination;
        }
        let result: DeliveryResult;
        const started = Date.now();
        try {
          result = await this.deliver(record, destination);
        } catch (error) {
          result = {
            ok: false,
            error: String((error as Error)?.message ?? error),
          };
        }
        return {
          ...this.Apply(record, destination, result),
          lastLatencyMs: Date.now() - started,
        };
      }),
    );
    const saved = await this.store.Save(
      record,
      this.options.owner,
      destinations,
    );
    if (!saved) {
      MZingaLogger.Instance?.warn(
        `[OUTBOX] Lease on ${record.eventId} expired before its results were saved; it will be delivered again.`,
      );
    }
  }

  private Apply(
    record: OutboxRecord,
    destination: OutboxDestination,
    result: DeliveryResult,
  ): OutboxDestination {
    const now = this.now();
    if (result.ok) {
      return {
        ...destination,
        status: "delivered",
        attempts: destination.attempts + 1,
        deliveredAt: now,
        lastStatusCode: result.statusCode,
        lastError: undefined,
      };
    }
    const failure = result as Extract<DeliveryResult, { ok: false }>;
    const error = String(failure.error).slice(0, MAX_ERROR_LENGTH);
    if (failure.cancelled) {
      return { ...destination, status: "cancelled", lastError: error };
    }
    if (failure.attempted === false) {
      return {
        ...destination,
        lastError: error,
        nextAttemptAt: new Date(
          now.getTime() +
            (failure.retryAfterMs ?? this.options.unavailableDelayMs),
        ),
      };
    }
    const attempts = destination.attempts + 1;
    const label = `${record.type} ${record.eventId} to ${DestinationLabel(destination)}`;
    if (attempts >= this.options.maxAttempts) {
      MZingaLogger.Instance?.error(
        `[OUTBOX] ${label} failed ${attempts} times and is now dead: ${error}`,
      );
      return {
        ...destination,
        status: "dead",
        attempts,
        lastError: error,
        lastStatusCode: failure.statusCode,
      };
    }
    MZingaLogger.Instance?.info(
      `[OUTBOX] ${label} failed (attempt ${attempts}/${this.options.maxAttempts}): ${error}`,
    );
    return {
      ...destination,
      attempts,
      lastError: error,
      lastStatusCode: failure.statusCode,
      nextAttemptAt: new Date(now.getTime() + this.Backoff(attempts)),
    };
  }

  /** Exponential backoff with ±20 % jitter, capped at retryMaxMs. */
  Backoff(attempts: number): number {
    const base = Math.min(
      this.options.retryMaxMs,
      this.options.retryBaseMs * 2 ** Math.max(0, attempts - 1),
    );
    return Math.round(base * (0.8 + 0.4 * this.random()));
  }

  private async Loop(): Promise<void> {
    while (this.running) {
      let processed = 0;
      try {
        processed = await this.RunOnce();
      } catch (error) {
        MZingaLogger.Instance?.error(`[OUTBOX] Relay round failed: ${error}`);
      }
      if (this.running && processed === 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.options.pollMs);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = null;
      }
    }
  }

  private Watch(): void {
    const collection = this.store.Collection();
    if (typeof collection.watch !== "function") return;
    try {
      const stream = collection.watch([
        { $match: { operationType: "insert" } },
      ]);
      stream.on("change", () => this.Wake());
      stream.on("error", (error) => {
        MZingaLogger.Instance?.debug(
          `[OUTBOX] Change stream unavailable, polling every ${this.options.pollMs} ms: ${error}`,
        );
        if (this.stream === stream) this.stream = null;
        stream.close().catch(() => undefined);
      });
      this.stream = stream;
    } catch (error) {
      MZingaLogger.Instance?.debug(
        `[OUTBOX] Change stream unavailable, polling every ${this.options.pollMs} ms: ${error}`,
      );
    }
  }
}

/** For logs: never the URL's query string or credentials. */
export const DestinationLabel = (destination: OutboxDestination): string => {
  if (destination.target.type === "rabbitmq") {
    return `rabbitmq (v${destination.envelopeVersion})`;
  }
  if (destination.target.type === "pipeline") {
    return `pipeline ${destination.subscriptionId}`;
  }
  try {
    const { protocol, host, pathname } = new URL(destination.target.url);
    return `${protocol}//${host}${pathname} (v${destination.envelopeVersion})`;
  } catch {
    return `<invalid url> (v${destination.envelopeVersion})`;
  }
};
