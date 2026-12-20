import { checkedUrl, fail, minClientVersion, supportsClient, validSession, validateRequest } from "../shared/protocol.mjs";
import { createHash, randomBytes, randomInt } from "node:crypto";

import { reportOperation, rayId } from "../shared/diagnostics.mjs";
import { TIMING } from "../shared/timing.mjs";
import { canFollowAcrossSites } from "../shared/destination.mjs";
import { position, updatePlayback } from "../shared/playback-state.mjs";

const DAY = 86400000;
const hash = (value) => createHash("sha256").update(value).digest("hex");
function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  if (
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    fail(415, "Expected JSON");
  const limit = 16384;
  if (Number(req.headers["content-length"]) > limit)
    fail(413, "Request too large");
  const parts = [];
  let size = 0;
  for await (const part of req) {
    if ((size += part.length) > limit) fail(413, "Request too large");
    parts.push(part);
  }
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(parts),
    );
    const value = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value;
  } catch {}
  fail(400, "Invalid JSON");
}
function event(res, type, value) {
  if (res.destroyed || res.writableEnded) return;
  if (res.writableLength > 262144) return res.destroy();
  res.write("event: " + type + "\ndata: " + JSON.stringify(value) + "\n\n");
}

// A single host pointer is authoritative. The tick builds each group once;
// presence, membership and media mutations are serialized before publication.
export function createRooms({
  now = Date.now,
  tickMs = TIMING.tick,
  heartbeat = TIMING.heartbeat,
  disconnectGrace = TIMING.disconnectGrace,
  origins = [],
} = {}) {
  const users = new Map(),
    byKey = new Map(),
    sessions = new Map();
  const dirty = new Set(),
    jobs = [],
    messages = [];
  let groups = new Map(),
    sequence = 0,
    version = 0,
    lastPing = now();
  const active = (s) =>
    s.u.activeTab === s.tab &&
    s.u.tabs.get(s.tab)?.session === s.session &&
    (s.u.host === s.u.code ? new URL(s.u.state.url).origin : s.u.followOrigin) === s.origin;
  // A current stream keeps the user reachable. Prefer the controlling tab
  // for playback status, even if another tab connected first.
  function connection(u) {
    let other = null;
    for (const res of u.streams) {
      const s = res.session;
      if (res.destroyed || res.writableEnded || u.tabs.get(s.tab)?.session !== s.session)
        continue;
      if (active(s)) return s;
      other = s;
    }
    return other;
  }
  const clock = (url, media = null) => ({
    url,
    media,
    serverTs: now(),
    revision: ++sequence,
  });
  function freeze(state) {
    if (!state.media || state.media.paused) return state;
    const media = state.media;
    return clock(state.url, {
      time: position(state, now()),
      playbackRate: media.playbackRate,
      paused: true,
    });
  }
  function detach(u, state) {
    u.host = u.code;
    u.epoch = ++sequence;
    u.state = clock(state.url, state.media);
    if (state.media) u.state.serverTs = state.serverTs;
    dirty.add(u.code);
  }
  function onlineAt(u, time = now()) {
    return !!connection(u) || (u.lostAt != null && time - u.lostAt < disconnectGrace);
  }
  function controllingAt(u, time = now()) {
    const s = connection(u);
    if (s && active(s)) return true;
    return u.activeLostAt != null && time - u.activeLostAt < disconnectGrace;
  }
  function memberSnapshot(member, time = now()) {
    const session = connection(member);
    const isOnline = onlineAt(member, time);
    const controlling = controllingAt(member, time);
    return {
      code: member.code,
      identity: member.identity,
      online: isOnline,
      active: controlling,
      offlineSince: isOnline ? null : member.offlineSince,
      status: !isOnline
        ? "offline"
        : controlling
          ? (session && active(session) ? session.status : member.lastStatus) || "online"
          : "page-differs",
    };
  }
  function snapshot(u, s) {
    const host = users.get(u.host);
    const time = now();
    return {
      version,
      now: time,
      self: u.code,
      active: active(s),
      epoch: u.epoch,
      host: host.code,
      state: host.state,
      members: (groups.get(host.code) || [host]).map((member) =>
        memberSnapshot(member, time),
      ),
    };
  }
  function queue(work) {
    if (jobs.length >= 4096) fail(503, "Service busy", "retry_later");
    return new Promise((resolve, reject) =>
      jobs.push({ work, resolve, reject }),
    );
  }
  function tick() {
    const time = now();
    const expiredHosts = new Map();
    for (const [session, s] of sessions)
      if (
        users.get(s.u.code) !== s.u ||
        (!s.stream && time - s.created >= 60000)
      )
        sessions.delete(session);
    for (const u of users.values()) {
      for (const [id, tab] of u.tabs)
        if (
          id !== u.activeTab &&
          !sessions.has(tab.session) &&
          time - tab.seen >= DAY
        )
          u.tabs.delete(id);
      if (onlineAt(u, time) || time - u.last < DAY) continue;
      if (u.host === u.code) expiredHosts.set(u.code, u.state);
      dirty.add(u.host);
      for (const stream of u.streams) stream.end();
      users.delete(u.code);
      byKey.delete(u.key);
    }
    for (const u of users.values()) {
      const leader = users.get(u.host);
      if (!leader || leader.host !== leader.code)
        detach(u, expiredHosts.get(u.host) || u.state);
    }
    const done = [];
    for (const job of jobs.splice(0)) {
      try {
        done.push([job, job.work()]);
      } catch (error) {
        job.reject(error);
      }
    }
    groups = new Map();
    for (const u of users.values()) {
      if (!groups.has(u.host)) groups.set(u.host, []);
      const list = groups.get(u.host);
      if (u.code === u.host) list.unshift(u);
      else list.push(u);
    }
    for (const [host, members] of groups) {
      if (members.length === 1) selectSoloTab(members[0], time);
      for (const u of members) {
        const session = connection(u);
        if (session) {
          u.lostAt = null;
          if (active(session)) {
            u.activeLostAt = null;
            u.lastStatus = session.status || "online";
          }
        }
        const isOnline = onlineAt(u, time);
        const isControlling = controllingAt(u, time);
        if (u.wasOnline !== isOnline || u.wasControlling !== isControlling) {
          u.wasOnline = isOnline;
          u.wasControlling = isControlling;
          dirty.add(host);
        }
        // Freeze at now once the host has been disconnected past the grace window
        // (or immediately when the host intentionally switched to another page).
        if (u.code === host && !isControlling && u.state.media && !u.state.media.paused) {
          u.state = freeze(u.state);
          dirty.add(host);
        }
        const offlineSince = isOnline ? null : (u.offlineSince ?? time);
        if (offlineSince !== u.offlineSince) {
          u.offlineSince = offlineSince;
          dirty.add(host);
        }
      }
    }
    version++;
    for (const host of dirty)
      for (const u of groups.get(host) || []) {
        if (u.streams.size) {
          for (const res of u.streams)
            event(res, "state", snapshot(u, res.session));
        }
      }
    dirty.clear();
    for (const msg of messages.splice(0))
      for (const u of groups.get(msg.host) || [])
        if (users.get(msg.from)?.host === msg.host)
          for (const res of u.streams)
            if (active(res.session)) event(res, "message", msg);
    if (time - lastPing >= heartbeat) {
      lastPing = time;
      for (const u of users.values())
        for (const res of u.streams) {
          if (!res.destroyed && !res.writableEnded) {
            res.write(": ping\n\n");
            event(res, "heartbeat", { now: time });
          }
        }
    }
    for (const [job, result] of done) {
      try {
        job.resolve(result());
      } catch (error) {
        job.reject(error);
      }
    }
  }
  const timer = setInterval(tick, tickMs);
  timer.unref();

  // Membership includes offline followers until they leave or expire.
  function isSolo(u) {
    return (
      u.host === u.code &&
      ![...users.values()].some(
        (member) => member !== u && member.host === u.code,
      )
    );
  }
  function selectSoloTab(u, time) {
    if (!u.activeTab || !u.streams.size) return;
    const selected = sessions.get(u.tabs.get(u.activeTab)?.session);
    // Give a replacement document time to attach its registered SSE stream.
    if (selected?.stream && !selected.stream.destroyed && !selected.stream.writableEnded)
      return;
    if (selected && !selected.stream && time - selected.created < TIMING.networkTimeout)
      return;

    const origin = new URL(u.state.url).origin;
    for (const res of u.streams) {
      const s = res.session;
      if (
        res.destroyed || res.writableEnded ||
        u.tabs.get(s.tab)?.session !== s.session
      ) continue;
      if (s.origin !== origin && !(s.portable && canFollowAcrossSites(s.url)))
        continue;
      u.activeTab = s.tab;
      if (u.state.url !== s.url) u.state = clock(s.url);
      u.epoch = ++sequence;
      dirty.add(u.host);
      return;
    }
  }
  function register(body, origin) {
    const url = checkedUrl(body.url);
    if (origin && url.origin !== origin) fail(403, "Page origin mismatch");
    const tab = body.tab;
    const key = hash("identity:" + body.token);
    let u = byKey.get(key);
    if (!u) {
      if (users.size >= 10000) fail(503, "All member numbers are in use", "retry_later");
      const initial = parseInt(key.slice(0, 8), 16) % 10000;
      let code = String(initial).padStart(4, "0");
      if (users.has(code)) {
        // Sample from the remaining numbers even when only one is free.
        const free = [];
        for (let n = 0; n < 10000; n++) {
          const candidate = String(n).padStart(4, "0");
          if (!users.has(candidate)) free.push(candidate);
        }
        code = free[randomInt(free.length)];
      }
      u = {
        key,
        code,
        identity: hash("avatar:" + key).slice(0, 32),
        host: code,
        epoch: ++sequence,
        streams: new Set(),
        activeTab: null,
        tabs: new Map(),
        last: now(),
        lostAt: null,
        activeLostAt: null,
        lastStatus: "online",
        wasOnline: false,
        wasControlling: false,
        sent: -Infinity,
        receipts: new Map(),
        state: clock(url.href),
      };
      users.set(code, u);
      byKey.set(key, u);
    }
    const previous = u.tabs.get(tab);
    if (
      previous &&
      (body.registrationOrder[0] < previous.registrationOrder[0] ||
        (body.registrationOrder[0] === previous.registrationOrder[0] &&
          body.registrationOrder[1] <= previous.registrationOrder[1]))
    )
      fail(410, "Document superseded");
    u.last = now();
    const session = randomBytes(24).toString("hex");
    const s = {
      u,
      tab,
      session,
      origin: url.origin,
      url: url.href,
      created: now(),
      stream: null,
      portable: body.portable === true && origins.includes(url.origin),
    };
    if (!u.activeTab) u.activeTab = tab;
    // A solo host can carry its own selected tab across supported sites.
    if (
      u.activeTab === tab &&
      url.origin !== new URL(u.state.url).origin &&
      s.portable &&
      canFollowAcrossSites(url.href) &&
      isSolo(u)
    ) {
      u.state = clock(url.href);
      u.epoch = ++sequence;
    }
    // A follow link selects a guest tab only for its original installation,
    // membership and destination. Redemption and tab selection are atomic.
    const pass = u.followPass;
    if (
      body.follow &&
      pass?.key === body.follow &&
      pass.until > now() &&
      u.host !== u.code &&
      pass.host === u.host &&
      pass.epoch === u.epoch &&
      pass.url === url.href &&
      users.get(u.host)?.state.url === url.href
    ) {
      u.activeTab = tab;
      u.followPass = null;
      u.epoch = ++sequence;
      s.followed = true;
    }
    // A guest carried to its host's new site by the host's own navigation
    // replaces the previous selected tab without asking again.
    if (
      body.takeover === true &&
      u.host !== u.code &&
      url.origin === new URL(users.get(u.host).state.url).origin
    ) {
      if (u.activeTab !== tab || u.followOrigin !== url.origin) {
        u.activeTab = tab;
        u.epoch = ++sequence;
      }
      u.followOrigin = url.origin;
      s.followed = true;
    }
    // Only an arrival at the actual host destination may continue a guest
    // handoff automatically. Manual cross-site browsing waits for consent.
    if (
      u.host !== u.code &&
      u.activeTab === tab &&
      users.get(u.host)?.state.url === url.href
    )
      u.followOrigin = url.origin;
    const prior = previous && sessions.get(previous.session);
    const priorActive = !!prior && active(prior);
    const sameOriginReplace =
      priorActive &&
      (u.host === u.code ? new URL(u.state.url).origin : u.followOrigin) === url.origin;
    u.tabs.set(tab, {
      session,
      registrationOrder: body.registrationOrder,
      seen: now(),
    });
    if (sameOriginReplace) {
      const at = now();
      if (u.activeLostAt == null) u.activeLostAt = at;
      if (u.lostAt == null) u.lostAt = at;
      u.lastStatus = prior.status || u.lastStatus || "online";
    } else if (priorActive) {
      u.activeLostAt = null;
    }
    if (prior?.stream) prior.stream.end();
    sessions.set(session, s);
    dirty.add(u.host);
    return () => ({
      ...snapshot(u, s),
      session,
      followNotice: !!s.followed,
    });
  }
  function getSession(session, origin) {
    const s = sessions.get(session);
    if (!s || users.get(s.u.code) !== s.u) fail(401, "Session expired");
    if (origin && origin !== s.origin) fail(403, "Page origin mismatch");
    if (s.u.tabs.get(s.tab)?.session !== session)
      fail(410, "Document superseded");
    return s;
  }
  function publishPlayback(body, s, host, result) {
    const u = s.u;
    if (u !== host) fail(403, "Only the host controls playback");
    if (body.sequence <= (s.sequence || 0)) return result;
    const page = checkedUrl(body.url);
    if (page.origin !== s.origin) fail(400, "Page origin mismatch");
    if (
      page.origin !== new URL(host.state.url).origin &&
      !(s.portable && canFollowAcrossSites(page.href))
    )
      fail(400, "Unsupported destination", "unsupported_destination");
    // The frontend rate-limits regular samples. Enforce those limits per
    // connection too; deliberate play, pause, navigation and seeks stay immediate.
    if (
      body.reason === "progress" &&
      now() - (s.lastReport ?? -Infinity) < TIMING.report - TIMING.tick
    )
      return result;
    if (body.reason === "progress") s.lastReport = now();
    host.state = updatePlayback(page.href, body.media, body.sampleAt, now(), ++sequence);
    s.sequence = body.sequence;
    dirty.add(host.code);
    return result;
  }
  function action(body, origin) {
    if (body.action === "register") return register(body, origin);
    const s = getSession(body.session, origin),
      u = s.u;
    if (!s.stream || s.stream.destroyed) fail(409, "Connect first");
    const host = users.get(u.host);
    const result = () => snapshot(u, s);
    if (
      body.action === "activate" &&
      body.host === u.host &&
      body.epoch === u.epoch
    ) {
      if (u === host) {
        const page = checkedUrl(body.url);
        if (
          page.origin !== s.origin ||
          (page.origin !== new URL(host.state.url).origin &&
            !(s.portable && canFollowAcrossSites(page.href)))
        )
          fail(400, "Cross-site sharing requires HTTPS and the userscript", "unsupported_destination");
        u.state = clock(page.href);
      }
      u.activeTab = s.tab;
      if (u !== host) u.followOrigin = s.origin;
      u.epoch = ++sequence;
      dirty.add(u.host);
      return result;
    }
    // Membership belongs to the user. Playback, comments and follow tickets
    // still require the selected session. Epoch checks fence competing tabs.
    const membership = body.action === "join" || body.action === "leave";
    if (!active(s) && !membership) {
      if (body.action === "message" || body.action === "follow")
        fail(409, "Inactive tab", "inactive_tab");
      return result;
    }

    if (body.action === "publish") {
      const time = now();
      s.credits = Math.min(
        TIMING.controlBurst,
        (s.credits ?? TIMING.controlBurst) +
          (time - (s.creditAt ?? time)) / TIMING.tick,
      );
      s.creditAt = time;
      if (s.credits < 1) fail(429, "Retry next tick");
      s.credits--;
    }
    if (body.epoch !== u.epoch || body.host !== u.host)
      return () => ({ ...result(), conflict: true });
    switch (body.action) {
      case "follow": {
        if (u === host || body.url !== host.state.url)
          fail(409, "Destination changed");
        const page = checkedUrl(body.url);
        if (page.origin !== s.origin && !canFollowAcrossSites(page.href))
          fail(400, "Unsupported destination", "unsupported_destination");
        const key = randomBytes(16).toString("hex");
        u.followPass = {
          key,
          host: u.host,
          epoch: u.epoch,
          url: page.href,
          until: now() + 60000,
        };
        return () => ({ key });
      }
      case "presence": {
        if (body.sequence > (s.presenceSeq || 0)) {
          s.presenceSeq = body.sequence;
          if (s.status !== body.status) {
            s.status = body.status;
            if (active(s)) u.lastStatus = body.status;
            dirty.add(u.host);
          }
        }
        return () => ({ ok: true });
      }
      case "join": {
        if (u.host !== u.code) fail(403, "Leave your host first", "leave_first");
        const target = users.get(body.target);
        if (target === u) fail(409, "Cannot join yourself", "self_join");
        if (!target || target.host !== target.code || !onlineAt(target, now()))
          fail(409, "Host unavailable", "host_unavailable");
        if (new URL(target.state.url).origin !== s.origin) {
          if (!s.portable) fail(409, "Cross-site join requires the userscript", "userscript_required");
          if (!canFollowAcrossSites(target.state.url))
            fail(409, "Cross-site destinations require HTTPS", "unsupported_destination");
        }
        u.activeTab = s.tab;
        u.followOrigin = s.origin;
        for (const member of users.values())
          if (member.host === u.code) {
            member.host = target.code;
            member.epoch = ++sequence;
          }
        dirty.add(target.code);
        dirty.add(u.code);
        break;
      }
      case "leave":
        if (u !== host) {
          const page = checkedUrl(body.url);
          if (page.origin !== s.origin)
            fail(400, "Page origin mismatch");
          dirty.add(host.code);
          u.activeTab = s.tab;
          detach(
            u,
            page.href !== host.state.url
              ? clock(page.href)
              : host.state,
          );
        }
        break;
      case "publish":
        return publishPlayback(body, s, host, result);
      case "message": {
        const text = body.text.trim(),
          id = body.id;
        // A retry after a lost receipt confirms the existing delivery in this group.
        if (u.receipts.get(id) === u.epoch) return result;
        if (now() - u.sent < 700) fail(429, "Slow down", "retry_later");
        u.sent = now();
        u.receipts.set(id, u.epoch);
        if (u.receipts.size > 16)
          u.receipts.delete(u.receipts.keys().next().value);
        messages.push({
          host: u.host,
          from: u.code,
          identity: u.identity,
          text,
          id,
        });
        break;
      }
      default:
        fail(400, "Unknown action");
    }
    return result;
  }
  async function handle(req, res, url) {
    const origin = req.headers.origin;
    const started = performance.now();
    let loggedAction, reason, rejectedOrigin = false;
    let originType = "absent";
    if (origin) {
      if (/^(chrome|moz|safari-web)-extension:/.test(origin)) originType = "extension";
      else originType = /^https?:/.test(origin) ? "web" : "other";
    }
    res.once("finish", () => {
      const status = res.statusCode;
      if (status < 400 && (!loggedAction || !reportOperation(loggedAction, reason))) return;
      const ray = rayId(req.headers["cf-ray"]);
      const info = { method: req.method, action: loggedAction ?? "unvalidated", ...(reason && { reason }),
        status, originType, ...(rejectedOrigin && { outcome: "origin denied" }),
        elapsedMs: Math.round(performance.now() - started), ...(ray && { ray }) };
      if (status >= 400) console.warn("[Watch Together] API rejected", info);
      else console.info("[Watch Together] API completed", info);
    });
    res.setHeader("Vary", "Origin");
    if (origin) {
      if (
        ![
          "http://" + req.headers.host,
          "https://" + req.headers.host,
          ...origins,
        ].includes(origin)
      ) {
        rejectedOrigin = true;
        fail(403, "Origin denied");
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      return res.end();
    }
    if (req.method === "POST") {
      const receivedAt = now();
      if (url.search) fail(400, "Unexpected query parameters");
      const body = await readBody(req);
      validateRequest(body);
      loggedAction = body.action;
      reason = body.reason;
      if (body.action === "register" && !supportsClient(body.clientVersion)) {
        return send(res, 409, {
          code: "client_update_required", minClientVersion,
          error: "Update Watch Together to " + minClientVersion + " or later, then reload.",
        });
      }
      if (body.action === "clock") {
        getSession(body.session, origin);
        return send(res, 200, { receivedAt, sentAt: now() });
      }
      const data = await queue(() => action(body, origin));
      return send(res, data.conflict ? 409 : 200, data);
    }
    if (req.method !== "GET") fail(405, "Method not allowed");
    const session = url.searchParams.get("session");
    if (url.searchParams.size !== 1 || !validSession(session))
      fail(400, "Invalid stream parameters");
    await queue(() => {
      if (res.destroyed) return () => {};
      const s = getSession(session, origin),
        u = s.u;
      if (s.stream) fail(409, "Stream already open");
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
      });
      res.write("retry: 2000\n\n");
      res.session = s;
      s.stream = res;
      u.streams.add(res);
      u.lostAt = null;
      u.offlineSince = null;
      if (active(s)) {
        u.activeLostAt = null;
        u.lastStatus = s.status || u.lastStatus || "online";
      } else if (s.tab === u.activeTab) {
        // Active tab intentionally navigated to another origin; not a transient drop.
        u.activeLostAt = null;
      }
      dirty.add(u.host);
      res.on("close", () => {
        const wasActive = active(s);
        const lastStatus = s.status || u.lastStatus || "online";
        sessions.delete(session);
        u.streams.delete(res);
        const closedAt = now();
        u.last = closedAt;
        const remaining = connection(u);
        if (wasActive && (!remaining || !active(remaining))) {
          const currentTab = u.tabs.get(u.activeTab);
          const replaced =
            currentTab &&
            currentTab.session !== session &&
            sessions.get(currentTab.session)?.stream;
          if (replaced) {
            u.activeLostAt = null;
            dirty.add(u.host);
          } else if (u.activeLostAt == null) {
            u.activeLostAt = closedAt;
            u.lastStatus = lastStatus;
          }
        }
        if (!remaining && u.lostAt == null) {
          u.lostAt = closedAt;
        }
      });
      return () => {};
    });
  }
  return {
    handle,
    close: () => {
      clearInterval(timer);
      for (const job of jobs.splice(0)) job.reject(Error("Service stopped"));
    },
  };
}
