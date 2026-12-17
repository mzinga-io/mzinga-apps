import { MZingaLogger } from "./MZingaLogger";

export type RetryOptions = {
  /** Total attempts, the first one included. */
  attempts?: number;
  /** Wait before attempt n+1 is n × delayMs. */
  delayMs?: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs a startup step again when it fails, waiting a little longer each time.
 * On a fresh database MongoDB may still be creating collections and indexes
 * when the first writes arrive, and a write in a transaction then fails with
 * "Unable to acquire IX lock ... within 5ms". Retrying is safe for idempotent
 * steps (seeding, loading). Throws the last error when every attempt failed.
 */
export const RetryStartup = async <T>(
  label: string,
  step: () => Promise<T>,
  { attempts = 5, delayMs = 1000 }: RetryOptions = {},
): Promise<T> => {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await step();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        MZingaLogger.Instance?.warn(
          `${label} failed (attempt ${attempt} of ${attempts}), retrying: ${error}`,
        );
        await sleep(attempt * delayMs);
      }
    }
  }
  throw lastError;
};
