import { memberStates } from "./member-status.mjs";

export function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const finite = (value, min, max) =>
  Number.isFinite(value) && value >= min && value <= max;
const seconds = (value) => finite(value, 0, 31536000);
const flag = (value) => typeof value === "boolean";
const hex = (size) => (value) =>
  typeof value === "string" &&
  value.length === size &&
  !/[^a-f0-9]/.test(value);
const code = (value) =>
  typeof value === "string" && value.length === 4 && !/\D/.test(value);
export const validSession = hex(48);

export function checkedUrl(value) {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    !/^https?:\/\//.test(value) ||
    /[<>\\\x00-\x20\x7f-\x9f]/u.test(value) ||
    !value.isWellFormed()
  )
    fail(400, "Invalid page URL");
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(400, "Invalid page URL");
  }
  if (url.username || url.password) fail(400, "Invalid page URL");
  return url;
}
function media(value) {
  if (value === null) return true;
  return (
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) =>
      ["time", "paused", "playbackRate", "buffering"].includes(key),
    ) &&
    seconds(value.time) &&
    flag(value.paused) &&
    finite(value.playbackRate, 0.0625, 16) &&
    flag(value.buffering)
  );
}
export const commentLimit = 120;
function plainComment(value) {
  // Validate the original wire text before trimming. Punctuation is valid text;
  // the SSE encoder and the DOM text node each handle their own output context.
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(
      value,
    ) &&
    !/<(?:[a-z]|\/[a-z]|!|\?)/iu.test(value) &&
    value.trim().length > 0 &&
    [...value].length <= commentLimit
  );
}

export const minClientVersion = "0.9.0";
const releaseVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const validVersion = (v) => typeof v === "string" && releaseVersion.test(v) &&
  v.split(".").every((part) => Number.isSafeInteger(Number(part)));
const minimum = minClientVersion.split(".").map(Number);
export function supportsClient(version) {
  const parts = version.split(".").map(Number);
  for (let i = 0; i < minimum.length; i++) {
    if (parts[i] !== minimum[i]) return parts[i] > minimum[i];
  }
  return true;
}

const fields = {
  clientVersion: validVersion,
  token: hex(64),
  session: validSession,
  host: code,
  target: code,
  epoch: positive,
  sequence: positive,
  tab: hex(32),
  id: hex(32),
  follow: hex(32),
  takeover: flag,
  registrationOrder: (v) => Array.isArray(v) && v.length === 2 && v.every(positive),
  url: checkedUrl,
  media,
  sampleAt: (v) => finite(v, 0, Number.MAX_SAFE_INTEGER),
  portable: flag,
  text: plainComment,
  status: (v) =>
    typeof v === "string" &&
    Object.hasOwn(memberStates, v) &&
    v !== "online" &&
    v !== "offline",
};
const publishReasons = new Set([
  "start",
  "route",
  "seek",
  "resume",
  "buffer",
  "intent",
  "progress",
]);
// Each action accepts exactly the fields used by the current client.
const sessionKeys = ["session", "host", "epoch"];
const playbackKeys = [...sessionKeys, "sequence", "url", "reason", "media"];
const shapes = {
  register: [["clientVersion", "token", "url", "tab", "registrationOrder", "portable"], ["follow", "takeover"]],
  clock: [["session"], []],
  follow: [[...sessionKeys, "url"], []],
  activate: [[...sessionKeys, "url"], []],
  join: [[...sessionKeys, "target"], []],
  leave: [[...sessionKeys, "url"], []],
  message: [[...sessionKeys, "text", "id"], []],
  presence: [[...sessionKeys, "sequence", "status"], []],
  publish: [playbackKeys, ["sampleAt"]],
};
export function validateRequest(body) {
  const { action } = body;
  if (typeof action !== "string" || !Object.hasOwn(shapes, action))
    fail(400, "Unknown action");
  const [required, optional] = shapes[action];
  if (!required.every((key) => Object.hasOwn(body, key)))
    fail(400, "Missing request field");
  for (const [key, value] of Object.entries(body)) {
    if (key === "action") continue;
    if (!required.includes(key) && !optional.includes(key))
      fail(400, "Unexpected request field");
    const valid =
      key === "reason"
        ? publishReasons.has(value)
        : fields[key](value);
    if (!valid) fail(400, "Invalid " + key, key === "text" ? "invalid_comment" : undefined);
  }
  if (action === "publish") {
    const route = body.reason === "route";
    if (
      route !== (body.media === null) ||
      route === Object.hasOwn(body, "sampleAt")
    ) fail(400, "Invalid playback update");
  }
}
