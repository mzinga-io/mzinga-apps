import type { Payload } from "mzinga";
import { APIError } from "mzinga/errors";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  GetSecondStepStore,
  type MailPurpose,
  type SecondStepStore,
} from "./SecondStepStore";

/** Only for tests: another store and another way to send. */
export const SecondStepDeps = {
  store: GetSecondStepStore as (payload: Payload) => SecondStepStore,
  /** Without a mail service nobody would get a code. */
  canMail: () => Boolean(process.env.SENDGRID_API_KEY),
};

export const LOCKED =
  "Too many wrong codes. Wait a quarter of an hour, then try again.";

const NEVER =
  "Never give it to anybody, also not to somebody who says that they work for Mzinga.";
const LOGIN =
  "If you didn't just log in, somebody knows your password: change it now.";
const WARNINGS: Record<MailPurpose, string> = {
  login: LOGIN,
  setup: LOGIN,
  confirm:
    "It confirms a change that needs an administrator. If you aren't making one now, somebody uses your login: end all your sessions and change your password.",
};

export const MailCode = async (
  payload: Payload,
  store: SecondStepStore,
  user: { id: unknown; email?: string },
  purpose: MailPurpose,
): Promise<void> => {
  const id = String(user.id);
  const code = await store.NewMailCode(id, purpose);
  if (!code) {
    return;
  }
  const warning = `${NEVER} ${WARNINGS[purpose]}`;
  try {
    // Not payload.sendEmail: it hides a failure and logs the message's subject.
    const { transport } = await payload.email;
    await transport.sendMail({
      to: user.email,
      from: `"${process.env.EMAIL_FROM_NAME || "Mzinga.io"}" <${process.env.EMAIL_FROM_ADDRESS || "admin@mzinga.io"}>`,
      subject: "Your code for Mzinga",
      text: `Your code for Mzinga is ${code}. It is good for 10 minutes.\n\n${warning}`,
      html: `<p>Your code for Mzinga is</p><p style="font-size:28px;letter-spacing:4px"><strong>${code}</strong></p><p>It is good for 10 minutes.</p><p>${warning}</p>`,
    } as any);
  } catch (error) {
    await store.ForgetMail(id);
    MZingaLogger.Instance?.error(
      `[SECOND-STEP] The code couldn't be sent: ${(error as Error)?.name}`,
    );
    throw new APIError(
      "The code couldn't be sent by email. Try again, or use another way.",
      503,
      null,
      true,
    );
  }
};
