# Watch Together

Watch a video in sync with friends. One **Host** controls the shared page, playback position, pause, and speed; **members** follow automatically. Volume, subtitles, audio tracks, and fullscreen stay local. Live comments are delivered in real time with no chat history.

## Usage

- **Start or join a group**: You start as a Host. Hover or tap the avatar at the top right, click your four-digit User ID to copy and share it, or enter someone else's User ID and press **Join** to join their group.
- **Automatic sync**: While in a group, the Host's current page URL and playback state (play/pause, playback position, and speed) are synced to all members. Members automatically follow the Host's playback state until they actively leave the group.
- **Changing pages**: When a Host navigates to a new page, they can confirm **Bring members to this page?** to update the group's URL; members viewing a different tab can choose **Follow the host in this tab?** to switch to the Host's current page.
- **Leave a group**: Press **Leave group** at any time to stop following the Host and return to solo playback.
- **Live comments**: Send real-time comments to everyone in the group.

## Deployment (Docker)

The service hosts the collaboration UI and API on port `8089` by default (`http://localhost:8089/watch-together/api?health` for health checks). Node.js 20.11+ (`node server.mjs`) is also supported.

### Quick start with Docker Compose

```sh
docker compose up -d --build
```

### Run with Docker

Build the image once and pass settings via environment variables or a mounted config file:

```sh
docker build -t watch-together .

# Using environment variables
docker run -d --name watch-together -p 8089:8089 \
  -e BASE_ORIGIN=https://sync.example.org \
  -e ALLOWED_ORIGINS=https://player.example.org \
  -e USERSCRIPT_ORIGINS=https://www.youtube.com,https://www.netflix.com \
  watch-together
```

To use a config file instead, copy [config.default.jsonc](config.default.jsonc) to `config.json` and mount it:

```sh
docker run -d --name watch-together -p 8089:8089 \
  --mount "type=bind,src=$PWD/config.json,dst=/settings.json,readonly" \
  -e CONFIG_FILE=/settings.json watch-together
```

### Configuration

Environment variables override fields in `CONFIG_FILE`, which override [config.default.jsonc](config.default.jsonc). Use JSON arrays in config files and comma-separated values in environment variables.

| Config key | Environment | Purpose |
| --- | --- | --- |
| `path` | `WT_PATH` | Mount prefix (default `/watch-together`). |
| `baseOrigin` | `BASE_ORIGIN` | Public HTTP(S) origin of this service. |
| `allowedOrigins` | `ALLOWED_ORIGINS` | Additional player page origins allowed to call the API. |
| `userscriptOrigins` | `USERSCRIPT_ORIGINS` | Video site origins enabled for the userscript. |
| `embedPages` | `EMBED_PAGES` | Exact embedded page URLs (`origin + pathname`) for userscript handoff. |
| `fallbackOrigin` | `FALLBACK_ORIGIN` | Optional alternate public origin for regional routing. |
| `fallbackRegions` | `FALLBACK_REGIONS` | Two-letter country codes routed to `fallbackOrigin` (e.g. `["JP", "HK"]`). |

When deploying behind a reverse proxy, forward the full mount prefix, preserve the `Host` header, and disable buffering for SSE (see [nginx.conf](nginx.conf)).

## Frontend Integration

### 1. Embed in an HTML page

Add the script tag to your HTTPS player page (same-origin via reverse proxy):

```html
<script defer src="/watch-together/public/together.js"></script>
```

If the service is hosted on a separate origin, use the full script URL and add the player page's origin to `ALLOWED_ORIGINS` (and allow the script, stylesheet, and API origin in your CSP if applicable).

For custom players, define `window.WatchTogetherAdapter` before loading the script (`video()`, and optionally `path()`, `accepts(url)`, `ready(video)`, `buffered(video, start, end)`).

### 2. Install as a Userscript (Tampermonkey)

1. Configure `BASE_ORIGIN` and list target video sites in `USERSCRIPT_ORIGINS`.
2. Open `<BASE_ORIGIN><WT_PATH>/public/watch-together.user.js` (or `watch-together.loader.user.js` for auto-updating from your server) in a browser with Tampermonkey and approve installation.
3. Open a matching video page and join using the Host's four-digit number.

If you also want userscript cross-site handoff into your own HTML-embedded page, add that page's URL to `EMBED_PAGES`.

## License

MIT License — free to use, copy, modify, merge, publish, and distribute with attribution, provided as-is without warranty.

Avatars use Boring Avatars (see [boring-avatars.LICENSE](boring-avatars.LICENSE)).
