import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createApp } from "./src/server/app.mjs";
import { loadConfig } from "./src/server/settings.mjs";

export { createApp };

const dir = fileURLToPath(new URL(".", import.meta.url));
const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const host = process.env.HOST || "0.0.0.0",
    port = Number(process.env.PORT || 8089);
  const config = loadConfig();
  createApp({ config }).listen(port, host, () =>
    console.info("[Watch Together] listening", { version, host, port, path: config.path }),
  );
}
