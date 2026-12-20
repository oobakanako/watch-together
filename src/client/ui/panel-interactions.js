const PANEL_TIMING = Object.freeze({
  avatarIdle: 10000,
  guestOffline: 60000,
  hover: 100,
  notice: 3000,
  reconnect: TIMING.disconnectGrace,
  delivery: 3000,
  copy: 1500,
});
const dock = $("dock"),
  stack = $("stack"),
  draft = $("text");
const joinButton = joinForm.querySelector("button");
const sendButton = sendForm.querySelector("button");
const HOVER_MARGIN_PX = 16;
const noticeList = $("status");
let touching = false;
let protectDraft = false;
let avatarIdleAt = performance.now() + PANEL_TIMING.avatarIdle;

// Only input advances the deadline. The panel and notices can keep the
// avatar visible while the user is already idle.
function refreshAvatar(interaction = false, now = performance.now()) {
  const hide = now >= avatarIdleAt && !touching && panel.inert &&
    !noticeList.querySelector(".notice[data-visible]");
  if (hide === toggle.hasAttribute("data-idle")) return;
  toggle.toggleAttribute("data-interaction-fade", interaction);
  toggle.toggleAttribute("data-idle", hide);
}
function recordActivity(event) {
  if (!event.isTrusted) return;
  avatarIdleAt = performance.now() + PANEL_TIMING.avatarIdle;
  if (toggle.hasAttribute("data-idle")) refreshAvatar(true);
}
// Track actual contacts so a stationary finger or multi-touch gesture keeps
// the avatar visible until the final contact ends.
const passiveCapture = { capture: true, passive: true };
if ("ontouchstart" in window) {
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
    window.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return;
        touching = event.touches.length > 0;
        recordActivity(event);
      },
      passiveCapture,
    );
  }
} else {
  // Some hybrid devices expose contacts only through Pointer Events.
  const contacts = new Set();
  for (const type of ["pointerdown", "pointerup", "pointercancel"]) {
    window.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted || event.pointerType !== "touch") return;
        if (type === "pointerdown") contacts.add(event.pointerId);
        else contacts.delete(event.pointerId);
        touching = contacts.size > 0;
        recordActivity(event);
      },
      passiveCapture,
    );
  }
  window.addEventListener("pagehide", () => contacts.clear());
}
// Clicks and scrolling with a mouse, pen or trackpad also bring it back.
for (const type of ["pointerdown", "pointerup", "wheel", "keydown", "click"])
  window.addEventListener(type, recordActivity, passiveCapture);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshAvatar();
});
window.addEventListener("pageshow", () => {
  touching = false;
  refreshAvatar();
});
function panelTick(now) {
  refreshAvatar(false, now);
  if (view && serverClock.now() >= nextRosterExpiry) renderPeople(view);
}
let pendingHover = null,
  hoverTimer,
  reconnectTimer,
  reconnectShown = false;
let lastPointerType = "",
  openOrigin = null,
  panelOnline = false,
  busySending = false;

// Snapshot visible cards before a layout change. The final layout takes
// effect immediately. Only cards present in both layouts need translation.
const visibleCards = ".surface:not([inert]), .notice[data-visible]";
const cardMoves = new WeakMap();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let previousCards;
function prepareCardLayout() {
  if (previousCards) return;
  previousCards = new Map();
  for (const card of dock.querySelectorAll(visibleCards))
    previousCards.set(card, card.getBoundingClientRect());
  queueMicrotask(finishCardLayout);
}
function finishCardLayout() {
  const before = previousCards;
  previousCards = null;
  const bounds = dock.getBoundingClientRect();
  for (const [card, from] of before) {
    if (!card.isConnected) continue;
    if (!card.matches(visibleCards)) {
      cardMoves.get(card)?.cancel();
      card.style.setProperty("--exit-top", from.top - bounds.top + "px");
      card.style.setProperty("--exit-left", from.left - bounds.left + "px");
      card.style.setProperty("--exit-width", from.width + "px");
      card.style.setProperty("--exit-height", from.height + "px");
      continue;
    }
    const current = card.getBoundingClientRect();
    if (Math.abs(from.top - current.top) < 0.5 && Math.abs(from.left - current.left) < 0.5) continue;
    cardMoves.get(card)?.cancel();
    if (reducedMotion.matches) continue;
    const to = card.getBoundingClientRect();
    // Hold the first frames while the menu fades in, then settle gently.
    const move = card.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` },
      { transform: "none" },
    ], { duration: 200, easing: "cubic-bezier(0.55, 0, 0.30, 1)" });
    cardMoves.set(card, move);
  }
}

// Reserve room on short viewports. Notification placement itself is normal flow.
const noticesElement = $("notices");
const layoutObserver = new ResizeObserver(([entry]) => {
  const height = entry.borderBoxSize?.[0]?.blockSize ?? noticesElement.offsetHeight;
  prepareCardLayout();
  noticeList.toggleAttribute("data-scroll", height >= Math.min(innerHeight * 0.33, 240) - 1);
  dock.style.setProperty("--notices-height", height + "px");
});
layoutObserver.observe(noticesElement, { box: "border-box" });

function clearDigits() {
  roomInput.value = "";
  paintCode();
}
function setPanel(show, origin = null) {
  clearTimeout(hoverTimer);
  pendingHover = null;
  if (show === !panel.inert) return;
  console.debug("[Watch Together] menu", { open: show, input: origin });
  openOrigin = show ? origin : null;
  prepareCardLayout();
  panel.inert = !show;
  sendForm.inert = !show || sendForm.hidden;
  toggle.setAttribute("aria-expanded", String(show));
  updateNavigationPrompt(true);
  if (show) {
    refreshTheme();
    revisitFollowPrompt();
  }
  refreshAvatar(true);
  if (!show) {
    protectDraft = false;
    clearDigits();
    updateMemberTip(null);
  }
}
function schedulePanel(show) {
  if (!show && protectDraft) show = true;
  if (pendingHover === show) return;
  clearTimeout(hoverTimer);
  pendingHover = null;
  if (show === !panel.inert) return;
  pendingHover = show;
  hoverTimer = setTimeout(
    () => setPanel(show, "mouse"),
    PANEL_TIMING.hover,
  );
}

// Use a logical hit area so the margin never intercepts clicks on the host page.
function withinHoverArea(element, x, y) {
  const { left, right, top, bottom } = element.getBoundingClientRect();
  return (
    x >= left - HOVER_MARGIN_PX &&
    x <= right + HOVER_MARGIN_PX &&
    y >= top - HOVER_MARGIN_PX &&
    y <= bottom + HOVER_MARGIN_PX
  );
}
document.addEventListener(
  "pointermove",
  (event) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    recordActivity(event);
    if (event.pointerType !== "mouse" || openOrigin === "keyboard") return;
    const { clientX, clientY } = event;
    schedulePanel(
      withinHoverArea(toggle, clientX, clientY) ||
        (!panel.inert &&
          (withinHoverArea(stack, clientX, clientY) ||
            (!!noticesElement.querySelector(".notice:not([inert]) :is(button, a)") &&
              withinHoverArea(noticesElement, clientX, clientY)))),
    );
  },
  { capture: true, passive: true },
);
document.addEventListener(
  "pointerout",
  (event) => {
    if (
      event.pointerType === "mouse" &&
      openOrigin !== "keyboard" &&
      (!event.relatedTarget || event.relatedTarget instanceof HTMLIFrameElement)
    )
      schedulePanel(false);
  },
  true,
);
toggle.addEventListener("pointerdown", (e) => {
  lastPointerType = e.pointerType;
});
toggle.onclick = (e) => {
  if (!e.detail || lastPointerType !== "mouse") {
    setPanel(panel.inert, e.detail ? "touch" : "keyboard");
  }
};
document.addEventListener(
  "pointerdown",
  (e) => {
    const path = e.composedPath();
    if (!path.includes(draft) && !path.includes(sendButton)) protectDraft = false;
    if (!path.includes(hostElement)) setPanel(false);
  },
  true,
);
shadow.addEventListener("focusout", (e) => {
  if (protectDraft || !e.relatedTarget || dock.contains(e.relatedTarget)) return;
  if (openOrigin === "keyboard") setPanel(false);
});
// Focus leaving a shadow root may have a null relatedTarget across origins or scopes.
document.addEventListener(
  "focusin",
  (e) => {
    if (!protectDraft && openOrigin === "keyboard" && !e.composedPath().includes(hostElement))
      setPanel(false);
  },
  true,
);
function panelKey(e) {
  e.stopPropagation();
  if (e.type === "keydown" && e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    setPanel(false);
    toggle.focus({ preventScroll: true });
  }
}
const panelKeys = ["keydown", "keyup", "keypress"];
for (const name of panelKeys) shadow.addEventListener(name, panelKey);

// The hit area spans all four cells. A click starts at the first unfilled
// position; a completed code can be replaced in one go. Arrows still edit text.
function paintCode() {
  const value = roomInput.value;
  joinButton.disabled = !panelOnline || !/^[0-9]{4}$/.test(value);
  const at = Math.min(
    roomInput.selectionStart ?? value.length,
    value.length,
    digits.length - 1,
  );
  const allSelected =
    value.length > 0 &&
    roomInput.selectionStart === 0 &&
    roomInput.selectionEnd === value.length;
  digits.forEach((digit, index) => {
    digit.textContent = value[index] || "";
    digit.toggleAttribute(
      "data-current",
      roomInput.selectionEnd > roomInput.selectionStart
        ? allSelected ||
            (index >= roomInput.selectionStart &&
              index < roomInput.selectionEnd)
        : index === at,
    );
  });
}
function normalizeCode() {
  const value = roomInput.value.replace(/\D/g, "").slice(0, 4);
  if (value !== roomInput.value) {
    const index = roomInput.value
      .slice(0, roomInput.selectionStart)
      .replace(/\D/g, "").length;
    roomInput.value = value;
    roomInput.setSelectionRange(Math.min(index, 4), Math.min(index, 4));
  }
  paintCode();
}
roomInput.onpointerdown = (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  roomInput.focus();
  const end = roomInput.value.length;
  roomInput.setSelectionRange(end === 4 ? 0 : end, end);
  paintCode();
};
// Reject invalid typing before it can replace the selection. Paste keeps only
// ASCII digits, and input also covers autofill and non-cancelable IME updates.
roomInput.onbeforeinput = (event) => {
  if (
    event.cancelable &&
    event.inputType.startsWith("insert") &&
    event.data != null &&
    /[^0-9]/.test(event.data)
  )
    event.preventDefault();
};
roomInput.onpaste = (event) => {
  if (!event.clipboardData) return;
  event.preventDefault();
  const start = roomInput.selectionStart,
    end = roomInput.selectionEnd;
  const capacity = 4 - (roomInput.value.length - (end - start));
  const insert = event.clipboardData
    .getData("text")
    .replace(/[^0-9]/g, "")
    .slice(0, capacity);
  if (insert) roomInput.setRangeText(insert, start, end, "end");
  normalizeCode();
};
roomInput.oninput = normalizeCode;
roomInput.oncompositionend = normalizeCode;
for (const type of ["focus", "select", "selectionchange", "keyup"])
  roomInput.addEventListener(type, paintCode);
paintCode();
joinForm.onsubmit = async (e) => {
  e.preventDefault();
  const code = roomInput.value;
  // SSE can reveal the form before the activation POST has acknowledged it.
  // Preserve a quick Enter and submit it once the same tab owns the session.
  const source = session;
  if (activationPending && !(await activationPending)) return;
  if (source !== session || !connected || !canJoin(view)) return;
  if (/^\d{4}$/.test(code) && (await control("join", { target: code })))
    clearDigits();
};
$("leave").onclick = () => control("leave", { url: pageUrl() });

// A replacement gets its own lifetime while the previous card finishes fading.
const notices = new Map();
function dismissNotice(key, interaction = false) {
  notices.get(key)?.(interaction);
}
function showNotice(
  key,
  text,
  { avatar = null, persistent = false, replace = false, controls = null, warning = false } = {},
) {
  if (notices.has(key)) {
    if (!replace) return;
    dismissNotice(key);
  }
  refreshTheme();
  const content = element("span", {
    class: controls ? "notice-prompt" : "notice-text",
    ...(controls ? {} : { title: text }),
  }, text);
  const body = element("span", {
    class: controls ? "notice-body confirmation" : "notice-body",
  });
  if (avatar || warning) {
    const icon = avatar ? beam(avatar) : glyph("warning");
    body.append(element("span", { class: "notice-icon" }, icon));
  }
  body.append(content);
  if (controls) body.append(controls);
  const row = element("div", { class: "notice", "data-kind": key }, body);
  if (warning) row.dataset.severity = "warning";
  prepareCardLayout();
  row.dataset.visible = "";
  noticeList.prepend(row);
  refreshAvatar();
  let timer;
  function dismiss(interaction = false) {
    clearTimeout(timer);
    notices.delete(key);
    prepareCardLayout();
    row.toggleAttribute("data-interaction-fade", interaction);
    delete row.dataset.visible;
    if (row.contains(shadow.activeElement)) toggle.focus({ preventScroll: true });
    row.inert = true;
    row.setAttribute("aria-hidden", "true");
    refreshAvatar(interaction);
    queueMicrotask(() => {
      Promise.allSettled(row.getAnimations().map((animation) => animation.finished))
        .then(() => row.remove());
    });
  }
  notices.set(key, dismiss);
  if (!persistent) timer = setTimeout(dismiss, PANEL_TIMING.notice);
  return row;
}
function confirmationActions(prompt, primary, onDecline) {
  const later = element("button", { type: "button" }, t("notNow"));
  later.onclick = onDecline;
  return element(
    "span",
    { class: "notice-actions", role: "group", "aria-label": prompt },
    primary,
    later,
  );
}
function showConfirmation(key, prompt, primary, onDecline) {
  return showNotice(key, prompt, {
    persistent: true,
    controls: confirmationActions(prompt, primary, onDecline),
  });
}
function showError(action, error) {
  showNotice("error:" + action, uiError(error), { warning: true, replace: true });
}
function guestIntervention(key, vars = {}, kind = key) {
  if (!controlling() || isHost()) return;
  if (key === "playing") dismissNotice("sync:waiting-host");
  if (key === "waiting-host") dismissNotice("sync:playing");
  showNotice("sync:" + kind, t(key, vars), {
    replace: true, warning: key === "waiting-host",
  });
}
function syncPausedNotice(next, live) {
  if (
    live &&
    next.active &&
    next.self !== next.host &&
    next.state.media?.paused &&
    next.state.url === playbackUrl(next) &&
    next.members[0]?.active
  ) {
    dismissNotice("sync:playing");
    dismissNotice("sync:waiting-host");
    showNotice("sync:paused", t("paused"), { persistent: true });
  } else dismissNotice("sync:paused");
}
function connectionLost() {
  if (reconnectTimer || reconnectShown) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = 0;
    reconnectShown = true;
    finishBoot();
    online(false);
    clearNotices("sync:");
    if (view && view.members.length > 1) pauseLocally();
    showNotice("connection", t("reconnecting"), {
      warning: true,
      replace: true,
      persistent: true,
    });
  }, PANEL_TIMING.reconnect);
}
function connectionSettled(recovered) {
  clearTimeout(reconnectTimer);
  reconnectTimer = 0;
  if (recovered) dismissNotice("connection:stopped");
  if (!recovered) {
    dismissNotice("connection");
    finishBoot();
  }
  else if (reconnectShown)
    showNotice("connection", t("connected"), { replace: true });
  reconnectShown = false;
}
// The set belongs to the current membership. A snapshot seeds the roster on
// entry; reconnecting to the same membership preserves the seen avatars.
const seenMembers = new Set();
function notifyMembership(old, next) {
  const entered = !old || old.self !== next.self || old.host !== next.host;
  if (entered) {
    seenMembers.clear();
    clearNotices("group:");
    for (const person of next.members) seenMembers.add(person.identity);
    if (
      next.active &&
      old?.active &&
      old.host !== next.host &&
      old.self === next.self
    ) {
      if (next.self !== next.host) showNotice("group:self", t("joinedGroup"));
      else if (membershipAction === "leave") showNotice("group:self", t("leftGroup"));
    }
    return;
  }
  for (const person of next.members) {
    if (seenMembers.has(person.identity)) continue;
    seenMembers.add(person.identity);
    if (old.active && next.active && person.code !== next.self)
      showNotice("group:" + person.identity, t("memberJoined", { id: person.code }), {
        avatar: person.identity,
      });
  }
}
function clearNotices(prefix) {
  for (const key of notices.keys())
    if (key.startsWith(prefix)) dismissNotice(key);
}
// Until the first connection succeeds or visibly stalls, the avatar keeps its
// normal look instead of flashing the offline style on every page load.
let booting = true;
function finishBoot() {
  if (!booting) return;
  booting = false;
  toggle.toggleAttribute("data-off", !panelOnline);
  revealFace();
}
function online(value) {
  panelOnline = value;
  if (value) finishBoot();
  toggle.toggleAttribute("data-off", !value && !booting);
  updateSendButton();
  paintCode();
  $("leave").disabled = !value;
}
function updateSendButton() {
  sendButton.disabled = !panelOnline || busySending || !draft.value.trim();
}
function resizeDraft() {
  draft.style.height = "auto";
  draft.style.height = draft.scrollHeight + "px";
}
function setDraft(value) {
  draft.value = value;
  updateSendButton();
  resizeDraft();
}
draft.oninput = () => {
  if (draft.hasAttribute("aria-invalid") && [...draft.value].length <= settings.commentLimit) {
    draft.removeAttribute("aria-invalid");
    dismissNotice("error:message");
  }
  resizeDraft();
  updateSendButton();
};
let lastDraftWidth;
new ResizeObserver(([entry]) => {
  // Only wrapping width changes require another measurement.
  if (entry.contentRect.width !== lastDraftWidth) {
    lastDraftWidth = entry.contentRect.width;
    resizeDraft();
  }
}).observe(draft);
function draftKey(e) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!e.repeat && !sendButton.disabled) sendForm.requestSubmit();
  }
}
draft.onkeydown = draftKey;
if (netflixSite) {
  // Netflix handles shortcuts and focus at document capture, before events
  // reach the shadow tree. Leave the browser's native editing and IME intact.
  function beginEditing() {
    protectDraft = true;
    schedulePanel(true);
  }
  // Moving between two controls in the same shadow tree never reaches window.
  draft.addEventListener("focus", beginEditing);
  onNetflixInput(e => {
    if (!e.composedPath().includes(draft)) return;
    e.stopImmediatePropagation();
    if (e.type === "focus" || e.type === "focusin") beginEditing();
    if (e.type === "keydown") {
      if (e.key === "Tab") protectDraft = false;
      draftKey(e);
      panelKey(e);
    }
  });

  // The controls can take focus again as they fade. Only reclaim it from
  // the player, never from an intentional click, tab stop or dialog.
  function playerFocus(target) {
    if (!target || target === document.body) return true;
    if (!(target instanceof Element) || target.closest('dialog, [role="dialog"]')) return false;
    return target.matches('video, .watch-video, .watch-video--player-view, [data-uia="video-canvas"]') ||
      (video && target.contains(video));
  }
  draft.addEventListener("blur", (e) => {
    if (!protectDraft || !playerFocus(e.relatedTarget)) {
      protectDraft = false;
      return;
    }
    requestAnimationFrame(() => {
      if (!protectDraft || shadow.activeElement === draft) return;
      protectDraft = false;
      if (document.hasFocus() && !sendForm.inert && playerFocus(document.activeElement))
        draft.focus({ preventScroll: true });
    });
  });
  sendButton.addEventListener("mousedown", e => {
    if (shadow.activeElement === draft) e.preventDefault();
  });
}
sendForm.onsubmit = async (e) => {
  e.preventDefault();
  if (netflixSite) draft.focus({ preventScroll: true });
  const raw = draft.value,
    text = raw.trim().replace(/[\t\r\n]+/g, " ");
  if (
    !text ||
    !panelOnline ||
    busySending ||
    transition ||
    !session ||
    sendForm.hidden ||
    view?.active === false
  )
    return;
  if ([...text].length > settings.commentLimit) {
    draft.setAttribute("aria-invalid", "true");
    showNotice("error:message", t("commentLimit", { limit: settings.commentLimit }), {
      warning: true, replace: true,
    });
    return;
  }
  draft.removeAttribute("aria-invalid");
  busySending = true;
  sendButton.disabled = true;
  setDraft("");
  try {
    await sendComment(text);
    dismissNotice("error:message");
  } catch (error) {
    if (!draft.value) setDraft(raw);
    if (error.status) showError("message", error);
  } finally {
    busySending = false;
    updateSendButton();
  }
};
let copyTimer;
$("copy").onclick = async () => {
  const button = $("copy"),
    code = $("code").textContent;
  try {
    await navigator.clipboard.writeText(code);
    clearTimeout(copyTimer);
    console.debug("[Watch Together] number copied");
    button.setAttribute("data-copied", "");
    updateCopyLabel();
    copyTimer = setTimeout(() => {
      button.removeAttribute("data-copied");
      updateCopyLabel();
    }, PANEL_TIMING.copy);
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("code"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
};
online(false);
