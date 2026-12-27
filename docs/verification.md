# Verification Record and Manual Checklist

## Automated verification

From the project root, run:

```powershell
npm run check
```

This runs `tsc --noEmit`, `npm run build` (six Vite entries + DNR + static files), and then all 87 native Node tests.

Most recent result:

- `npm run typecheck`: exit 0.
- `npm run build`: exit 0; produces `background.js`, `content/user-agent-override.js`, `content/quest-home.js`, `page/quest-code.js`, `page/claim-check.js`, `options.js`, `options.html`, `options.css`, `rules.json`, `rules-ch.json`, `manifest.json`, `_locales`, and `assets`.
- Tests: 87 pass / 0 fail.
  - shared: 10
  - manifest: 7
  - engine: 31
  - pacing: 8 (step counts 74 / 73 / 73 / 42)
  - background: 10
  - ui: 20
  - panel-lifecycle: 1

Post-build bundle checks:

- `dist/background.js` has no external imports.
- `dist/page/quest-code.js` leaves no quest/`__` globals on `window` after running in a VM and registers exactly one `message` listener.
- `dist/content/quest-home.js` mounts the Shadow DOM panel in a fake DOM, answers `PANEL_PING`, removes the host and disconnects the MutationObserver when leaving the route, and remounts when returning.
- All three locale catalogs have matching key sets (87 keys each).
- The manifest contains no UA literals; among `src` files, only `src/shared/desktop-profile.ts` contains UA version literals.

## Edge headless auto-load check

### Re-verification after branding and settings cleanup (2026-12-27, Edge 159.0.4402.78)

Loaded `dist` with `--headless=new --enable-unsafe-extension-debugging --load-extension=dist` and inspected it over CDP (extension id `lbbnkidknehbhifmkchopcbnfmimffpo`):

- Both the extension service worker (`background.js`) and the options page loaded. `--enable-unsafe-extension-debugging` is required; without it Edge 159 headless ignores `--load-extension`.
- The options page (`chrome-extension://<id>/options.html`) exposes 7 controls: `autoStart`, `autoEnroll`, `autoRescan`, `videoProbe`, `concurrency`, `videoStepMs`, and `logLevel`. `videoJitter`, `heartbeatMs`, and `heartbeatJitter` are absent, and the page text has no jitter or heartbeat fields. `concurrency` has `min=1`, `max=10`, and an initial value of `5`.
  - `uiLocale.v1=zh_TW` → title "任務設定", `lang="zh-TW"`, hint "1–10，預設 5。".
  - `uiLocale.v1=en` → `Quest settings`, `lang="en"`, hint `1–10, default 5.`.
- Intercepted `https://discord.com/quest-home` with a mock HTML response via CDP Fetch and set the `.discord.com` `locale` cookie before navigating. The panel mounts at `#discord-auto-quest-root`; changing only the cookie, without reloading the page:
  - `locale=zh-TW` → eyebrow `Boring Team`, name `Discord Auto Quest`, reset "重製" (title also "重製"), action "開始執行任務", chip "待命", credit "製作者 doukeyi_tw".
  - Changed to `locale=en-US` → eyebrow `Boring Team`, reset `Reset`, action `Start quests`, chip `Idle`, credit `Credits by doukeyi_tw`.
  - Changed to `locale=zh-CN` → eyebrow `Boring Team`, reset "重制", action "停止", chip "扫描中…", credit "制作者 doukeyi_tw"; `uiLocale.v1` written as `zh_CN`.

### Historical baseline before and after the rename (v1.0.0, 2026-12-26)

These records reflect the time when the button text was still "強制重置", the options page still had 10 controls, and concurrency defaulted to 3. See the section above for the current state.

Loaded `dist` with Edge 159 headless (`--headless=new --load-extension=dist --remote-debugging-port=... --remote-allow-origins=*`) and inspected it over CDP:

- Service Worker registered successfully: manifest `Discord Auto Quest` v`1.0.0`, permissions `declarativeNetRequestWithHostAccess`, `scripting`, `storage`, hosts three Discord domains; `chrome.declarativeNetRequest.getEnabledRulesets()` returned `["ruleset_1","ruleset_2"]`.
- A mock `/quest-home` actually started a video quest and completed 3 API calls; the panel showed "全部任務已完成". A `QUEST_ERROR` structure failure showed "Discord 結構已變更" with `診斷：E_STRUCTURE_CHANGED`.
- A 429 mock showed "冷卻中 0:04" with the start button disabled; pressing "強制重置" kept the valid cooldown, and after the countdown it showed "冷卻結束，可重新開始" and re-enabled the button.
- A 401 mock showed "登入失效，已緊急停止" with `診斷：E_AUTH_FAILED`; after Force Reset the breaker remained and `safety.v1` was persisted (`breaker.code=E_AUTH_FAILED`, TTL 10 minutes).
- Panel ARIA: `.state-chip[role=status]`, `.summary[aria-live=polite]`; the footer had a "強制重置" button.
- Claim flow (collection-only QuestsStore): clicking the mock card updated `claimedAt`, and the panel went from "確認中…" to "已領取"; the card was clicked exactly once and never reverted to "立即領取".
- Options page: 10 controls; initial values `autoStart=true`, `autoEnroll=true`, `concurrency=3`, `logLevel=info`. After setting `autoStart` to `false` and `concurrency` to `4` and submitting, the status text read "已儲存。下次開始執行時套用。" and `settings.v1` in `chrome.storage.local` updated to `autoStart:false`, `concurrency:4`. (The title still used the old brand at that time; it was removed during the rename, see the re-verification above.)
- Intercepted `https://discord.com/quest-home` via CDP Fetch with mock HTML: the panel host `#discord-auto-quest-root`, open shadow root, `.panel`, and `.launcher` all appeared, proving on-demand background injection and panel mounting work in a real Chromium extension environment.
- On the same page, `navigator.userAgent` was `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9271 Chrome/152.0.7977.169 Electron/44.11.5 Safari/537.36`; `navigator.userAgentData` brands were `Not?A_Brand/24` and `Chromium/152`, with `platformVersion=10.0.26300`, `uaFullVersion=152.0.7977.169`, `architecture=x86`, `bitness=64`.
- After `history.pushState({}, '', '/channels/@me')` on the mock page, `#discord-auto-quest-root` was removed; after `history.pushState({}, '', '/quest-home')`, the panel remounted.

The above covers loading and lifecycle verification in a headless Chromium environment; it does not mean a real Discord login was used or real quest requests were sent. Branded Chrome headless ignores `--load-extension` (retried on 2026-12-27 with Chrome 159.0.8154.113 and it still did not load), so real Chrome still needs a manual load of `dist`.

## Real Discord manual acceptance (unverified)

These items must be checked manually in Chrome with a real signed-in account; unit tests and headless runs can't replace them:

1. After loading `dist`, the Service Worker has no errors; `chrome://extensions` shows v1.0.0 with only DNRWithHostAccess/scripting/storage permissions.
2. Open `https://discord.com/quest-home`: the panel appears in the bottom-right corner; the console has no unhandled errors; the Network tab's User-Agent and client hints match `desktop-profile.ts`.
3. Auto-start: with `autoStart=true` it starts after 3 seconds; with `autoStart=false` it doesn't start automatically; manual start/stop toggles correctly.
4. Four outcome messages: all completed, no quests, partial failure, and stopped midway; the toolbar badge `...`/`ZZZ`/`OK`/`!` stays in sync and is restored after the SW sleeps and wakes up.
5. Quest list: accepted, unaccepted (autoEnroll on/off), unsupported types, regional restrictions, and `enrollmentBlocked` states all display correctly.
6. Video quests: progress advances, speed ramps and caps, recovers after a 429, and "Claim now" appears on completion.
7. Desktop play / activity / stream heartbeats: progress updates from server responses; stream quests need a real live stream with viewers; stopping sends a terminal beat.
8. Manual claim: clicking "Claim now" finds the right card and presses Discord's button; a disabled button shows "Not ready"; a Discord captcha is not bypassed.
9. Quest access suspension / enrollment block: if the account is restricted, the panel shows "Quest access suspended" and stops sending requests; no enroll calls while blocked.
10. Options page: change the seven fields and save; they persist after refresh; the next run applies the new concurrency, video step interval, and logLevel.
11. Routing: navigate away from `/quest-home` via SPA navigation and return; the panel is removed and remounted with no leftover observer; after a page refresh the background re-injects automatically.
12. Multiple tabs: there is currently no cross-tab mutex; confirm this matches expectations.
13. Languages: switch English / Traditional Chinese / Simplified Chinese / Japanese in real Discord's Settings → Language; the panel switches within 1 second and status text (start, stop, cooling down, error) follows; an open options page switches too; it persists after refresh.
14. Branding and settings: the panel eyebrow reads `Boring Team` and the reset button reads "重製"; the options page has no video jitter, heartbeat interval, or heartbeat jitter fields, and concurrency accepts up to 10 with a default of 5.

## Manual acceptance risk note

Acceptance testing sends real automation requests and may trigger Discord risk controls or a Quest access suspension. Use an account whose risk you can accept, keep the default concurrency of 5, and watch the `[Discord Auto Quest]` console logs and Network 429 status.
