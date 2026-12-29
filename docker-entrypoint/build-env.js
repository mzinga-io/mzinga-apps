const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const outFolder = args.length ? args[0] : path.resolve(__dirname, "../src");
const envConfigOutFile = path.resolve(outFolder, "env-config.js");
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
const envConfig = `window._env_ = ${JSON.stringify(validEnvs)};`;
fs.writeFileSync(envConfigOutFile, envConfig);
console.log(`Wrote "${envConfigOutFile}"`);

// The admin page carries the settings itself: browsers and CDNs can keep an old
// /env-config.js for months, and the menu depends on it. The file stays for
// other readers, and for the page if it can't be written.
const adminPage = path.resolve(outFolder, "../build/index.html");
const ENV_SCRIPT =
  /<script src="\/env-config\.js"><\/script>|<script id="mzinga-env">[\s\S]*?<\/script>/;
if (fs.existsSync(adminPage)) {
  try {
    const html = fs.readFileSync(adminPage, "utf8");
    if (ENV_SCRIPT.test(html)) {
      // "<" escaped: a value can't close the script.
      const inline = envConfig.replace(/</g, "\\u003c");
      fs.writeFileSync(
        adminPage,
        html.replace(
          ENV_SCRIPT,
          () => `<script id="mzinga-env">${inline}</script>`
        )
      );
      console.log(`Wrote the settings into "${adminPage}"`);
    } else {
      console.warn(`"${adminPage}" doesn't load env-config.js: left as it is`);
    }
  } catch (error) {
    console.warn(`"${adminPage}" not changed: ${error.message}`);
  }
}
