import type { Payload } from "mzinga";
import { MZingaLogger } from "../utils/MZingaLogger";

// server.ts loads this module before Payload starts, so it must not import
// collections or configs.

/** See PasswordHistory: for each person, the passwords from before. */
export const PASSWORDS_COLLECTION = "mzinga_passwords";

const ALREADY_THERE = 48;

/**
 * Startup, before anybody sets a password: that happens in transactions, and
 * two that create the same collection at once make one of them fail.
 */
export const StartPasswords = async (payload: Payload): Promise<void> => {
  try {
    await (payload.db as any).connection.db.createCollection(
      PASSWORDS_COLLECTION,
    );
  } catch (error) {
    if ((error as any)?.code !== ALREADY_THERE) {
      MZingaLogger.Instance?.warn(
        `[PASSWORDS] Could not create the collection: ${(error as Error)?.message}`,
      );
    }
  }
};
