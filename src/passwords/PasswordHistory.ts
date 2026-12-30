import { pbkdf2, timingSafeEqual } from "crypto";
import type { Payload } from "mzinga";
import { promisify } from "util";
import { Slugs } from "../collections/Slugs";
import { TransactionSession } from "../utils/TransactionUtils";
import { PasswordError, RulesFrom } from "./PasswordRules";
import { PASSWORDS_COLLECTION } from "./StartPasswords";

export const USED_BEFORE = "Used before. Choose another one.";

type Hashed = { hash: string; salt: string };
type HistoryRecord = {
  _id: string;
  used?: Hashed[];
  /** `salt` says which password the date belongs to. */
  current?: { salt: string; since: Date };
};
type HistoryCollection = {
  findOne(filter: object, options?: object): Promise<HistoryRecord | null>;
  updateOne(filter: object, update: object, options?: object): Promise<unknown>;
  deleteOne(filter: object, options?: object): Promise<unknown>;
};

/**
 * A plain MongoDB collection, one record for each person: no API, GraphQL
 * type, export or backoffice screen can show it. It holds the salted hashes
 * that core made, never a password, and since when the one of today is used.
 * Replaced only by tests.
 */
export const PasswordHistoryDeps = {
  collection: (payload: Payload): HistoryCollection =>
    (payload.db as any).connection.db.collection(PASSWORDS_COLLECTION),
};

const derive = promisify(pbkdf2);

/** The way core hashes a password (`generatePasswordSaltHash`). */
const isSame = async (password: string, { hash, salt }: Hashed) => {
  const stored = Buffer.from(hash, "hex");
  const found = await derive(password, salt, 25000, 512, "sha256");
  return stored.length === found.length && timingSafeEqual(stored, found);
};

const hasPassword = (value: any): value is Hashed =>
  typeof value?.hash === "string" && typeof value?.salt === "string";

/** In the transaction of the request: a refused change leaves nothing. */
const optionsOf = async (req: any) => {
  const session = await TransactionSession(req);
  return session ? { session } : {};
};

const rawAccount = (req: any, id: string): Promise<any> =>
  req.payload.db.findOne({
    collection: Slugs.Users,
    where: { id: { equals: id } },
    req,
  });

/**
 * Whether it is one of the last passwords of the account, the one of today
 * included. `account` as the database has it, with its hash.
 */
export const IsUsedBefore = async (
  req: any,
  account: any,
  password: string,
): Promise<boolean> => {
  const { history } = RulesFrom();
  if (!history || !account) {
    return false;
  }
  const record = await PasswordHistoryDeps.collection(req.payload).findOne(
    { _id: String(account.id) },
    await optionsOf(req),
  );
  const last = [
    ...(hasPassword(account) ? [account] : []),
    ...(record?.used || []).filter(({ hash }) => hash !== account.hash),
  ].slice(0, history);
  return (await Promise.all(last.map((one) => isSame(password, one)))).includes(
    true,
  );
};

/** By the ID, for whoever has no record from the database. */
export const IsUsedBeforeBy = async (
  req: any,
  id: string,
  password: string,
): Promise<boolean> =>
  RulesFrom().history > 0 &&
  IsUsedBefore(req, await rawAccount(req, id), password);

/** Keeps the password of today, before another one takes its place. */
export const KeepPassword = async (req: any, account: any): Promise<void> => {
  const { history } = RulesFrom();
  const collection = PasswordHistoryDeps.collection(req.payload);
  const options = await optionsOf(req);
  const filter = { _id: String(account?.id) };
  if (!history) {
    // Switched off: nothing is kept that nobody needs.
    await collection.updateOne(filter, { $unset: { used: "" } }, options);
    return;
  }
  if (!hasPassword(account)) {
    return;
  }
  const { hash, salt } = account;
  // Never twice, for example when a change was refused after this.
  await collection.updateOne(filter, { $pull: { used: { hash } } }, options);
  await collection.updateOne(
    filter,
    {
      $push: {
        used: { $each: [{ hash, salt }], $position: 0, $slice: history },
      },
    },
    { ...options, upsert: true },
  );
};

/**
 * `beforeValidate` of the users, after the other rules. Mzinga's own changes
 * (`local`) aren't refused, as with the other rules, but they are kept.
 */
export const RefuseUsedPassword = async ({
  data,
  operation,
  originalDoc,
  req,
}: any) => {
  const password = data?.password;
  if (operation !== "update" || typeof password !== "string" || !password) {
    return data;
  }
  const account = await rawAccount(req, String(originalDoc.id));
  if (
    req.payloadAPI !== "local" &&
    (await IsUsedBefore(req, account, password))
  ) {
    throw PasswordError(USED_BEFORE);
  }
  await KeepPassword(req, account);
  return data;
};

const DAY_MS = 86_400_000;

const setSince = (payload: Payload, account: any, options: object) =>
  PasswordHistoryDeps.collection(payload).updateOne(
    { _id: String(account.id) },
    { $set: { current: { salt: account.salt, since: new Date() } } },
    { ...options, upsert: true },
  );

/**
 * `afterChange` of the users: from when on the password counts. Compared with
 * what is stored, because not every change that names a password sets one.
 */
export const NotePassword = async ({ doc, req }: any) => {
  const account = await rawAccount(req, String(doc.id));
  if (hasPassword(account)) {
    const options = await optionsOf(req);
    const record = await PasswordHistoryDeps.collection(req.payload).findOne(
      { _id: String(doc.id) },
      options,
    );
    if (record?.current?.salt !== account.salt) {
      await setSince(req.payload, account, options);
    }
  }
  return doc;
};

/** The same after a reset with the link of the email, which has no hooks. */
export const NotePasswordAfterReset = async ({ event, req, user }: any) => {
  if (event === "passwordReset" && user) {
    await NotePassword({ doc: user, req });
  }
};

/**
 * At the login, with the right password. A password from before Mzinga knew
 * dates counts from its first login on: nobody can say how old it is. That is
 * noted without the setting too, so that it can be switched on later, and
 * outside the transaction: two logins at once must not disturb each other.
 */
export const IsPasswordExpired = async (
  req: any,
  id: string,
): Promise<boolean> => {
  const account = await rawAccount(req, id);
  if (!hasPassword(account)) {
    return false;
  }
  const current =
    // Inside: the first user of all is made and logged in by one transaction.
    (
      await PasswordHistoryDeps.collection(req.payload).findOne(
        { _id: id },
        await optionsOf(req),
      )
    )?.current;
  if (current?.salt !== account.salt) {
    await setSince(req.payload, account, {}).catch((error) => {
      // Of two first logins one adds the record. The date is the same.
      if (error?.code !== 11000) {
        throw error;
      }
    });
    return false;
  }
  const { maxAgeDays } = RulesFrom();
  return (
    maxAgeDays > 0 &&
    Date.now() - current.since.getTime() >= maxAgeDays * DAY_MS
  );
};

/** Nothing is left of a deleted person. */
export const ForgetPasswords = async ({ id, req }: any) => {
  await PasswordHistoryDeps.collection(req.payload).deleteOne(
    { _id: String(id) },
    await optionsOf(req),
  );
};
