// Playback state belongs to the bound element and the current room epoch.
// The only periodic driver is the protocol tick in together.js.
let video = null,
  binding,
  playPending,
  audioAttempt,
  advancing = false,
  blocked = false;
let applying = false,
  lastSeek = -Infinity,
  seekIntent = null;
let localBuffer = false,
  previousTime = null,
  recovering = false,
  recoverySeek = null;
let lastTransport = null;
let seekUnavailable = false;
const echoes = new Map();

function resetPlayback() {
  scrub = lastTransport = null;
  playPending = audioAttempt = null;
  advancing = false;
  pulse(false);
  seekIntent = null;
  localBuffer = false;
  previousTime = null;
  recovering = false;
  recoverySeek = null;
  lastSeek = -Infinity;
  seekUnavailable = false;
  echoes.clear();
}
function pauseLocally() {
  if (!usable() || video.paused) return;
  playPending = audioAttempt = null;
  advancing = false;
  pulse(false);
  mark("pause", true);
  applying = true;
  try {
    video.pause();
  } finally {
    applying = false;
  }
}
function usable() {
  return (
    video?.isConnected &&
    video.readyState > 0 &&
    (!adapter.ready || adapter.ready(video))
  );
}
function media() {
  if (!usable() || !Number.isFinite(video.currentTime)) return null;
  return {
    time: video.currentTime,
    paused: video.paused || video.ended,
    buffering: localBuffer && !video.paused,
    playbackRate: video.playbackRate,
  };
}
function target(state = view?.state) {
  if (!state?.media) return null;
  return { ...state.media, time: position(state, serverClock.now()) };
}
function pulse(value) {
  blocked = value;
  // Keep the menu's accessible name stable while the live region announces playback.
  if (value) toggle.setAttribute("aria-description", t("playbackBlocked"));
  else toggle.removeAttribute("aria-description");
  // Keep a regular notice up until a click resumes playback.
  if (value)
    showNotice("playback:blocked", t("playbackBlocked"), {
      warning: true,
      persistent: true,
    });
  else dismissNotice("playback:blocked");
}
function mark(type, value) {
  if (!adapter.synchronous)
    echoes.set(type, { value, until: performance.now() + TIMING.echoLifetime });
}
function isEcho(type) {
  const item = echoes.get(type);
  if (!item) return false;
  echoes.delete(type);
  if (performance.now() > item.until) return false;
  if (type === "seeking")
    return Math.abs(video.currentTime - item.value) < TIMING.driftSeconds;
  if (type === "ratechange") return video.playbackRate === item.value;
  return video.paused === item.value;
}
function publish(reason) {
  if (!controlling() || !isHost() || !usable() || !sharePage()) return;
  const sample = media();
  if (!sample) return;
  // A pause or rate change can precede the final position of a drag.
  const sampleAt = serverClock.now();
  if (reason === "intent" && (seekIntent || scrub)) {
    sample.time = position(view.state, sampleAt);
    if (scrub && !video.ended) sample.paused = scrub.paused;
  }
  lastTransport = { paused: sample.paused, rate: sample.playbackRate };
  restoringMedia = false;
  enqueuePublish({ url: pageUrl(), media: sample, reason, sampleAt });
}
// Automatic small corrections need a playable range through the destination
// and a second of headroom at the selected rate. Larger corrections may load data.
function bufferedAt(time) {
  const until = Math.min(
    video.duration || Infinity,
    time + TIMING.bufferAheadSeconds * video.playbackRate,
  );
  if (adapter.buffered) return adapter.buffered(video, time, until);
  for (let i = 0; i < video.buffered.length; i++)
    if (video.buffered.start(i) <= time && video.buffered.end(i) >= until)
      return true;
  return false;
}
function seekNotice(time) {
  const seconds = Math.max(0, Math.floor(time));
  const stamp =
    Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  guestIntervention("seekTo", { time: stamp }, "position");
}
function alignPosition(time, paused) {
  const now = performance.now(),
    drift = Math.abs(video.currentTime - time);
  if (drift <= (paused ? TIMING.pausedTolerance : TIMING.driftSeconds)) {
    seekUnavailable = false;
    return true;
  }
  if (
    localBuffer ||
    recoverySeek !== null ||
    video.seeking ||
    now - lastSeek < TIMING.seekCooldown
  )
    return false;
  // Some native streams only expose part of the timeline (or no seekable
  // range at all). Wait for that range instead of repeatedly seeking to zero.
  if (!netflixSite && !adapter.buffered && video.currentSrc) {
    const ranges = video.seekable;
    let canSeek = false;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= time && ranges.end(i) >= time) {
        canSeek = true;
        break;
      }
    }
    if (!canSeek) return false;
  }
  if (!paused && drift < TIMING.smallSeekSeconds && !bufferedAt(time))
    return false;
  lastSeek = now;
  if (netflixSite) {
    if (!seekNetflix(time)) {
      if (!seekUnavailable)
        console.warn("[Watch Together] Netflix seek unavailable, waiting for the player");
      seekUnavailable = true;
      return false;
    }
    seekUnavailable = false;
  }
  advancing = false;
  previousTime = null;
  mark("seeking", time);
  if (!isHost() && recovering) {
    recoverySeek = time;
    recovering = false;
  }
  if (!netflixSite) video.currentTime = time;
  seekNotice(time);
  return true;
}
function alignTransport(m, gesture) {
  const v = video;
  if (v.playbackRate !== m.playbackRate) {
    mark("ratechange", m.playbackRate);
    v.playbackRate = m.playbackRate;
    guestIntervention("speedSynced", { rate: m.playbackRate });
  }
  if (m.paused || (m.buffering && !isHost()) || m.time >= v.duration) {
    playPending = audioAttempt = null;
    advancing = false;
    pulse(false);
    if (!v.paused) {
      mark("pause", true);
      v.pause();
      if (v.paused && (m.buffering || !view.members[0]?.active))
        guestIntervention("waiting-host");
    }
    return;
  }
  const audio = adapter.audio?.(v);
  const waitingForAudio = audio && audio.state !== "running";
  if (waitingForAudio) {
    pulse(true);
    // Try an already-granted activation once. A later user gesture can resume
    // a suspended context even while its first resume promise is still pending.
    if (audioAttempt?.audio !== audio || gesture) {
      const attempt = { audio };
      audioAttempt = attempt;
      try {
        Promise.resolve(audio.resume()).then(
          () => {
            if (audioAttempt !== attempt || audio.state !== "running") return;
            audioAttempt = null;
            pulse(false);
            restore();
          },
          () => {},
        );
      } catch {}
    }
    // Some engines require both calls inside the same trusted gesture.
    if (!gesture) return;
  } else if (audioAttempt) {
    audioAttempt = null;
    pulse(false);
  }
  if (!v.paused) {
    if (blocked && !waitingForAudio) pulse(false);
    return;
  }
  if ((blocked && !gesture) || playPending) return;
  advancing = false;
  mark("play", false);
  const attempt = { epoch: view.epoch };
  playPending = attempt;
  function rejected(error) {
    if (playPending !== attempt) return;
    if (error?.name === "NotAllowedError") pulse(true);
  }
  try {
    Promise.resolve(v.play())
      .then(() => {
        if (
          playPending === attempt &&
          controlling() &&
          view.epoch === attempt.epoch &&
          !v.paused
        )
          guestIntervention("playing");
        if (playPending === attempt && (!audio || audio.state === "running"))
          pulse(false);
      }, rejected)
      .finally(() => {
        if (playPending === attempt) playPending = null;
      });
  } catch (error) {
    rejected(error);
    playPending = null;
  }
}
function restore(gesture = false) {
  if (!controlling() || transition) return;
  if (!isHost() && !hostReady() && !pendingInitialAlign && hasArrived()) return;
  if (!followPage() || !usable()) return;
  if (!isHost() && !hostReady() && !pendingInitialAlign) return;
  // Only restore a host when taking over an existing timeline. A publication
  // or its delayed echo must never rewind the host's own player.
  if (isHost() && (scrub || seekIntent || flight || pendingPublish)) return;
  const m = target();
  if (!m) {
    if (isHost()) {
      publish("start");
    } else {
      pendingInitialAlign = false;
      if (!video.paused) {
        mark("pause", true);
        applying = true;
        try {
          video.pause();
        } finally {
          applying = false;
        }
      }
    }
    return;
  }
  if (isHost() && !restoringMedia && !blocked) return;
  const time = Number.isFinite(video.duration)
    ? Math.min(video.duration, m.time)
    : m.time;
  applying = true;
  try {
    const rollingGuest =
      !isHost() &&
      !m.paused &&
      !m.buffering &&
      !(Number.isFinite(video.duration) && m.time >= video.duration);
    if (rollingGuest) {
      // A host progress sample is not evidence that the guest can play.
      // Let the decoder start, then catch up once its own clock advances.
      alignTransport(m, gesture);
      if (
        blocked ||
        playPending ||
        video.paused ||
        video.readyState < 3 ||
        localBuffer ||
        !advancing
      )
        return;
    }
    // Paused decoders may never emit another playing/canplay event. A ready
    // guest can display the host's fixed frame without a running media clock.
    const fixed = m.paused || m.buffering;
    if (!isHost() && fixed && video.readyState >= 2 && !video.seeking) {
      localBuffer = recovering = false;
      recoverySeek = null;
    }
    if (!seekIntent && alignPosition(time, fixed)) {
      restoringMedia = false;
      if (!isHost() && !hostReady()) pendingInitialAlign = false;
    }
    if (!rollingGuest) alignTransport(m, gesture);
  } catch (error) {
    console.warn("[Watch Together] Media sync", error);
  } finally {
    applying = false;
  }
}
function noteSeek() {
  captureSeekTransport();
  seekIntent = { at: performance.now(), time: video.currentTime };
  previousTime = null;
  localBuffer = false;
  recoverySeek = null;
  recovering = false;
}
function commitSeek(now) {
  if (scrub?.held || !usable()) return;
  if (!seekIntent) {
    if (scrub && now - scrub.released >= TIMING.seekQuiet) {
      // A click without any position change can still temporarily pause a player.
      finishScrub();
    }
    return;
  }
  // Native controls can coalesce seeking events during one outstanding seek.
  // While the decoder is seeking, currentTime represents its latest target.
  if (video.seeking && video.currentTime !== seekIntent.time) noteSeek();
  if (now - seekIntent.at < TIMING.seekQuiet) return;
  seekIntent = null;
  finishScrub();
  if (isHost()) {
    // The selected frame may still be loading after a long seek.
    localBuffer = !video.paused && video.readyState < 3;
    publish("seek");
  } else if (hostReady()) {
    restore();
  }
}
function setBuffering(value) {
  if (localBuffer === value) return;
  localBuffer = value;
  if (!isHost() && value) {
    recovering = true;
    advancing = false;
  }
  if (isHost()) publish(value ? "buffer" : "resume");
  else if (!value && (hostReady() || pendingInitialAlign)) restore();
}
function inspectPlayback() {
  if (
    !controlling() ||
    !usable() ||
    (!pageDiffers && !sharePage()) ||
    view.state.url !== playbackUrl()
  )
    return;
  if (scrub || seekIntent || video.seeking) {
    previousTime = null;
    return;
  }
  const t = video.currentTime;
  advancing = !video.paused && previousTime !== null && t > previousTime;
  if (
    recoverySeek !== null &&
    !video.seeking &&
    video.readyState >= 3 &&
    ((previousTime !== null && t > previousTime && t > recoverySeek) ||
      (video.paused && bufferedAt(t)))
  )
    recoverySeek = null;
  if (!video.paused && !video.ended && !blocked && previousTime !== null)
    setBuffering(t === previousTime);
  previousTime = video.paused ? null : t;
  if (!isHost() && (hostReady() || pendingInitialAlign)) restore();
}
function local(e) {
  if (
    e.currentTarget !== video ||
    applying ||
    !controlling() ||
    !usable() ||
    transition
  )
    return;
  if (!adapter.manualRouting) routeChanged();
  if (isEcho(e.type) || restoring || (!pageDiffers && !sharePage())) return;
  console.debug("[Watch Together] playback input", {
    event: e.type === adapter.seekEvent ? "seeking" : e.type, role: isHost() ? "host" : "guest",
  });
  if (e.type === "seeking" || e.type === adapter.seekEvent) {
    noteSeek();
    return;
  }
  if (isHost() && (e.type === "pause" || e.type === "play")) {
    captureSeekTransport();
    if (
      scrub ||
      (view.state.media?.paused === video.paused &&
        lastTransport?.paused === video.paused &&
        lastTransport.rate === video.playbackRate)
    )
      return;
  }
  if (e.type === "pause" || e.type === "play" || e.type === "ended") {
    localBuffer = false;
    previousTime = video.paused ? null : video.currentTime;
    nextInspect = performance.now() + TIMING.inspect;
  }
  if (isHost()) publish("intent");
  else if (hostReady()) restore();
  else pendingInitialAlign = false;
}
function findVideo() {
  if (adapter.video) return adapter.video();
  let best = null,
    area = -1;
  for (const v of document.querySelectorAll("video")) {
    const rect = v.getBoundingClientRect(),
      size = rect.width * rect.height;
    if (size > area && (!v.ended || !best)) {
      best = v;
      area = size;
    }
  }
  return best;
}
function mount() {
  mountPanel();
  const next = findVideo();
  if (video === next) return;
  binding?.abort();
  binding = new AbortController();
  video = next;
  playPending = null;
  resetPlayback();
  if (!video) return;
  const opts = { signal: binding.signal };
  for (const type of [
    "play",
    "pause",
    "seeking",
    ...(adapter.seekEvent ? [adapter.seekEvent] : []),
    "ratechange",
    "ended",
  ])
    video.addEventListener(type, local, opts);
  for (const type of ["loadedmetadata", "canplay", "playing", ...(adapter.readyEvent ? [adapter.readyEvent] : [])])
    video.addEventListener(
      type,
      () => {
        if (!adapter.manualRouting) routeChanged();
        if (type === "playing" && previousTime === null)
          previousTime = video.currentTime;
        if (localBuffer && !isHost() && video.readyState >= 3) {
          localBuffer = false;
          previousTime = null;
        }
        if (
          controlling() &&
          view.state.url === playbackUrl() &&
          (!isHost() || !view.state.media || restoringMedia)
        )
          restore();
      },
      opts,
    );
  // A guest can start catching up on the first advancing frame. Keep the
  // periodic inspection as a fallback for players without timeupdate events.
  video.addEventListener("timeupdate", () => {
    if (advancing || applying || !controlling() || isHost() || seekIntent ||
        video.paused || video.seeking || localBuffer || video.readyState < 3) return;
    if (previousTime === null) previousTime = video.currentTime;
    else if (video.currentTime > previousTime) {
      advancing = true;
      restore();
    }
  }, opts);
  video.addEventListener(
    "waiting",
    () => {
      if (
        controlling() &&
        !isHost() &&
        !video.paused &&
        !video.seeking &&
        !seekIntent
      )
        setBuffering(true);
    },
    opts,
  );
  if (controlling() && view.state.url === playbackUrl()) restore();
}
