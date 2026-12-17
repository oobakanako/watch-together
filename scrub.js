// Players such as Plyr temporarily pause during a slider gesture. Capture
// its starting transport before their handlers run and keep it through commit.
let scrub = null;
const seekControl = [
  '[data-plyr="seek"]',
  ".plyr__progress",
  ".ytp-progress-bar",
  '[data-uia="timeline"]',
  '[data-uia="timeline-bar"]',
  ".bpx-player-progress",
  'input[type="range"]',
  '[role="slider"]',
].join(",");
function isSeekControl(event) {
  return event.composedPath().some((node) => {
    if (!node.matches?.(seekControl)) return false;
    if (
      node.matches(
        '[data-plyr="seek"],.plyr__progress,.ytp-progress-bar,[data-uia^="timeline"],.bpx-player-progress',
      )
    )
      return true;
    const label = [node.getAttribute("aria-label"), node.name, node.id].join(
      " ",
    );
    return /seek|scrub|progress|timeline|playback position|播放進度|播放进度/i.test(
      label,
    );
  });
}
function beginScrub(event) {
  if (!controlling() || !isHost() || !usable()) return;
  if (
    event.type === "keydown" &&
    ![
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ].includes(event.key)
  ) {
    if ([" ", "k", "K", "MediaPlayPause"].includes(event.key)) scrub = null;
    return;
  }
  if (event.button > 0) return;
  const native =
    event.type === "pointerdown" &&
    video.controls &&
    event.composedPath().includes(video);
  if (!isSeekControl(event) && !native) {
    if (event.type === "pointerdown" && !scrub?.held) scrub = null;
    return;
  }
  const source = event.type === "keydown" ? event.key : event.pointerId;
  if (!scrub?.held)
    scrub = {
      paused: scrub?.paused ?? video.paused,
      source,
      held: true,
      native,
    };
}
function endScrub(event) {
  if (!scrub?.held || (event.type === "blur" && event.target !== window))
    return;
  if (
    event.type !== "blur" &&
    scrub.source !== (event.type === "keyup" ? event.key : event.pointerId)
  )
    return;
  scrub.held = false;
  scrub.released = performance.now();
  if (seekIntent) seekIntent.at = scrub.released;
  else if (scrub.native) {
    // Native controls have a closed shadow tree. Let the release dispatch
    // reveal a seek; an ordinary play-button click still commits on release.
    const gesture = scrub,
      bound = video;
    setTimeout(() => {
      if (scrub !== gesture || video !== bound || seekIntent) return;
      scrub = null;
      if (
        controlling() &&
        isHost() &&
        usable() &&
        video.paused !== gesture.paused
      )
        publish("intent");
    }, 0);
  }
}
for (const type of ["pointerdown", "keydown"])
  window.addEventListener(type, beginScrub, true);
for (const type of ["pointerup", "pointercancel", "keyup", "blur"])
  window.addEventListener(type, endScrub, true);

function captureSeekTransport() {
  // Native controls can expose only media events. When the decoder itself
  // reports an active seek, retain the last reported transport for this seek.
  if (!scrub && isHost() && video.seeking && !adapter.synchronous) {
    scrub = {
      paused: lastTransport?.paused ?? view.state.media?.paused ?? video.paused,
      held: false,
      released: performance.now(),
    };
  }
}

// Undo only the slider's temporary play/pause change. Never restore an old position.
function finishScrub() {
  const gesture = scrub;
  scrub = null;
  if (!gesture || video.ended || gesture.paused === video.paused) return;
  applying = true;
  try {
    alignTransport({ ...media(), paused: gesture.paused }, false);
  } finally {
    applying = false;
  }
}
