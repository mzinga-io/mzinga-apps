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
