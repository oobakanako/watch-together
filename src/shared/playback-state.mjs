import { TIMING } from "./timing.mjs";

export function position(state, at) {
  const media = state.media;
  if (!media) return 0;
  const elapsed =
    media.paused || media.buffering ? 0 : Math.max(0, at - state.serverTs);
  return media.time + (elapsed / 1000) * media.playbackRate;
}

// A publication always describes the instant the host sampled its player.
export function updatePlayback(page, media, sampleAt, now, revision) {
  const serverTs = media
    ? Math.min(now, Math.max(now - TIMING.maxSampleAge, sampleAt))
    : now;
  return { url: page, media, revision, serverTs };
}
