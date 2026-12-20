let session = null,
  view = null,
  serial = 0,
  connected = false,
  hasConnected = false,
  stopped = false,
  generation = 0,
  retry = 0,
  attempts = 0;
let streamClose = () => {},
  watchdog = 0,
  pendingPublish = null,
  flight = null,
  transition = false,
  sending = null;
let lastUrl = pageUrl(),
  restoring = null,
  restoringMedia = false;
let retryWriteAt = 0,
  nextInspect = 0,
  nextReport = 0,
  lastProbe = -Infinity;
let credits = TIMING.controlBurst,
  creditAt = performance.now();
// Absolute deadlines keep the 1 s and 3 s cadences independent of one another.
function nextDeadline(due, interval, now) {
  return due + (Math.floor((now - due) / interval) + 1) * interval;
}
let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});
const readyTimer = setTimeout(() => resolveReady(), TIMING.networkTimeout);
// A newer host sample supersedes any queued or in-flight publication.
// Sequence numbers also fence older requests that reach the server late.
function enqueuePublish(fields) {
  if (!controlling() || transition || !isHost()) return;
  if (fields.reason === "progress" && (flight || pendingPublish)) return;
  flight = null;
  pendingPublish = {
    action: "publish", ...fields,
    host: view.host, epoch: view.epoch, sequence: ++serial,
  };
  pump();
}
function rpc(s, data, timeout) {
  return post(s.api, { ...data, session: s.session }, timeout);
}
async function pump() {
  if (
    flight ||
    !pendingPublish ||
    !controlling() ||
    transition ||
    performance.now() < retryWriteAt
  )
    return;
  const now = performance.now();
  credits = Math.min(
    TIMING.controlBurst,
    credits + (now - creditAt) / TIMING.tick,
  );
  creditAt = now;
  if (credits < 1) return;
  credits--;
  const job = pendingPublish, s = session;
  pendingPublish = null;
  flight = job;
  try {
    const next = await rpc(s, job);
    if (session !== s || flight !== job) return;
    flight = null;
    const changed = accept(next);
    if (changed || !next.state.media) restore();
  } catch (error) {
    if (session !== s || flight !== job) return;
    if (error.result?.state) {
      accept(error.result);
    } else if (error.status === 429) {
      pendingPublish = job;
      retryWriteAt = performance.now() + TIMING.inspect;
    } else reconnect();
  } finally {
    if (flight === job) flight = null;
    pump();
  }
}
let lastMembership = null;
function accept(next) {
  if (!next?.state || (view && next.version < view.version)) return false;

  const prev = view;
  const moved =
    !prev ||
    next.host !== prev.host ||
    next.epoch !== prev.epoch ||
    next.active !== prev.active;
  const wasHostReady = !!prev && hostReady(prev);
  const nowHostReady = hostReady(next);
  const hostLost =
    connected &&
    !moved &&
    next.self !== next.host &&
    next.active &&
    wasHostReady &&
    !nowHostReady;
  const hostRecovered =
    !moved &&
    next.self !== next.host &&
    !wasHostReady &&
    nowHostReady;
  const needs =
    moved || hostRecovered || prev.state.revision !== next.state.revision;
  if (moved || prev.state.url !== next.state.url) {
    clearNotices("sync:");
    if (!moved) pulse(false);
  }
  if (next.self === next.host) {
    rememberArrived(null);
    pendingInitialAlign = false;
  }
  if (moved) {
    console.info("[Watch Together] membership", {
      role: next.self === next.host ? "host" : "guest", activeTab: next.active,
      members: next.members.length,
    });
    flight = pendingPublish = null;
    pendingInitialAlign = false;
    resetFollowPrompt();
    resetPlayback();
    restoringMedia = true;
    restoring = null;
    clearLines();
  }
  if (connected) {
    notifyMembership(lastMembership, next);
    lastMembership = next;
  }
  syncPausedNotice(next, connected);
  view = next;
  if (hostLost) {
    pendingInitialAlign = false;
    pulse(false);
    resetFollowPrompt();
    if (usable() && !video.paused) {
      pauseLocally();
      guestIntervention("waiting-host");
    }
  }
  showMembers(next);
  updateNavigationPrompt();
  return needs;
}
// A slow comment acknowledgement must never block leaving or switching hosts.
let unconfirmed = null;
async function sendComment(text) {
  const s = session,
    { self, host, epoch } = view;
  const previous = unconfirmed;
  const id =
    previous &&
    previous.text === text &&
    previous.host === host &&
    previous.epoch === epoch
      ? previous.id
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
  const request = { action: "message", id, text, host, epoch };
  let acknowledge;
  const receipt = new Promise((resolve) => {
    acknowledge = resolve;
  });
  sending = { id, self, host, acknowledge };
  try {
    // Our own SSE echo is also a receipt when a slow uplink delays the HTTP response.
    await Promise.race([
      receipt,
      rpc(s, request, PANEL_TIMING.delivery),
    ]);
    console.info("[Watch Together] comment accepted");
    unconfirmed = null;
  } catch (error) {
    unconfirmed = request;
    if (session === s) {
      if (error.result?.state) accept(error.result);
      if (error.status === 401) reconnect();
    }
    throw error;
  } finally {
    if (sending?.id === id) sending = null;
  }
}
let membershipAction = null;
async function control(action, fields = {}) {
  if (!connected || transition || !session) return false;
  const s = session;
  transition = true;
  membershipAction = action;
  pendingPublish = null;
  try {
    const result = await rpc(s, {
      action,
      ...fields,
      epoch: view.epoch,
      host: view.host,
    });
    if (session !== s) return false;
    dismissNotice("error:" + action);
    accept(result);
    return true;
  } catch (e) {
    if (session === s) {
      if (e.result?.state) accept(e.result);
      showError(action, e);
      if (e.status === 401) reconnect();
    }
    return false;
  } finally {
    if (session === s) {
      membershipAction = null;
      transition = false;
      restore();
    }
  }
}
// Media events are immediate. All ongoing sync work uses a single tick;
// missed background ticks are sampled once, never replayed in a burst.
function tick() {
  const now = performance.now();
  panelTick(now);
  if (!adapter.manualRouting) routeChanged();
  if (connected && !view?.active) updateNavigationPrompt();
  if (!controlling()) return;
  if (followAt) offerFollow(now);
  presenceTick(now);
  if (now - lastProbe >= TIMING.clockProbe) {
    lastProbe = now;
    serverClock.probe(session);
  }
  commitSeek(now);
  pump();
  if (restoringMedia && !flight && !pendingPublish) restore();
  if (now >= nextInspect) {
    nextInspect = nextDeadline(nextInspect, TIMING.inspect, now);
    mount();
    inspectPlayback();
  }
  if (now >= nextReport) {
    nextReport = nextDeadline(nextReport, TIMING.report, now);
    if (
      isHost() &&
      usable() &&
      view.state.url === pageUrl() &&
      !scrub &&
      !video.seeking &&
      !seekIntent &&
      !restoringMedia
    )
      publish("progress");
  }
}
let mountFrame = 0;
function scheduleMount() {
  if (!mountFrame)
    mountFrame = requestAnimationFrame(() => {
      mountFrame = 0;
      mount();
    });
}
new MutationObserver(scheduleMount).observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["open", "inert", "src"],
});
for (const name of ["fullscreenchange", "webkitfullscreenchange"])
  document.addEventListener(name, mount);
for (const name of ["hashchange", "popstate"])
  window.addEventListener(name, () => {
    if (!adapter.manualRouting || (controlling() && !isHost())) routeChanged();
  });
// Capture real activations before the page or the shadow panel consumes them.
function retryBlockedPlayback(event) {
  if (event.isTrusted && blocked && !event.repeat) restore(true);
}
for (const type of ["click", "keydown"])
  window.addEventListener(type, retryBlockedPlayback, { capture: true });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  mount();
  refreshTheme();
  lastProbe = -Infinity;
  if (controlling() && !isHost() && !seekIntent) restore();
  if (!frame) drain();
});
mount();
setInterval(tick, TIMING.tick);
function disconnect(immediate = false) {
  generation++;
  streamClose();
  streamClose = () => {};
  clearTimeout(watchdog);
  connected = false;
  session = null;
  flight = null;
  pendingPublish = null;
  retryWriteAt = presenceRetry = 0;
  presenceFlight = presenceAck = null;
  transition = false;
  membershipAction = null;
  if (immediate) {
    updateNavigationPrompt();
    resetFollowPrompt();
    resetPlayback();
    clearNotices("sync:");
    online(false);
  }
}
function reconnect() {
  if (stopped || retry) return;
  disconnect(false);
  connectionLost();
  const delay = Math.min(TIMING.reconnectMax, TIMING.reconnectStart * 2 ** Math.min(4, attempts++));
  console.info("[Watch Together] reconnect scheduled", { attempt: attempts, delayMs: delay });
  retry = setTimeout(
    () => {
      retry = 0;
      connect();
    },
    delay,
  );
}
async function connect() {
  if (stopped) return;
  const ticket = ++generation;
  try {
    const api = await apiEndpoint();
    if (ticket !== generation) return;
    const start = performance.now();
    const next = await registerPage(api, pageUrl());
    if (ticket !== generation) return;
    serverClock.reset();
    serverClock.seed(next.now, start, performance.now());
    view = null;
    accept(next);
    session = { api, session: next.session, bridged: next.bridged };
    const onLoss = () => {
      if (ticket !== generation) return;
      console.warn("[Watch Together] stream lost", { connected, endpoint: apiLabel(api) });
      // A stalled extension stream may never call onloadstart.
      if (!connected && managed) useNativeEvents = true;
      reconnect();
    };
    const arm = (ms) => {
      clearTimeout(watchdog);
      watchdog = setTimeout(onLoss, ms);
    };
    arm(TIMING.networkTimeout);
    streamClose = subscribe(
      api,
      next.session,
      (type, data) => {
        if (ticket !== generation) return;
        arm(TIMING.streamTimeout);
        if (type === "message") {
          if (
            sending &&
            data.id === sending.id &&
            data.host === sending.host &&
            data.from === sending.self
          )
            sending.acknowledge();
          if (data.host === view.host) message(data);
          return;
        }
        if (type === "heartbeat") return;
        if (type !== "state") return;
        const initial = !connected;
        const reconnected = initial && hasConnected;
        connected = true;
        hasConnected = true;
        attempts = 0;
        online(true);
        if (initial) {
          console.info("[Watch Together] stream connected", { endpoint: apiLabel(api) });
          dismissNotice("connection:stopped");
          connectionSettled(true);
        }
        const soloTakeover = view?.active === false && data.active && data.members.length === 1;
        const changed = accept(data);
        if (initial) {
          if (
            next.followNotice &&
            data.host === next.host &&
            data.epoch === next.epoch
          )
            guestIntervention("following");
          lastProbe = performance.now();
          nextInspect = lastProbe + TIMING.inspect;
          nextReport = lastProbe + TIMING.report;
          serverClock.probe(session);
        }
        if (
          controlling() &&
          (initial || soloTakeover) &&
          isHost() &&
          sharePage() &&
          pageUrl() !== view.state.url &&
          new URL(view.state.url).origin === location.origin
        ) {
          lastUrl = pageUrl();
          enqueuePublish({ url: pageUrl(), media: null, reason: "route" });
        } else if (controlling() && reconnected && isHost()) {
          // Host reconnected in the same document: keep the host's local player
          // authoritative so guests follow the host upon return.
          restoringMedia = false;
          if (sharePage() && usable() && !scrub && !seekIntent && !video.seeking)
            publish("intent");
        } else if (
          controlling() &&
          (changed || initial) &&
          (!isHost() || initial || restoringMedia)
        )
          restore();
        clearTimeout(readyTimer);
        resolveReady();
      },
      onLoss,
    );
  } catch (e) {
    if (ticket === generation) {
      console.warn("[Watch Together] connection attempt failed", { status: e.status ?? null });
      const updateRequired = e.result?.code === "client_update_required";
      if (updateRequired || e.status === 410) {
        stopped = true;
        disconnect(true);
        connectionSettled(false);
        const message = updateRequired
          ? t("updateRequired")
          : t("superseded");
        showNotice("connection:stopped", message, { persistent: true, warning: true });
      } else reconnect();
    }
  }
}
window.addEventListener("pagehide", () => {
  console.debug("[Watch Together] page suspended");
  stopped = true;
  clearTimeout(retry);
  retry = 0;
  connectionSettled(false);
  setPanel(false);
  disconnect(true);
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) {
    stopped = false;
    connectionLost();
    connect();
  }
});
window.WatchTogether = {
  ready,
  routeReady: routeChanged,
  mediaFor(path) {
    if (!controlling() || view.state.url !== new URL(path, location.href).href)
      return null;
    return target();
  },
  navigate(value) {
    const url = new URL(value, location.href);
    if (
      url.origin !== location.origin ||
      (adapter.accepts && !adapter.accepts(url))
    )
      return false;
    if (!controlling() || !isHost()) return false;
    location.assign(url.href);
    return true;
  },
};
connectionLost();
connect();
