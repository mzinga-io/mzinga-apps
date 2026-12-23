import type { Payload } from "mzinga";
import type { CollectionConfig } from "mzinga/types";
import type { CollectionConfigWithExtends } from "../types";
import { AccessRulesRegistry } from "../utils/AccessRulesRegistry";
import { CollectionCatalog } from "../utils/CollectionCatalog";
import { MZingaLogger } from "../utils/MZingaLogger";
import { GetCustomCollections } from "./CustomCollections";
import type { CustomEntities } from "./CustomEntities";
import { CUSTOM_ENTITIES_SLUG } from "./CustomEntitiesStore";
import { DefinitionHash } from "./DefinitionConfig";
import {
  DropUnknownRelationships,
  GetCustomEntityTransforms,
  NeedsRestart,
  OrderByReferences,
} from "./LiveCustomEntities";

const DEFAULT_INTERVAL_MS = 30_000;
const RELOAD_DEBOUNCE_MS = 250;
/** Passes per reconcile: a later pass completes relationships inside cycles. */
const MAX_PASSES = 3;

type ChangeStreamLike = {
  on(event: "change", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  close?: () => Promise<unknown>;
};

type Registry = Payload["collectionsRegistry"];

export type CustomEntitiesSyncOptions = {
  /** Poll interval; 0 disables polling. */
  intervalMs?: number;
  debounceMs?: number;
  /** Loads the definitions (default: the same list as the config). */
  load?: () => Promise<CollectionConfigWithExtends[]>;
  /** Called after each reconcile (the instance heartbeat reports what changed). */
  onChange?: () => void;
};

/** A definition an instance serves: its hash, and whether it was registered at runtime. */
export type ServedDefinition = {
  hash: string;
  live: boolean;
  /** Collection an extension applies to. */
  extends?: string;
};

type Prepared = {
  collection: CollectionConfig;
  key: string;
  missing: string[];
};

const Hash = (value: string) => DefinitionHash(JSON.parse(value));

const log = (level: "info" | "warn" | "error" | "debug", message: string) =>
  MZingaLogger.Instance?.[level](`[CUSTOM-ENTITIES] ${message}`);

/**
 * Registers plain custom entities at runtime and keeps every pod in line with
 * the customEntities collection (Phase 4, LR1): a definition published,
 * changed or deleted on one pod is registered, updated or unregistered on all
 * of them, without a restart.
 *
 * - Plain definitions only. Auth, upload and `extends` definitions, and the
 *   plain ones they reference, are in the startup config and need a restart.
 * - A MongoDB change stream triggers a reconcile; a poll (count and latest
 *   updatedAt) is the safety net.
 * - The pod reports not ready until the first reconcile has run.
 */
export class CustomEntitiesSync {
  private payload: Payload | null = null;
  private registry: Registry | null = null;
  /** Slug → key of the definition registered by this sync. */
  private readonly applied = new Map<string, string>();
  /** Slugs being registered or updated right now (the listener runs before the promise resolves). */
  private readonly pending = new Set<string>();
  private readonly warned = new Set<string>();
  /** Definitions in the startup config (restart-bound) as first seen: slug → hash. */
  private startupDefinitions: Map<string, string> | null = null;
  /** Extensions in the startup config: slug → collection they apply to. */
  private readonly startupExtensions = new Map<string, string>();
  /** Restart-bound definitions added or changed since startup. */
  private pendingRestart: string[] = [];
  private ready = false;
  private changeStream: ChangeStreamLike | null = null;
  private changeStreamWarned = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private fingerprint: string | null = null;
  private running: Promise<void> | null = null;
  private runAgain = false;
  private readonly intervalMs: number;
  private readonly debounceMs: number;
  private readonly load: () => Promise<CollectionConfigWithExtends[]>;
  private readonly onChange?: () => void;
  private readonly listeners: Array<[string, (...args: any[]) => void]> = [];

  constructor(
    customEntities: CustomEntities,
    options: CustomEntitiesSyncOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.debounceMs = options.debounceMs ?? RELOAD_DEBOUNCE_MS;
    this.onChange = options.onChange;
    this.load =
      options.load ||
      (async () =>
        (await GetCustomCollections(
          customEntities,
        )) as CollectionConfigWithExtends[]);
  }

  /** False until the first reconcile has run: the pod doesn't serve its custom entities yet. */
  IsReady(): boolean {
    return this.ready;
  }

  /**
   * Auth, upload and extends definitions (and plain ones in the startup
   * config) added or changed since this pod started: applied at the next
   * restart.
   */
  PendingRestart(): string[] {
    return [...this.pendingRestart];
  }

  /**
   * The definitions this instance serves, by slug: those in the startup
   * config as they were at startup, and those registered at runtime.
   */
  ServedDefinitions(): Record<string, ServedDefinition> {
    const served: Record<string, ServedDefinition> = {};
    this.startupDefinitions?.forEach((hash, slug) => {
      const target = this.startupExtensions.get(slug);
      served[slug] = {
        hash,
        live: false,
        ...(target ? { extends: target } : {}),
      };
    });
    this.applied.forEach((key, slug) => {
      served[slug] = { hash: key.split("|")[0], live: true };
    });
    return served;
  }

  /** Slugs registered by this sync. */
  AppliedSlugs(): string[] {
    return Array.from(this.applied.keys());
  }

  async Start(payload: Payload): Promise<void> {
    this.payload = payload;
    this.registry = payload.collectionsRegistry;
    if (!this.registry) {
      log(
        "warn",
        "The core has no collections registry: plain custom entities aren't loaded",
      );
      this.ready = true;
      return;
    }
    this.Listen();
    try {
      await this.Reconcile();
    } catch (error) {
      log("error", `Initial load failed: ${error}`);
    }
    this.ready = true;
    this.StartChangeStream();
    if (this.intervalMs > 0) {
      this.pollTimer = setInterval(() => {
        this.Poll().catch((e) => log("error", `Poll failed: ${e}`));
      }, this.intervalMs);
      this.pollTimer.unref?.();
    }
  }

  async Stop(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.pollTimer = null;
    this.debounceTimer = null;
    const stream = this.changeStream;
    this.changeStream = null;
    await stream?.close?.().catch(() => undefined);
    for (const [event, listener] of this.listeners) {
      this.registry?.off(event as any, listener);
    }
    this.listeners.length = 0;
    this.payload = null;
  }

  /** Schedules a reconcile; several requests close together cause one. */
  RequestReconcile(): void {
    if (!this.payload) {
      return;
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.Reconcile().catch((e) => log("error", `Reload failed: ${e}`));
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  async Poll(): Promise<void> {
    if (!this.payload) {
      return;
    }
    if (!this.changeStream) {
      this.StartChangeStream();
    }
    const current = await this.GetFingerprint();
    if (current !== this.fingerprint) {
      log(
        "debug",
        `Change detected by poll (${this.fingerprint} -> ${current})`,
      );
      await this.Reconcile();
    }
  }

  /** Brings the registered collections in line with the definitions. Concurrent calls are serialised. */
  async Reconcile(): Promise<void> {
    if (this.running) {
      this.runAgain = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.runAgain = false;
        await this.ReconcileOnce();
      } while (this.runAgain);
    })();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
  }

  /** Same changes as after buildConfig, on the sanitized collection the registry stores. */
  private Listen(): void {
    const onChange = (collection: CollectionConfig) => {
      if (
        !this.applied.has(collection.slug) &&
        !this.pending.has(collection.slug)
      ) {
        return;
      }
      GetCustomEntityTransforms()?.attach(collection);
      CollectionCatalog.AddCustomEntity(collection.slug);
      // Synchronous: no request reaches the collection without its access rules.
      AccessRulesRegistry.Reapply(this.payload?.config);
    };
    const onRemove = (slug: string) => {
      if (!this.applied.has(slug)) {
        return;
      }
      AccessRulesRegistry.Reapply(this.payload?.config);
    };
    this.listeners.push(
      ["registered", onChange],
      ["updated", onChange],
      ["unregistered", onRemove],
    );
    for (const [event, listener] of this.listeners) {
      this.registry.on(event as any, listener);
    }
  }

  private WarnOnce(message: string) {
    if (this.warned.has(message)) {
      return;
    }
    this.warned.add(message);
    log("warn", message);
  }

  private Prepare(definition: CollectionConfigWithExtends): Prepared {
    const transforms = GetCustomEntityTransforms();
    if (!transforms) {
      throw new Error("the config hasn't been built");
    }
    const source = JSON.stringify(definition);
    const collection = transforms.transform(
      this.payload.config,
      JSON.parse(source),
    );
    const known = new Set([
      ...Object.keys(this.payload.collections),
      collection.slug,
    ]);
    const { fields, missing } = DropUnknownRelationships(
      collection.fields,
      known,
    );
    collection.fields = fields;
    const missingSlugs = Array.from(missing).sort();
    const key = `${Hash(source)}|${missingSlugs.join(",")}`;
    return { collection, key, missing: missingSlugs };
  }

  private async ReconcileOnce(): Promise<void> {
    const payload = this.payload;
    if (!payload || !this.registry) {
      return;
    }
    // Read the fingerprint first: a change made during the load is picked up by the next poll.
    const fingerprint = await this.GetFingerprint().catch(() => null);
    const definitions = await this.load();
    const bySlug = new Map<string, CollectionConfigWithExtends>();
    // Registered here, now a definition that needs a restart: kept as it is until then.
    const keep = new Set<string>();
    const restartBound = new Map<string, string>();
    // Restart-bound definitions this instance actually serves (a definition
    // that failed to load at startup isn't served).
    const servedAtStartup = new Set<string>();
    for (const definition of definitions) {
      if (!definition?.slug) {
        continue;
      }
      const ownedHere = this.applied.has(definition.slug);
      const inStartupConfig =
        !ownedHere && Boolean(payload.collections[definition.slug]);
      if (inStartupConfig || NeedsRestart(definition)) {
        if (ownedHere) {
          keep.add(definition.slug);
        }
        restartBound.set(definition.slug, DefinitionHash(definition));
        if (definition.extends || payload.collections[definition.slug]) {
          servedAtStartup.add(definition.slug);
        }
        continue;
      }
      bySlug.set(definition.slug, definition);
    }
    // The first load matches the startup config (built moments before).
    if (!this.startupDefinitions) {
      this.startupDefinitions = new Map(
        Array.from(restartBound).filter(
          ([slug]) => !keep.has(slug) && servedAtStartup.has(slug),
        ),
      );
      for (const { slug, extends: target } of definitions.filter(Boolean)) {
        if (this.startupDefinitions.has(slug) && target?.collection) {
          this.startupExtensions.set(slug, target.collection);
        }
      }
    }
    this.pendingRestart = Array.from(restartBound)
      .filter(([slug, hash]) => this.startupDefinitions.get(slug) !== hash)
      .map(([slug]) => slug)
      .sort();
    this.pendingRestart.forEach((slug) =>
      this.WarnOnce(
        `"${slug}" is an auth, upload or extends definition, or one they reference: the change is applied at the next restart`,
      ),
    );

    // Removals first, so that a renamed relationship target is free again.
    let toRemove = Array.from(this.applied.keys()).filter(
      (slug) => !bySlug.has(slug) && !keep.has(slug),
    );
    for (let pass = 0; pass < MAX_PASSES && toRemove.length; pass++) {
      const failed: string[] = [];
      for (const slug of toRemove) {
        try {
          await this.registry.unregister(slug);
          this.applied.delete(slug);
          CollectionCatalog.RemoveCustomEntity(slug);
        } catch (error) {
          failed.push(slug);
          if (pass === MAX_PASSES - 1) {
            log(
              "error",
              `"${slug}" couldn't be unregistered: ${(error as Error).message}`,
            );
          }
        }
      }
      toRemove = failed;
    }

    const ordered = OrderByReferences(Array.from(bySlug.values()));
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      let changed = false;
      for (const definition of ordered) {
        const slug = definition.slug;
        let prepared: Prepared;
        try {
          prepared = this.Prepare(definition);
        } catch (error) {
          this.WarnOnce(`"${slug}" isn't loaded: ${(error as Error).message}`);
          continue;
        }
        const current = this.applied.get(slug);
        if (current === prepared.key) {
          continue;
        }
        this.pending.add(slug);
        try {
          if (current === undefined) {
            if (payload.collections[slug]) {
              this.WarnOnce(
                `"${slug}" isn't loaded: a collection with that slug already exists`,
              );
              continue;
            }
            // Before registering: core lists the collection first and reports it
            // only after the database setup. In between, ValidateDefinition
            // would take it for a plugin collection.
            CollectionCatalog.AddCustomEntity(slug);
            try {
              await this.registry.register(prepared.collection);
            } catch (error) {
              CollectionCatalog.RemoveCustomEntity(slug);
              throw error;
            }
          } else {
            await this.registry.update(prepared.collection);
          }
          this.applied.set(slug, prepared.key);
          changed = true;
          if (prepared.missing.length) {
            log(
              "debug",
              `"${slug}" loaded without its relationships to ${prepared.missing.join(", ")} (not loaded yet)`,
            );
          }
        } catch (error) {
          this.WarnOnce(`"${slug}" isn't loaded: ${(error as Error).message}`);
        } finally {
          this.pending.delete(slug);
        }
      }
      if (!changed) {
        break;
      }
    }
    if (fingerprint !== null) {
      this.fingerprint = fingerprint;
    }
    try {
      this.onChange?.();
    } catch (error) {
      log("error", `Change listener failed: ${error}`);
    }
  }

  private async GetFingerprint(): Promise<string> {
    const result = await this.payload.find({
      collection: CUSTOM_ENTITIES_SLUG,
      depth: 0,
      limit: 1,
      sort: "-updatedAt",
      overrideAccess: true,
    });
    const latest =
      (result.docs[0] as { updatedAt?: string } | undefined)?.updatedAt || "";
    return `${result.totalDocs}:${latest}`;
  }

  private StartChangeStream(): void {
    const model = (this.payload?.db as any)?.collections?.[
      CUSTOM_ENTITIES_SLUG
    ];
    if (!model || typeof model.watch !== "function") {
      return;
    }
    try {
      const stream: ChangeStreamLike = model.watch([], {});
      stream.on("change", () => this.RequestReconcile());
      stream.on("error", (error: Error) => {
        this.LogChangeStreamUnavailable(error);
        if (this.changeStream === stream) {
          this.changeStream = null;
        }
        stream.close?.().catch(() => undefined);
      });
      this.changeStream = stream;
    } catch (error) {
      this.LogChangeStreamUnavailable(error as Error);
      this.changeStream = null;
    }
  }

  private LogChangeStreamUnavailable(error: Error) {
    const message = `Change stream unavailable, falling back to polling every ${this.intervalMs}ms: ${error?.message}`;
    if (this.changeStreamWarned) {
      log("debug", message);
      return;
    }
    this.changeStreamWarned = true;
    log("info", message);
  }
}

/** Poll interval from CUSTOM_ENTITIES_SYNC_INTERVAL_MS (0 disables polling). */
export const CustomEntitiesSyncInterval = (
  env: Record<string, string | undefined> = {},
): number => {
  const raw = env.CUSTOM_ENTITIES_SYNC_INTERVAL_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_INTERVAL_MS;
};
