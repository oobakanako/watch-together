const hostElement = document.createElement("watch-together");
hostElement.lang = uiLocale;
hostElement.dir = "ltr";
const shadow = hostElement.attachShadow({ mode: "open" });
if (typeof embeddedCss === "string") {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(embeddedCss);
  shadow.adoptedStyleSheets = [sheet];
} else {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./together.css?v=" + settings.version, script.src);
  hostElement.style.display = "none";
  link.onload = () => hostElement.style.removeProperty("display");
  shadow.append(link);
}
// Construct the panel with DOM nodes so it also works on sites enforcing Trusted Types.
function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes))
    node.setAttribute(name, value);
  node.append(...children);
  return node;
}
// A single native value keeps typing, deletion, paste and autofill contiguous.
const roomInput = element("input", {
  id: "room",
  type: "text",
  inputmode: "numeric",
  maxlength: "4",
  autocomplete: "off",
  spellcheck: "false",
  pattern: "[0-9]{4}",
  required: "",
  "aria-label": t("hostId"),
});
const digits = Array.from({ length: 4 }, () =>
  element("span", { class: "digit", "aria-hidden": "true" }),
);
const joinForm = element(
  "form",
  { id: "join" },
  element("div", { id: "boxes" }, ...digits, roomInput),
  element("button", { type: "submit" }, t("join")),
);
const sendForm = element(
  "form",
  {
    id: "send",
    class: "surface",
    hidden: "",
    inert: "",
  },
  element("textarea", {
    id: "text",
    rows: 1,
    "aria-label": t("writeComment"),
    placeholder: t("writeComment"),
    enterkeyhint: "send",
  }),
  element("button", { type: "submit", "aria-label": t("sendComment") }),
);
const copyButton = element(
  "button",
  {
    id: "copy",
    "aria-label": t("hostId"),
    disabled: "",
  },
  element("span", { id: "code" }, "····"),
);
const controls = element(
  "section",
  { id: "panel", class: "surface", "aria-labelledby": "panel-name", inert: "" },
  element(
    "header",
    {},
    element("strong", { id: "panel-name" }, "Watch Together"),
    copyButton,
  ),
  element("div", { id: "people", role: "list", "aria-label": t("members") }),
  joinForm,
  element("button", { id: "leave", hidden: "" }, t("leave")),
);
shadow.append(
  element("div", { id: "sky", "aria-hidden": "true" }),
  element(
    "div",
    { id: "dock" },
    element(
      "section",
      {
        id: "notices",
        "aria-label": t("notifications"),
        role: "status",
        "aria-live": "polite",
        "aria-atomic": "false",
        "aria-relevant": "additions text",
      },
      element("div", { id: "status" }),
    ),
    element(
      "button",
      {
        id: "toggle",
        "aria-label": t("menu"),
        "aria-expanded": "false",
        "aria-controls": "panel send",
      },
      element("span", { id: "face" }),
    ),
    element("div", { id: "stack" }, controls, sendForm),
  ),
);
const $ = (id) => shadow.getElementById(id),
  toggle = $("toggle"),
  panel = $("panel"),
  sky = $("sky");
const glyphs = {
  copy: "M9 8h10v13H9z M15 5V3H4v13h2",
  check: "m4 12 5 5L20 6",
  send: "m4 12 15-7-5 15-3-6-7-2Z",
  warning: "M12 1 22 17.5H2Z M12 6.5v5 M12 14.5v.1",
  crown: "m2 6 5 4 5-7 5 7 5-4-3 13H5Z",
};
function glyph(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.classList.add("glyph");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(svg.namespaceURI, "path");
  p.setAttribute("d", glyphs[name]);
  svg.append(p);
  return svg;
}
$("copy").append(
  element(
    "span",
    { id: "copy-icons", "aria-hidden": "true" },
    glyph("copy"),
    glyph("check"),
  ),
);
$("send").querySelector("button").append(glyph("send"));
// Show the last known own avatar at once. Without one, the face stays
// transparent until the real avatar arrives, so no placeholder flashes.
const faceCacheKey = "watch-together:avatar";
function readFaceCache() {
  try {
    const value = managed
      ? GM_getValue(faceCacheKey)
      : localStorage.getItem(faceCacheKey);
    return /^[a-f0-9]{32}$/.test(value || "") ? value : "";
  } catch {
    return "";
  }
}
function writeFaceCache(value) {
  try {
    if (managed) GM_setValue(faceCacheKey, value);
    else localStorage.setItem(faceCacheKey, value);
  } catch {}
}
let signature = "",
  ownFace = readFaceCache();
$("face").append(beam(ownFace || "Watch Together"));
if (!ownFace) $("face").setAttribute("data-pending", "");
function revealFace() {
  $("face").removeAttribute("data-pending");
}
function canJoin(data) {
  return data && data.host === data.self;
}
function updateCopyLabel() {
  const button = $("copy");
  const label = button.hasAttribute("data-copied")
    ? t("copied")
    : t("copyHost", { id: $("code").textContent });
  button.setAttribute("aria-label", label);
  button.title = label;
}
function showMembers(data) {
  const key = JSON.stringify([data.self, data.host, data.active, data.members]);
  if (key === signature) return;
  prepareCardLayout();
  signature = key;
  const mine = data.members.find((p) => p.code === data.self);
  if (mine && mine.identity !== ownFace) {
    ownFace = mine.identity;
    $("face").replaceChildren(beam(ownFace));
    writeFaceCache(ownFace);
  }
  if (mine) revealFace();
  $("code").textContent = data.host;
  updateCopyLabel();
  $("copy").disabled = false;
  $("leave").hidden = data.host === data.self;
  $("join").hidden = !canJoin(data);
  sendForm.hidden = data.active === false || data.members.length < 2;
  sendForm.inert = panel.inert || sendForm.hidden;
  renderPeople(data);
}
const membersByAvatar = new Map();
// The same playback state already forms part of the member's accessible name.
const memberTip = element("div", {
  id: "member-tip",
  "aria-hidden": "true",
});
shadow.append(memberTip);
let tipAnchor;
function updateMemberTip(anchor) {
  tipAnchor = anchor;
  memberTip.toggleAttribute("data-visible", !!anchor);
  if (!anchor) return;
  memberTip.textContent = t(anchor.dataset.state);
  const rect = anchor.getBoundingClientRect();
  const width = memberTip.offsetWidth,
    height = memberTip.offsetHeight;
  const x = Math.max(
    5,
    Math.min(innerWidth - width - 5, rect.left + (rect.width - width) / 2),
  );
  memberTip.style.left = x + "px";
  memberTip.style.top =
    (rect.bottom + height + 8 < innerHeight
      ? rect.bottom + 5
      : rect.top - height - 5) + "px";
}
function memberNode(person) {
  const face = element(
    "span",
    {},
    beam(person.identity),
    glyph("crown"),
    glyph("warning"),
  );
  face.children[1].classList.add("crown");
  face.children[2].classList.add("warning");
  const node = element(
    "div",
    { class: "member", role: "listitem", tabindex: "0" },
    face,
    element("small", {}, person.code),
  );
  node.onpointerenter = (e) => {
    if (e.pointerType === "mouse") updateMemberTip(node);
  };
  node.onpointerleave = () => {
    if (tipAnchor === node) updateMemberTip(null);
  };
  node.onfocus = node.onclick = () => updateMemberTip(node);
  node.onblur = () => {
    if (tipAnchor === node) updateMemberTip(null);
  };
  return node;
}
let nextRosterExpiry = Infinity;
function renderPeople(data) {
  const list = $("people"),
    retained = new Set();
  nextRosterExpiry = Infinity;
  const now = serverClock.now();
  const visible = data.members.filter((person) => {
    if (
      person.online ||
      person.code === data.host ||
      !Number.isFinite(person.offlineSince)
    )
      return true;
    const expires = person.offlineSince + PANEL_TIMING.guestOffline;
    if (expires <= now) return false;
    nextRosterExpiry = Math.min(nextRosterExpiry, expires);
    return true;
  });
  visible.forEach((person, index) => {
    let node = membersByAvatar.get(person.identity);
    if (!node) {
      node = memberNode(person);
      membersByAvatar.set(person.identity, node);
    }
    retained.add(person.identity);
    const host = person.code === data.host,
      self = person.code === data.self;
    const state = Object.hasOwn(memberStates, person.status)
      ? memberStates[person.status]
      : "online";
    node.dataset.state = state;
    node.dataset.code = person.code;
    node.toggleAttribute("data-self", self);
    node.toggleAttribute("data-off", state === "offline");
    node.toggleAttribute("data-host", host);
    node.toggleAttribute("data-problem", problemStates.has(state));
    node.setAttribute(
      "aria-label",
      [
        person.code,
        t(host ? "host" : "member"),
        ...(self ? [t("you")] : []),
        t(state),
      ].join(" · "),
    );
    if (list.children[index] !== node)
      list.insertBefore(node, list.children[index] || null);
  });
  for (const [key, node] of membersByAvatar) {
    if (retained.has(key)) continue;
    if (tipAnchor === node) updateMemberTip(null);
    node.remove();
    membersByAvatar.delete(key);
  }
  if (tipAnchor) updateMemberTip(tipAnchor);
}
window.addEventListener("resize", () => updateMemberTip(null));

function mountPanel() {
  const full = document.fullscreenElement || document.webkitFullscreenElement;
  const modal = document.querySelector("dialog[open]:not([inert])");
  const parent =
    modal && (!full || full.contains(modal)) ? modal : full || document.body;
  if (parent && hostElement.parentNode !== parent) parent.append(hostElement);
}
mountPanel();
const refreshTheme = followPageTheme(hostElement);
document.documentElement.dataset.together = "";
