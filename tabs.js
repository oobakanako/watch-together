// A private installation key identifies a member. Tab data identifies the
// browsing context across documents. Neither depends on IP or screen geometry.
const bridgeEvent = "watch-together-register";
let tabDocument,
  registrationAttempt = 0;
const randomTab = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

// Some extension backends expose tab storage but never finish its callback.
// Bound the wait so registration can keep the installation's existing identity.
function tabOperation(start) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Extension tab storage timed out")),
      TIMING.tabStorageTimeout,
    );
    try {
      start((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}
function validTab(id) {
  return typeof id === "string" && id.length === 32 && !/[^a-f0-9]/.test(id);
}
const validPage = (n) => Number.isSafeInteger(n) && n > 0 && n < Number.MAX_SAFE_INTEGER;
const readTab = () => tabOperation((done) => GM_getTab(done));
async function saveTab(tab) {
  await tabOperation((done) => GM_saveTab(tab, () => done()));
}
let useExtensionTab = managed;
async function documentIdentity() {
  const key = "watch-together:tab";
  let saved;
  try {
    const record = JSON.parse(sessionStorage.getItem(key));
    if (validTab(record?.tab) && validPage(record.documentId)) saved = record;
  } catch {}
  const reload =
    performance.getEntriesByType("navigation")[0]?.type === "reload";
  function remember(info) {
    try {
      sessionStorage.setItem(key, JSON.stringify(info));
    } catch {}
    return info;
  }
  if (useExtensionTab) {
    try {
      const tab = await readTab();
      // Safari can return an empty extension tab record on a real reload.
      // A duplicate or new tab must still get its own extension identity.
      if (!validTab(tab.watchTogetherId) || !validPage(tab.watchTogetherDocument)) {
        tab.watchTogetherId = randomTab();
        tab.watchTogetherDocument = 0;
      }
      if (reload && saved) {
        if (tab.watchTogetherId !== saved.tab) tab.watchTogetherDocument = 0;
        tab.watchTogetherId = saved.tab;
        tab.watchTogetherDocument = Math.max(
          tab.watchTogetherDocument || 0,
          saved.documentId,
        );
      }
      tab.watchTogetherDocument++;
      try {
        await saveTab(tab);
      } catch (error) {
        // A write may have succeeded even if its acknowledgement never arrived.
        const stored = await readTab();
        if (
          stored.watchTogetherId !== tab.watchTogetherId ||
          stored.watchTogetherDocument !== tab.watchTogetherDocument
        )
          throw error;
      }
      return remember({
        tab: tab.watchTogetherId,
        documentId: tab.watchTogetherDocument,
      });
    } catch {
      useExtensionTab = false;
      console.warn("[Watch Together] Using this site's tab storage");
    }
  }
  let id = saved?.tab || randomTab();
  // Duplicated tabs may inherit a copy of sessionStorage. A live holder
  // distinguishes a duplicate from a replacement document in this origin.
  if (navigator.locks) {
    const claim = (name) =>
      new Promise((resolve) => {
        navigator.locks
          .request("wt-tab:" + name, { ifAvailable: true }, (lock) => {
            resolve(!!lock);
            if (lock)
              return new Promise((release) =>
                window.addEventListener("pagehide", release, { once: true }),
              );
          })
          .catch(() => resolve(true));
      });
    if (!(await claim(id))) {
      id = randomTab();
      await claim(id);
    }
  }
  const info = { tab: id, documentId: (saved?.documentId || 0) + 1 };
  return remember(info);
}
function renewDocument() {
  tabDocument = null;
  registrationAttempt = 0;
}
window.addEventListener("pageshow", (e) => {
  if (e.persisted) renewDocument();
});

// Carry a forced navigation notice only to its intended page in the same tab.
const followNoticeLifetime = 60000;
const followKey = "watch-together:follow-once",
  followEvent = "watch-together-follow";
async function tabFollow(write, receipt) {
  if (useExtensionTab) {
    try {
      const tab = await readTab();
      const previous = tab.watchTogetherFollow;
      if (!write && !previous) return;
      if (write) tab.watchTogetherFollow = receipt;
      else delete tab.watchTogetherFollow;
      await saveTab(tab);
      return previous;
    } catch {
      // The follow notice is optional and must not block the session.
    }
  }
  try {
    if (write) sessionStorage.setItem(followKey, JSON.stringify(receipt));
    else {
      const value = sessionStorage.getItem(followKey);
      sessionStorage.removeItem(followKey);
      return value && JSON.parse(value);
    }
  } catch {}
}
async function rememberFollow(s, receipt) {
  if (!s.bridged) return tabFollow(true, receipt);
  const node = document.createElement("wt-follow");
  node.hidden = true;
  node.textContent = JSON.stringify(receipt);
  document.documentElement.append(node);
  try {
    await new Promise((resolve) => {
      const deadline = setTimeout(resolve, TIMING.tick);
      node.addEventListener(
        "reply",
        () => {
          clearTimeout(deadline);
          resolve();
        },
        { once: true },
      );
      node.dispatchEvent(new Event(followEvent, { bubbles: true }));
    });
  } finally {
    node.remove();
  }
}
// Strip the one-use hint before the player reads or republishes its URL.
const landing = new URL(location.href);
const arrivalKey = landing.searchParams.get("wt_follow");
// The host's cross-site navigation marks the destination so this document
// replaces the guest's previous session instead of asking to sync.
const takeoverParam = "wt_takeover";
let arrivalTakeover = landing.searchParams.get(takeoverParam) === "1";
if (arrivalKey !== null || landing.searchParams.has(takeoverParam)) {
  landing.searchParams.delete("wt_follow");
  landing.searchParams.delete(takeoverParam);
  history.replaceState(history.state, "", landing.href);
}
function followTarget(href) {
  const url = new URL(href);
  url.searchParams.set(takeoverParam, "1");
  return url.href;
}
async function registerDocument(
  api,
  url,
  clientVersion,
  follow = arrivalKey,
  takeover = arrivalTakeover,
) {
  tabDocument ||= documentIdentity().catch((error) => {
    tabDocument = null;
    throw error;
  });
  const [info, token] = await Promise.all([tabDocument, readToken()]);
  const next = await post(api, {
    action: "register",
    clientVersion,
    token,
    ...(/^[a-f0-9]{32}$/.test(follow || "") ? { follow } : {}),
    ...(takeover ? { takeover: true } : {}),
    tab: info.tab,
    registrationOrder: [info.documentId, ++registrationAttempt],
    portable: managed,
    url,
  });
  // Only this document's first successful registration may take over.
  // Later reconnects must not reclaim a tab the user has since replaced.
  arrivalTakeover = false;
  const followed = await tabFollow(false);
  if (
    next.active &&
    next.host !== next.self &&
    followed?.host === next.host &&
    followed.epoch === next.epoch &&
    followed.url === url &&
    Date.now() < followed.expires
  )
    next.followNotice = true;
  return next;
}

// An embedded player's adapter lives in the page world. The installed script
// performs only enrollment here; the private installation key stays in GM storage.
function installEmbedBridge() {
  if (!managed || !embedPage) return false;
  document.addEventListener(
    followEvent,
    async (e) => {
      const node = e.target;
      if (node?.localName !== "wt-follow") return;
      try {
        const r = JSON.parse(node.textContent);
        if (
          /^\d{4}$/.test(r.host) &&
          Number.isSafeInteger(r.epoch) &&
          canFollowAcrossSites(r.url)
        )
          await tabFollow(true, {
            url: r.url,
            host: r.host,
            epoch: r.epoch,
            expires: Date.now() + followNoticeLifetime,
          });
      } catch {
      } finally {
        node.dispatchEvent(new Event("reply"));
      }
    },
    true,
  );
  document.addEventListener(
    bridgeEvent,
    async (e) => {
      const node = e.target;
      if (node?.localName !== "wt-enrollment") return;
      node.dataset.accepted = "1";
      try {
        const api = new URL(node.dataset.api);
        if (
          !serviceOrigins.some(
            (o) => api.href === new URL(settings.path + "/api", o).href,
          )
        )
          throw Error("Unknown Watch Together endpoint");
        const url = new URL(node.dataset.url);
        if (url.origin !== location.origin) throw Error("Page origin mismatch");
        const registration = await registerDocument(
          api.href,
          url.href,
          node.dataset.clientVersion,
          arrivalKey || node.dataset.follow,
          arrivalTakeover || node.dataset.takeover === "1",
        );
        node.textContent = JSON.stringify(registration);
      } catch (error) {
        node.textContent = JSON.stringify({
          error: error.message,
          status: error.status,
          code: error.result?.code,
          minClientVersion: error.result?.minClientVersion,
        });
      }
      node.dispatchEvent(new Event("reply"));
    },
    true,
  );
  document.dispatchEvent(new Event("watch-together-startup"));
  return true;
}

// A warm HTML page can reach registration before a cold extension sandbox
// starts. Give only explicitly enrolled embeds a short discovery window.
function waitForBridge() {
  const root = document.documentElement;
  if (root.hasAttribute("data-together-userscript")) return;
  return new Promise(resolve => {
    let timer;
    function finish() {
      clearTimeout(timer);
      document.removeEventListener("watch-together-startup", changed);
      resolve();
    }
    function changed() {
      clearTimeout(timer);
      if (root.hasAttribute("data-together-userscript") || !root.hasAttribute("data-together-loader")) finish();
      else timer = setTimeout(finish, TIMING.networkTimeout);
    }
    document.addEventListener("watch-together-startup", changed);
    timer = setTimeout(finish, root.hasAttribute("data-together-loader")
      ? TIMING.networkTimeout : TIMING.bridgeDiscovery);
  });
}
let localEnrollment = false;
async function registerPage(api, url) {
  if (managed || !embedPage || localEnrollment) return registerDocument(api, url, settings.version);
  await waitForBridge();
  const node = document.createElement("wt-enrollment");
  node.hidden = true;
  node.dataset.api = api;
  node.dataset.url = url;
  node.dataset.clientVersion = settings.version;
  if (arrivalKey) node.dataset.follow = arrivalKey;
  if (arrivalTakeover) node.dataset.takeover = "1";
  document.documentElement.append(node);
  let timer;
  const reply = new Promise((resolve, reject) => {
    timer = setTimeout(
      () => reject(Error("Embed registration bridge timed out")),
      TIMING.networkTimeout + 5 * TIMING.tabStorageTimeout,
    );
    node.addEventListener(
      "reply",
      () => {
        try {
          const data = JSON.parse(node.textContent);
          if (data.error)
            throw Object.assign(Error(data.error), { status: data.status, result: data });
          resolve(data);
        } catch (error) {
          reject(error);
        }
      },
      { once: true },
    );
  });
  node.dispatchEvent(new Event(bridgeEvent, { bubbles: true }));
  if (!node.dataset.accepted) {
    localEnrollment = true;
    clearTimeout(timer);
    node.remove();
    return registerDocument(api, url, settings.version);
  }
  return reply
    .then((data) => {
      arrivalTakeover = false;
      return { ...data, bridged: true };
    })
    .finally(() => {
      clearTimeout(timer);
      node.remove();
    });
}
