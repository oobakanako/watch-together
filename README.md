# Watch Together

Watch a video in sync with friends. One **Host** controls the shared page, position, pause and speed; the other **members** follow. Volume, subtitles, audio track and fullscreen stay local. Live comments (max 120 code points, no history) are delivered over SSE.

## Usage

- Hover (or tap, or press Enter on) the Beam avatar at the top right to open the panel. Esc closes it.
- You start as a Host. Click your four-digit number to copy it; enter someone else's number and press **Join** to follow them. **Leave group** returns to solo playback.
- Hover over a member or focus their avatar to see their status. A triangle marks **Offline**, **On another page**, **Buffering** or **Out of sync**. A member whose browser blocks playback appears paused. Only that member sees **Click to play**.
- A host with a connected tab can still be joined while *On another page*. If the shared tab closes, everyone waits on the last shared page. The new page stays private until the host confirms **Bring members to this page?**. Once all host tabs disconnect, new joins are rejected.
- The UI follows the browser’s preferred languages: English, Traditional Chinese, Simplified Chinese, Japanese and Finnish. English is the fallback. Controls, member status and announcements use the selected language. High contrast, forced colors and reduced motion follow the browser settings.
- Hovering into or out of the menu waits 100 ms. Menu sections, manual confirmation changes and other direct feedback take 120 ms. Automatic notices fade in place over 200 ms, and cards that remain visible ease into their new positions over 200 ms. User input restarts the 10 s idle timer. An open panel, a held touch, or a visible notice keeps the avatar on screen. With the menu closed, an idle avatar fades together with the first arriving or last departing notice.

### Notifications

| Trigger | What appears | When it clears |
| --- | --- | --- |
| You join or leave a group in the active tab, or a new member joins | A single-line update. New member notices include their avatar. | After 3 seconds. The initial roster and reconnecting members are quiet. |
| The active member follows the host, resumes playback, seeks, changes speed or waits for host buffering | A short playback update. A paused host has a persistent pause indicator on the synced guest page. | Updates last 3 seconds. The pause indicator clears when its condition ends. |
| A tab can take over for the group | The question specifies whether the group will move or this tab will follow the host. | Accept to take over. **Not now** hides the prompt until the menu is opened again. |
| Automatic following needs help, including a sign-in page | A persistent warning explains the issue. A separate card names the destination and offers **OK** or **Not now**. | **Not now** hides the card and stops link renewal until you reopen the menu. The warning clears when the issue ends. |
| The destination cannot be followed safely or the player rejects the route | A persistent warning explains that this tab cannot sync the host’s page. | When the destination or sync state changes. |
| The browser blocks playback | The affected member sees **Click to play**. | When playback can proceed or syncing ends. |
| The connection is interrupted | A reconnecting warning appears after 5 seconds. Recovery shows **Reconnected** only if the warning appeared. | On recovery or a terminal error. |
| An operation fails, or a client update or reload is required | A warning describes the failed action. Terminal registration errors stay on screen. | Ordinary errors last 3 seconds. Terminal errors require the indicated action. |

The server rejects joining your own number with HTTP 409 and `self_join`. The input stays editable. Comments over the limit remain in the composer so you can shorten them.

Warnings use a triangle as well as a tinted background. Passive notices share one pill height, including updates with avatars. On narrow screens long text is truncated visually. Assistive technology receives the full wording.

## Start the service

Use Node.js 20.11 or later (`node server.mjs`), or run `docker compose up -d --build`. The default listener is `0.0.0.0:8089`. Open `http://localhost:8089/watch-together/api?health` to check the running version. The service hosts the collaboration UI and API. Your own HTML page supplies the player and media.

The built-in [default configuration](config.default.jsonc) starts the API and HTML embed with no domain configured. Settings take effect at startup. Environment variables override fields in the selected file, which overrides the defaults. Lists in files are JSON arrays. Lists in the environment are comma-separated. Config files accept JSON and whole-line `//` comments.

| File setting | Environment | Purpose |
| --- | --- | --- |
| `path` | `WT_PATH` | Mount prefix, default `/watch-together`. Nested paths such as `/apps/sync` work. |
| `baseOrigin` | `BASE_ORIGIN` | Public HTTP(S) scheme, host and optional port. When omitted the HTML embed derives the API from the script URL. |
| `allowedOrigins` | `ALLOWED_ORIGINS` | Additional page origins allowed to call the API from a browser. A same-origin embed needs no entry. |
| `userscriptOrigins` | `USERSCRIPT_ORIGINS` | Sites where Tampermonkey supplies the full UI. Each entry adds a site match and permits its origin at the API. |
| `embedPages` | `EMBED_PAGES` | Exact page URLs where your HTML already embeds the UI and an installed userscript should supply its portable identity. Use origin and pathname, including the correct trailing slash. Their origins also receive API access. |
| `fallbackOrigin` | `FALLBACK_ORIGIN` | Alternate public origin for the **same backend**. Both origins must proxy the same mount and in-memory rooms. |
| `fallbackRegions` | `FALLBACK_REGIONS` | Two-letter country codes that use the alternate origin, for example `["JP", "HK"]`. |

To use a file, copy the default to `config.json`, edit it, then run `CONFIG_FILE=./config.json node server.mjs`. For Docker, build once and choose settings at container creation:

```sh
docker build -t watch-together .
docker run -d --name watch-together -p 8089:8089 \
  --mount "type=bind,src=$PWD/config.json,dst=/settings.json,readonly" \
  -e CONFIG_FILE=/settings.json watch-together
```

For an environment-only deployment the equivalent pattern is:

```sh
docker run -d --name watch-together -p 8089:8089 \
  -e BASE_ORIGIN=https://sync.example.org \
  -e ALLOWED_ORIGINS=https://player.example.org \
  -e USERSCRIPT_ORIGINS=https://www.youtube.com,https://www.netflix.com \
  watch-together
```

`HOST` and `PORT` override the Node listener. If changing the container port, change the port mapping as well. A reverse proxy should forward the complete mount prefix, preserve the Host header and disable buffering for SSE. See [nginx.conf](nginx.conf).

### Upgrading from 0.6.x

The former mount-root API moved to `<path>/api` in 0.7.0. Update health probes, proxies that match exact paths, and any explicit `data-api` URLs. Keep the HTML script URL under `<path>/public`. Update previously installed userscripts and reload player tabs. Keep the same public base origin and mount to preserve the generated userscript namespace and update URL. Supply your deployment settings with `CONFIG_FILE` or environment variables when recreating the container.

### Embed in an HTML page

1. Serve your player over HTTPS (or localhost for development). For a same-origin deployment, proxy the service at the configured mount and add this tag to the player page:

   ```html
   <script defer src="/watch-together/public/together.js"></script>
   ```

2. For a separate service origin, use the full URL, e.g. `https://sync.example.org/watch-together/public/together.js`, and add the **player page's origin** to `allowedOrigins`. If your page uses CSP, permit the script and its adjacent stylesheet from the service and allow API connections to the configured origins. The script automatically loads its stylesheet and connects to `/api` under the same mount. A `data-api` attribute on the script can explicitly select a single full API URL.
3. Open the page and check that the panel shows a four-digit number. The native integration discovers a video element and follows playback, seeking, rate changes, and navigation. A custom player can set `window.WatchTogetherAdapter` before loading the embed. Provide `video()` and, where necessary, `path()`, `accepts(url)`, `ready(video)` and `buffered(video, start, end)`. For explicit SPA routing set `manualRouting: true` and call `WatchTogether.routeReady()` when the new player is ready.

### Install with Tampermonkey

1. Set the externally reachable `baseOrigin`. List the video sites in `userscriptOrigins` (each subdomain is a separate origin). The server enables the userscript downloads when a base origin and at least one userscript origin or embedded page are configured.
2. With Tampermonkey enabled, open `https://sync.example.org/watch-together/public/watch-together.user.js` on your deployment and approve installation. The server generates the site matches, connection permissions and update URLs from your settings. Open a matching video page, then join using the host's four-digit number.
3. Alternatively, install `watch-together.loader.user.js` from the same directory. It fetches the current main script from the base origin on each load and can reuse its last downloaded copy. Choose one install method so the same Tampermonkey storage supplies your identity across pages. Use the main script on sites that block the loader's dynamic JavaScript evaluation.
4. For cross-site handoff to a page that already embeds Watch Together, list its full entry URL in `embedPages`. On that page the extension handles enrollment while the embed supplies the player adapter and UI. The embed and the userscript claim their roles before mounting the player or registering. Repeated embeds share one UI and an installed classic script or loader can supply one enrollment bridge. On a configured embed the page gives an installed script 350 ms to announce itself. If a loader is already downloading, enrollment waits for that attempt to finish (up to 8 seconds). If the bridge is unavailable, that document uses site storage for its lifetime, including reconnects. On a userscript site outside `embedPages`, an unexpected HTML embed and the userscript share a single UI, owned by whichever starts first. After changing the match list or mount, update or reinstall the userscript so Tampermonkey gets the new metadata.

On Netflix, progress correction uses the page player's undocumented seek method. If the player is unavailable, Watch Together waits and retries without writing to the video timeline. When Netflix is in `userscriptOrigins`, update the installed script (including the loader) to 0.9.3 or later to enable Tampermonkey page access. The loader passes that access to the downloaded script only on Netflix.

### Optional regional routing

Configure `baseOrigin`, a distinct `fallbackOrigin` and a nonempty `fallbackRegions` list to enable regional routing. The client reads the country from the base origin's Cloudflare `/cdn-cgi/trace`. Listed countries use the fallback. All other countries and failed lookups use the base. The page keeps that origin for every API call, registration retry and SSE reconnect, even if the transport changes. Reload the page to repeat the lookup. The loader still downloads the script from the base. Without the complete configuration there is no trace request or fallback attempt. An embed on another origin needs browser access to the trace response for regional routing to work.

## Tabs and cross-site following

- Each tab has a random ID and each load a document number; stale documents are rejected. Extra tabs browse independently.
- With a group, a Host on a new page is asked **Bring members to this page?** and a member on a different page is asked **Follow the host in this tab?**. **Not now** hides the question until the menu is reopened.
- Cross-site following needs the userscript and accepts any HTTPS URL without credentials.
- When a Host moves the group to another site, members are redirected automatically. The URL gets one-use parameters that the new page reads and removes immediately:

| Parameter | Meaning |
| --- | --- |
| `wt_follow=<key>` | Follow ticket for that member, group and destination; expires after 60 s. |
| `wt_takeover=1` | This document replaces the member’s previous synced tab without asking. Honoured only for the member’s first registration, and only if the site matches the Host's. |

## Identity and state

The client keeps one private 256-bit `token` under `watch-together:token` in site `localStorage` or userscript storage and sends it at registration. The server derives a public `identity` for the avatar and a preferred four-digit member number. If that number is taken, it draws uniformly from the free numbers. Each registration returns a private `session` for API calls and SSE. A tab sends its `tab` ID and `registrationOrder: [page number, retry number]`. The server compares page number first, then retry number. A newer registration replaces the session for that tab. Data is dropped after 24 h offline; a restart clears all state. The server batches work every 200 ms and pushes personalised snapshots. `epoch` identifies the group relationship and `revision` the playback clock, so late operations cannot override a new Host or video.

## Sync clock

The Host publishes a position and its sample time on the server clock. Each guest advances that position at the Host’s speed until the Host pauses or stalls. After a seek or recovery, guests apply the latest sample as soon as their player is ready. No client waits for the slowest connection. Guest controls and returning to a background tab trigger local alignment.

Shared timings live in [timing.js](timing.js). Values are in milliseconds unless indicated otherwise.

| When | Behaviour |
| --- | --- |
| Every 200 ms | Run due work. |
| Every 1 s | Check for buffering and guest drift. Allow at least 1 s between automatic seeks. |
| Every 3 s | Host reports position. |
| Seek settles for 600 ms | The Host samples the current position. Guests who moved their own slider return to the latest shared position locally. |
| Play, pause, speed | Applied immediately. |
| Drift | Allow 0.6 s while playing and 0.05 s at a fixed frame. Corrections below 3 s during playback require 1 s buffered ahead. Guests keep the Host’s speed. |
| Clock sync | Every 15 s; lowest-RTT of the last 8 samples. SSE heartbeat every 25 s. |

Version 0.9.0 requires clients at 0.9.0 or later. Reload embedded pages and loader tabs after upgrading. Update standalone userscripts through Tampermonkey before reloading.

## HTTP

| Request | Purpose |
| --- | --- |
| `GET /watch-together/api?health` | Service name, release version and minimum supported client version. |
| `GET /watch-together/public` | Manifest listing enabled assets. Public files live under this directory. |
| `POST /watch-together/api` | JSON action (strict per-action field whitelist). |
| `GET /watch-together/api?session=…` | SSE: `state`, `message`, `heartbeat`. |
| `OPTIONS /watch-together/api` | CORS preflight. |

Actions: `register`, `activate`, `follow`, `join`, `leave`, `message`, `publish`, `presence`, `clock`. `register` accepts `follow` and `takeover` for the URL parameters above. `register` requires `clientVersion` in numeric major.minor.patch format. Missing or malformed fields return 400. A valid client below `minClientVersion` receives 409 with `client_update_required`. Stale documents get 410; membership conflicts get 409 with a snapshot. Reverse-proxy logs may omit the `session` query.

## Diagnostics

Filter the browser console or Docker logs by `[Watch Together]`. The client reports startup mode, registration transport, connection changes, and user operations. HTTP failures include the status, response format and Cloudflare Ray ID when available. Successful clock probes and periodic playback reports stay quiet. The `regional routing` entry reports the country code, match, reason and selected origin. The `endpoint` field shows the scheme, hostname and port. Logs omit page addresses, raw trace data, credentials and comment text.

Avatars use Boring Avatars (see boring-avatars.LICENSE).
