// Standalone HTTP app. A different HTTP server can mount createRooms() directly.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createRooms } from "./rooms.mjs";
import { loadConfig, serviceSettings, allowedOrigins } from "./settings.mjs";
import { memberStates } from "../shared/member-status.mjs";
import { commentLimit, minClientVersion } from "../shared/protocol.mjs";
import { reportOperation, rayId } from "../shared/diagnostics.mjs";
import { position } from "../shared/playback-state.mjs";
import { TIMING } from "../shared/timing.mjs";
import { canFollowAcrossSites } from "../shared/destination.mjs";

const rootDir = fileURLToPath(new URL("../..", import.meta.url));
const clientDir = join(rootDir, "src", "client");

function send(res, status, mime, data) {
  res.writeHead(status, {
    "Content-Type": mime,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
}
function json(res, status, data) {
  send(res, status, "application/json", JSON.stringify(data));
}

const { version } = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
const publicUrl = (settings, name) =>
  new URL(settings.path + "/public/" + name, settings.baseOrigin).href;
function netflixOrigin(origin) {
  return /(^|\.)netflix\.com$/.test(new URL(origin).hostname);
}
function renderMeta(meta, settings, installUrl) {
  return meta
    .replace("__SANDBOX_HEADERS__", settings.userscriptOrigins.some(netflixOrigin)
      ? "// @sandbox      JavaScript\n// @grant        unsafeWindow"
      : "// @sandbox      DOM")
    .replace("__VERSION__", version)
    .replace("__NAMESPACE__", settings.baseOrigin + settings.path)
    .replace("__MATCH_HEADERS__", [...new Set([
      ...settings.userscriptOrigins.map(o => o + "/*"), ...settings.embedPages.map(page => page + "*"),
    ].map(value => {
      const u = new URL(value);
      return u.protocol + "//" + u.hostname + u.pathname;
    }))].map(pattern => "// @match        " + pattern).join("\n"))
    .replace("__CONNECT_HEADERS__", [...new Set([settings.baseOrigin, settings.fallbackOrigin]
      .filter(Boolean).map(o => new URL(o).hostname))].map(h => "// @connect      " + h).join("\n"))
    .replaceAll("__INSTALL_URL__", installUrl);
}
// Reserve capture order at document-start, even while the loader downloads
// the UI. Pass the callback privately to the bundle without a page global.
function netflixInputCapture() {
  let handler;
  for (const type of ["keydown", "keyup", "keypress", "focus", "focusin"])
    window.addEventListener(type, event => handler?.(event), true);
  return callback => { handler = callback; };
}
function pageMatches(settings) {
  const embedded = settings.embedPages.includes(location.origin + location.pathname);
  return { embedded, allowed: embedded || settings.userscriptOrigins.includes(location.origin) };
}
async function runLoader(settings, source) {
  const root = document.documentElement;
  const { embedded, allowed } = pageMatches(settings);
  if (!allowed) return;
  if (root.hasAttribute("data-together-userscript") || root.hasAttribute("data-together-loader") ||
      (!embedded && root.hasAttribute("data-together-ui"))) {
    console.debug("[Watch Together] duplicate loader skipped");
    return;
  }
  root.setAttribute("data-together-loader", "");
  document.dispatchEvent(new Event("watch-together-startup"));
  const capture = !embedded && netflixOrigin(location.origin) && netflixInputCapture();
  const cacheKey = "watch-together:loader-cache";
  try {
    console.info("[Watch Together] loader started");
    let code;
    try {
      code = await new Promise((resolve, reject) => GM_xmlhttpRequest({
        method: "GET", url: source, nocache: true, timeout: 4000,
        headers: { "Cache-Control": "no-cache" },
        onload: r => r.status === 200 && r.responseText
          ? resolve(r.responseText) : reject(Error("Download failed")),
        onerror: reject, ontimeout: reject,
      }));
      GM_setValue(cacheKey, code);
    } catch {
      console.warn("[Watch Together] Loader is using its cached copy");
      code = GM_getValue(cacheKey);
    }
    if (!code) return console.warn("[Watch Together] Loader has no script to run");
    if (root.hasAttribute("data-together-userscript")) return;
    const api = { GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_getTab, GM_saveTab };
    if (capture) {
      api.loaderNetflixCapture = capture;
      if (typeof unsafeWindow !== "undefined") api.unsafeWindow = unsafeWindow;
    }
    new Function(...Object.keys(api), code)(...Object.values(api));
  } catch {
    console.warn("[Watch Together] Loader could not start the userscript");
  } finally {
    root.removeAttribute("data-together-loader");
    document.dispatchEvent(new Event("watch-together-startup"));
  }
}
function claimStartup(managed, embedPage) {
  const root = document.documentElement;
  if (managed && root.hasAttribute("data-together-userscript")) return false;
  const bridge = managed && embedPage;
  if (!bridge) {
    if (root.hasAttribute("data-together-ui") || document.querySelector("watch-together")) return false;
    root.setAttribute("data-together-ui", managed ? "userscript" : "embed");
  }
  if (managed) root.setAttribute("data-together-userscript", "");
  return true;
}
async function loader(settings) {
  const meta = renderMeta(
    await readFile(join(clientDir, "userscript.meta"), "utf8"),
    settings,
    publicUrl(settings, "watch-together.loader.user.js"),
  )
    .replace(/^(\/\/ @name\s+).*$/m, "$1Watch Together (Loader)")
    .replace(
      /^(\/\/ @description\s+).*$/m,
      "$1Always runs the latest Watch Together from its server.",
    );
  const source = publicUrl(settings, "watch-together.user.js");
  return [
    meta,
    "(() => {",
    '"use strict";',
    pageMatches.toString(),
    netflixOrigin.toString(), netflixInputCapture.toString(), runLoader.toString(),
    "runLoader(" + JSON.stringify(settings) + ", " + JSON.stringify(source) + ");",
    "})();",
  ].join("\n");
}
async function bundle(settings, userscript) {
  const names = [
    "transport/region.js",
    "ui/beam.js",
    "transport/transport.js",
    "transport/tabs.js",
    "sync/netflix.js",
    "sync/presence.js",
    "ui/i18n.js",
    "ui/theme.js",
    "ui/panel.js",
    "ui/panel-interactions.js",
    "ui/comments.js",
    "sync/navigation.js",
    "transport/sync-clock.js",
    "sync/scrub.js",
    "sync/playback.js",
    "main.js",
  ];
  const parts = await Promise.all(
    names.map((name) => readFile(join(clientDir, name), "utf8")),
  );
  const css = userscript
    ? await readFile(join(clientDir, "together.css"), "utf8")
    : null;
  const meta = userscript
    ? await readFile(join(clientDir, "userscript.meta"), "utf8")
    : "";
  const license = await readFile(join(rootDir, "boring-avatars.LICENSE"), "utf8");
  return [
    userscript ? renderMeta(meta, settings, publicUrl(settings, "watch-together.user.js")) : "",
    "/* " + license + " */",
    '(() => { "use strict"; ',
    "const settings=" + JSON.stringify(settings) + ";",
    "const managed=" + JSON.stringify(userscript) + ";",
    pageMatches.toString(), claimStartup.toString(), netflixOrigin.toString(),
    "const { embedded: embedPage, allowed } = pageMatches(settings);",
    "if (managed && !allowed) return;",
    'if (!claimStartup(managed, embedPage)) { console.debug("[Watch Together] duplicate startup skipped", { source: managed ? "userscript" : "HTML embed" }); return; }',
    "const embeddedCss=" + JSON.stringify(css) + ";",
    "const memberStates=" + JSON.stringify(memberStates) + ";",
    "const TIMING=" + JSON.stringify(TIMING) + ";",
    reportOperation.toString(), rayId.toString(),
    canFollowAcrossSites.toString(), position.toString(),
    ...parts.slice(0, 3),
    'console.info("[Watch Together] startup", { version: settings.version, mode: managed ? (embedPage ? "embed bridge" : "userscript") : "HTML embed", regionalFallback: !!settings.fallbackOrigin });',
    parts[3],
    "if (installEmbedBridge()) return;",
    netflixInputCapture.toString(), parts[4],
    "function startPlugin() { if(document.querySelector('watch-together'))return;",
    ...parts.slice(5),
    "} if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startPlugin, {once:true}); else startPlugin();",
    "})();",
  ].join("\n");
}

export function createApp({
  config = loadConfig(),
  ...options
} = {}) {
  const settings = { ...serviceSettings(config), version, commentLimit };
  const publicPath = settings.path + "/public";
  const userscripts = settings.baseOrigin && (settings.userscriptOrigins.length || settings.embedPages.length);
  const origins = allowedOrigins(config, settings);
  const bundles = new Map();
  const rooms = createRooms({
    origins,
    ...options,
  });
  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === settings.path + "/api") {
      if (
        req.method === "GET" &&
        url.searchParams.size === 1 &&
        url.searchParams.get("health") === ""
      )
        return json(res, 200, { service: "watch-together", version, minClientVersion });
      return rooms.handle(req, res, url);
    }
    if (["GET", "HEAD"].includes(req.method)) {
      if (url.pathname === publicPath || url.pathname === publicPath + "/")
        return json(res, 200, {
          script: publicPath + "/together.js",
          stylesheet: publicPath + "/together.css",
          ...(userscripts ? {
            userscript: publicPath + "/watch-together.user.js",
            loader: publicPath + "/watch-together.loader.user.js",
          } : {}),
        });
      if (url.pathname.startsWith(publicPath + "/")) {
        const name = url.pathname.slice(publicPath.length + 1);
        if (name === "together.css")
          return send(
            res,
            200,
            "text/css; charset=utf-8",
            await readFile(join(clientDir, "together.css")),
          );
        if (
          name !== "together.js" &&
          name !== "watch-together.user.js" &&
          name !== "watch-together.loader.user.js"
        )
          return json(res, 404, { error: "Not found" });
        if (!userscripts && name.endsWith(".user.js")) return json(res, 404, { error: "Userscripts disabled" });
        if (!bundles.has(name))
          bundles.set(
            name,
            (name === "watch-together.loader.user.js"
              ? loader(settings)
              : bundle(settings, name.endsWith(".user.js"))
            ).catch((error) => {
              bundles.delete(name);
              throw error;
            }),
          );
        return send(
          res,
          200,
          "text/javascript; charset=utf-8",
          await bundles.get(name),
        );
      }
    }
    json(res, 404, { error: "Not found" });
  }
  const server = createServer((req, res) =>
    handle(req, res).catch((e) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      if (!e.status) console.error(e);
      json(res, e.status || 500, {
        error: e.status ? e.message : "Server error",
        ...(e.status && e.code && { code: e.code }),
      });
    }),
  );
  server.on("close", rooms.close);
  return server;
}
