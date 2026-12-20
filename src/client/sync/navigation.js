// Only the active member tab follows the group. Login and landing pages may
// reconnect without advertising their URLs to other people.
const adapter = window.WatchTogetherAdapter || {};
function pageUrl() {
  const url = new URL(adapter.path?.() || location.href, location.href);
  if (
    /(^|\.)(youtube\.com|netflix\.com|bilibili\.com)$/.test(url.hostname) &&
    /\/(watch|video|bangumi)(\/|$)/.test(url.pathname)
  ) {
    const key = url.hostname.endsWith("youtube.com")
      ? "v"
      : url.hostname.endsWith("bilibili.com")
        ? "p"
        : null;
    const value = key && url.searchParams.get(key);
    url.search = "";
    url.hash = "";
    if (value) url.searchParams.set(key, value);
  }
  return url.href;
}
const isHost = () => !!view && view.self === view.host;
const controlling = () => connected && view?.active !== false && !!view;
const hostReady = (snapshot = view) => {
  const leader = snapshot?.members?.[0];
  return !leader || (leader.online !== false && leader.active !== false);
};
const arrivedKey = "watch-together:arrived";
let arrived;
try {
  const saved = JSON.parse(sessionStorage.getItem(arrivedKey));
  if (saved?.arrived === true) arrived = saved;
} catch {}
let pendingInitialAlign = false;
function rememberArrived(record) {
  arrived = record;
  try {
    if (record) sessionStorage.setItem(arrivedKey, JSON.stringify(record));
    else sessionStorage.removeItem(arrivedKey);
  } catch {}
}
function hasArrived(snapshot = view) {
  return (
    !!arrived &&
    !!snapshot &&
    arrived.host === snapshot.host &&
    arrived.epoch === snapshot.epoch
  );
}
function markArrived(snapshot = view) {
  if (!snapshot || snapshot.self === snapshot.host || hasArrived(snapshot)) return;
  rememberArrived({ arrived: true, host: snapshot.host, epoch: snapshot.epoch });
}
function sharePage() {
  if (managed && !embedPage) return canFollowAcrossSites(pageUrl());
  return true;
}
const followGrace = 1600;
let activationPending = null;
let promptKey = "",
  promptRow = null,
  declined = "",
  followAt = 0,
  fallbackRequest = null;
function updateNavigationPrompt(interaction = false) {
  const canSelect =
    connected &&
    view?.active === false &&
    view.members.length > 1 &&
    (!isHost() ||
      (sharePage() &&
        (new URL(view.state.url).origin === location.origin ||
          ((managed || session?.bridged) && canFollowAcrossSites(pageUrl())))));
  const destination = canSelect
    ? [view.host, view.epoch, location.origin].join("|")
    : "";
  // Keep the decision through SSE reconnects. A different group or site
  // receives its own question; reopening the panel preserves the role's copy.
  if (connected && (view?.active || view?.members.length === 1)) declined = "";
  if (destination !== promptKey) {
    promptKey = destination;
    dismissNotice("navigation:select", interaction || membershipAction === "activate");
    promptRow = destination ? createNavigationPrompt(destination) : null;
  }
  if (promptRow) {
    const hidden = declined === destination && panel.inert;
    if (promptRow.inert === hidden) return;
    prepareCardLayout();
    promptRow.toggleAttribute("data-interaction-fade", interaction);
    if (hidden && promptRow.contains(shadow.activeElement)) toggle.focus({ preventScroll: true });
    promptRow.inert = hidden;
    promptRow.toggleAttribute("data-visible", !hidden);
    refreshAvatar(interaction);
  }
}
function createNavigationPrompt(key) {
  const hostTab = isHost();
  const prompt = t(hostTab ? "bringPrompt" : "activatePrompt");
  const activate = element(
    "button",
    { type: "button", id: "activate", class: "primary-action" },
    t("ok"),
  );
  activate.onclick = async () => {
    if (key !== promptKey || activationPending) return;
    activationPending = control("activate", { url: pageUrl() });
    try {
      await activationPending;
    } finally {
      activationPending = null;
    }
  };
  const defer = () => {
    console.debug("[Watch Together] navigation prompt deferred");
    declined = key;
    if (!panel.inert) setPanel(false);
    else updateNavigationPrompt(true);
  };
  return showConfirmation("navigation:select", prompt, activate, defer);
}
let followLink = null, followMessage = "manualFollowPrompt", followDeferred = false;
function revisitFollowPrompt() {
  if (!followDeferred || !controlling() || isHost() || restoring !== view.state.url) return;
  followDeferred = false;
  followAt = performance.now();
}
function resetFollowPrompt(interaction = false) {
  clearFollowCard(interaction);
  followDeferred = false;
  dismissNotice("navigation:unsupported", interaction);
  dismissNotice("navigation:reason", interaction);
}
function clearFollowCard(interaction) {
  followLink = null;
  fallbackRequest = null;
  followAt = 0;
  dismissNotice("navigation:guest", interaction);
  dismissNotice("navigation:retry", interaction);
}
function deferFollow() {
  clearFollowCard(true);
  followDeferred = true;
}
function manualFollow(url, message) {
  if (restoring === url.href && followMessage === message) return;
  resetFollowPrompt();
  restoring = url.href;
  followMessage = message;
  followAt = performance.now();
}
async function offerFollow(now) {
  if (!followAt || now < followAt || !controlling() || isHost()) return;
  if (!hostReady() && hasArrived()) {
    resetFollowPrompt();
    return;
  }
  const {
    host,
    epoch,
    state: { url },
  } = view;
  const s = session;
  if (url === pageUrl() || url !== restoring) return;
  followAt = Infinity;
  // The reason remains visible even when the member defers the question.
  if (!notices.has("navigation:reason"))
    showNotice("navigation:reason", t(followMessage === "signInPrompt" ? "signInPrompt" : "unsupportedPage"), {
      persistent: true, warning: true,
    });
  const request = (fallbackRequest = {});
  const current = () =>
    fallbackRequest === request && session === s && view?.active &&
    view.epoch === epoch && view.host === host && view.state.url === url &&
    pageUrl() !== url;
  // Issuing a new ticket revokes its predecessor even if the response is lost.
  if (followLink) {
    followLink.removeAttribute("href");
    followLink.setAttribute("aria-disabled", "true");
  }
  try {
    const result = await rpc(s, { action: "follow", url, host, epoch });
    if (!current()) return;
    if (!result.key) throw Error("Destination changed");
    const dest = new URL(url);
    dest.searchParams.set("wt_follow", result.key);
    dismissNotice("navigation:retry");
    if (followLink) {
      followLink.href = dest.href;
      followLink.removeAttribute("aria-disabled");
    } else {
      followLink = element(
        "a",
        { href: dest.href, rel: "noreferrer", class: "primary-action" },
        t("ok"),
      );
      showConfirmation(
        "navigation:guest",
        t("manualFollowPrompt", { site: dest.host }),
        followLink,
        deferFollow,
      );
    }
    // Refresh before the server's one-minute handoff expires.
    followAt = performance.now() + 45000;
  } catch (error) {
    if (!current()) return;
    if (error.result?.code === "inactive_tab") {
      resetFollowPrompt();
      return;
    }
    dismissNotice("navigation:guest");
    followLink = null;
    if (!notices.has("navigation:retry")) {
      showConfirmation(
        "navigation:retry",
        t("manualFollowPrompt", { site: new URL(url).host }),
        element("button", { type: "button", disabled: "", class: "primary-action" }, t("ok")),
        deferFollow,
      );
    }
    followAt = performance.now() + 3000;
  }
}
// Only automatic full-page follows count. A new document at the same local
// address confirms that the previous attempt returned there.
const loopKey = "watch-together:follow-attempts";
let attemptsHere;
try {
  attemptsHere = JSON.parse(sessionStorage.getItem(loopKey));
} catch {}
let pageDiffers = false;
function rememberAttempts(record) {
  try {
    if (record) sessionStorage.setItem(loopKey, JSON.stringify(record));
    else sessionStorage.removeItem(loopKey);
  } catch {}
}
function playbackUrl(snapshot = view) {
  const local = pageUrl();
  return pageDiffers && snapshot && snapshot.self !== snapshot.host &&
    attemptsHere?.target === snapshot.state.url &&
    attemptsHere.local === local &&
    attemptsHere.epoch === snapshot.epoch &&
    attemptsHere.host === snapshot.host
    ? snapshot.state.url
    : local;
}
function followPage() {
  pageDiffers = false;
  if (view.state.url === pageUrl()) {
    if (!isHost() && !hasArrived()) {
      markArrived();
      if (!hostReady()) pendingInitialAlign = true;
    }
    if (attemptsHere) {
      attemptsHere = null;
      rememberAttempts(null);
    }
    resetFollowPrompt();
    restoring = null;
    return true;
  }
  const url = new URL(view.state.url);
  // The active host owns navigation. Its player may still be resolving a route.
  if (isHost()) return false;
  // Once a guest has landed in the group, do not pull them back while the host
  // is offline or away on another tab; resume following when the host returns.
  if (!hostReady() && hasArrived()) {
    resetFollowPrompt();
    restoring = null;
    return false;
  }
  const crossSite = url.origin !== location.origin;
  const supported = crossSite
    ? canFollowAcrossSites(url.href)
    : !url.username && !url.password && (!adapter.accepts || adapter.accepts(url));
  if (!supported) {
    if (restoring !== url.href || followMessage !== "unsupportedPage") {
      resetFollowPrompt();
      restoring = url.href;
      followMessage = "unsupportedPage";
    }
    showNotice("navigation:unsupported", t("unsupportedPage"), { persistent: true, warning: true });
    return false;
  }
  if (managed && /(^|\/)(login|signin|passport|verify|auth)(\/|$)/i.test(location.pathname)) {
    manualFollow(url, "signInPrompt");
    return false;
  }
  const local = pageUrl();
  const repeat =
    attemptsHere?.target === url.href &&
    attemptsHere.local === local &&
    attemptsHere.host === view.host &&
    attemptsHere.epoch === view.epoch;
  if (repeat && attemptsHere.count >= 3) {
    pageDiffers = true;
    restoring = null;
    resetFollowPrompt();
    return true;
  }
  if (crossSite && !(managed || session?.bridged)) {
    manualFollow(url, "manualFollowPrompt");
    return false;
  }
  if (restoring !== url.href || followMessage !== "manualFollowPrompt") {
    resetFollowPrompt();
    restoring = url.href;
    followMessage = "manualFollowPrompt";
    followAt = performance.now() + followGrace;
    if (
      url.pathname + url.search === location.pathname + location.search &&
      url.origin === location.origin
    ) {
      guestIntervention("following");
      location.hash = url.hash;
    } else {
      const s = session,
        { host, epoch } = view;
      const receipt = {
        url: url.href,
        host,
        epoch,
        expires: Date.now() + followNoticeLifetime,
      };
      rememberFollow(s, receipt)
        .catch(() => {})
        .finally(() => {
          if (
            session === s &&
            controlling() &&
            !isHost() &&
            view.epoch === epoch &&
            view.state.url === url.href &&
            restoring === url.href
          )
            try {
              rememberAttempts({
                host,
                epoch,
                target: url.href,
                local,
                count: repeat ? attemptsHere.count + 1 : 1,
              });
              location.replace(
                url.origin === location.origin
                  ? url.href
                  : followTarget(url.href),
              );
            } catch {
              followAt = performance.now();
            }
        });
    }
  }
  return false;
}
function routeChanged() {
  const url = pageUrl();
  if (url === lastUrl) return;
  lastUrl = url;
  pendingInitialAlign = false;
  resetPlayback();
  if (!controlling()) return;
  if (url === view.state.url) {
    restoring = null;
    restore();
    return;
  }
  if (isHost()) {
    if (!sharePage()) return;
    enqueuePublish({ url, media: null, reason: "route" });
  } else if (hostReady() || !hasArrived()) {
    restore();
  }
}
