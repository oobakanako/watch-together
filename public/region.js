async function trace(primary) {
  const url = new URL("/cdn-cgi/trace", primary).href;
  if (typeof GM_xmlhttpRequest === "function")
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        anonymous: true,
        timeout: 3000,
        onload: (r) =>
          r.status === 200
            ? resolve(r.responseText)
            : reject(Error("Trace unavailable")),
        onerror: () => reject(Error("Trace unavailable")),
        ontimeout: () => reject(new DOMException("Trace timed out", "TimeoutError")),
      });
    });
  const response = await fetch(url, {
    signal: AbortSignal.timeout(3000),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw Error("Trace unavailable");
  return response.text();
}
// Keep the routing decision for this document, including across SSE reconnects.
let selectedOrigin;
function regionalOrigin(primary, fallback, regions) {
  return selectedOrigin ??= selectOrigin(primary, fallback, regions);
}
async function selectOrigin(primary, fallback, regions) {
  const started = performance.now();
  let region = null, reason;
  if (!fallback || !regions.length) reason = "disabled";
  else {
    try {
      const text = await trace(primary);
      region = /^loc=([A-Z]{2})\s*$/m.exec(text)?.[1] ?? null;
      reason = region ? "trace" : "missing or invalid loc";
    } catch (error) {
      reason = error?.name === "TimeoutError" ? "timeout" : "trace unavailable";
    }
  }
  const matched = region !== null && regions.includes(region);
  const endpoint = matched ? fallback : primary;
  console.info("[Watch Together] regional routing", {
    region, matched, reason, endpoint, elapsedMs: Math.round(performance.now() - started),
  });
  return endpoint;
}
