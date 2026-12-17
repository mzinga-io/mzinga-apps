/**
 * Imported first by server.ts: loads `.env`, then makes every `MZINGA_*`
 * variable visible under its `PAYLOAD_*` name before any other module reads
 * the environment.
 */
import dotenv from "dotenv";
import { ApplyMzingaEnvAliases } from "./utils/MzingaEnv";

dotenv.config();
const { conflicts } = ApplyMzingaEnvAliases(process.env);
for (const name of conflicts) {
  // The logger isn't set up yet.
  process.emitWarning(
    `${name} and PAYLOAD_${name.slice("MZINGA_".length)} are both set with different values: using ${name}`,
    "MzingaEnvWarning",
  );
}
