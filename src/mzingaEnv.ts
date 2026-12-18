/**
 * Imported first by server.ts: loads `.env`, then makes every `MZINGA_*`
 * variable visible under its `PAYLOAD_*` name before any other module reads
 * the environment. The copies aren't reported as deprecated names.
 */
import dotenv from "dotenv";
import { ApplyMzingaEnvAliases, MarkAliasesReported } from "./utils/MzingaEnv";

dotenv.config();
const { aliased, conflicts } = ApplyMzingaEnvAliases(process.env);
// A PAYLOAD_* value the deployment set itself (a conflict) is still reported.
MarkAliasesReported(
  aliased.filter((name) => !conflicts.includes(`MZINGA_${name.slice("PAYLOAD_".length)}`)),
);
for (const name of conflicts) {
  // The logger isn't set up yet.
  process.emitWarning(
    `${name} and PAYLOAD_${name.slice("MZINGA_".length)} are both set with different values: using ${name}`,
    "MzingaEnvWarning",
  );
}
