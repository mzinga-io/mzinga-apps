/** The part of a MongoDB client session the hooks need. */
export type TransactionSessionLike = { inTransaction(): boolean };

/**
 * The MongoDB session of the request's transaction, if it is still open. A
 * write made with it commits or rolls back with the change.
 */
export const TransactionSession = async <
  T extends TransactionSessionLike = TransactionSessionLike,
>(
  req: unknown,
): Promise<T | undefined> => {
  const request = req as
    | {
        transactionID?: unknown;
        payload?: { db?: { sessions?: Record<string, T> } };
      }
    | undefined;
  let id = request?.transactionID;
  if (id instanceof Promise) {
    id = await id.catch(() => undefined);
  }
  if (!id || (typeof id !== "string" && typeof id !== "number")) {
    return undefined;
  }
  const session = request?.payload?.db?.sessions?.[String(id)];
  return session?.inTransaction?.() ? session : undefined;
};

/**
 * For a registry that is read again and again: of two reads at the same time,
 * the one that began first can end last, and must not put its older data back.
 */
export class ReadOrder {
  private begun = 0;
  private applied = 0;

  /** Call before reading; the answer says whether the result still counts. */
  Begin(): () => boolean {
    const read = ++this.begun;
    return () => {
      if (read < this.applied) {
        return false;
      }
      this.applied = read;
      return true;
    };
  }
}

type Registry = {
  Refresh(payload: unknown, req?: unknown): Promise<void>;
};
type EndingSession = TransactionSessionLike & {
  once(event: "ended", listener: () => void): unknown;
};
const waiting = new WeakMap<object, Set<Registry>>();

/**
 * For hooks: reloads a registry after a change to what it holds. The first
 * reload reads inside the change's transaction, so the change applies before
 * its response is sent. The second one runs when the transaction has ended: a
 * change that was rolled back is forgotten again.
 */
export const RefreshWithChange = async (
  registry: Registry,
  req: { payload: unknown },
  onError: (error: unknown) => void,
): Promise<void> => {
  const session = await TransactionSession<EndingSession>(req);
  if (session) {
    const registries = waiting.get(session) || new Set<Registry>();
    waiting.set(session, registries);
    // Once per transaction, also when it changes many documents.
    if (!registries.has(registry)) {
      registries.add(registry);
      session.once("ended", () => {
        registry.Refresh(req.payload).catch(onError);
      });
    }
  }
  await registry.Refresh(req.payload, session ? req : undefined).catch(onError);
};

type Adapter = {
  commitTransaction?: (id: unknown) => Promise<void>;
  sessions?: Record<string, TransactionSessionLike>;
};
/** What waits for the commit of a transaction, by session. */
const committed = new WeakMap<object, (() => void)[]>();
const watched = new WeakSet<object>();

/**
 * Runs what waits once the adapter has committed. The driver can't tell: a
 * session that ends looks the same after a commit and a rollback. After a
 * rollback or a failed commit nothing runs.
 */
const WatchCommits = (db: Adapter) => {
  const commit = db?.commitTransaction;
  if (!commit || watched.has(db)) {
    return;
  }
  watched.add(db);
  db.commitTransaction = async function (this: Adapter, id: unknown) {
    const session = db.sessions?.[String(id)];
    const actions =
      session?.inTransaction() === true ? committed.get(session) : undefined;
    await commit.call(this, id);
    if (session && actions) {
      committed.delete(session);
      actions.forEach((action) => action());
    }
  };
};

/**
 * Runs `action` when the change of the request is final: after the commit of
 * its transaction, or at once without one. It must not throw.
 */
export const AfterCommit = async (
  req: unknown,
  action: () => void,
): Promise<void> => {
  const session = await TransactionSession(req);
  if (!session) {
    action();
    return;
  }
  WatchCommits((req as { payload: { db: Adapter } }).payload.db);
  committed.set(session, [...(committed.get(session) || []), action]);
};
