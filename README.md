# OpenCode ZDR Indicator

<a href="https://opencode.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://opencode.ai/brand/badges/opencode-built-with-a-dark-20.svg">
    <img alt="Built with OpenCode" src="https://opencode.ai/brand/badges/opencode-built-with-a-light-20.svg" height="20">
  </picture>
</a>
<a href="https://opencode.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://opencode.ai/brand/badges/opencode-works-with-a-dark-20.svg">
    <img alt="Works with OpenCode" src="https://opencode.ai/brand/badges/opencode-works-with-a-light-20.svg" height="20">
  </picture>
</a>
<br>
<br>

An OpenCode plugin that shows, at a glance, whether the model you are chatting with runs under **zero data retention (ZDR)** and whether your data may be used for **training**.

It works in both **OpenCode Desktop** (GUI) and the **OpenCode TUI**, using a single plugin entry. A server half fetches and classifies published provider data, and the GUI/TUI halves display the verdict as a pill next to your composer, with a click-through detail view.

| OpenCode Desktop | OpenCode TUI |
| --- | --- |
| ![Desktop composer pill cycling through ZDR, Non-ZDR: No Training, and Non-ZDR: Training](https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/desktop-zdr-states.png) | ![TUI footer pill cycling through ZDR, Non-ZDR: No Training, and Non-ZDR: Training](https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/tui-zdr-states.png) |

## Features

- **Composer pill (Desktop)** / **footer status pill (TUI)** for the currently selected model, showing its ZDR/training verdict in a color-coded tone. See [Pill states](#pill-states) for every label and its meaning.
- **Click the pill** for a detail popover (Desktop) or dialog (TUI). It shows the model, ZDR and Training sections (or a single Status section for Unknown/Unavailable models), OpenRouter account policy and endpoint tier breakdown where relevant, the policy source, last-verified time, and a **Refresh status** action.
- **Model-picker badges (Desktop only)**: the picker shows **ZDR** or **Non-ZDR**. When a refresh starts, expired badges disappear while fresh badges stay visible. A failed policy check hides affected badges until recovery. A failed RPC clears all badges.
- **Commands**: `/zdr` slash command, plus `ZDR Indicator: Refresh status` (Desktop keybind `mod+shift+z`) and `ZDR: Show model data policy` / `ZDR: Refresh status` (TUI command palette). All force a fresh lookup.
- **Freshness**: the status is force-checked on app launch, on every model switch, and after sleep/suspend wake-up; a 30s poll runs in the background. Server responses are cached for 5 minutes.
- **No runtime dependencies**: `@opencode/plugin`, TUI, and GUI host modules are all provided by OpenCode.

## Pill states

These are all possible pill states, rendered at the same scale on a shared transparent canvas (colored shield icon + label) so every pill displays at the same height, and auto-sized to fit the pill column. The TUI uses the same labels, tones, and rules, shown as `● <label>` in its footer status row. Tones are green for success, red for danger, yellow for warning, and gray for neutral.

| Pill | Meaning |
| :---: | :--- |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/zdr.png" alt="ZDR pill" width="100%"> | **ZDR** (green, success). The selected model runs with zero data retention. This is an OpenCode Go model with `go.zdr === true`, an OpenCode Console/Zen model under the base zero-retention policy, or an OpenRouter model whose entire endpoint set is strict ZDR **or** where account policy (ZDR enforced for the model's group, or training disabled for its free/paid tier) excludes every non-ZDR endpoint and only strict ZDR endpoints remain eligible. For example, an OpenRouter model with 2 strict ZDR and 3 Retention & Training endpoints shows **ZDR** when your account enforces ZDR, because only the 2 ZDR providers can be routed to. ZDR models show no training breakdown. |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/non-zdr-no-training.png" alt="Non-ZDR: No Training pill (red)" width="100%"> | **Non-ZDR: No Training** (red, danger). The model is known not to be ZDR, logs may be retained, but data is not used for training. Applies to Go models with `go.training === false`, Console/Zen models whose Privacy exception is retention-only or explicitly excludes training, and OpenRouter models with at least one Safety Retention endpoint and no Retention & Training endpoint when account ZDR is not enforced (including when only training is disabled by account policy). |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/non-zdr-no-training-safety-retention.png" alt="Non-ZDR: No Training pill (yellow)" width="100%"> | **Non-ZDR: No Training** (yellow, warning). The same label as the red case, but with a key account-policy difference: it is an OpenRouter model when your account enforces ZDR for the model's group (so OpenRouter excludes Retention & Training endpoints from routing) and at least one remaining endpoint uses Safety Retention (retention for abuse/safety monitoring, no training). This applies even when some providers are strict ZDR — for example 2 strict ZDR + 1 Safety Retention + 2 Retention & Training ends up yellow (not green), because in [OpenRouter privacy settings](https://openrouter.ai/settings/privacy) the ZDR-enforced choice can be either **ZDR only** or **Allow Safety Retention** (default: self-serve accounts allow Safety Retention; enterprise accounts use ZDR only), and `/api/v1/key` does not expose that choice. If your account is set to **ZDR only**, OpenRouter actually excludes Safety Retention endpoints too, so routing is strict ZDR when a strict ZDR endpoint exists — but the plugin cannot verify that and keeps the conservative yellow warning. If you see yellow, open [OpenRouter privacy settings](https://openrouter.ai/settings/privacy): choose **ZDR only** to exclude Safety Retention endpoints (some models may become unavailable), or **Allow Safety Retention** to keep them eligible. If the eligible set is strictly ZDR with no Safety Retention endpoints, the pill turns green **ZDR**. The label stays the same; only the tone changes to yellow. |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/non-zdr-training.png" alt="Non-ZDR: Training pill" width="100%"> | **Non-ZDR: Training** (red, danger). The model is known not to be ZDR, and logs may be retained and/or data may be used for training. Applies to Go models without ZDR where training is allowed, Console/Zen models whose Privacy exception mentions training/improvement, and OpenRouter models with any Retention & Training endpoint when no account constraint excludes it (with ZDR enforced or training disabled, those endpoints are excluded instead — see **ZDR**, yellow **Non-ZDR: No Training**, and **ZDR: Unavailable**). |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/zdr-unavailable.png" alt="ZDR: Unavailable pill" width="100%"> | **ZDR: Unavailable** (red, danger). Either your OpenRouter account policy (ZDR required for the model's group, or training disabled for its free/paid tier) excludes every endpoint of the model — requests will fail or route nowhere under that policy — or the model's lookup failed and no previous verdict exists for it; the detail view shows the error. |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/zdr-unknown.png" alt="ZDR: Unknown pill" width="100%"> | **ZDR: Unknown** (red, danger). No published policy source covers this model or provider (for example an unknown model id or a provider without policy data), or the model is a non-focused OpenRouter catalog entry. No ZDR or training claim is made. |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/zdr-pending.png" alt="ZDR … pill" width="100%"> | **ZDR …** (neutral). Initial state while the first lookup for the selected model is still in flight. |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/zdr-checking.png" alt="ZDR: Checking… pill" width="100%"> | **ZDR: Checking…** (yellow, warning). A fresh lookup is in progress because existing results are stale (for example after wake-up from sleep/suspend) or because the model just switched — on a model switch the pill shows this while fetching instead of a placeholder `ZDR: Unknown` from a prior non-focused OpenRouter catalog lookup. |
| <img src="https://raw.githubusercontent.com/GurpreetKang/opencode-zdr-indicator/main/screenshots/pills/zdr-failed.png" alt="ZDR ? pill" width="100%"> | **ZDR ?** (yellow, warning). A stale refresh failed and the last-known verdict was green (**ZDR**) or yellow (Safety Retention) — the detail popover/dialog shows the error, last-verified time, and last-known results so a stale optimistic verdict is not shown as current. A red last-known verdict stays red with the error note. |

## How models are classified

Only published policy sources are used. Nothing is inferred for providers that do not publish data; those models stay **Unknown**.

| Provider | Source | Verdict |
| --- | --- | --- |
| `opencode-go` | `https://opencode.ai/inference/go/v1/models` | ZDR when `go.zdr === true`; No Training when `go.training === false`; otherwise Non-ZDR with training. |
| `opencode` (OpenCode Console/Zen, free and paid) | Model catalog (`/inference/v1/models`) and the Privacy section of `https://opencode.ai/docs/zen.md` | Base policy is ZDR + no training. Model-specific or upstream-provider (OpenAI, Anthropic, Google, xAI, Mistral) exceptions are Non-ZDR; training only when the exception says data may be used to train. |
| `openrouter` | `https://openrouter.ai/api/v1/endpoints/zdr`, per-model `/endpoints`, and your `/api/v1/key` data policy | Tiers: strict ZDR, Safety Retention (no training), Retention & Training. Account policy can exclude Retention & Training endpoints or make the model Unavailable. |
| `openai` (ChatGPT sign-in or API key) | The model ID cannot verify workspace or API project settings. | **ZDR: Unknown**. The plugin reads no OpenAI credentials. [ChatGPT training controls](https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt) and [API retention controls](https://developers.openai.com/api/docs/guides/your-data) are separate. |
| Any other provider / unknown id | none | **ZDR: Unknown**. |

For OpenRouter, each forced refresh checks `OPENROUTER_API_KEY` first, then the active credential from `opencode auth export openrouter`. The plugin reads legacy `auth.json` only when it cannot find the OpenCode CLI. A timeout, failed command, or malformed export triggers a warning and model-level classification. Exports without an active marker resolve only when they contain a single credential. An unconnected integration is a normal no-credential state: OpenRouter models fall back to model-level verdicts without warnings. The key is sent only to `https://openrouter.ai/api/v1/key` and is never logged. After changing accounts, run `/zdr` to recheck immediately.

Without a key, the plugin uses the public model policy. If account verification fails, the plugin drops the previous account restrictions and shows the model-level breakdown in the details. When the selected model’s lookup fails with no previous verdict, both pills show **ZDR: Unavailable** (red); when a stale refresh fails over last-known data they show **ZDR ?** (yellow) if the last-known verdict was green or yellow, while a red last-known verdict stays red with the error note. An outage at another provider leaves the active verdict intact. Failed sources retry on the next relevant lookup. **Last verified** appears only when the timestamp belongs to the selected model.

**Last verified** shows the oldest source check used for the selected model. Reading cached data preserves that time and the original five-minute expiry. If an OpenRouter endpoint lacks a usable tag or a Console privacy exception cannot be parsed, the affected results show a warning and lose their picker badges until verification succeeds.

When account policy applies, Retention & Training endpoints are excluded and the verdict is based on what remains:

| Eligible endpoints after account policy | Pill |
| --- | --- |
| Only strict ZDR endpoints (possibly only after excluding Retention & Training endpoints) | **ZDR** (green) |
| At least one Safety Retention endpoint, plus any strict ZDR endpoints | **Non-ZDR: No Training** — yellow when account ZDR is enforced, red when only training is disabled |
| None (every endpoint was Retention & Training) | **ZDR: Unavailable** (red) |

OpenRouter account verification requires boolean values for all five ZDR groups and both training settings. Missing or invalid flags trigger a warning and a retry on the next lookup.

During a model switch, the TUI details dialog shows **Checking model data policy…** until the selected model’s lookup finishes.

## Requirements

- **OpenCode 2.6.6+** (the plugin was built and verified against OpenCode server `2.6.6`).
- **OpenCode Desktop** for the GUI pill, popover, and model-picker badges (GUI plugin contract `1.22`).
- **OpenCode TUI** for the footer pill, dialog, and `/zdr` command.
- **Node.js + npm** only for local development and publishing; not needed at runtime.
- **Bun** only for running the test suite.

## Installation

One package entry activates the server, RPC, Desktop GUI, and TUI parts. The package exports:

- `.` → `src/index.ts` (server plugin + RPC registration)
- `./rpc` → `src/rpc.ts` (shared RPC contract)
- `./tui` → `src/tui.tsx` (TUI plugin)
- `./gui-experimental` → `gui/plugin.toml` (Desktop GUI manifest)

### Install from npm (recommended)

```powershell
opencode plugin add opencode-zdr-indicator
```

This installs the package and adds it to your global OpenCode config. To add it manually, open `~/.config/opencode/opencode.jsonc` — on Windows, `%USERPROFILE%\.config\opencode\opencode.jsonc` — and keep any existing entries while adding:

```jsonc
{
  "plugins": [
    "opencode-zdr-indicator"
  ]
}
```

Prerelease builds are published under the `dev` dist-tag:

```powershell
opencode plugin add opencode-zdr-indicator@dev
```

### Use it in the TUI

Restart the TUI (or start a new session). When a model is selected, a status pill (`● ZDR`, `● Non-ZDR: No Training`, …) appears in the footer status row. Click it for details, or run `/zdr`. No separate TUI install or `tui.json` entry is needed.

### Use it in OpenCode Desktop

Restart OpenCode Desktop. On first launch it asks you to approve the plugin's GUI part; approve it. Trust is tied to a SHA-256 hash of the `gui/` folder, so editing any file under `gui/` prompts for re-approval on the next Desktop start — that is expected.

With a model selected, the pill appears in the composer pill row just above the message box:

- **ZDR** (green) for zero-retention models.
- **Non-ZDR: No Training** / **Non-ZDR: Training** (red) otherwise.
- Click it to open the detail popover. The model picker also shows **ZDR** / **Non-ZDR** badges next to every catalog model.
- `mod+shift+z` or `/zdr` forces a refresh.

The composer pill shares the row with other plugins' pills (for example, the OpenCode Quota pill) and does not add an extra row.

### Install from a local checkout (development)

Clone the repository anywhere permanent. No `npm install` is needed at runtime; OpenCode loads `src/` and `gui/` directly. Add the checkout's absolute path to the global `plugins` array instead of the package name:

```jsonc
{
  "plugins": [
    // Windows (escape backslashes, or use forward slashes)
    "C:\\Users\\you\\src\\opencode_zdr_indicator"
    // macOS / Linux
    // "/home/you/src/opencode_zdr_indicator"
  ]
}
```

### Verify the installation

```powershell
# Should list zdr-indicator as active with features server, tui, rpc, gui
opencode api get /api/plugin

# Should resolve the Desktop GUI manifest
opencode api get "/api/plugin/gui?id=zdr-indicator"

# Live lookup through the server RPC (HTTP route wraps input/output in {"input": ...} / {"output": ...})
opencode api post /api/rpc/zdr-indicator/lookup --data '{"input":{"models":[{"providerID":"opencode-go","modelID":"deepseek-v4.1-flash"}]}}'
```

A typical lookup result entry:

```json
{
  "providerID": "opencode-go",
  "modelID": "deepseek-v4.1-flash",
  "zdr": true,
  "training": false,
  "known": true,
  "policyError": "",
  "verifiedAt": 1797887548564,
  "basis": "go"
}
```

## Local development

### Setup

```sh
npm ci
```

This installs the local toolchain only: TypeScript, `esbuild`, `@opencode/plugin`, `@opencode/theme`, `solid-js`, `@opentui/core`, and `@opentui/solid`. The published/runtime package itself has no dependencies; host modules are marked as optional peer dependencies.

### Checks

Run from the repository root. `dist/` is gitignored.

```sh
# Typechecks (all must exit 0)
npx tsc --noEmit -p tsconfig.json          # server
npx tsc --noEmit -p gui/tsconfig.json      # Desktop GUI
npx tsc --noEmit -p tsconfig.tui.json      # TUI

# Bundle checks (catch syntax/JSX lowering issues)
npx esbuild gui/init.ts --bundle --loader:.ts=ts \
  --external:@opencode/plugin --external:@opencode/ui \
  --outfile=dist/gui-check.js

npx esbuild src/tui.tsx --bundle --loader:.tsx=tsx --format=esm \
  --jsx=automatic --jsx-import-source=@opentui/solid \
  --external:@opencode/plugin/tui --external:solid-js \
  --external:@opentui/core --external:@opentui/solid \
  --outfile=dist/tui-check.js

# Tests (mocked fetch/context; requires Bun)
bun run test/server.test.ts                     # Go + Console/Zen classification, caching, errors
bun run test/openrouter.test.ts                 # OpenRouter tiers + account policy
bun --conditions=browser run test/tui.test.ts   # TUI setup, commands, model-switch state
bun run test/gui.test.ts                       # Desktop pill switching, failures and recovery
# or run all four: npm test
```

On Windows you can also call the binaries directly, e.g. `.\node_modules\.bin\tsc.cmd --noEmit -p tsconfig.json`.

### Releasing (maintainers)

Releases publish from GitHub Actions on version tags; publishing is inert until enabled (`.github/workflows/publish.yml`).

1. Update `version` in **both** `package.json` and `gui/plugin.toml` (they must match), and commit to `main`.
2. Tag and push: `git tag v0.0.1-dev.0 && git push origin v0.0.1-dev.0`.
3. The workflow runs the full test suite, verifies the tag matches both version fields, packs the tarball (`npm-tarball` artifact), and — only when the repository variable `NPM_PUBLISH` is `true` — publishes that exact tarball with `npm publish --provenance`.
4. Authentication uses npm trusted publishing (OIDC): link the package's trusted publisher on npmjs.com to this repository and workflow `publish.yml`; no token secret is needed (a granular `NPM_TOKEN` secret is the fallback). Provenance requires the repository to be public.
5. Versions containing `-` (e.g. `0.0.1-dev.0`) publish under the `dev` dist-tag; stable versions publish as `latest`.

Every tag run uploads the tarball artifact even while publishing is disabled, so a release can be inspected before the switch is enabled. Each release changes the `gui/` hash, so Desktop users get the plugin re-approval prompt after updating — expected; mention it in release notes.

### Live runtime checks

After changing code, reload/restart the running OpenCode server or Desktop app and use the verification commands from the installation section above. The TUI and Desktop also surface errors directly in the pill (`ZDR: Unavailable` for a failed lookup with no previous result, `ZDR ?` when a stale refresh fails over a green/yellow verdict) and in the detail view, including the last-verified time and the fetch error.

When testing changes to the Desktop GUI part, remember that the plugin trust hash covers the `gui/` folder, so you will need to re-approve after edits.

### Project layout

```text
src/index.ts        Server plugin: fetches and caches policy data, classifies models, registers RPC
src/rpc.ts          RPC contract: zdr-indicator.lookup input/output schema
src/tui.tsx         TUI plugin: footer pill, details dialog, /zdr and palette commands
gui/plugin.toml     Desktop GUI manifest (contract 1.22, capability: server-rpc)
gui/init.ts         Desktop GUI: composer pill, popover, model-picker badges, commands
gui/icons/shield.svg
test/server.test.ts      Mocked server tests: Go + Console/Zen classification, caching, errors
test/openrouter.test.ts  Mocked OpenRouter tests: tiers, account policy, keyless/stale behavior
test/gui.test.ts         Mocked Desktop composer pill and delayed RPC responses
test/tui.test.ts         Mocked TUI setup/commands/state (run with --conditions=browser)
screenshots/        Animated README screenshots (Desktop and TUI, cycling ZDR and Non-ZDR states)
screenshots/pills/  High-resolution renders of every possible pill state
REQUIREMENTS.md     Product requirements, classification rules, and acceptance criteria
AGENTS.md           Implementation notes, API details, and platform gotchas
LICENSE             MIT license
.github/workflows/ci.yml      CI: npm ci, typechecks, bundle checks, npm test
.github/workflows/publish.yml Release scaffolding: tag-gated tests + tarball artifact; opt-in npm publish
```

### Design notes and known limits

- **Classification is policy reporting, not a guarantee.** ZDR models display no training breakdown; Non-ZDR and Unknown models show what the published sources say.
- **OpenRouter default routing** can hit any endpoint unless ZDR routing is enforced; the model-level verdict follows OpenRouter's conservative rule (any Retention & Training endpoint makes the model Non-ZDR with training).
- **Pills have no hover tooltip** in the Desktop or TUI plugin APIs. Instead, click the pill: in Desktop, clicking the composer pill opens an on-click detail popover; in the TUI, clicking the footer status pill opens the details dialog. The Desktop popover card width is fixed by the host at 320 pt.
- **TUI limitations**: no model-picker badge API; click the footer status pill (or run `/zdr`) for the details dialog.
- **Desktop badges** use `Non-ZDR` for unknown models because the host has no unknown badge style. The pill shows `ZDR: Unknown`. Failed checks leave the affected badge blank.
- **Scope**: the plugin does not configure providers or models, manage API keys, act as a proxy, or store settings. `REQUIREMENTS.md` lists non-goals and full acceptance criteria.

## Data Privacy

This plugin is designed to classify models using published provider policies. It has no analytics, telemetry, tracking, advertising, user accounts, or plugin-operated backend, and it does not collect, sell, or share personal data.

### What it accesses

- The active model reference (`providerID` and `modelID`) and the model catalog identifiers/names needed to display the pill, badges, and details.
- The current OpenCode session/window state only to detect model changes and trigger refreshes.
- Public policy sources and, for OpenRouter account policy, the user's own OpenRouter credential (see below).

It does **not** read, store, or transmit prompts, messages, responses, conversation history, files, workspace contents, or usage telemetry. It does not write config files, change credentials, or modify sessions. The OpenRouter key is used only in memory for the account-policy request described below and is never logged, written to disk, returned through RPC, or sent anywhere except `openrouter.ai`.

### Network requests

All requests are made by the server plugin half (`src/index.ts`) inside the local OpenCode server process, over HTTPS and with timeouts. The Desktop GUI and TUI do not fetch these URLs themselves; they call the `zdr-indicator.lookup` RPC, which runs in that same OpenCode server process. No plugin-operated remote backend is involved. No prompts, messages, files, or other user content are included.

| Destination | When | What is sent |
| --- | --- | --- |
| `https://opencode.ai/inference/go/v1/models` | When an OpenCode Go model is checked | Public GET, no model data |
| `https://opencode.ai/inference/v1/models` and `https://opencode.ai/docs/zen.md` | When an OpenCode Console/Zen (`opencode`) model is checked | Public GETs, no model data |
| `https://openrouter.ai/api/v1/endpoints/zdr` | When a focused OpenRouter model is checked | Public GET, no model data |
| `https://openrouter.ai/api/v1/models/{author}/{modelID}/endpoints` | When that focused OpenRouter model's endpoints are checked | The model ID in the URL path |
| `https://openrouter.ai/api/v1/key` | When a focused OpenRouter model is checked and a credential is available | `Authorization: Bearer <OpenRouter API key>` |

Requests also carry standard HTTP metadata (such as IP address, `User-Agent: opencode-zdr-indicator/0.1.0`, and `Accept` headers) visible to those providers. If no OpenRouter credential is available or verification fails, the plugin continues with model-level policy classification and omits account restrictions.

OpenRouter credentials are resolved locally in this order: `OPENROUTER_API_KEY`, then the active credential from the local `opencode auth export openrouter` CLI command, then (only for legacy setups where no OpenCode CLI executable is found) `auth.json` under the OpenCode data directory. Credential export/parse failures use a sanitized error and never expose the key.

### Local storage, caching, and logs

- **No files are written.** The plugin persists no settings, cache, analytics, or user data.
- **In-memory caches only:** the OpenCode server keeps the fetched policy data, per-model OpenRouter endpoints, and verified OpenRouter account policy in memory for 5 minutes. On a fetch failure it may temporarily retain the last successful data in memory and mark it stale; a forced refresh bypasses the cache. Desktop and TUI state also live only in memory and disappear on restart/reload.
- **Diagnostics:** errors shown in the UI or emitted in host/plugin logs may include model/provider identifiers, HTTP status or policy-source error text, and staleness/verification times. They do not include prompts, conversation content, or the OpenRouter key.

### Third-party policies and scope

These requests go directly to OpenCode (`opencode.ai`) and OpenRouter (`openrouter.ai`), whose own privacy policies and terms apply. The plugin author/operator receives no data. This plugin is not a proxy: model prompts and responses are sent by OpenCode directly to your selected provider under that provider's policy. A verdict reflects published policy data and is not a guarantee of retention or training behavior.

## License

MIT © 2026 Gurpreet Kang and contributors. See [LICENSE](https://github.com/GurpreetKang/opencode-zdr-indicator/blob/main/LICENSE).
