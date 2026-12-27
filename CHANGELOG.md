# Changelog

## 2026-12-27 — Panel branding and settings cleanup

- Unified the panel eyebrow `panelEyebrow` across all three locales as `Boring Team` (previously "任務助手" / `Quest helper`); the main title and extension name stay `Discord Auto Quest`.
- Shortened the reset button label: zh_TW "重製", zh_CN "重制", en `Reset`; the no-response message now matches ("請按重製" / `use Reset`).
- Removed three options from the settings page: video jitter, heartbeat interval (ms), and heartbeat jitter. The engine now uses fixed values of 0.15 / 20000 ms / 0.5 and no longer reads them from `settings.v1`; leftover fields in older stored settings are ignored.
- Changed `concurrency` to a 1–10 range with a default of 5.
- 87 keys per locale; `npm run check` passes 87 / 0 (the docs previously said 88 and have been corrected).

## 2026-12-27 — Renamed to Discord Auto Quest, UI language follows Discord

- Renamed every public-facing string to `Discord Auto Quest`: `appName` in the manifest and `_locales/*/messages.json`, the options title, the `[Discord Auto Quest]` console prefix, `discord-auto-quest` in `package.json` / `package-lock.json`, and the release zip `release/Discord-Auto-Quest-v1.0.0.zip`. The old zip was moved into `backup-v1.0.0-min-20261207/`.
- Renamed internal identifiers to match: `PAGE_MESSAGE_PREFIX` = `DISCORD_AUTO_QUEST`, Web Lock `discord-auto-quest-engine`, dataset `discordAutoQuestClaim`, and panel host id `discord-auto-quest-root`.
- The UI now follows Discord's page language: `src/shared/i18n.ts` reads the `locale` cookie → `documentElement.lang` → `navigator.language` → `en`; `zh-Hant` / `zh-TW` / `zh-HK` → `zh_TW`, `zh-Hans` / `zh-CN` / `zh-SG` → `zh_CN`, and other languages (including `ja`) → English. `chrome.i18n.getUILanguage()` is no longer used to choose the panel language.
- The panel compares locale every second; after switching languages in Discord it remounts the Shadow DOM and swaps the current status label to the new language. The detected locale is written to `uiLocale.v1` in `chrome.storage.local`.
- The options page now uses `data-i18n` in three languages (29 strings, including the `{error}` placeholder for error messages). It prefers `uiLocale.v1` and falls back to the browser UI language; `chrome.storage.onChanged` switches languages live.
- 87 keys per locale; tests added for Discord locale following, language tag normalization, and brand name checks, and panel-lifecycle now covers live switching en-US → zh-TW → zh-CN. `npm run check` passes 87 / 0.

## v1.0.0 — 2026-12-26 (final stable)

### Highlights

- Chrome / Edge Manifest V3 extension, minimum Chrome 111; permissions stay `declarativeNetRequestWithHostAccess`, `scripting`, `storage`.
- Manual claim flow: locates and clicks Discord's claim button on the quest card, then confirms via `claimedAt` from QuestsStore; supports `getQuest`, `getQuests`, `.quests` collection, wrapped `.quest`, and numeric timestamps.
- Safety: global 429 gate with a hard `Retry-After` floor, a 3-retry cap with a cooldown countdown; 401 / 403 / restricted Quest access / account anomaly trips the circuit breaker on first occurrence; timeout in-flight latch with a 3-timeout streak stop.
- Lifecycle: single-run Web Lock, background `safety.v1` persistence and cross-tab broadcast, 8-second no-response watchdog, 90-second stale lock, and a Reset escape button.
- Diagnostic codes: `E_NOT_ACCEPTED`, `E_NOT_QUEST_HOME`, `E_STRUCTURE_CHANGED`, `E_NETWORK_TIMEOUT`, `E_RATE_LIMITED`, `E_AUTH_FAILED`, `E_FORBIDDEN`, `E_QUEST_RESTRICTED`, `E_ACCOUNT_ANOMALY`, `E_BUSY`, `E_NO_RESPONSE`, `E_UNKNOWN`.
- Version unified at `1.0.0` (manifest uses plain `1.0.0`, UI shows `v1.0.0`); dead code and unused exports left over from fixed settings were removed.

### Install steps

1. Extract `release/Discord-Auto-Quest-v1.0.0.zip` and confirm `manifest.json` is directly in the root folder.
2. In Chrome or Edge, open `chrome://extensions` or `edge://extensions`, enable Developer mode, click "Load unpacked", and select the extracted folder.
3. Open a signed-in Discord `/quest-home`; once the panel appears in the bottom-right corner, it's ready. After updating, reload the extension and refresh the page.

### 429 / failure troubleshooting

| Symptom | Panel message | What to do |
|---|---|---|
| 429 rate limit | "Cooling down m:ss" / `E_RATE_LIMITED`, start button disabled | Wait for the countdown, then press start manually; Reset keeps a valid cooldown, so don't try to bypass it with Reset. |
| 401 / session expired | "Session expired; emergency stop" / `E_AUTH_FAILED` | Sign in again and check that the account is in good standing; breaker TTL is 10 minutes and Reset keeps a valid breaker. |
| 403 / request rejected | "Request rejected; emergency stop" / `E_FORBIDDEN` | Check the account and Quest permissions, then start manually after the breaker TTL. |
| Quest access restricted | "Quest access restricted; emergency stop" / `E_QUEST_RESTRICTED` | Check your status in the official Discord UI; don't keep retrying. |
| Account anomaly signal | "Account anomaly signal; emergency stop" / `E_ACCOUNT_ANOMALY` | Stop automation immediately and check the account status first. |
| Discord structure changed | "Discord structure changed" / `E_STRUCTURE_CHANGED` | Refresh `/quest-home`, check the `[Discord Auto Quest]` console logs, update the extension, then start manually. |
| Network timeout | "Network timeout" / `E_NETWORK_TIMEOUT` | Check your network and VPN, then retry after the breaker TTL. |
| Engine not responding | "Engine not responding; use Reset" / `E_NO_RESPONSE` | Press Reset, confirm you're on `/quest-home`, then press start again; don't click repeatedly. |
| Another tab is running | "Another tab is already running" / `E_BUSY` | Close the other `/quest-home` tab, or stop/reset the original tab first. |

### Verification

- `npm run check`: typecheck and all 87 native Node tests pass.
- Build output `dist/` has no source maps, and the extracted release zip has `manifest.json` directly in its root.
