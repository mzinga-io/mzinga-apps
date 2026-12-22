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
