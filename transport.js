// The userscript keeps privileged requests and the private token in its
// sandbox. A normal embed uses the browser's native fetch and EventSource.
const script = document.currentScript;
const explicitApi = !managed && script?.dataset.api;
const serviceOrigins = [settings.baseOrigin, settings.fallbackOrigin].filter(Boolean);
async function apiEndpoint() {
  if (explicitApi) return new URL(explicitApi, location.href).href;
  if (!settings.baseOrigin) return new URL("../api", script.src).href;
  const origin = await regionalOrigin(settings.baseOrigin, settings.fallbackOrigin, settings.fallbackRegions);
  return new URL(settings.path + "/api", origin).href;
}
const validStoredToken = (value) =>
  typeof value === "string" && value.length === 64 && !/[^a-f0-9]/.test(value);
let volatileToken;
async function readToken() {
  const key = "watch-together:token";
  function create() {
    let value;
    try {
      value = managed ? GM_getValue(key) : localStorage.getItem(key);
      // First activation on an enrolled embed can preserve its existing member number.
      if (managed && embedPage && value === undefined) {
        const embedded = localStorage.getItem(key);
        if (validStoredToken(embedded)) {
          GM_setValue(key, embedded);
          value = embedded;
        }
      }
    } catch {}
    if (validStoredToken(value)) return value;
    if (value == null && volatileToken) return volatileToken;
    const token = Array.from(
      crypto.getRandomValues(new Uint8Array(32)),
      (n) => n.toString(16).padStart(2, "0"),
    ).join("");
    try {
      if (managed) GM_setValue(key, token);
      else localStorage.setItem(key, token);
      volatileToken = undefined;
    } catch {
      volatileToken = token;
    }
    return token;
  }
  // Firefox can expose the page's LockManager through an extension wrapper
  // whose returned Promise cannot be awaited in the userscript sandbox.
  if (navigator.locks) {
    try {
      return await navigator.locks.request(key, create);
    } catch (error) {
      if (!managed) throw error;
    }
  }
  return create();
}
// Choose a transport at registration only. Never replay a playback or
// membership command when a response is lost after the server commits it.
const nativeApi = new Set();
// Never include query parameters, credentials or paths in diagnostics.
function apiLabel(api) {
  return new URL(api).origin;
}
async function requestJson(url, body, timeout, extension, operation) {
  const started = performance.now();
  const details = { ...operation, transport: extension ? "GM" : "fetch",
    endpoint: apiLabel(url) };
  const report = reportOperation(operation.action, operation.reason);
  if (report) console.info("[Watch Together] request started", details);
  let status, text, type, ray, errorCode, outcome = "network";
  try {
    if (extension) {
      const response = await new Promise((resolve, reject) =>
        GM_xmlhttpRequest({
          method: "POST",
          url,
          data: body,
          // Extension requests may otherwise inherit an opaque extension origin.
          headers: {
            "Content-Type": "application/json",
            Origin: location.origin,
          },
          anonymous: true,
          timeout,
          onload: resolve,
          onerror: () => reject(Error("Connection failed")),
          ontimeout: () => reject(Error("Connection timed out")),
        }),
      );
      status = response.status;
      ray = rayId(/^cf-ray:\s*([^\s]+)/im.exec(response.responseHeaders || "")?.[1]);
      text = response.responseText;
      type = /^content-type:\s*([^;\r\n]+)/im.exec(
        response.responseHeaders || "",
      )?.[1];
    } else {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeout),
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      status = response.status;
      ray = rayId(response.headers.get("cf-ray"));
      type = response.headers.get("content-type")?.split(";")[0];
      text = await response.text();
    }
    outcome = "invalid response";
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      throw Error(
        "Expected JSON from " +
          new URL(url).host +
          " (HTTP " +
          status +
          ", " +
          (type || "unknown content type") +
          ")",
      );
    }
    if (status < 200 || status >= 300) {
      if (typeof result?.code === "string" && /^[a-z_]{1,48}$/.test(result.code))
        errorCode = result.code;
      outcome = result?.error === "Origin denied" ? "origin denied" : "API error";
      throw Object.assign(Error(result.error || "State changed"), {
        status,
        result,
      });
    }
    outcome = "ok";
    return result;
  } catch (error) {
    if (outcome === "network" && (error.name === "TimeoutError" || error.message === "Connection timed out"))
      outcome = "timeout";
    throw error;
  } finally {
    if (report || outcome !== "ok") {
      const format = type?.trim().toLowerCase().split(";")[0];
      const entry = { ...details, outcome, ...(errorCode && { errorCode }), status: status ?? null,
        format: ["application/json", "text/html"].includes(format) ? format : "other",
        elapsedMs: Math.round(performance.now() - started), ...(ray && { ray }) };
      if (outcome === "ok") console.info("[Watch Together] request completed", entry);
      else console.warn("[Watch Together] request failed", entry);
    }
  }
}
async function post(url, data, timeout = TIMING.networkTimeout) {
  const body = JSON.stringify(data);
  const operation = { action: data.action, ...(data.reason && { reason: data.reason }) };
  if (!managed || embedPage || nativeApi.has(url))
    return requestJson(url, body, timeout, false, operation);
  try {
    return await requestJson(url, body, timeout, true, operation);
  } catch (error) {
    if (data.action !== "register" || (error.status && error.status !== 403))
      throw error;
    // Use a fresh enrollment attempt if the first reply was lost.
    console.info("[Watch Together] registration retry", { transport: "fetch", endpoint: apiLabel(url) });
    const retry = { ...data, registrationOrder: [data.registrationOrder[0], ++registrationAttempt] };
    const result = await requestJson(
      url,
      JSON.stringify(retry),
      timeout,
      false, operation,
    );
    nativeApi.add(url);
    return result;
  }
}
let useNativeEvents = !managed;
function subscribe(api, session, receive, lost) {
  const url = new URL(api);
  url.searchParams.set("session", session);
  const native = useNativeEvents || nativeApi.has(api);
  console.info("[Watch Together] stream opening", { transport: native ? "EventSource" : "GM", endpoint: apiLabel(api) });
  if (native) {
    const source = new EventSource(url.href);
    for (const type of ["state", "heartbeat", "message"])
      source.addEventListener(type, (e) => receive(type, JSON.parse(e.data)));
    source.onerror = lost;
    return () => {
      source.onerror = null;
      source.close();
    };
  }
  let closed = false,
    reader;
  const request = GM_xmlhttpRequest({
    method: "GET",
    url: url.href,
    headers: { Accept: "text/event-stream", Origin: location.origin },
    anonymous: true,
    fetch: true,
    responseType: "stream",
    async onloadstart(response) {
      try {
        // Some userscript runtimes expose no readable stream at loadstart.
        // Re-enroll before opening EventSource so the old session can close.
        if (typeof response.response?.getReader !== "function") {
          useNativeEvents = true;
          return;
        }
        reader = response.response.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!closed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const lines = buffer.slice(0, boundary).split("\n");
            buffer = buffer.slice(boundary + 2);
            const type = lines.find((l) => l.startsWith("event: "))?.slice(7);
            const data = lines.find((l) => l.startsWith("data: "))?.slice(6);
            if (type && data && !closed) receive(type, JSON.parse(data));
          }
          if (buffer.length > 1048576) throw Error("Invalid event stream");
        }
      } catch {
      } finally {
        if (!closed) lost();
      }
    },
    onerror: () => {
      if (!closed) lost();
    },
    onload: () => {
      if (!closed) lost();
    },
  });
  return () => {
    closed = true;
    reader?.cancel().catch(() => {});
    request.abort();
  };
}
