import { createHmac, randomBytes, randomInt } from "crypto";
import type { Payload } from "mzinga";
import { Decrypt, Encrypt, SecretKeys } from "../events/subscriptions/Signing";
import type { SecondStepMethod } from "./SecondStepModel";
import { NewTotpSecret, TotpStep } from "./Totp";

/**
 * A plain MongoDB collection, one record for each person: no API, GraphQL
 * type, export or backoffice screen can show it. The secret of the app is
 * encrypted, everything else is a hash. Written outside the transaction of a
 * login: a refused login is rolled back, but a wrong code must count.
 */
export const SECOND_STEP_COLLECTION = "mzinga_second_step";

const MINUTE = 60_000;
export const MAX_WRONG_CODES = 5;
export const LOCK_MS = 15 * MINUTE;
export const MAIL_CODE_MS = 10 * MINUTE;
const MAIL_PAUSE_MS = 30_000;
const MAX_MAILS = 10;
const MAILS_MS = 60 * MINUTE;
export const SETUP_MS = 15 * MINUTE;
const DONE_MS = 2 * MINUTE;
const RECOVERY_CODES = 10;

type Encrypted = ReturnType<typeof Encrypt>;
type Timed = { hash: string; expiresAt: Date };
export type SecondStepRecord = {
  _id: string;
  app?: Encrypted;
  email?: boolean;
  recovery?: string[];
  lastStep?: number;
  wrong?: number;
  lockedUntil?: Date;
  /** An app that isn't confirmed yet. */
  newApp?: { secret: Encrypted; expiresAt: Date };
  /** `purpose`: a code for the login can't confirm a setup. */
  mail?: Timed & { purpose: MailPurpose; sentAt: Date };
  mails?: { count: number; since: Date };
  setup?: Timed;
  done?: Timed;
};
export type MailPurpose = "login" | "setup" | "confirm";

export type SecondStepCollection = {
  findOne(filter: object): Promise<SecondStepRecord | null>;
  updateOne(
    filter: object,
    update: object,
    options?: object,
  ): Promise<{ modifiedCount?: number }>;
  findOneAndUpdate(filter: object, update: object, options: object): any;
  deleteOne(filter: object): Promise<unknown>;
};

export const MethodsOf = (
  record: SecondStepRecord | null,
): SecondStepMethod[] => [
  ...(record?.app ? (["app"] as const) : []),
  ...(record?.email ? (["email"] as const) : []),
];

export type CodeResult = "app" | "email" | "recovery" | "wrong" | "locked";

export class SecondStepStore {
  constructor(
    private readonly collection: () => SecondStepCollection,
    private readonly env: () => Record<string, unknown> = () => process.env,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** With the key of Mzinga: six digits alone could be guessed from a hash. */
  private hash(user: string, value: string): string {
    const [{ key } = { key: null }] = SecretKeys({
      PAYLOAD_SECRET: this.env().PAYLOAD_SECRET,
    });
    if (!key) {
      throw new Error("No key: set PAYLOAD_SECRET");
    }
    return createHmac("sha256", key)
      .update(`second-step:${user}:${value}`)
      .digest("hex");
  }

  private in(ms: number): Date {
    return new Date(this.now().getTime() + ms);
  }

  Get(user: string): Promise<SecondStepRecord | null> {
    return this.collection().findOne({ _id: user });
  }

  private set(user: string, set: object, unset: string[] = []) {
    return this.collection().updateOne(
      { _id: user },
      {
        $set: set,
        ...(unset.length
          ? { $unset: Object.fromEntries(unset.map((field) => [field, ""])) }
          : {}),
      },
      { upsert: true },
    );
  }

  IsLocked(record: SecondStepRecord | null): boolean {
    return Boolean(record?.lockedUntil && record.lockedUntil > this.now());
  }

  /** Counts the try before it looks at the code, so many at once don't help. */
  private async mayTry(user: string): Promise<boolean> {
    await this.collection().updateOne(
      { _id: user, lockedUntil: { $lte: this.now() } },
      { $unset: { lockedUntil: "", wrong: "" } },
    );
    const { modifiedCount } = await this.collection().updateOne(
      {
        _id: user,
        lockedUntil: { $exists: false },
        $or: [
          { wrong: { $exists: false } },
          { wrong: { $lt: MAX_WRONG_CODES } },
        ],
      },
      { $inc: { wrong: 1 } },
    );
    return modifiedCount === 1;
  }

  /** Any code that is good now: of the app, sent by email, or for recovery. */
  async Check(
    user: string,
    given: string,
    purpose: "login" | "confirm" = "login",
  ): Promise<CodeResult> {
    if (!(await this.mayTry(user))) {
      return "locked";
    }
    const code = given.replace(/[\s-]/g, "").toUpperCase();
    const result = await this.match(user, code, purpose);
    if (result !== "wrong") {
      await this.set(user, {}, ["wrong", "lockedUntil"]).catch(() => undefined);
      return result;
    }
    return this.wrong(user);
  }

  /** The last wrong code allowed starts the lock. */
  private async wrong(user: string): Promise<"locked" | "wrong"> {
    const locked = await this.collection().updateOne(
      { _id: user, wrong: { $gte: MAX_WRONG_CODES } },
      { $set: { lockedUntil: this.in(LOCK_MS) }, $unset: { mail: "" } },
    );
    return locked.modifiedCount ? "locked" : "wrong";
  }

  private async match(
    user: string,
    code: string,
    purpose: "login" | "confirm",
  ): Promise<CodeResult> {
    const record = await this.Get(user);
    if (record?.app) {
      const secret = Decrypt(record.app, SecretKeys(this.env()));
      const step = TotpStep(secret, code, this.now());
      if (step !== null) {
        const first = await this.collection().updateOne(
          {
            _id: user,
            $or: [
              { lastStep: { $exists: false } },
              { lastStep: { $lt: step } },
            ],
          },
          { $set: { lastStep: step } },
        );
        return first.modifiedCount === 1 ? "app" : "wrong";
      }
    }
    // Who logs in with an external provider confirms by email without a setup.
    if (
      (record?.email || purpose === "confirm") &&
      (await this.takeMail(user, code, purpose))
    ) {
      return "email";
    }
    const hash = this.hash(user, `recovery:${code}`);
    const used = await this.collection().updateOne(
      { _id: user, recovery: hash },
      { $pull: { recovery: hash } },
    );
    return used.modifiedCount === 1 ? "recovery" : "wrong";
  }

  private async takeMail(
    user: string,
    code: string,
    purpose: MailPurpose,
  ): Promise<boolean> {
    const { modifiedCount } = await this.collection().updateOne(
      {
        _id: user,
        "mail.hash": this.hash(user, `mail:${purpose}:${code}`),
        "mail.expiresAt": { $gt: this.now() },
      },
      { $unset: { mail: "" } },
    );
    return modifiedCount === 1;
  }

  /** A code to send, or nothing when the last one was just sent. */
  async NewMailCode(
    user: string,
    purpose: MailPurpose,
  ): Promise<string | null> {
    const record = await this.Get(user);
    const now = this.now();
    const isSame = record?.mail?.purpose === purpose;
    if (
      isSame &&
      now.getTime() - record.mail.sentAt.getTime() < MAIL_PAUSE_MS
    ) {
      return null;
    }
    const goesOn =
      record?.mails && now.getTime() - record.mails.since.getTime() < MAILS_MS;
    // Only a logged-in person asks for a code to confirm, one for each change.
    const counts = purpose !== "confirm";
    if (counts && goesOn && record.mails.count >= MAX_MAILS) {
      return null;
    }
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    await this.set(user, {
      mail: {
        hash: this.hash(user, `mail:${purpose}:${code}`),
        purpose,
        sentAt: now,
        expiresAt: this.in(MAIL_CODE_MS),
      },
      ...(counts
        ? {
            mails: goesOn
              ? { ...record.mails, count: record.mails.count + 1 }
              : { count: 1, since: now },
          }
        : {}),
    });
    return code;
  }

  /** It couldn't be sent: the next try shouldn't have to wait. */
  async ForgetMail(user: string): Promise<void> {
    await this.set(user, {}, ["mail"]);
  }

  /** Proof for the next step, good once. */
  async NewTicket(user: string, kind: "setup" | "done"): Promise<string> {
    const ticket = randomBytes(32).toString("base64url");
    await this.set(user, {
      [kind]: {
        hash: this.hash(user, `${kind}:${ticket}`),
        expiresAt: this.in(kind === "setup" ? SETUP_MS : DONE_MS),
      },
    });
    return `${user}.${ticket}`;
  }

  /** Whose ticket it is. `take`: it can't be used again. */
  async TicketOf(
    kind: "setup" | "done",
    given: string,
    take: boolean,
  ): Promise<string | null> {
    const at = given.lastIndexOf(".");
    const user = given.slice(0, at);
    if (at < 1) {
      return null;
    }
    const filter = {
      _id: user,
      [`${kind}.hash`]: this.hash(user, `${kind}:${given.slice(at + 1)}`),
      [`${kind}.expiresAt`]: { $gt: this.now() },
    };
    const found = take
      ? (await this.collection().updateOne(filter, { $unset: { [kind]: "" } }))
          .modifiedCount === 1
      : Boolean(await this.collection().findOne(filter));
    return found ? user : null;
  }

  async StartApp(user: string): Promise<string> {
    const secret = NewTotpSecret();
    await this.set(user, {
      newApp: {
        secret: Encrypt(secret, SecretKeys(this.env())),
        expiresAt: this.in(SETUP_MS),
      },
    });
    return secret;
  }

  /** Turns the method on when the code proves that it works. */
  async Confirm(
    user: string,
    method: SecondStepMethod,
    given: string,
  ): Promise<{ recoveryCodes: string[] } | "wrong" | "locked"> {
    if (!(await this.mayTry(user))) {
      return "locked";
    }
    const code = given.replace(/\s/g, "");
    const record = await this.Get(user);
    if (method === "app") {
      const waiting = record?.newApp;
      if (!waiting || waiting.expiresAt <= this.now()) {
        return this.wrong(user);
      }
      const secret = Decrypt(waiting.secret, SecretKeys(this.env()));
      const step = TotpStep(secret, code, this.now());
      if (step === null) {
        return this.wrong(user);
      }
      await this.set(user, { app: waiting.secret, lastStep: step }, [
        "newApp",
        "wrong",
      ]);
    } else {
      if (!(await this.takeMail(user, code, "setup"))) {
        return this.wrong(user);
      }
      await this.set(user, { email: true }, ["wrong"]);
    }
    // The first method: codes for the day the phone is lost.
    if (MethodsOf(record).length) {
      return { recoveryCodes: [] };
    }
    return { recoveryCodes: await this.NewRecoveryCodes(user) };
  }

  async NewRecoveryCodes(user: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      // 50 bits, without letters that look like digits.
      Array.from(
        { length: 10 },
        () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)],
      ).join(""),
    );
    await this.set(user, {
      recovery: codes.map((code) => this.hash(user, `recovery:${code}`)),
    });
    return codes.map((code) => `${code.slice(0, 5)}-${code.slice(5)}`);
  }

  async TurnOff(user: string): Promise<void> {
    await this.collection().deleteOne({ _id: user });
  }
}

let shared: SecondStepStore | null = null;

/** The store in Mzinga's own database, one per process. */
export const GetSecondStepStore = (payload: Payload): SecondStepStore => {
  shared =
    shared ||
    new SecondStepStore(() =>
      (payload.db as any).connection.db.collection(SECOND_STEP_COLLECTION),
    );
  return shared;
};
