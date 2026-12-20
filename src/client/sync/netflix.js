const netflixSite = netflixOrigin(location.origin);
const onNetflixInput = netflixSite && (
  managed && typeof loaderNetflixCapture === "function"
    ? loaderNetflixCapture
    : netflixInputCapture()
);

// Netflix owns its media timeline. Writing currentTime can stop playback with
// M7375. Resolve the page player again after every title/session change.
function seekNetflix(time) {
  try {
    const page = typeof unsafeWindow === "undefined" ? window : unsafeWindow;
    const players = page.netflix?.appContext?.state?.playerApp?.getAPI()?.videoPlayer;
    const ids = [...(players?.getAllPlayerSessionIds() || [])]
      .filter(id => typeof id === "string" && !/preview|trailer/i.test(id));
    const candidates = ids.length > 1 ? ids.filter(id => /watch/i.test(id)) : ids;
    if (candidates.length === 1 && /\/watch\/\d+/.test(location.pathname)) {
      const [id] = candidates;
      const player = players.getVideoPlayerBySessionId(id);
      player.seek(Math.round(time * 1000));
      console.debug("[Watch Together] Netflix player seek", { seconds: time });
      return true;
    }
  } catch {
    // A player can be torn down between lookup and seek.
  }
  return false;
}
