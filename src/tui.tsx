/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import type { JSX } from "@opentui/solid"
import type { SlotMap } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createRoot, createSignal } from "solid-js"
import { ZdrIndicator } from "./rpc.js"

const POLL_MS = 30_000
const STALE_AFTER_MS = 5 * 60_000
const MISSED_TICK_MS = 75_000
const MIN_FORCE_GAP_MS = 10_000

type EndpointCounts = {
  total: number
  strictZdr: number
  safetyRetention: number
  training: number
}

type OpenRouterAccount = {
  zdrEnforced: boolean
  trainingDisabled: boolean
  group: string
  modelTier: "free" | "paid"
}

type LookupResult = {
  providerID: string
  modelID: string
  zdr: boolean
  training: boolean
  known: boolean
  policyError?: string
  verifiedAt?: number
  basis: "go" | "openrouter" | "opencode" | "openai" | "unknown"
  endpointCounts?: EndpointCounts
  unavailable?: boolean
  account?: OpenRouterAccount
}

type LookupOutput = {
  fetchedAt: number
  stale: boolean
  error: string
  results: LookupResult[]
}

type ModelRef = {
  providerID: string
  modelID: string
  variant?: string
}

type Tone = "success" | "danger" | "warning" | "muted"

type DetailLine = {
  text: string
  tone?: Tone
  muted?: boolean
}

const keyOf = (providerID: string, modelID: string) => `${providerID}/${modelID}`
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

function zdrDetailFor(
  result: LookupResult | undefined,
  name: string,
  modelKey: string,
  statusError: string,
): string {
  if (!result) {
    return statusError
      ? `ZDR status unavailable for ${name}.`
      : `Checking ZDR status for ${name}…`
  }
  if (result.unavailable === true) {
    const c = result.endpointCounts
    const a = result.account
    const counts = c
      ? ` (${c.strictZdr} ZDR · ${c.safetyRetention} Safety Retention · ${c.training} Retention & Training of ${c.total})`
      : ""
    if (a?.zdrEnforced) {
      return `Account requires ZDR for ${a.group} models, but none of ${name}'s ${plural(c?.total ?? 0, "endpoint")} qualify${counts}. Requests to this model will fail or route to no endpoint.`
    }
    if (a?.trainingDisabled) {
      return `Account disables training for ${a.modelTier} models, but all of ${name}'s ${plural(c?.total ?? 0, "endpoint")} are in the Retention & Training tier${counts}. Requests to this model will fail or route to no endpoint.`
    }
    return `No endpoint of ${name} is currently eligible under your OpenRouter account policy${counts}.`
  }
  if (result.zdr) {
    if (result.basis === "openrouter" && result.endpointCounts) {
      const c = result.endpointCounts
      const a = result.account
      if (c.strictZdr === c.total) {
        return `${name} is ZDR on OpenRouter: all ${plural(c.total, "endpoint")} use zero data retention.`
      }
      const excluded = c.total - c.strictZdr
      const policy = a?.zdrEnforced
        ? `account ZDR enforcement for ${a.group} models`
        : a?.trainingDisabled
          ? `account training opt-out for ${a.modelTier} models`
          : "account policy"
      return `${name} is ZDR on OpenRouter under ${policy}: ${c.strictZdr} of ${plural(c.total, "endpoint")} ${c.strictZdr === 1 ? "is" : "are"} strict ZDR and eligible, and ${excluded} ${excluded === 1 ? "is" : "are"} excluded.`
    }
    if (result.basis === "opencode") {
      return `${name} is an OpenCode Console model with zero data retention.`
    }
    return `${name} runs with zero data retention.`
  }
  if (result.basis === "openrouter" && result.known) {
    const c = result.endpointCounts
    const a = result.account
    if (a?.zdrEnforced) {
      return `${name} is not guaranteed ZDR on OpenRouter: account requires ZDR for ${a.group} models, but ${c?.safetyRetention ?? 0} of ${plural(c?.total ?? 0, "endpoint")} use Safety Retention (not zero retention; retained only for abuse monitoring, no training). Check OpenRouter privacy settings (openrouter.ai/settings/privacy) to choose ZDR only or Allow Safety Retention.`
    }
    if (a?.trainingDisabled) {
      return `${name} is not guaranteed ZDR on OpenRouter: account disables training for ${a.modelTier} models, but ${c?.safetyRetention ?? 0} of ${plural(c?.total ?? 0, "endpoint")} use Safety Retention (not zero retention).`
    }
    if (c && c.training > 0) {
      return `${name} is not ZDR on OpenRouter: ${c.training} of ${plural(c.total, "endpoint")} may retain and train on data.`
    }
    if (c) {
      return `${name} is not ZDR on OpenRouter: ${c.safetyRetention} of ${plural(c.total, "endpoint")} use Safety Retention only (not ZDR, no training).`
    }
    return `${name} is not ZDR on OpenRouter.`
  }
  if (result.basis === "openai") {
    return `OpenAI’s model list does not verify ZDR or training settings for ${name}. With ChatGPT, check your workspace policy and Settings → Data controls. With an API key, check your API project’s data controls. Turning off training alone does not establish ZDR.`
  }
  if (result.basis === "opencode" && result.known) {
    return `${name} is an OpenCode Console model without ZDR.`
  }
  if (result.known) return `${name} is an OpenCode Go model without ZDR.`
  return `No data source covers ${name} (${modelKey}); ZDR and training status unknown.`
}

function trainingDetailFor(result: LookupResult | undefined, name: string, modelKey: string): string {
  if (!result) return `Checking training status for ${name}…`
  if (result.basis === "openrouter") {
    if (!result.known) {
      return `No OpenRouter policy data for ${name} (${modelKey}); training status unknown.`
    }
    const c = result.endpointCounts
    const a = result.account
    if (result.training) {
      return c && c.training > 0
        ? `${name} may be used for training: ${c.training} of ${plural(c.total, "endpoint")} are in OpenRouter's Retention & Training tier.`
        : `${name} may be used for training on an OpenRouter endpoint.`
    }
    if (a?.zdrEnforced) {
      return `${name} is not used for training: account ZDR enforcement for ${a.group} models excludes Retention & Training endpoints (${c?.training ?? 0} of ${plural(c?.total ?? 0, "endpoint")}).`
    }
    if (a?.trainingDisabled) {
      return `${name} is not used for training: account disables training for ${a.modelTier} models and excludes Retention & Training endpoints (${c?.training ?? 0} of ${plural(c?.total ?? 0, "endpoint")}).`
    }
    return c && c.safetyRetention > 0
      ? `${name} is not used for training: its OpenRouter endpoints use ZDR or Safety Retention only (retention for abuse monitoring, no training).`
      : `${name} is not used for training: its OpenRouter endpoints use zero data retention.`
  }
  if (result.basis === "opencode" && result.known) {
    return result.training
      ? `${name} may be used for training under OpenCode's Console data policy.`
      : `${name} is not used for model training under OpenCode's Console data policy.`
  }
  if (!result.training) return `${name} is marked no-training.`
  if (result.known) return `${name} is an OpenCode Go model whose data may be used for training.`
  return `${name} (${modelKey}) is not marked no-training; treated as Training.`
}

function endpointLines(result: LookupResult): DetailLine[] {
  if (result.basis !== "openrouter" || !result.endpointCounts) return []
  const c = result.endpointCounts
  const a = result.account
  const lines: DetailLine[] = [
    {
      text: `OpenRouter endpoints: ${c.strictZdr} ZDR · ${c.safetyRetention} Safety Retention · ${c.training} Retention & Training (${c.total} total)`,
      muted: true,
    },
  ]
  const strict = c.strictZdr
  const availability =
    strict > 0
      ? `available — ${strict} of ${plural(c.total, "endpoint")} ${strict === 1 ? "is" : "are"} strict ZDR`
      : c.safetyRetention > 0
        ? `not available — no strict ZDR endpoints (${c.safetyRetention} Safety Retention only)`
        : "not available — no strict ZDR endpoints"
  const prefix = a?.zdrEnforced ? "Account ZDR is enforced" : "If account ZDR were enabled"
  lines.push({ text: `${prefix}: ZDR ${availability}.` })
  lines.push({ text: "Source: OpenRouter /api/v1/endpoints/zdr", muted: true })
  return lines
}

function detailLines(
  modelKey: string,
  name: string,
  result: LookupResult | undefined,
  statusError: string,
  lastVerifiedAt: number,
  topStale: boolean,
  fetchedAt: number,
): DetailLine[] {
  const lines: DetailLine[] = []
  if (!result) {
    lines.push({ text: statusError ? `Status error: ${statusError}` : "Checking model data policy…", muted: !statusError })
  } else if (result.unavailable === true) {
    lines.push({ text: "Status", tone: "warning" })
    lines.push({ text: zdrDetailFor(result, name, modelKey, statusError) })
  } else if (!result.known) {
    lines.push({ text: "Status", tone: "danger" })
    lines.push({ text: zdrDetailFor(result, name, modelKey, statusError) })
  } else {
    lines.push({ text: "Zero data retention (ZDR)" })
    lines.push({ text: zdrDetailFor(result, name, modelKey, statusError) })
    if (!result.zdr) {
      lines.push({ text: "Training" })
      lines.push({ text: trainingDetailFor(result, name, modelKey) })
    }
  }
  if (result?.account) {
    const a = result.account
    const zdrText = a.zdrEnforced ? `ZDR enforced for ${a.group} models` : `ZDR not enforced for ${a.group} models`
    const trainText = a.trainingDisabled
      ? `training disabled for ${a.modelTier} models`
      : `training not disabled for ${a.modelTier} models`
    lines.push({ text: `Account: ${zdrText}; ${trainText}`, muted: true })
  }
  if (result) lines.push(...endpointLines(result))
  if (result?.basis === "opencode") {
    lines.push({ text: "Source: opencode.ai/docs/zen (OpenCode Console models)", muted: true })
  }
  if (lastVerifiedAt > 0) {
    lines.push({ text: `Last verified ${new Date(lastVerifiedAt).toLocaleTimeString()}.`, muted: true })
  }
  if (topStale && fetchedAt > 0) {
    lines.push({ text: `Go list fetched ${new Date(fetchedAt).toISOString()}.`, muted: true })
  }
  if (statusError) lines.push({ text: `Status error: ${statusError}`, tone: "warning" })
  return lines
}

export default Plugin.define({
  id: "zdr-indicator.tui",
  setup(context) {
    const rpc = context.client.rpc(ZdrIndicator)
    let disposeRoot: () => void = () => {}
    let disposed = false
    let timer: ReturnType<typeof setInterval> | undefined
    let refreshFromCommand: (force?: boolean) => void = () => {}
    let openFromCommand: () => void = () => {}
    let renderPill: ((input: SlotMap["prompt.footer.status"]) => JSX.Element) | undefined

    createRoot((dispose) => {
      disposeRoot = dispose
      const [result, setResult] = createSignal<LookupResult | undefined>()
      const [resultKey, setResultKey] = createSignal("")
      const [checkingKey, setCheckingKey] = createSignal("")
      const [statusError, setStatusError] = createSignal("")
      const [lastVerifiedAt, setLastVerifiedAt] = createSignal(0)
      const [verifiedKey, setVerifiedKey] = createSignal("")
      const [lastLookupAt, setLastLookupAt] = createSignal(0)
      const [checking, setChecking] = createSignal(false)
      const [clock, setClock] = createSignal(Date.now())
      const [topStale, setTopStale] = createSignal(false)
      const [fetchedAt, setFetchedAt] = createSignal(0)

      let refreshing = false
      let queued = false
      let queuedForce = false
      let lastAttemptAt = 0
      let lastModelKey: string | undefined
      let trackedModelKey: string | undefined
      let lastTickAt = Date.now()

      const selected = createMemo<ModelRef | undefined>(() => context.ui.model.current())
      const currentKey = createMemo(() => {
        const model = selected()
        return model ? keyOf(model.providerID, model.modelID) : ""
      })
      // Direct (non-reactive) staleness check for click/retry paths: the
      // memoized variant only re-evaluates when its signal dependencies
      // change, so it can lag up to one poll tick behind the clock.
      function computeStale(): boolean {
        // Results without a policy source (verifiedAt 0, e.g. ChatGPT) still
        // expire relative to the last lookup so clicks force a re-check.
        const at = lastVerifiedAt() || lastLookupAt()
        return topStale() || !!statusError() || at === 0 || Date.now() - at >= STALE_AFTER_MS
      }
      const staleNow = createMemo(() => {
        clock()
        return computeStale()
      })

      function modelName(model: ModelRef): string {
        try {
          const list = context.location ? context.data.location.model.list(context.location) : undefined
          const found =
            list?.find((m) => m.providerID === model.providerID && m.modelID === model.modelID) ??
            list?.find((m) => m.modelID === model.modelID)
          return found?.name ?? model.modelID
        } catch {
          return model.modelID
        }
      }

      async function refresh(force = false): Promise<void> {
        if (disposed) return
        if (refreshing) {
          queued = true
          if (force) queuedForce = true
          return
        }
        const model = selected()
        if (!model) {
          setResult(undefined)
          setResultKey("")
          setCheckingKey("")
          return
        }
        const modelKey = keyOf(model.providerID, model.modelID)
        // Fresh check on startup and every model switch.
        const switched = modelKey !== lastModelKey
        const effectiveForce = force || switched
        const staleBefore = result() !== undefined && resultKey() === modelKey && computeStale()
        refreshing = true
        lastAttemptAt = Date.now()
        if (effectiveForce && staleBefore && !checking()) setChecking(true)
        try {
          const ref = { providerID: model.providerID, modelID: model.modelID }
          const out = (await rpc.lookup({
            force: effectiveForce,
            models: [ref],
            focus: [ref],
          })) as LookupOutput | undefined | null
          if (disposed || modelKey !== currentKey()) return
          if (!out || !Array.isArray(out.results)) throw new Error("unexpected lookup response")
          const match = out.results.find(
            (r) => r.providerID === model.providerID && r.modelID === model.modelID,
          )
          if (!match) throw new Error("Selected model missing from lookup response")
          const error = match.policyError ?? (out.error || (out.stale ? "Policy data is stale." : ""))
          setResult(match)
          setResultKey(modelKey)
          setFetchedAt(model.providerID === "opencode-go" ? out.fetchedAt : 0)
          setTopStale(!!error)
          setStatusError(error)
          setLastLookupAt(Date.now())
          // Only clean responses count as verified; failures keep the old timestamp.
          if (!error) {
            setVerifiedKey(modelKey)
            setLastVerifiedAt(match.verifiedAt ?? Date.now())
          }
          lastModelKey = modelKey
        } catch (err) {
          if (!disposed && modelKey === currentKey()) setStatusError(err instanceof Error ? err.message : String(err))
        } finally {
          refreshing = false
          if (!disposed) {
            if (!queued || !queuedForce) setCheckingKey("")
            setChecking(false)
            setClock(Date.now())
          }
          if (!disposed && queued) {
            const nextForce = queuedForce
            queued = false
            queuedForce = false
            void refresh(nextForce)
          }
        }
      }

      function refreshIfStale(): void {
        if (!computeStale()) return
        if (refreshing) return
        if (lastLookupAt() === 0 && statusError() === "") return
        if (Date.now() - lastAttemptAt < MIN_FORCE_GAP_MS) return
        void refresh(true)
      }

      // Launch and model switch → forced check. The explicit initial call also
      // covers hosts where Solid effects flush later.
      function ensureModelRefresh(): void {
        const model = selected()
        if (!model) {
          trackedModelKey = undefined
          return
        }
        const key = keyOf(model.providerID, model.modelID)
        if (key === trackedModelKey) return
        if (trackedModelKey !== undefined || lastModelKey !== undefined) setCheckingKey(key)
        trackedModelKey = key
        void refresh(true)
      }

      createEffect(() => {
        selected()
        ensureModelRefresh()
      })
      ensureModelRefresh()

      const pillState = createMemo<{ label: string; tone: Tone }>(() => {
        const model = selected()
        if (!model) return { label: "ZDR …", tone: "muted" }
        const key = currentKey()
        // Read unconditionally so the memo tracks the checking state even when
        // the previous evaluation took a fresh verdict branch.
        const checkingNow = checking() || checkingKey() === key
        if (checkingNow) return { label: "ZDR: Checking…", tone: "warning" }
        const r = resultKey() === key ? result() : undefined
        if (!r) {
          // A failed lookup with no previous verdict is Unavailable (danger),
          // unlike a stale refresh failure with last-known data (ZDR ?, warning).
          return statusError() ? { label: "ZDR: Unavailable", tone: "danger" } : { label: "ZDR …", tone: "muted" }
        }
        const verdict = (() => {
          if (r.unavailable === true) return { label: "ZDR: Unavailable", tone: "danger" as Tone }
          if (r.zdr) return { label: "ZDR", tone: "success" as Tone }
          if (r.known) {
            const safetyRetentionOnly =
              r.basis === "openrouter" &&
              !r.training &&
              (r.endpointCounts?.safetyRetention ?? 0) > 0 &&
              r.account?.zdrEnforced === true
            return {
              label: `Non-ZDR: ${r.training ? "Training" : "No Training"}`,
              tone: (safetyRetentionOnly ? "warning" : "danger") as Tone,
            }
          }
          return { label: "ZDR: Unknown", tone: "danger" as Tone }
        })()
        if (staleNow()) {
          if (statusError() === "") return { label: "ZDR: Checking…", tone: "warning" }
          // Stale failure: only hide green/yellow last-known verdicts behind
          // ZDR ?; a red last-known verdict is already fail-safe and stays red.
          if (verdict.tone === "success" || verdict.tone === "warning") {
            return { label: "ZDR ?", tone: "warning" }
          }
        }
        return verdict
      })

      function colorFor(tone: Tone) {
        const fb = context.theme.text.feedback
        if (tone === "success") return fb.success.base
        if (tone === "danger") return fb.error.base
        if (tone === "warning") return fb.warning.base
        return context.theme.text.muted
      }

      function openDetails(): void {
        context.ui.dialog.show(
          () => (
            <box flexDirection="column" gap={1} padding={1}>
              <text fg={context.theme.text.base}>Model data policy</text>
              <Show
                when={selected()}
                fallback={<text fg={context.theme.text.muted}>No model selected.</text>}
              >
                {(model) => {
                  const name = () => modelName(model())
                  const key = () => keyOf(model().providerID, model().modelID)
                  const lines = (): DetailLine[] => {
                    if (checkingKey() === key()) return [{ text: "Checking model data policy…", muted: true }]
                    const matches = resultKey() === key()
                    return detailLines(
                      key(),
                      name(),
                      matches ? result() : undefined,
                      statusError(),
                      verifiedKey() === key() ? lastVerifiedAt() : 0,
                      matches && topStale(),
                      matches ? fetchedAt() : 0,
                    )
                  }
                  return (
                    <box flexDirection="column" gap={1}>
                      <text fg={context.theme.text.muted}>
                        {name()} · {key()}
                      </text>
                      <For each={lines()}>
                        {(line) => (
                          <text fg={line.tone ? colorFor(line.tone) : line.muted ? context.theme.text.muted : context.theme.text.base}>
                            {line.text}
                          </text>
                        )}
                      </For>
                      <box flexDirection="row" gap={2}>
                        <box
                          onMouseUp={(e: any) => {
                            try {
                              if (e && typeof e.button === "number" && e.button !== 0) return
                            } catch {}
                            context.ui.dialog.clear()
                            void refresh(true)
                          }}
                        >
                          <text fg={context.theme.text.feedback.success.base}>[ Refresh status ]</text>
                        </box>
                        <box
                          onMouseUp={(e: any) => {
                            try {
                              if (e && typeof e.button === "number" && e.button !== 0) return
                            } catch {}
                            context.ui.dialog.clear()
                          }}
                        >
                          <text fg={context.theme.text.muted}>[ Close ]</text>
                        </box>
                      </box>
                    </box>
                  )
                }}
              </Show>
            </box>
          ),
          () => {},
        )
      }

      function Pill(props: { input: SlotMap["prompt.footer.status"] }) {
        return (
          <Show when={selected()}>
            <box
              flexDirection="row"
              gap={1}
              onMouseUp={(e: any) => {
                try {
                  if (e && typeof e.button === "number" && e.button !== 0) return
                } catch {}
                if (props.input.mode === "shell") return
                refreshIfStale()
                openDetails()
              }}
            >
              <text fg={colorFor(pillState().tone)}>●</text>
              <text fg={context.theme.text.base}>{pillState().label}</text>
            </box>
          </Show>
        )
      }

      refreshFromCommand = (force = false) => {
        void refresh(force)
      }
      openFromCommand = openDetails
      renderPill = (input) => <Pill input={input} />

      timer = setInterval(() => {
        if (disposed) return
        const now = Date.now()
        const gap = now - lastTickAt
        lastTickAt = now
        setClock(now)
        if (gap > MISSED_TICK_MS) {
          // Sleep/suspend: treat as wake and force fresh data.
          void refresh(true)
          return
        }
        void refresh()
      }, POLL_MS)
    })

    // Register host contributions outside createRoot so they keep the host's
    // Solid context (keymap.layer otherwise fails with "Keymap.Provider is missing").
    const unregisterSlot = context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => renderPill?.(input) ?? <text>ZDR</text>,
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "zdr-indicator.show",
          title: "ZDR: Show model data policy",
          group: "ZDR Indicator",
          palette: true,
          slash: { name: "zdr" },
          run: () => {
            refreshFromCommand(true)
            openFromCommand()
          },
        },
        {
          id: "zdr-indicator.refresh",
          title: "ZDR: Refresh status",
          group: "ZDR Indicator",
          palette: true,
          run: () => refreshFromCommand(true),
        },
      ],
    }))

    return () => {
      disposed = true
      if (timer !== undefined) clearInterval(timer)
      unregisterSlot()
      disposeRoot()
    }
  },
})
