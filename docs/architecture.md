# Architecture and Discord Integration Details

## Execution worlds and data flow

```text
Discord page (https://discord.com / canary / ptb)
├─ content/user-agent-override.js (MAIN world, document_start)
│    └─ applies the UA / userAgentData from src/shared/desktop-profile.ts
├─ background.js (Service Worker, module)
│    ├─ verifies the sender (Discord tab + https host allowlist)
│    ├─ restores the badge from storage.session tabState.v1
│    ├─ PanelRouter: injects content/quest-home.js (ISOLATED) on /quest-home when no receiver answers
│    └─ executeQuestCode → scripting.executeScript page/quest-code.js (MAIN)
├─ content/quest-home.js (ISOLATED, injected on demand)
│    ├─ reads settings.v1 (chrome.storage.local)
│    ├─ panel, claim button, progress cache
│    └─ window.postMessage QUEST_START / QUEST_CANCEL
└─ page/quest-code.js (MAIN, injected on demand)
     ├─ waits for QUEST_START and receives normalized settings
     ├─ scans webpackChunkdiscord_app modules
     ├─ video / heartbeat / enrollment APIs + 429 gate
     └─ window.postMessage QUEST_LIST / UPDATE / IDLE / DONE / ERROR
```

## Panel lifecycle

- The background syncs Discord tabs on `tabs.onUpdated` (URL or loading/complete), `tabs.onActivated`, Service Worker startup, `onInstalled`, and `onStartup`.
- `PanelRouter.sync`: ignores non-Discord URLs; sends `ROUTE_CHANGED {onQuestPage:false}` on Discord pages other than `/quest-home` (ignoring missing-receiver errors); on `/quest-home` it first sends `PANEL_PING` and only runs `executeScript` to inject `content/quest-home.js` when no `{ok:true}` comes back; if a panel already exists, it sends `ROUTE_CHANGED {onQuestPage:true}`.
- Syncs for the same tab are serialized through a Promise queue.
- The panel updates on `popstate`, `hashchange`, and runtime `ROUTE_CHANGED`; there is no URL polling interval.
- `BodyChildObserver` watches only direct childList changes on `document.body` (not subtree) with a 150 ms debounce; it remounts only while on `/quest-home` and the host is absent from the DOM. Leaving the page calls `teardownWidget`, which clears all timers, the summary interval, the observer, and the quest cache, and removes the host.
- Auto-start: attempted only once per entry to `/quest-home`; reads `autoStart` and waits 3 seconds; cancelled if the page is left or a run is already active.

## Message contracts

Prefix: `DISCORD_AUTO_QUEST`.

Engine → Panel:

- `QUEST_LIST { rows: QuestRow[] }`
- `QUEST_UPDATE { row: QuestRow }`
- `QUEST_IDLE { nextScanAt, failures, ran }`
- `QUEST_DONE { status: 'NO_ACTIVE_QUESTS' | 'ALL_COMPLETED' | 'CANCELLED' }`
- `QUEST_ERROR { status: 'QUESTS_FAILED', count } | { status: 'FAILED', message } | { status: 'SUSPENDED', message }`

Panel → Engine:

- `QUEST_START { settings }`
- `QUEST_CANCEL { data: null }` (the parser also accepts an omitted data field)

Runtime:

- `executeQuestCode` (returns only success/error)
- `status { state: running|waiting|done|error|idle }`
- Background → Content: `PANEL_PING`, `ROUTE_CHANGED { onQuestPage }`

## Discord module discovery

`src/page/discord/webpack.ts`:

- `webpackRequireFrom` reads `webpackChunkdiscord_app[0][2]`; the value must be a function and its `c` object must contain at least 10 modules.
- If the direct path fails, it temporarily removes `window.$`, pushes a probe tuple and immediately pops it to capture the webpack-patched push's returned require, then restores `window.$` in `finally`.
- Waits up to 100 times at 100 ms intervals; cancellable.

`src/page/discord/stores.ts`:

- `findModules` scans every own export key (including `exports` itself); reads own and prototype methods via `typeof value[name] === 'function'`.
- Filters: `QuestsStore` (`getQuest` or `getQuests`), `ChannelStore` (`getSortedPrivateChannels` or `getAllThreadsForParent`), `GuildChannelStore` (`getAllGuilds` or `getSFWDefaultChannel`), `UserStore` (`getCurrentUser`), and `apiModule` (the `Bo`/`tn` wrapper has both `get` and `post`).
- If the API wrapper isn't found, a second pass falls back to any export with `get` + `post`.
- `readRawStoreQuests` supports `getQuests()` and `store.quests`; `normalizeQuestList` supports Map / array / plain object / `{quests: ...}`.
- When the store is empty or malformed, it calls `GET /quests/@me`; access state merges the store's and API's `isQuestAccessSuspended`, `questAccessSuspendedUntil`, `questEnrollmentBlockedUntil`, and `excludedQuests`.

## Quest normalization

`src/shared/normalize.ts`:

- Quest ids allow only `[A-Za-z0-9_-]{1,64}`.
- Quest config prefers `taskConfigV2`/`task_config_v2`, then `taskConfig`/`task_config`.
- `joinOperator`/`join_operator` supports `or` (default) and `and`; multi-quest `and` is marked unsupported by the engine.
- The quest key keeps the original key; type reads `task.type` or falls back to the key; target is a non-negative finite number.
- User status reads `userStatus`/`user_status`/`questUserStatus`/`quest_user_status`; progress values support Map, `{value}`, and plain numbers; both `stream_progress_seconds` and `streamProgressSeconds` are read.
- `claimedAt`, `completedAt`, and `enrolledAt` support camel/snake case and Date; `traffic_metadata_sealed` supports camel/snake case.

## Engine behavior

- Supported types: `WATCH_VIDEO`, `WATCH_VIDEO_ON_MOBILE`, `PLAY_ON_DESKTOP`, `STREAM_ON_DESKTOP`, `PLAY_ACTIVITY`.
- OR multi-quests: `findTask` picks the first supported type; progress reads the maximum across all task keys; `and` multi-quests are unsupported.
- Video: each step's elapsed time is clamped to 0.5–1.5 s (the first step uses `videoStepMs/1000`) and sends `{timestamp}`; speed grows by `+max(1, ceil(speed*0.5))`, starting cap 10; after 3 consecutive trusted full grants at the cap, probing adds +2 (up to 20); a timestamp-only response doesn't count as trusted; non-429 4xx responses lower the cap and stop probing; 429 only triggers global backoff; after reaching target it confirms at most 3 times, otherwise throws TerminalQuestError.
- Heartbeat: `stream_key` is resolved from the DM channel → guild voice channel → fallback, with the current user id as owner; the body includes `application_id` (`task.applications[0].id ?? config.application.id`) and `terminal`; response progress reads the task key/type, OR maximum, and `stream_progress_seconds`; reaching target or `completed_at` sends a terminal beat.
- Enrollment: `{platform:0, location:11, is_targeted:false, metadata_sealed:null, traffic_metadata_sealed}`; only on 400 does it fall back to `{location:11}` and then `{}`; gap between quests is 1200 ms × (1 + random×0.8).
- Queue: `almostDone` (ascending remaining seconds); worker count = min(concurrency, queue length), each worker starts with a random 0–3000 ms stagger; gives up on a quest after 5 consecutive errors or 6 consecutive steps without progress (streams note that real viewers are required); cancel/terminal heartbeats send terminal in `finally`; pacing uses fixed video jitter 0.15, heartbeat interval 20000 ms, and heartbeat jitter 0.5 (not configurable).
- Errors: the 429 gate sets the global `until` via `RateLimitGate.note`, and `wait` adds random×1000 ms; `backoffDelay` is exponential from 2 s, capped at 120 s, with jitter 0.5–1.0, but the `retry_after`/`Retry-After` floor (including HTTP-date and `Headers` instances) takes precedence and is never truncated by the 120 s cap; regular heartbeats for the same key are serialized with at least 2 seconds between them, and terminal beats are sent immediately. Every API has an in-flight latch so a request isn't resent before the previous one settles.
- Safety breaker: `circuitBreakerFrom` turns 401 / 403 / Quest restricted / account anomaly into `CircuitBreakerError`; the first occurrence calls `tripRun`, cancels all workers, and skips terminal heartbeats; three consecutive 429s, three consecutive timeouts, or webpack/store/API structure failures all stop the run with typed errors and no automatic rescan.
- Safety state: the background's `SafetyStateStore` is the single writer, persisting `safety.v1` in `chrome.storage.local` (breaker, cooldownUntil, blockAutoStart, epoch) and syncing all Discord tabs via runtime actions and `SAFETY_STATE` broadcasts; breaker TTL is 10 minutes, and Reset clears run state while keeping valid safety state.
- Diagnostics: `src/shared/diagnostics.ts` defines `E_NOT_ACCEPTED`, `E_NOT_QUEST_HOME`, `E_STRUCTURE_CHANGED`, `E_NETWORK_TIMEOUT`, `E_RATE_LIMITED`, `E_AUTH_FAILED`, `E_FORBIDDEN`, `E_QUEST_RESTRICTED`, `E_ACCOUNT_ANOMALY`, `E_BUSY`, `E_NO_RESPONSE`, `E_UNKNOWN`; the panel shows a localized short message plus `Diagnostic: E_...`.
- Lifecycle: `QUEST_STARTED` is sent after acquiring the Web Lock and before waiting for webpack; `QUEST_PHASE` distinguishes scanning / running; the panel's 8-second no-response watchdog enters the Reset-required state; the background clears locks and badges based on `TabState.updatedAt` (90-second stale) and loading state.
- `autoRescan`: each pass emits `QUEST_IDLE`, waits 5 minutes (cancellable), then scans again; when off, it emits `NO_ACTIVE_QUESTS` / `ALL_COMPLETED` / `QUESTS_FAILED` based on the result.
- Suspension: access suspended or a future suspendedUntil → throws `QuestAccessSuspendedError`, the entry point emits `QUEST_ERROR {status:'SUSPENDED'}` and stops; a future enrollmentBlockedUntil → no enroll calls, and pending quests are marked `enrollmentBlocked`.

## Storage and permissions

- `chrome.storage.local`: `settings.v1` (schema validation in `normalizeSettings`), `safety.v1` (breaker / cooldown / blockAutoStart / epoch), `uiLocale.v1` (last UI language detected on a Discord page: `en` / `zh_TW` / `zh_CN`).
- `chrome.storage.session`: `tabState.v1`, `Record<tabId, {badge, updatedAt}>`; after SW wake-up, hydrate and restore badges, clearing entries that no longer exist, aren't on quest-home, or are stale (>90 seconds).
- Permissions: `declarativeNetRequestWithHostAccess`, `scripting`, `storage`; hosts are three Discord domains; no `tabs` permission.
- DNR: `ruleset_1` sets the User-Agent, `ruleset_2` removes nine `Sec-CH-UA*` headers; both are generated by `src/shared/dnr-rules.ts`.

## Known risks and version dependencies

- Discord frontend export names, store shapes, quest config fields, the enroll body, and the claim card DOM can all change; shape scanning, multi-field reads, fallbacks, and manual claiming reduce the impact, but long-term compatibility can't be guaranteed.
- `1.0.9271 / 44.11.5 / 152.0.7977.169` is a cross-checked desktop pairing; the official installer may already ship a newer version (for example 1.0.9275). Before updating, confirm the Electron/Chromium pairing and client hints, or keep the known-working pairing.
- Automation may trigger a Discord Quest access suspension; the engine stops when it receives a suspension field, but it can't guarantee you won't run into risk controls.

## Interface language (i18n)

- The three catalogs live in `_locales/en|zh_TW|zh_CN/messages.json`, 87 keys each; `src/shared/i18n.ts` imports all three JSON files directly and provides `resolveLocale`, `readCookie`, `detectDocumentLocale`, and `translate`.
- Discord page detection order: `document.cookie` `locale` (Discord sets it itself via JS, writing `locale=<code>;path=/` in `setLocale`) → `document.documentElement.lang` → `navigator.language` → `en`. `zh-Hant` / `zh-TW` / `zh-HK` / `zh-MO` → `zh_TW`; `zh-Hans` / `zh-CN` / `zh-SG` → `zh_CN`; everything else → `en`.
- The panel reads locale once when `syncWidget` mounts and writes it to `uiLocale.v1`; `startLocaleWatch` compares every second, remounts the Shadow DOM panel when locale changes, and regenerates labels from the current state; `teardownWidget` clears the interval. `publishLocale` first checks whether `chrome.storage.local.set` exists (fake tests may not provide it).
- The options page `options.ts` reads `uiLocale.v1` first and falls back to `chrome.i18n.getUILanguage()`; it applies all copy via `data-i18n` and keeps `document.documentElement.lang` in sync. The options page itself has no cookie access, so it reuses the last language detected on a Discord page.
- When `document` is unavailable in Node, `detectDocumentLocale` returns `zh_TW` so existing unit-test assertions stay unchanged.
