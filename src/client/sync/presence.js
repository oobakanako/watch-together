// Report the active tab's observed decoder state independently of host commands.
let presenceFlight = null,
  presenceAck = null,
  presenceSequence = 0,
  presenceRetry = 0;
function observedStatus() {
  if (seekUnavailable || video?.error || adapter.failed?.(video)) return "error";
  if (pageDiffers && !isHost()) return "page-differs";
  if (blocked) return "blocked";
  if (!isHost() && !hostReady()) {
    if (playbackUrl() !== view.state.url) return "page-differs";
    if (!video || !usable() || video.paused) return "waiting-host";
  }
  if (!video) return view.state.media && !isHost() ? "loading" : "browsing";
  if (!usable()) return "loading";
  if (scrub || seekIntent || video.seeking)
    return localBuffer || video.readyState < 3 ? "buffering" : video.paused ? "paused" : "playing";
  if (localBuffer || (!video.paused && video.readyState < 3))
    return "buffering";
  if (!isHost() && view.state.media?.buffering) return "waiting-host";
  if (video.ended) return "ended";
  return video.paused ? "paused" : "playing";
}
function presenceTick(now) {
  if (!controlling() || transition || presenceFlight || now < presenceRetry)
    return;
  const s = session,
    { epoch, host } = view,
    state = observedStatus();
  if (
    presenceAck?.s === s &&
    presenceAck.epoch === epoch &&
    presenceAck.state === state
  )
    return;
  const sample = { s, epoch, state };
  presenceFlight = sample;
  rpc(s, {
    action: "presence",
    host,
    epoch,
    status: state,
    sequence: ++presenceSequence,
  })
    .then(
      (answer) => {
        if (presenceFlight !== sample) return;
        if (!answer.conflict && view?.epoch === epoch) presenceAck = sample;
      },
      (error) => {
        if (presenceFlight !== sample) return;
        presenceRetry = performance.now() + TIMING.report;
        if (error.status === 401) reconnect();
      },
    )
    .finally(() => {
      if (presenceFlight === sample) presenceFlight = null;
    });
}
const problemStates = new Set([
  "page-differs",
  "offline",
  "buffering",
  "notSynced",
]);
