<div align="center">

<img src="./assets/icon-128.png" width="96" alt="Discord Auto Quest">

# Discord Auto Quest

Keep the Discord quest page open and it will work through the quests it can. You still claim the rewards yourself.

[![latest release](https://img.shields.io/github/v/release/doukeyi-tw/Discord-Auto-Quest?label=release&color=5865f2)](https://github.com/doukeyi-tw/Discord-Auto-Quest/releases)
[![Manifest V3](https://img.shields.io/badge/manifest-v3-4ade80)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-f59e0b)](./LICENSE)

</div>

---

**English** · [繁體中文](./README.zh-TW.md)

## What it does

- Enrolls in supported quests you haven't accepted yet
- Sorts quests by time left and runs several at once (5 by default, up to 10)
- Speeds up video quests on its own, and slows back down when the server pushes back
- Waits between passes, then checks for new quests every 5 minutes
- Shows progress, status, and estimated time left for every quest in a panel in the bottom-right corner
- When a quest is done, click **Claim now** and it presses the claim button on the quest card, then checks that the reward was claimed
- Stops instead of retrying on a 429, 401/403, restricted quest access, or an account anomaly

Supported types: `WATCH_VIDEO`, `WATCH_VIDEO_ON_MOBILE`, `PLAY_ON_DESKTOP`, `STREAM_ON_DESKTOP`, and `PLAY_ACTIVITY`. Anything else shows up as "not supported" in the panel; hover over it to see the type name Discord reports. `STREAM_ON_DESKTOP` needs a real stream with viewers in the channel.

## Install

Needs Chrome or Edge (minimum Chrome 111). Other Chromium builds haven't been tested. Grab the latest `Discord-Auto-Quest-v*.zip` from [Releases](https://github.com/doukeyi-tw/Discord-Auto-Quest/releases) and extract it somewhere you won't delete by accident.

1. Open `chrome://extensions/` (or `edge://extensions/` in Edge) and turn on **Developer mode** in the top-right corner.
2. Click **Load unpacked** and select the folder that directly contains `manifest.json` after extracting.
3. "Discord Auto Quest" should now show up in the list.

Building from source needs Node.js 24+ and npm. Run `npm install`, then `npm run build`. The output lands in `dist/`, which you load with **Load unpacked** the same way. After changing code, rebuild, click **Reload** on the extensions page, and refresh the Discord tab.

> [!NOTE]
> Chrome may show "Disable developer mode extensions" every time it starts. That's Chrome's standard warning for all unpacked extensions; click Cancel. It can't be turned off.

## Usage

1. Open <https://discord.com/quest-home> and sign in (`canary.discord.com` and `ptb.discord.com` also work).
2. It starts on its own after 3 seconds by default. You can also click the round button in the bottom-right corner, then click **Start quests** at the bottom of the panel.
3. Click the round button to open or close the progress card. To change how it behaves, go to the extension's **Details** → **Extension options**.

**Stop** cancels any pending schedule right away and sends no more requests. A request that's already in flight times out after 30 seconds at most.

## Interface and states

The ring around the round launcher shows overall progress. Gray means idle, flashing green means running, amber means a warning or cooldown, and red means an error. Hover over it for the current status. Toolbar badge: `...` running, `ZZZ` idle, `OK` done, `!` error.

| Quest row shows | Meaning |
|---|---|
| `620/1800 · 19:40` | Progress and estimated time left, based on the actual rate |
| Claim now | Quest complete; clicking finds the quest card on the page and presses Discord's own claim button |
| Checking… / CLAIMED | Claim was pressed and it's waiting for `claimedAt` or the card state to confirm |
| Not ready | The card's claim button is disabled, usually because a captcha has to be finished first |
| NOT ON PAGE / No claim button / Not confirmed | The card wasn't found, it has no usable button, or the click couldn't be confirmed |
| Failed / Can't enroll | Too many errors in a row, so it gave up; or the server refused enrollment (usually a regional restriction) |
| Enrolling… / Skipped / Not supported | Enrollment request in progress; expired, not accepted, excluded, or the type isn't automated |

The interface follows Discord's language. It reads the `locale` cookie first, then the page's `lang`, then the browser language. English, Traditional Chinese, and Simplified Chinese are supported; everything else falls back to English. If you change the language in Discord, the panel remounts within about a second. The options page uses whatever language was last detected on a Discord page. Console logs with the `[Discord Auto Quest]` prefix are in English.

## Settings

Settings are stored in `chrome.storage.local` under `settings.v1`. Changes take effect the next time a run starts.

| Setting | Default | Range / notes |
|---|---|---|
| `autoStart` — start automatically on the quest page | On | Starts 3 seconds after opening `/quest-home` |
| `autoEnroll` — enroll in quests automatically | On | Only enrolls in quests that haven't started and use a supported type |
| `autoRescan` — rescan periodically after finishing | On | Rescans every 5 minutes; when off, stops after one pass |
| `videoProbe` — video speed probing | On | Raises the cap a little after repeated full grants and backs off when throttled |
| `concurrency` — quests running at once | 5 | 1–10 |
| `videoStepMs` — video step interval | 1000 ms | 500–5000 ms |
| `logLevel` — Console log level | `info` | `silent` / `error` / `warn` / `info` |

Video jitter (0.15), heartbeat interval (20000 ms), and heartbeat jitter (0.5) are fixed and can't be changed.

> [!WARNING]
> The more quests you run at once, the more requests go out and the more likely you are to hit 429 rate limits. If you want to be careful, set `concurrency` to 1–2 and leave the rest alone.

## How it works

```text
Discord page
├─ content/user-agent-override.js   MAIN world, document_start
│    overrides navigator.userAgent / appVersion / platform / userAgentData
│    HTTP headers are rewritten by rules.json and rules-ch.json via declarativeNetRequest
├─ background.js                    Service Worker
│    validates the sender (Discord tab + https host allowlist)
│    injects quest-home.js (ISOLATED), quest-code.js, claim-check.js (MAIN) on demand
│    maintains the badge and tabState.v1 in chrome.storage.session
├─ content/quest-home.js            ISOLATED, injected on demand
│    Shadow DOM panel, settings, claim UI; talks to the engine via postMessage
└─ page/quest-code.js               MAIN, injected on demand
      scans webpack modules for QuestsStore and the HTTP API
      enroll → sort → run concurrently → idle → rescan
```

- **Why override the UA**: some quests are only offered to the desktop client. The UA, version, brands, and platform are defined once in `src/shared/desktop-profile.ts`, and the DNR rules are generated from it at build time.
- **Why the MAIN world**: progress has to go through Discord's own HTTP module so it carries the right auth and headers. The isolated world can't reach webpack modules.
- **Finding modules**: walks the `webpackChunkdiscord_app` module cache and picks out `QuestsStore`, `ChannelStore`, `GuildChannelStore`, `UserStore`, and the API client by shape. If the store is empty or has the wrong shape, it falls back to `GET /quests/@me`.
- **Quest parsing and ordering**: reads `taskConfigV2` first and falls back to `taskConfig`; both camelCase and snake_case work. Multi-quest `join_operator: "and"` isn't supported. Quests with the least time left run first. The worker count is `min(concurrency, pending quests)`, and workers start at random offsets of up to 3 seconds.
- **Video**: sends `POST /quests/{id}/video-progress` with a client-supplied `timestamp`. Speed starts at 2× and grows by about 1.5× per success, with an initial cap of 10×. A response only counts as a full grant if it actually includes the quest's `progress` field (a timestamp alone doesn't count). After 3 full grants in a row at the cap, probing raises the cap by 2, up to 20×. If the server grants more than 1 second less than requested, or returns a non-429 4xx, the speed drops right away and probing stops. A 429 only goes through the global backoff and doesn't change the speed.
- **Game, stream, and activity quests**: send `POST /quests/{id}/heartbeat`. The server reports progress in the response; the client can only read it, not speed it up. Heartbeats for the same `stream_key` are queued, with at least 2 seconds between regular beats. Finishing, cancelling, or aborting sends one last terminal heartbeat.
- **Enrollment**: sends the full body first (including the server-provided `traffic_metadata_sealed`). Only on a 400 does it fall back to `{ location: 11 }` and then `{}`, in that order; any other status stops there.
- **429 backoff**: every request shares one global gate. Backoff doubles from 2 seconds up to 120 seconds. `retry_after` / `Retry-After` (including HTTP-date and `Headers` instances) is a hard floor and is never cut short by the 120-second cap; 429 backoff is at least 1.5 seconds. Three 429s or three timeouts in a row stop the run, and it won't rescan on its own.
- **Emergency stop**: on a 401, 403, restricted quest access, or an account anomaly signal, the first hit stops every worker, skips terminal heartbeats, writes the breaker to `safety.v1` in `chrome.storage.local` for 10 minutes, and broadcasts it to all Discord tabs.
- **Cooldown and Reset**: during a 429 cooldown the panel shows "Cooling down m:ss", and you have to press start again when it ends. **Reset** clears the run state, cache, and badge, but leaves any active breaker or cooldown in place, so it can't be used to get around safety limits.
- **Multiple tabs and no response**: same-origin tabs use Web Locks to keep only one running; pressing start in a second tab returns `E_BUSY`. Different subdomains are different origins, so they can still each run a copy. If the engine doesn't respond within 8 seconds of pressing start, the panel shows "Engine not responding; use Reset". `tabState.v1` is cleared when a tab reloads or closes, and when a running or waiting state hasn't updated for 90 seconds.

## Claiming rewards

Claiming is manual on purpose. The extension never sends `claim-reward` by itself. When a quest finishes, a green **Claim now** shows up on its row. Clicking it finds the quest card by id or name, outlines the card in blue for about 2.6 seconds, clicks Discord's own claim button on the card, and then checks `claimedAt` in `QuestsStore` (or the card text if needed). The row only changes to **CLAIMED** after that check passes.

> [!IMPORTANT]
> If Discord asks for a captcha, the claim button on the card is disabled and the panel shows **Not ready**. Finish the captcha in Discord and come back. This project doesn't solve captchas and doesn't send claim requests in the background.

## Troubleshooting

Panel not showing up? Check that the URL contains `/quest-home`, that the extension is enabled, and that you reloaded the extension and refreshed the tab after changing code. There are two consoles to look at: the page console (F12) for `quest-home.js`, `quest-code.js`, and the UA override, and the Service Worker console (extensions page → "Service Worker") for `background.js`.

| Symptom | Meaning and fix |
|---|---|
| "Cooling down m:ss" / `E_RATE_LIMITED` | Rate-limited with 429. Wait for the countdown, then press start again; lowering `concurrency` makes it less likely |
| "Session expired; emergency stop" / `E_AUTH_FAILED` | 401. Sign in again, check that the account is in good standing, and start manually after the 10-minute breaker expires |
| "Request rejected; emergency stop" / `E_FORBIDDEN` | 403. Check the account and Quest permissions; don't keep retrying |
| "Quest access restricted; emergency stop" / `E_QUEST_RESTRICTED` | The account's Quest access is restricted; check its status in the official UI first |
| "Account anomaly signal; emergency stop" / `E_ACCOUNT_ANOMALY` | Discord returned an account anomaly code; stop for now |
| "Discord structure changed" / `E_STRUCTURE_CHANGED` | Discord's frontend changed or the store/API couldn't be found. Refresh the page, update the extension, and try again |
| "Network timeout" / `E_NETWORK_TIMEOUT` | Check your network or VPN and try again after the breaker expires |
| "Engine not responding; use Reset" / `E_NO_RESPONSE` | Press Reset, confirm you're on `/quest-home`, then start again |
| "Another tab is already running" / `E_BUSY` | A tab on the same domain is already running; stop it or close the other quest tab |
| "Quest access suspended" | Discord reports Quest access as suspended; the engine has stopped. Try again once it's lifted |
| `Could not locate QuestsStore` | Discord's internals changed; the module scan needs updating |
| `stopped making progress at N/Ms` | Requests succeed but the server no longer grants progress; usually blocked server-side, or a stream with no viewers |
| `Gave up ... after 5 consecutive API errors` | Repeated failures; check the status codes in the Network tab |
| `Could not accept "..." : HTTP 403` | Enrollment refused, usually a regional restriction or an ineligible account |

Not sure whether a quest can be done? The panel lists every quest and marks the ones it can't handle as "not supported"; the console also logs `Not supported: "..." needs ...`. New quest types usually have to be finished in Discord's own UI — a few API calls won't be enough.

## Caveats and risks

> [!CAUTION]
> This isn't an official Discord feature. It moves quests along through in-page modules and undocumented APIs, and it makes the browser look like the desktop client. That may go against Discord's Terms of Service, and you may run into rate limits, suspended quest access, account flags, or a ban. Use an account you can afford to lose.

> [!WARNING]
> Don't keep several quest tabs open at once, and don't set `concurrency` to 10 while also shortening the video step interval. More requests only make rate limits and risk controls more likely; they won't make server-timed quests finish any sooner.

> [!NOTE]
> Privacy and permissions: the extension only asks for `declarativeNetRequestWithHostAccess`, `scripting`, `storage`, and host access to three Discord domains. It doesn't request `tabs`, `cookies`, `webRequest`, or `<all_urls>`. It never reads, stores, or sends your Discord token or login cookies. The only cookie it reads is `locale`, and the only thing it saves from it is `uiLocale.v1` in `chrome.storage.local`. Requests go through the page's own HTTP module with your current session. Settings, safety state, and tab state stay in `chrome.storage.local` / `chrome.storage.session`. There's no analytics, no third-party server, and no remote code.

- **Region locks stay in place**: Discord's server builds the quest list from your account and IP. A UA override only makes the browser look like the desktop client; it can't change your country.
- **Streams need real viewers**: `STREAM_ON_DESKTOP` needs other people in the voice channel, and that can't be faked.
- **Discord's frontend changes**: webpack export names, store shapes, quest config fields, and the claim card DOM can all change. When they do, you'll usually see `E_STRUCTURE_CHANGED`.
- **The enrollment API isn't documented**: the body for `POST /quests/{id}/enroll` was worked out from real requests. If the server changes the format, enrollment will fail and the console error will point you at what changed.
- **UA spoofing depends on versions**: it currently matches a desktop Discord / Electron / Chromium version known to work. After a Discord update, you may need to edit `src/shared/desktop-profile.ts`.
- **Not in any store**: it's loaded unpacked, so Chrome will remind you about developer mode every time it starts.

## Development and testing

```powershell
npm install
npm run build      # build dist/
npm run typecheck  # tsc --noEmit
npm test           # build first, then run all tests
npm run check      # typecheck + all tests
```

For architecture and Discord integration details, see `docs/architecture.md`. For automated checks and the list of things that still need a real account, see `docs/verification.md`. After a build, you can load `dist/` in headless Edge to check the manifest, service worker, options page, and mock panel. Branded Chrome headless doesn't support `--load-extension`, so a real Chrome install still needs a manual load.

## Versioning and updates

Version numbers, downloads, and release notes are on [GitHub Releases](https://github.com/doukeyi-tw/Discord-Auto-Quest/releases). `CHANGELOG.md` only keeps short development notes. Using the zip: download the new release, extract it over the old folder, click **Reload** on the extensions page, and refresh the Discord tab. Working from source: `git pull` → `npm install` (if dependencies changed) → `npm run build`, then reload and refresh the tab.

## License and credits

Licensed under GPL-3.0; see [LICENSE](./LICENSE) for the full text. Original quest-completion script: [aamiaa](https://gist.github.com/aamiaa/204cd9d42013ded9faf646fae7f89fbb); browser-extension packaging: [6Together9 / nvckai — Discord-Web-Auto-Quest-Extension](https://github.com/nvckai/Discord-Web-Auto-Quest-Extension); interface design and v1.0 rewrite: this project; contributor and maintainer: [doukeyi-tw](https://github.com/doukeyi-tw).
