import { readFileSync } from "node:fs";

const defaults = new URL("../../config.default.jsonc", import.meta.url);
function readConfig(file) {
  // Allow full-line comments in the template without altering URL strings.
  const data = JSON.parse(readFileSync(file, "utf8").replace(/^\s*\/\/[^\n]*$/gm, ""));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Expected a config object");
  return data;
}
export function loadConfig(env = process.env) {
  const config = readConfig(defaults);
  if (env.CONFIG_FILE) Object.assign(config, readConfig(env.CONFIG_FILE));
  for (const [key, name] of Object.entries({
    path: "WT_PATH", baseOrigin: "BASE_ORIGIN", fallbackOrigin: "FALLBACK_ORIGIN",
    fallbackRegions: "FALLBACK_REGIONS", allowedOrigins: "ALLOWED_ORIGINS",
    userscriptOrigins: "USERSCRIPT_ORIGINS", embedPages: "EMBED_PAGES",
  })) {
    if (env[name] === undefined) continue;
    config[key] = ["path", "baseOrigin", "fallbackOrigin"].includes(key)
      ? env[name].trim() : env[name].split(",").map(s => s.trim()).filter(Boolean);
  }
  return config;
}

function httpUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || /[\s*]/.test(value)) throw Error("Invalid HTTP(S) URL: " + value);
  return url;
}
function origin(value) {
  const url = httpUrl(value);
  if (url.pathname !== "/") throw Error("Expected an origin: " + value);
  return url.origin;
}
function list(value, parse) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error("Expected an array in Watch Together settings");
  return [...new Set(value.map(parse))];
}
export function serviceSettings(config) {
  const path = config.path ?? "/watch-together";
  if (typeof path !== "string" || !/^(\/[a-zA-Z0-9_-]+)+$/.test(path)) throw Error("Invalid mount path");
  const baseOrigin = config.baseOrigin ? origin(config.baseOrigin) : null;
  const fallback = config.fallbackOrigin ? origin(config.fallbackOrigin) : null;
  const fallbackRegions = list(config.fallbackRegions, region => {
    if (typeof region !== "string" || !/^[a-z]{2}$/i.test(region)) throw Error("Invalid fallback region: " + region);
    return region.toUpperCase();
  });
  const fallbackOrigin = baseOrigin && fallbackRegions.length && fallback !== baseOrigin ? fallback : null;
  return {
    path, baseOrigin, fallbackOrigin, fallbackRegions: fallbackOrigin ? fallbackRegions : [],
    userscriptOrigins: list(config.userscriptOrigins, origin),
    embedPages: list(config.embedPages, page => httpUrl(page).href),
  };
}
export function allowedOrigins(config, settings) {
  return [...new Set([...list(config.allowedOrigins, origin), settings.baseOrigin,
    settings.fallbackOrigin, ...settings.userscriptOrigins,
    ...settings.embedPages.map(page => new URL(page).origin)].filter(Boolean))];
}
