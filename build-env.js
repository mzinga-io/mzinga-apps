const fs = require("fs");
const path = require("path");
require("dotenv").config();
const envConfigOutFile = path.resolve(__dirname, "./src/env-config.js");
// Mzinga 2.0: MZINGA_PUBLIC_* names win over PAYLOAD_PUBLIC_*; the admin
// code reads the PAYLOAD_PUBLIC_* names.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("MZINGA_PUBLIC_") && process.env[key]) {
    process.env["PAYLOAD_" + key.slice("MZINGA_".length)] = process.env[key];
  }
}
const validEnvs = Object.keys(process.env)
  .filter(
    (key) =>
      key.startsWith("PAYLOAD_PUBLIC_") ||
      // The admin UI registers the same collections as the server.
      ["TENANT", "KESTRA_ENABLED", "MCP_BACKOFFICE_ENABLED"].includes(key)
  )
  .reduce((obj, key) => {
    return Object.assign(obj, { [key]: process.env[key] });
  }, {});
fs.writeFileSync(
  envConfigOutFile,
  `window._env_ = ${JSON.stringify(validEnvs)};`
);
console.log(`Wrote "${envConfigOutFile}"`);
