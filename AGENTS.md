# AGENTS.md — opencode-zdr-indicator

Guidance for agents working on this OpenCode plugin (`D:\SourceCode\OpenCode Plugins\opencode_zdr_indicator`) with server, Desktop GUI, and TUI parts. Read `REQUIREMENTS.md` for the product contract. `README.md` is the user-facing overview (features, TUI/Desktop installation, local development, and `screenshots/`); keep it in sync when changing user-visible behavior, exports, installation steps, or dev commands.

## What this is

A single npm package with three parts:

- **Server** (`src/index.ts`, `src/rpc.ts`, export `.` / `./rpc`) — `zdr-indicator` plugin that caches the live OpenCode Go model list, OpenCode Console/Zen catalog + Privacy policy, and OpenRouter ZDR endpoint policies and serves ZDR/training classification through RPC `zdr-indicator.lookup`.
- **GUI** (`gui/plugin.toml`, `gui/init.ts`, `gui/icons/shield.svg`, export `./gui-experimental`) — OpenCode Desktop window half (contract `1.22`). Contributes:
  - one **composer pill** (`ctx.AddComposerPill`, `order: 100`) showing `ZDR`, or for non-ZDR models `Non-ZDR: No Training` / `Non-ZDR: Training`, for the active composer's model, with an on-click detail popover (`renderMenu`);
  - **model-picker badges** (`Models.SetBadges`, ZDR status only) on every catalog model;
  - a refresh command (`mod+shift+z`, slash `/zdr`).
- **TUI** (`src/tui.tsx`, export `./tui`) — OpenCode TUI plugin using `@opencode/plugin/tui` + `@opentui/solid` JSX. Contributes:
  - a **status pill** `● <label>` appended to the `prompt.footer.status` slot, clickable to open the details dialog;
  - `/zdr` slash command + `ZDR: Show model data policy` / `ZDR: Refresh status` palette commands;
  - same labels/tones as the Desktop pill (no model-picker badges or hover; TUI has no such API).

The plugin is loaded globally from `C:\Users\Gurpreet\.config\opencode\opencode.jsonc` (`plugins: ["D:\\SourceCode\\OpenCode Plugins\\opencode_zdr_indicator"]`). Desktop picks up the GUI half and the TUI picks up the `./tui` part from the same server plugin list; the server half comes from the package entry. Keep the GUI/server parts unchanged when working on TUI. Do not add a project-level `opencode.jsonc` with `"."` — that caused duplicate/failed install attempts.

Runtime modules come from the OpenCode host (`@opencode/plugin`, `effect`, plus TUI peers `@opentui/core`, `@opentui/solid`, `solid-js` and GUI host modules). The package has no runtime `dependencies`: `@opencode/plugin` and the TUI peers are in `devDependencies` for local typecheck/bundling/tests, and also declared as optional `peerDependencies` (with `peerDependenciesMeta.optional`) to document host requirements without making consumer installs pull them. A fresh clone needs `npm ci` for local checks; installed plugins get only `files` (`src`, `gui`) with no dependency tree. `tsconfig.tui.json` compiles `src/tui.tsx` with `jsx: preserve`, `jsxImportSource: "@opentui/solid"`.

## Toolchain and verification (Windows)

Run from the repo root. `pwsh` is the shell; paths use Windows syntax. After a fresh clone/removing `node_modules`, run `npm ci` first (all tooling is in `devDependencies`).

```powershell
# Typechecks (all three must exit 0)
.\node_modules\.bin\tsc.cmd --noEmit -p tsconfig.json          # server
.\node_modules\.bin\tsc.cmd --noEmit -p gui/tsconfig.json      # GUI (inherits gui-experimental tsconfig)

# Bundle check (must exit 0; catches syntax/TS lowering issues)
.\node_modules\.bin\esbuild.cmd gui/init.ts --bundle --loader:.ts=ts `
  --external:@opencode/plugin --external:@opencode/ui --outfile=$env:TEMP\zdr-gui-check.js

# TUI typecheck + bundle check
.\node_modules\.bin\tsc.cmd --noEmit -p tsconfig.tui.json
.\node_modules\.bin\esbuild.cmd src/tui.tsx --bundle --loader:.tsx=tsx --format=esm `
  --jsx=automatic --jsx-import-source=@opentui/solid `
  --external:@opencode/plugin/tui --external:solid-js --external:@opentui/core --external:@opentui/solid `
  --outfile=$env:TEMP\zdr-tui-check.js
```

Runtime checks against the live service:

```powershell
opencode api get /api/info
opencode api get /api/plugin                                   # expect zdr-indicator active, features server+tui+rpc+gui
opencode api get "/api/plugin/gui?id=zdr-indicator"            # GUI manifest resolves
opencode api post /api/rpc/zdr-indicator/lookup --data '{"input":{"models":[{"providerID":"opencode-go","modelID":"deepseek-v4.1-flash"}]}}'
```

The HTTP RPC route requires the `{"input": {...}}` envelope and replies `{"output": {...}}`. The GUI's `Server.RpcAsync` handles the envelope, but its reply is still wrapped — unwrap `json.output` (see GUI gotchas).

Unit-style checks live in-repo: `test/server.test.ts` (Go + Console/Zen server/RPC classification, caching, errors), `test/openrouter.test.ts` (OpenRouter tiers, account policy, keyless/stale behavior), `test/gui.test.ts` (mocked Desktop composer pill, delayed RPC responses, badge expiry), and `test/tui.test.ts` (mocked TUI setup, commands, model-switch state, staleness; run with `bun --conditions=browser run test/tui.test.ts` so Solid effects execute). Run all with `npm test`. Extend these when changing logic rather than keeping ad-hoc temp scripts.

Releases are scaffolded in `.github/workflows/publish.yml`: tag-gated (`v*`), version-checked against `package.json` and `gui/plugin.toml`, packed to an artifact, and published only when the repository variable `NPM_PUBLISH` is `"true"` (npm trusted publishing / OIDC with `--provenance`; `NPM_TOKEN` fallback). See README "Releasing".

## OpenCode Desktop GUI API gotchas (learned the hard way)

These are the actual failure modes encountered while bringing the pill up; do not regress them:

1. **`RpcAsync` response shape** — `Server.RpcAsync(RPC_ID, method, input, { server: "local", timeout: 60 })` resolves `{ ok, status, json, error }` where `json` is `{ output: <method output> }`. Read `json.output` (accept both wrapped and bare shapes defensively).
2. **`Server.OnEvent` needs concrete event types** — `"session."` is not a valid type; subscribe to `"session.updated"` / `"session.model.selected"` (check the `/api/event` enum in OpenAPI). Wrap every `.Connect` in try/catch: if setup throws, the host rolls back *all* contributions (the pill vanishes, not just the subscription).
3. **Slot order is not shared across plugins** — `order` on `AddSlot`/`AddComposerPill`/… only orders within your own plugin for the same slot. `window.bottom` slots stack **one plugin per row** by host design; hiding a plugin's node there still leaves its row. The composer pill row *is* shared (quota's pill sits there via `ComposerPill`), which is why the pill lives there, not in `window.bottom` or the titlebar.
   - **Composer pills have no hover tooltip** — `ComposerPillView.title` becomes the chip's accessible label only (no `help`). Put verdict/detail content in a click popover via `renderMenu(view, props) => UiNode` (use `ui.col`/`ui.text`/`ui.button`; note container padding is `pad`, not `p`, and `View.Handler` wraps callbacks). Clicking a pill with `renderMenu` opens the popover instead of running `run`; refresh from a button inside it (closing with `Popover.Close()`) or the `/zdr` command.
   - **The pill popover card width is host-fixed** — `overlays.rs` wraps `renderMenu` content in a `320 pt` card (`w(320.0)`, `padding 4.5`); the plugin cannot widen it. Size content to fit that width (wrapping text, body 13 pt / heading 15 pt, inner `pad: 10`, `gap: 8`); more/larger content grows the card vertically only. Host source: `packages/desktop/apps/desktop/src/plugin_host/ui/overlays.rs` (`popover_view_impl`).
4. **Custom icons** — `icon: "zdr-indicator:shield"` resolves to `gui/icons/shield.svg`; bare names would need the host to know them. Every `.svg` used must be present in the GUI folder.
5. **Session record lags model picks** — `Sessions.Get(id).providerId/modelId` reflects the committed session model, which lags the composer's pending selection. The pill must resolve `Composer.Model()` **first**, session as fallback; the refresh signature should include both so external model changes still re-lookup.
6. **`show`/`render`/`match` must be synchronous** — no awaits. Async work goes through `task.spawn`, `setInterval`, or event callbacks (`task.wait` is allowed inside async tasks; avoid `task.defer` from inside sync render callbacks).
7. **No model-changed signal in the GUI API** — `Composer.Model()` has no change signal. Poll every 30s (`setInterval(() => void refresh(), POLL_MS)`) in addition to `Models.Changed`, `Sessions.Changed`, `Server.OnEvent("session.model.selected")`, `Server.Connected`. Data changes quickly, so the GUI **forces** a fresh lookup on app launch (`lastModelKey` unset / initial `refresh(true)`), on **every model switch** (`effectiveForce = force || modelKey !== lastModelKey`), and on **wake/return**; the server's `force: true` bypasses its 5-minute caches for both Go and OpenRouter. Wake/return logic (`refreshIfStale`, gated by `lastVerifiedAt` / `STALE_AFTER_MS = 5 min`, retry throttled by `MIN_FORCE_GAP_MS = 10s`):
   - `ctx.FocusChanged(true)`, `App.VisibilityChanged(true)`, `Composer.FocusChanged(true)`, `Composer.TextChanged` (first interaction), and `Server.Connected(true)` call `refreshIfStale()`.
   - The 30s poll compares `Date.now() - lastTickAt`; a gap > `MISSED_TICK_MS` (75s, ≥2 missed ticks) means sleep/suspend → `refresh(true)`.
   - `lastVerifiedAt` advances only for fresh, error-free responses. A failed lookup with no previous result renders `ZDR: Unavailable` (danger); stale responses and failures over last-known data show `ZDR ?` (warning) even within the TTL when the last-known verdict was green/yellow — a red last-known verdict stays red with the error note. The popover retains the previous timestamp and available details. Forced stale revalidation shows `ZDR: Checking…`.
8. **`Models.SetBadges`** replaces this plugin's badges wholesale — call it with the full list each refresh, with `critical: true` for non-ZDR so the badge shows in danger ink. The server returns worst-case flags for unknown models (`zdr: false, training: true, known: false, basis: "unknown"`), but the GUI deliberately renders them as `ZDR: Unknown` (danger/red) instead of asserting Non-ZDR — model-picker badges still say Non-ZDR for them (no unknown badge style exists). OpenRouter models are only classified in detail when listed in the request's `focus` (the active model); other OpenRouter catalog entries stay `unknown` so the server doesn't call `/endpoints` for the whole catalog.
9. **`plugin.toml`** must declare every privileged capability used. Currently only `server-rpc` (the pill calls `Server.RpcAsync`). `contract = "1.22"`. Changing any file in the GUI folder changes its SHA-256 and triggers a re-approval prompt in Desktop — expected.
10. **Renderer has no log file on this Desktop build** — no EBWebView/log directory for the app. Diagnose via `%APPDATA%\rune-opencode.stable\opencode.sqlite` (`plugin_trust` table shows the approved hash; `plugin` table lists enabled state), `%USERPROFILE%\.local\share\opencode\log\opencode.log` for server-side events, and the UI itself (error text surfaces in the pill's accessible `title` and the detail popover / `statusError`). Backup/copy the sqlite (+wal) before reading; do not edit it.

## TUI notes (`src/tui.tsx`)

- `Plugin.define({ id: "zdr-indicator.tui", setup(context) })`; wrap reactive setup in `createRoot(dispose => ...)`, return cleanup that clears the interval, unregisters the slot and disposes the root.
- RPC: `const rpc = context.client.rpc(ZdrIndicator)` (import `ZdrIndicator` from `./rpc.js`); `await rpc.lookup({ force, models: [ref], focus: [ref] })` resolves the `LookupOutput` output directly (not `{ output }` — that wrapper is only HTTP / Desktop `RpcAsync`).
- Model state: `context.ui.model.current()` → `{ providerID, modelID, variant? } | undefined`, reactive inside Solid computations. `ensureModelRefresh()` + `createEffect` forces refresh on launch and every model switch; an explicit initial `ensureModelRefresh()` call covers hosts/lifecycles where effects flush late.
- Slot: `context.ui.slot({ append: "prompt.footer.status", render: (input) => <Pill input={input} /> })`; `SlotMap["prompt.footer.status"]` from `@opencode/plugin/tui/context` gives the input type (`PromptFooterInput` itself is not exported). Clicking the pill opens a dialog via `context.ui.dialog.show(() => <box>…</box>)` (hide/no-op in shell mode); details use the same label/tone/detail logic as Desktop (duplicated in TUI formatters).
- Commands: `context.keymap.layer(() => ({ mode: "global", commands: [...] }))` — palette commands and slash `{ name: "zdr" }`.
- Freshness in TUI: 30s `setInterval` poll, timer gap > 75s (sleep/suspend) → forced refresh, pill click/`zdr` command forces or refreshes if stale; no Desktop focus/visibility signals exist in the TUI API. `staleNow` is a `createMemo` driven by a `clock` signal updated each tick; staleness falls back to the last lookup time so results without a policy source (`basis: "openai"`, `verifiedAt: 0`) still expire and force on click. `checkingKey` (signal) is set on model switches while the forced lookup is in flight so the pill shows `ZDR: Checking…` instead of `ZDR …` / a prior result, then cleared in `finally`.
- Limitations: no model-picker badges API, no hover/tooltip, no composer pill row; TUI telemetry/typings live in `@opencode/plugin/tui`; no capability manifest needed.

## Server design notes

- Source list: `https://opencode.ai/inference/go/v1/models` (public JSON, no auth). Each entry has `id` and `go.zdr`, `go.training` (plus other `go` fields). Fetch with a 10s `AbortSignal.timeout`.
- **OpenCode Console / Zen models (`providerID === "opencode"`, free + paid):**
  - Catalog: `GET https://opencode.ai/inference/v1/models` (public JSON, ~184 KB; 15s timeout) → `id`, `name`, `canonical_id`. Includes all 144 Console entries (chat, image, video, embeddings, decision, speech, transcription) and free models (`big-pickle`, `*-free`, etc.).
  - Policy: `GET https://opencode.ai/docs/zen.md` (markdown content negotiation; ~68 KB) → `## Privacy` section. Base rule: all models are zero-retention and not used for training, with exceptions listed as `- Label: text`. Any exception disables ZDR. `training: true` only when the exception text indicates data is used to improve/train (`/(improve|train)/` after excluding explicit "not used for training"/"no data training"/"not used to train" wording); retention-only exceptions keep `training: false`.
  - Exception routing: label normalization strips trailing `(parenthetical)`, lowercases, collapses non-alphanumerics to spaces. Bullets matching `/^(openai|anthropic|google|xai|mistral) apis?/` go to `byProvider` (`openai`, `anthropic`, `google`, `xai`, `mistral`); `Batches` is skipped; all other labels go to `byName`.
  - Resolution per catalog model: name exception first; then provider API exception derived from `canonical_id` author prefix (`openai/*`, `anthropic/*`, `google/*`, `xai/*`/`x-ai/*`/`spacexsi/*`, `mistral/*`, with id-prefix fallback when `canonical_id` is absent); if a mapped provider has no parsed exception the model stays `unknown` (fail-safe); otherwise base policy. Results: `zdr`/`training` from verdict, `known: true`, `basis: "opencode"`.
  - Live examples: ZDR/no-training — DeepSeek free + paid, Hy4 free, MiMo free, Jev, GLM, Kimi, Qwen, MiniMax, Muse Spark/Wonder/Ember 1.0, Amazon Ergo, seedance, embeddings/speech; Non-ZDR/no-training — Muse Ember 1.1 + 1.1 Free, SubQ Savant 1.4 Free, Seedream 5.5, all OpenAI (`gpt-*`, embeddings, whisper, images, live, transcribe), Anthropic (`claude-*`), Google (`gemini-*`, Veo, Nano Banana), xAI (`grok-*`), Mistral (`mistral-*`, Codestral, Voxtral) models; Non-ZDR/training — Big Pickle, Flint 1.1 Free, Iceman Free, Nemotron free.
  - Both URLs are fetched together, cached 5 min (`ZEN_FETCH_TIMEOUT_MS = 15s`), last-good retained on failure with error `OpenCode Console: ...`, `force: true` bypasses. Only fetched when the lookup's `models` include `providerID === "opencode"`. `stale` includes this cache. Source line in popovers: `opencode.ai/docs/zen (OpenCode Console models)`.
- Only OpenCode Go, OpenCode Console/Zen, and OpenRouter are classified. Any other provider or unknown id has no data source and renders **ZDR: Unknown** (red).
- Cache: 5-minute TTL (`CACHE_TTL_MS`), in-flight dedupe, last-good cache retained on fetch failure with `error` surfaced, `stale` computed from TTL/error. `force: true` bypasses caches and refetches.
- **OpenRouter source:**
  - `GET https://openrouter.ai/api/v1/endpoints/zdr` (public, ~1.2 MB JSON; 25s timeout) → rows `{ model_id, tag, safety_retention }`; cached by `model_id` → `tag` → `{ safetyRetention }`.
  - `GET https://openrouter.ai/api/v1/models/{author}/{slug}/endpoints` (public, per focused model, lazy, cached per model) → its endpoint `tag`s.
  - Tier rules mirroring OpenRouter docs: tag in ZDR list with `safety_retention: false` → strict ZDR; in list with `safety_retention: true` → Safety Retention (retention for abuse monitoring, **no training**); absent from list → Retention & Training (OpenRouter's conservative rule).
  - **Account policy** (authenticated, focused OpenRouter models only): `GET https://openrouter.ai/api/v1/key` → `data_policy.{zdr_required.{anthropic,openai,google,xai,other}, free_model_training_disabled, paid_model_training_disabled}`. Key resolution (never logged): `OPENROUTER_API_KEY` → active credential from `opencode auth export openrouter` (10s timeout) → `auth.json` only if all executable candidates return `ENOENT`. A non-zero CLI exit (e.g. the integration is not connected) is a normal no-credential state, not an error. Exports without an `active` marker resolve only when they contain exactly one usable credential; ambiguous exports stay keyless. Sanitize export failures. Cache policies for 5 min; forced checks resolve the credential again. On 401/403 retry once if the key changed. Clear restrictions on disconnect or failed verification. Failed verification uses model-level classification with an error and retries next lookup. `allow_safety_retention_*` is not exposed by `/key` — treat Safety Retention as possibly allowed (conservative).
  - Group mapping: `anthropic/*` → anthropic, `openai/*` → openai, `google/*` → google, `x-ai/*`/`xai/*`/`spacexsi/*` → xai, else other. Free tier: model id ends `:free` → free flag, else paid flag.
  - Effective eligibility when `zdrEnforced` or `trainingDisabled`: Retention & Training endpoints are excluded. Remaining = strict ZDR + Safety Retention. If remaining is 0 → `unavailable: true` (GUI **ZDR: Unavailable**). If any Safety Retention remains → `zdr:false, training:false` (Non-ZDR: No Training; conservative because ZDR-enforced safety retention may be allowed). If only strict ZDR remains → `zdr:true, training:false` (**ZDR**). Without constraints: all endpoints strict ZDR → ZDR; no training endpoints → No Training; any training endpoint → Non-ZDR: Training; no data → unknown. Results carry `basis: "openrouter"`, `endpointCounts { total, strictZdr, safetyRetention, training }`, optional `unavailable: true`, optional `account { zdrEnforced, trainingDisabled, group, modelTier }`.
  - **Yellow state:** when `account.zdrEnforced === true` and the result is known non-ZDR with `training: false` and `endpointCounts.safetyRetention > 0` (ZDR enforced + Safety Retention + No Training), the pill keeps label `Non-ZDR: No Training` but uses warning/yellow tone instead of danger. Other known Non-ZDR results stay red; Unknown and Unavailable stay red; stale/revalidating states use warning/yellow (`ZDR: Checking…`, or `ZDR ?` over a green/yellow last-known verdict — a red last-known verdict stays red).
- Classification rules (do not silently broaden):
  - Go: `zdr === true` only when `providerID === "opencode-go"` and the model id is in the Go list with `go.zdr === true` (case-insensitive model id lookup). Unknown Go ids → `zdr:false, training:true, known:false, basis:"unknown"` (GUI: **ZDR: Unknown**).
  - Go `training === false` (renders `No Training`) only when `providerID === "opencode-go"` and the entry explicitly has `go.training === false`; `go.training === true` → `training: true` (Training).
  - OpenCode Console/Zen (`providerID === "opencode"`): every catalog model (free + paid) is classified (`basis: "opencode"`). Exception resolution is model display-name exception → upstream provider API exception (OpenAI/Anthropic/Google/xAI/Mistral from `canonical_id`) → base zero-retention/no-training. Exception bullets with explicit no-training wording or retention-only text stay `training:false`; bullets mentioning improve/train are `training:true`. Catalog misses, unknown ids and mapped providers lacking a parsed exception stay `unknown`.
  - Everything else (providers without published policy data, unknown ids) → `unknown` (GUI: **ZDR: Unknown**).
  - Pill label: `ZDR` when `zdr === true` (no training suffix); `Non-ZDR: Training` or `Non-ZDR: No Training` when `known === true` and `zdr === false` (Go, Console/Zen or OpenRouter); `ZDR: Unavailable` when `unavailable === true` (account policy excludes every endpoint) or when the lookup failed with no previous result for the model; `ZDR: Unknown` when `known === false`; `ZDR: Checking…` / `ZDR ?` when stale/revalidating. Tone: `success` when ZDR; `danger` for known Non-ZDR, Unknown, and Unavailable (including a failed lookup with no previous result) except the Safety Retention yellow case (warning); `warning` for stale/revalidating states (`ZDR: Checking…`, and `ZDR ?` when a stale refresh fails over a green/yellow last-known verdict — a red last-known verdict stays red); the detail popover omits the Training section for ZDR models and shows a single Status section for Unknown/Unavailable.
- RPC contract (`src/rpc.ts`): `lookup` takes `{ force?: boolean, models: [{ providerID, modelID }], focus?: [{ providerID, modelID }] }` and returns `{ fetchedAt, stale, error, results: [{ providerID, modelID, zdr, training, known, basis: "go" | "openrouter" | "opencode" | "unknown", endpointCounts?: { total, strictZdr, safetyRetention, training }, unavailable?: boolean, account?: { zdrEnforced, trainingDisabled, group, modelTier } }] }`. `focus` names the active model; only focused OpenRouter models get per-model endpoint and account-policy lookups. Tests/consumers import it via `opencode-zdr-indicator/rpc`. Changing the schema requires updating the GUI caller.
- Server plugin `setup` returns a cleanup that disposes the RPC registration; keep it.

## GUI refresh flow

`refresh(force)`:
1. Guard re-entrancy (`refreshing`/`queued`/`queuedForce`), record `lastAttemptAt`.
2. Resolve `currentModelRef()` (`Composer.Model()` first, routed session fallback). `switched = modelKey !== "" && modelKey !== lastModelKey`; `effectiveForce = force || switched`. Initial load calls `refresh(true)` and `lastModelKey` is unset, so app launch and every model switch force a fresh server check. `lastModelKey` is updated only after a successful lookup.
   - On a model switch (previous `lastModelKey` set), record `checkingModelKey = modelKey` synchronously before the RPC and refresh the pill (`beginChecking`; also set when a switch arrives while a refresh is already in flight and gets queued) so `show` renders `ZDR: Checking…` (warning) instead of a cached placeholder from the prior lookup (`resultsByKey` contains `known: false, basis: "unknown"` for non-focused OpenRouter catalog entries). `resultFor`/`zdrDetail`/`trainingDetail` treat that key as pending in the popover too. `checkingModelKey` is cleared in `finally`; TUI mirrors this with `checkingKey`.
3. If `effectiveForce` while existing results are stale (`dataIsStale()`), set `revalidating = true`, fire `changed` + `pill.Refresh()` immediately so the pill shows `ZDR: Checking…`.
4. Compute signature = composer model + routed session model + every `Models.List()` key. Skip if `!effectiveForce`, unchanged, and < `RELOOKUP_MS` (5 min).
5. `Server.RpcAsync("zdr-indicator", "lookup", { force: effectiveForce, models, focus }, { server: "local", timeout: 60 })`, unwrap output; `focus` contains the active model so OpenRouter endpoint checks are scoped to it.
6. Use each result's `policyError` and `verifiedAt` (oldest contributing check, zero when unavailable). Keep the previous model-specific time on failure. Cache hits preserve expiry. Omit failed entries from `Models.SetBadges(...)`, clear badges on RPC failure, and store `resultsByKey` for the pill and popover.
7. `finally`: clear `refreshing`/`revalidating`, start a queued refresh before repainting, and preserve the pending selection through rapid switches including A → B → A.

The pill calls `resolveModel(sessionId)`, `zdrDetail()` / `trainingDetail()` (provider- and account-aware for Go, OpenCode Console/Zen and OpenRouter), `statusNoteLines()` for `Last verified <time>` / stale / error notes, and `detailPopover(view, props)` for the click popover (adds an `Account:` line, the OpenRouter endpoint tier breakdown, the `or-zdr-if-enabled` availability line — strict ZDR endpoints exist? — and source line for `basis === "openrouter"` or `"opencode"`). For `unavailable` results the pill shows `ZDR: Unavailable` (danger) and the popover shows a single Status section explaining why no endpoint is eligible. Stale revalidation shows `ZDR: Checking…`; a failed stale refresh shows `ZDR ?` with last-known details only when the last-known verdict was green/yellow — a red last-known verdict stays red with the error note.

