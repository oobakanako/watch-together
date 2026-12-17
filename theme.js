// Follow the page's painted background. Keep observation local to the page
// surfaces, so changes to subtitles, comments or playback controls are cheap.
function followPageTheme(host) {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const contrast = matchMedia("(prefers-contrast: more), (forced-colors: active)");
  const observer = new MutationObserver(schedule);
  const surfaces = new Set();
  let frame = 0;

  function schedule() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(update);
  }

  function pageTheme() {
    if (contrast.matches) return dark.matches ? "dark" : "light";
    let scheme;
    for (const el of surfaces) {
      const style = getComputedStyle(el);
      const rgb = style.backgroundColor.match(/^rgba?\(([^)]+)\)/)?.[1]
        .split(/[, /]+/).map(Number);
      if (rgb && (rgb[3] ?? 1) > 0.5)
        return rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 < 140 ? "dark" : "light";
      if (!scheme) scheme = style.colorScheme.match(/^(?:only )?(dark|light)$/)?.[1];
    }
    return scheme || (dark.matches ? "dark" : "light");
  }

  function update() {
    frame = 0;
    const { body, documentElement, head } = document;
    if (!body) return;
    // A full-page app may cover a permanently white body. Skip small banners,
    // media and our own overlay when looking for its outer containers.
    const center = document.elementsFromPoint(innerWidth / 2, innerHeight / 2)
      .find(el => el !== host);
    surfaces.clear();
    for (let el = center; el && el !== body && el !== documentElement; el = el.parentElement) {
      if (el.matches("video, canvas, img, iframe")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width >= innerWidth * 0.8 && rect.height >= innerHeight * 0.5)
        surfaces.add(el);
    }
    surfaces.add(body);
    surfaces.add(documentElement);

    // Rebind when a single-page app replaces its root or a stylesheet arrives.
    observer.disconnect();
    for (const el of surfaces) observer.observe(el, { attributes: true, childList: true });
    if (head) observer.observe(head, {
      childList: true, subtree: true, characterData: true,
      attributeFilter: ["href", "media", "disabled", "rel"],
    });
    const next = pageTheme();
    if (host.dataset.theme !== next) host.dataset.theme = next;
  }

  // A class change can expose the old color until the CSS transition finishes.
  for (const type of ["transitionend", "transitioncancel", "animationend", "animationcancel"])
    document.addEventListener(type, e => {
      if (surfaces.has(e.target)) schedule();
    }, true);
  document.addEventListener("load", e => {
    if (e.target.matches?.('link[rel~="stylesheet"]')) schedule();
  }, true);
  dark.addEventListener("change", schedule);
  contrast.addEventListener("change", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", schedule);
  update();
  return schedule;
}
