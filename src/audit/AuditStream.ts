import { trace } from "@opentelemetry/api";
import { TransactionSession } from "../utils/TransactionUtils";

/**
 * Audit entries on standard output (decision AO8): one JSON object per line,
 * next to the other logs, for a log aggregator that sends them to a SIEM. Off
 * unless AUDIT_LOG_STDOUT is true. The database has the complete record.
 */
export const AUDIT_LINE_TYPE = "mzinga.audit";
export const AUDIT_LINE_VERSION = 1;
/** Container runtimes split a line at 16 KB. */
export const MAX_LINE_BYTES = 16 * 1024 - 1;

type Env = { [key: string]: string | undefined };
export type StoredEntry = Record<string, any>;

export const IsAuditStreamOn = (env: Env = process.env): boolean =>
  ["true", "1", "yes", "on"].includes(
    String(env.AUDIT_LOG_STDOUT ?? "")
      .trim()
      .toLowerCase(),
  );

/** The line of an entry, without the line break. */
export const AuditLine = (
  entry: StoredEntry,
  env: Env = process.env,
  traceId?: string,
): string => {
  const line = {
    type: AUDIT_LINE_TYPE,
    version: AUDIT_LINE_VERSION,
    id: entry.id === undefined ? undefined : String(entry.id),
    time: new Date(entry.createdAt || Date.now()).toISOString(),
    tenant: env.TENANT || undefined,
    action: entry.action,
    collection: entry.collectionSlug,
    documentId: entry.documentId,
    outcome: entry.outcome,
    administration: Boolean(entry.administration),
    actor: entry.actor,
    origin: entry.origin,
    correlationId: entry.correlationId,
    traceId,
    summary: entry.summary,
    changes: entry.changes,
    details: entry.details,
  };
  // JSON.stringify escapes line breaks, so an entry can't forge another line.
  const json = JSON.stringify(line);
  return Buffer.byteLength(json) <= MAX_LINE_BYTES
    ? json
    : JSON.stringify({
        ...line,
        changes: undefined,
        details: undefined,
        truncated: true,
      });
};

type Session = { inTransaction(): boolean };
type Adapter = {
  commitTransaction?: (id: unknown) => Promise<void>;
  sessions?: Record<string, Session>;
};
/** Lines that wait for the commit of their transaction, by session. */
const waiting = new WeakMap<object, string[]>();
const watched = new WeakSet<object>();

const write = (lines: string[]) =>
  process.stdout.write(lines.map((line) => `${line}\n`).join(""));

/**
 * Writes the waiting lines once the adapter has committed. The driver can't
 * tell: a session that ends looks the same after a commit and a rollback.
 * After a rollback or a failed commit nothing is written.
 */
const WatchCommits = (db: Adapter) => {
  const commit = db?.commitTransaction;
  if (!commit || watched.has(db)) {
    return;
  }
  watched.add(db);
  db.commitTransaction = async function (this: Adapter, id: unknown) {
    const session = db.sessions?.[String(id)];
    const lines =
      session?.inTransaction() === true ? waiting.get(session) : undefined;
    await commit.call(this, id);
    if (session && lines) {
      waiting.delete(session);
      write(lines);
    }
  };
};

/**
 * Writes the line of an entry. Inside a transaction it waits for the commit: a
 * change that is rolled back gives no line.
 */
export const StreamAudit = async (
  entry: StoredEntry,
  req?: unknown,
  env: Env = process.env,
): Promise<void> => {
  if (!IsAuditStreamOn(env)) {
    return;
  }
  const line = AuditLine(
    entry,
    env,
    trace.getActiveSpan()?.spanContext().traceId,
  );
  const session = await TransactionSession<Session>(req);
  if (!session) {
    write([line]);
    return;
  }
  WatchCommits((req as { payload: { db: Adapter } }).payload.db);
  waiting.set(session, [...(waiting.get(session) || []), line]);
};
