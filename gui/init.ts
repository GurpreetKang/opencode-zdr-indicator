import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

const RPC_ID = "zdr-indicator"
const POLL_MS = 30_000
/** Re-check with the server at least this often (matches the server cache TTL). */
const RELOOKUP_MS = 5 * 60_000
/** Data older than this is treated as stale (wake/return forces a fresh check). */
const STALE_AFTER_MS = 5 * 60_000
/** A timer gap this large means the machine slept or the app was suspended. */
const MISSED_TICK_MS = 75_000
/** Minimum gap between forced wake/return retries after a failure. */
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

type ResolvedModel = {
  providerId: string
  modelId: string
  name: string
}

type LookupOutput = {
  fetchedAt: number
  stale: boolean
  error: string
  results: LookupResult[]
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Models = ctx.GetService("Models")
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Popover = ctx.GetService("Popover")
  const App = ctx.GetService("App")
  const changed = ctx.CreateSignal()

  let fetchedAt = 0
  let stale = true
  let statusError = ""
  let lastSignature = ""
  let lastLookupAt = 0
  let catalogExpiresAt = 0
  type Badge = Parameters<ModelsService["SetBadges"]>[0][number]
  let displayedBadges: { badge: Badge; expiresAt: number }[] = []
  let lastVerifiedAt = 0
  let verifiedKey = ""
  let catalogStale = false
  let lastAttemptAt = 0
  let lastTickAt = Date.now()
  let revalidating = false
  let refreshing = false
  let queued = false
  let queuedForce = false
  let resultsByKey = new Map<string, LookupResult>()
  let lastModelKey: string | undefined
  let selectedKey: string | undefined
  /** Model currently being force-checked after a switch: render Checking, not a placeholder/old verdict. */
  let checkingModelKey: string | undefined
  let pill: { Refresh: () => void } | undefined

  const keyOf = (providerId: string, modelId: string) => `${providerId}/${modelId}`

  function removeExpiredBadges(now: number) {
    // Filter per badge rather than gating on the catalog-level expiry: the
    // two clocks only coincide while RELOOKUP_MS === STALE_AFTER_MS.
    const fresh = displayedBadges.filter(item => item.expiresAt > now)
    if (fresh.length === displayedBadges.length) return
    displayedBadges = fresh
    Models.SetBadges(fresh.map(item => item.badge))
  }

  function beginChecking(modelKey: string) {
    if (checkingModelKey === modelKey) return
    checkingModelKey = modelKey
    changed.Fire()
    pill?.Refresh()
  }

  function safeEntries(): ReturnType<ModelsService["List"]> {
    try {
      return Models.List()
    } catch {
      return []
    }
  }

  // The composer's selected model is the live truth for the pill above it;
  // the session record lags a pending pick until the server commits it. Fall
  // back to the session record only when no composer model is available.
  function resolveModel(sessionId: string): ResolvedModel | null {
    let providerId = ""
    let modelId = ""
    let name = ""
    try {
      const model = Composer.Model()
      if (model) {
        providerId = model.providerId
        modelId = model.modelId
        name = model.name
      }
    } catch {}
    if (!providerId) {
      try {
        const session = Sessions.Get(sessionId)
        if (session?.providerId && session?.modelId) {
          providerId = session.providerId
          modelId = session.modelId
        }
      } catch {}
    }
    if (!providerId || !modelId) return null
    if (!name) {
      try {
        name = Models.Get(providerId, modelId).modelName ?? modelId
      } catch {
        name = modelId
      }
    }
    return { providerId, modelId, name }
  }

  function currentModelRef(): { providerId: string; modelId: string } | null {
    try {
      const model = Composer.Model()
      if (model) return { providerId: model.providerId, modelId: model.modelId }
    } catch {}
    try {
      const routed = Sessions.Routed()
      if (routed?.providerId && routed?.modelId) {
        return { providerId: routed.providerId, modelId: routed.modelId }
      }
    } catch {}
    return null
  }

  function signature(): string {
    const parts: string[] = []
    const model = Composer.Model()
    parts.push(model ? keyOf(model.providerId, model.modelId) : "-")
    try {
      const routed = Sessions.Routed()
      parts.push(routed?.providerId && routed?.modelId ? keyOf(routed.providerId, routed.modelId) : "-")
    } catch {
      parts.push("-")
    }
    for (const entry of safeEntries()) parts.push(keyOf(entry.providerId, entry.modelId))
    return parts.join(",")
  }

  async function refresh(force = false): Promise<void> {
    const modelRef = currentModelRef()
    const modelKey = modelRef ? keyOf(modelRef.providerId, modelRef.modelId) : ""
    const selectionChanged = selectedKey !== undefined && selectedKey !== modelKey && !!modelKey
    selectedKey = modelKey
    if (refreshing) {
      queued = true
      if (force || selectionChanged) queuedForce = true
      if (selectionChanged) beginChecking(modelKey)
      return
    }
    refreshing = true
    try {
      removeExpiredBadges(Date.now())
      // Always check fresh data on app launch (lastModelKey unset) and on
      // every model switch, for both OpenCode Go and OpenRouter models.
      const switched = modelKey !== "" && modelKey !== lastModelKey
      const effectiveForce = force || switched || selectionChanged
      if (selectionChanged || (switched && lastModelKey !== undefined)) beginChecking(modelKey)
      const staleBefore = resultsByKey.size > 0 && dataIsStale()
      if (effectiveForce && staleBefore && !revalidating) {
        // Fail-safe: while stale data is being rechecked after returning, show
        // "ZDR: Checking…" instead of the old verdict.
        revalidating = true
        changed.Fire()
        pill?.Refresh()
      }
      const sig = signature()
      if (
        !effectiveForce &&
        ((!catalogStale && !dataIsStale()) || Date.now() - lastAttemptAt < MIN_FORCE_GAP_MS) &&
        lastLookupAt > 0 &&
        sig === lastSignature &&
        Date.now() < catalogExpiresAt
      ) {
        return
      }
      lastAttemptAt = Date.now()
      const entries = safeEntries()
      const wanted = new Map<string, { providerID: string; modelID: string }>()
      const add = (providerId: string, modelId: string) => {
        if (providerId && modelId) {
          wanted.set(keyOf(providerId, modelId), { providerID: providerId, modelID: modelId })
        }
      }
      for (const entry of entries) add(entry.providerId, entry.modelId)
      if (modelRef) add(modelRef.providerId, modelRef.modelId)

      const res = await Server.RpcAsync(RPC_ID, "lookup", {
        force: effectiveForce,
        models: [...wanted.values()],
        focus: modelRef ? [{ providerID: modelRef.providerId, modelID: modelRef.modelId }] : [],
      }, { server: "local", timeout: 60 })
      if (!res.ok || !res.json) throw new Error(res.error || `HTTP ${res.status}`)
      // RpcAsync wraps the method output as { output: ... }.
      const body = res.json as { output?: LookupOutput } | LookupOutput
      const out = ("output" in body ? body.output : body) as LookupOutput | undefined
      if (!out || !Array.isArray(out.results)) throw new Error("unexpected lookup response")
      const byKey = new Map<string, LookupResult>()
      for (const result of out.results) byKey.set(keyOf(result.providerID, result.modelID), result)

      // Older servers only expose the aggregate error.
      const fallback = out.error || (out.stale ? "Policy data is stale." : "")
      const active = byKey.get(modelKey)
      if (modelKey && !active) throw new Error("Selected model missing from lookup response")
      const receivedAt = Date.now()
      displayedBadges = entries.flatMap((entry) => {
        const result = byKey.get(keyOf(entry.providerId, entry.modelId))
        if (!result || (result.policyError ?? fallback)) return []
        const expiresAt = (result.verifiedAt || receivedAt) + STALE_AFTER_MS
        if (expiresAt <= receivedAt) return []
        const zdr = result.zdr === true
        return [{
          expiresAt,
          badge: {
            providerId: entry.providerId,
            modelId: entry.modelId,
            label: zdr ? "ZDR" : "Non-ZDR",
            ...(zdr ? {} : { critical: true }),
          },
        }]
      })
      Models.SetBadges(displayedBadges.map(item => item.badge))

      resultsByKey = byKey
      fetchedAt = modelRef?.providerId === "opencode-go" ? out.fetchedAt : 0
      catalogStale = !!fallback
      statusError = active?.policyError ?? fallback
      stale = !!statusError
      lastSignature = sig
      lastLookupAt = receivedAt
      catalogExpiresAt = lastLookupAt + RELOOKUP_MS
      for (const result of out.results) {
        if (result.verifiedAt) catalogExpiresAt = Math.min(catalogExpiresAt, result.verifiedAt + STALE_AFTER_MS)
      }
      lastModelKey = modelKey
      // Only a clean response counts as verified freshness; a forced refresh
      // that failed keeps the old timestamp so the pill stays fail-safe.
      if (!stale && active) {
        lastVerifiedAt = active.verifiedAt ?? lastLookupAt
        verifiedKey = lastVerifiedAt ? modelKey : ""
      }
    } catch (err) {
      statusError = err instanceof Error ? err.message : String(err)
      displayedBadges = []
      try { Models.SetBadges([]) } catch {}
      console.warn(`[zdr-indicator] refresh failed: ${statusError}`)
    } finally {
      refreshing = false
      revalidating = false
      if (!queuedForce || checkingModelKey !== selectedKey) checkingModelKey = undefined
      const hadQueued = queued
      const nextForce = queuedForce
      queued = false
      queuedForce = false
      // Start a queued follow-up before refreshing the pill so a model switch
      // that arrived mid-flight keeps showing Checking instead of a cached verdict.
      if (hadQueued) void refresh(nextForce)
      changed.Fire()
      pill?.Refresh()
    }
  }

  const kick = () => void refresh()

  function dataIsStale(now = Date.now()): boolean {
    const at = lastVerifiedAt || lastLookupAt
    return stale || !!statusError || at === 0 || now - at >= STALE_AFTER_MS
  }

  // Called when the user returns (window focus/visibility, composer focus/typing,
  // server reconnect) or after a timer gap that indicates sleep/suspend.
  function refreshIfStale(): void {
    if (!dataIsStale()) return
    if (refreshing) return
    if (lastLookupAt === 0 && statusError === "") return // initial forced refresh is the launch check
    if (Date.now() - lastAttemptAt < MIN_FORCE_GAP_MS) return
    void refresh(true)
  }

  // Composer pill row is shared by design (quota's pill lives there too);
  // window.bottom slots stack one plugin per row, so the pills are the
  // space-free home for the indicators. Order places them after quota's pill.
  const statusNoteLines = (modelKey: string): string[] => {
    const notes: string[] = []
    if (checkingModelKey === modelKey) return notes
    if (verifiedKey === modelKey && lastVerifiedAt > 0) notes.push(`Last verified ${new Date(lastVerifiedAt).toLocaleTimeString()}.`)
    if (stale && fetchedAt > 0) notes.push(`Go list fetched ${new Date(fetchedAt).toISOString()}.`)
    if (statusError) notes.push(`Status error: ${statusError}`)
    return notes
  }
  const statusNotes = (modelKey: string): string => statusNoteLines(modelKey).map((line) => ` ${line}`).join("")

  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

  function resultFor(resolved: ResolvedModel): LookupResult | undefined {
    const resolvedKey = keyOf(resolved.providerId, resolved.modelId)
    if (checkingModelKey === resolvedKey) return undefined
    return resultsByKey.get(resolvedKey)
  }

  function zdrDetail(resolved: ResolvedModel): string {
    const modelKey = keyOf(resolved.providerId, resolved.modelId)
    const result = resultFor(resolved)
    if (!result) {
      if (checkingModelKey === modelKey) return `Checking ZDR status for ${resolved.name}…`
      return statusError
        ? `ZDR status unavailable for ${resolved.name}.`
        : `Checking ZDR status for ${resolved.name}…`
    }
    if (result.unavailable === true) {
      const c = result.endpointCounts
      const a = result.account
      const counts = c
        ? ` (${c.strictZdr} ZDR · ${c.safetyRetention} Safety Retention · ${c.training} Retention & Training of ${c.total})`
        : ""
      if (a?.zdrEnforced) {
        return `Account requires ZDR for ${a.group} models, but none of ${resolved.name}'s ${plural(c?.total ?? 0, "endpoint")} qualify${counts}. Requests to this model will fail or route to no endpoint.`
      }
      if (a?.trainingDisabled) {
        return `Account disables training for ${a.modelTier} models, but all of ${resolved.name}'s ${plural(c?.total ?? 0, "endpoint")} are in the Retention & Training tier${counts}. Requests to this model will fail or route to no endpoint.`
      }
      return `No endpoint of ${resolved.name} is currently eligible under your OpenRouter account policy${counts}.`
    }
    if (result.zdr) {
      if (result.basis === "openrouter" && result.endpointCounts) {
        const c = result.endpointCounts
        const a = result.account
        if (c.strictZdr === c.total) {
          return `${resolved.name} is ZDR on OpenRouter: all ${plural(c.total, "endpoint")} use zero data retention.`
        }
        const excluded = c.total - c.strictZdr
        const policy = a?.zdrEnforced
          ? `account ZDR enforcement for ${a.group} models`
          : a?.trainingDisabled
            ? `account training opt-out for ${a.modelTier} models`
            : "account policy"
        return `${resolved.name} is ZDR on OpenRouter under ${policy}: ${c.strictZdr} of ${plural(c.total, "endpoint")} ${c.strictZdr === 1 ? "is" : "are"} strict ZDR and eligible, and ${excluded} ${excluded === 1 ? "is" : "are"} excluded.`
      }
      if (result.basis === "opencode") {
        return `${resolved.name} is an OpenCode Console model with zero data retention.`
      }
      return `${resolved.name} runs with zero data retention.`
    }
    if (result.basis === "openrouter" && result.known) {
      const c = result.endpointCounts
      const a = result.account
      if (a?.zdrEnforced) {
        return `${resolved.name} is not guaranteed ZDR on OpenRouter: account requires ZDR for ${a.group} models, but ${c?.safetyRetention ?? 0} of ${plural(c?.total ?? 0, "endpoint")} use Safety Retention (not zero retention; retained only for abuse monitoring, no training). Check OpenRouter privacy settings (openrouter.ai/settings/privacy) to choose ZDR only or Allow Safety Retention.`
      }
      if (a?.trainingDisabled) {
        return `${resolved.name} is not guaranteed ZDR on OpenRouter: account disables training for ${a.modelTier} models, but ${c?.safetyRetention ?? 0} of ${plural(c?.total ?? 0, "endpoint")} use Safety Retention (not zero retention).`
      }
      if (c && c.training > 0) {
        return `${resolved.name} is not ZDR on OpenRouter: ${c.training} of ${plural(c.total, "endpoint")} may retain and train on data.`
      }
      if (c) {
        return `${resolved.name} is not ZDR on OpenRouter: ${c.safetyRetention} of ${plural(c.total, "endpoint")} use Safety Retention only (not ZDR, no training).`
      }
      return `${resolved.name} is not ZDR on OpenRouter.`
    }
    if (result.basis === "openai") {
      return `OpenAI’s model list does not verify ZDR or training settings for ${resolved.name}. With ChatGPT, check your workspace policy and Settings → Data controls. With an API key, check your API project’s data controls. Turning off training alone does not establish ZDR.`
    }
    if (result.basis === "opencode" && result.known) {
      return `${resolved.name} is an OpenCode Console model without ZDR.`
    }
    if (result.known) return `${resolved.name} is an OpenCode Go model without ZDR.`
    return `No data source covers ${resolved.name} (${modelKey}); ZDR and training status unknown.`
  }

  function trainingDetail(resolved: ResolvedModel): string {
    const modelKey = keyOf(resolved.providerId, resolved.modelId)
    const result = resultFor(resolved)
    if (!result) {
      if (checkingModelKey === modelKey) return `Checking training status for ${resolved.name}…`
      return statusError
        ? `Training status unavailable for ${resolved.name}.`
        : `Checking training status for ${resolved.name}…`
    }
    if (result.basis === "openrouter") {
      if (!result.known) {
        return `No OpenRouter policy data for ${resolved.name} (${modelKey}); training status unknown.`
      }
      const c = result.endpointCounts
      const a = result.account
      if (result.training) {
        return c && c.training > 0
          ? `${resolved.name} may be used for training: ${c.training} of ${plural(c.total, "endpoint")} are in OpenRouter's Retention & Training tier.`
          : `${resolved.name} may be used for training on an OpenRouter endpoint.`
      }
      if (a?.zdrEnforced) {
        return `${resolved.name} is not used for training: account ZDR enforcement for ${a.group} models excludes Retention & Training endpoints (${c?.training ?? 0} of ${plural(c?.total ?? 0, "endpoint")}).`
      }
      if (a?.trainingDisabled) {
        return `${resolved.name} is not used for training: account disables training for ${a.modelTier} models and excludes Retention & Training endpoints (${c?.training ?? 0} of ${plural(c?.total ?? 0, "endpoint")}).`
      }
      return c && c.safetyRetention > 0
        ? `${resolved.name} is not used for training: its OpenRouter endpoints use ZDR or Safety Retention only (retention for abuse monitoring, no training).`
        : `${resolved.name} is not used for training: its OpenRouter endpoints use zero data retention.`
    }
    if (result.basis === "opencode" && result.known) {
      return result.training
        ? `${resolved.name} may be used for training under OpenCode's Console data policy.`
        : `${resolved.name} is not used for model training under OpenCode's Console data policy.`
    }
    if (!result.training) return `${resolved.name} is marked no-training.`
    if (result.known) {
      return `${resolved.name} is an OpenCode Go model whose data may be used for training.`
    }
    return `${resolved.name} (${modelKey}) is not marked no-training; treated as Training.`
  }

  // Composer pills cannot show hover tooltips (title is only the accessible
  // name); clicking opens this renderMenu popover instead.
  function detailPopover(view: View, props: ComposerPillProps): UiNode | null {
    const resolved = resolveModel(props.sessionId)
    if (!resolved) return null
    const modelKey = keyOf(resolved.providerId, resolved.modelId)
    const result = resultFor(resolved)
    const isZdr = result?.zdr === true
    const isUnavailable = result?.unavailable === true
    const isUnknown = result !== undefined && !result.known && !isUnavailable
    const children: UiNode[] = [
      ui.text("Model data policy", { key: "heading", size: 15, weight: "semibold" }),
      ui.text(`${resolved.name} · ${modelKey}`, {
        key: "model",
        size: 12,
        color: "text-weak",
        wrap: true,
      }),
    ]
    if (isUnknown || isUnavailable) {
      children.push(
        ui.text("Status", {
          key: "unknown-heading",
          size: 11,
          weight: "semibold",
          color: "text-weak",
        }),
        ui.text(zdrDetail(resolved), { key: "unknown-detail", size: 13, wrap: true }),
      )
    } else {
      children.push(
        ui.text("Zero data retention (ZDR)", {
          key: "zdr-heading",
          size: 11,
          weight: "semibold",
          color: "text-weak",
        }),
        ui.text(zdrDetail(resolved), { key: "zdr-detail", size: 13, wrap: true }),
      )
      // ZDR means zero retention and needs no Training breakdown; only a
      // known Non-ZDR model is split into retention-only vs training.
      if (!isZdr) {
        children.push(
          ui.text("Training", {
            key: "training-heading",
            size: 11,
            weight: "semibold",
            color: "text-weak",
          }),
          ui.text(trainingDetail(resolved), { key: "training-detail", size: 13, wrap: true }),
        )
      }
    }
    const account = result?.account
    if (account) {
      const zdrText = account.zdrEnforced
        ? `ZDR enforced for ${account.group} models`
        : `ZDR not enforced for ${account.group} models`
      const trainText = account.trainingDisabled
        ? `training disabled for ${account.modelTier} models`
        : `training not disabled for ${account.modelTier} models`
      children.push(
        ui.text(`Account: ${zdrText}; ${trainText}`, {
          key: "account",
          size: 11,
          color: "text-weak",
          wrap: true,
        }),
      )
    }
    const counts = result?.basis === "openrouter" ? result.endpointCounts : undefined
    if (counts) {
      children.push(
        ui.text(
          `OpenRouter endpoints: ${counts.strictZdr} ZDR · ${counts.safetyRetention} Safety Retention · ${counts.training} Retention & Training (${counts.total} total)`,
          { key: "or-endpoints", size: 11, color: "text-weak", wrap: true },
        ),
      )
      const strict = counts.strictZdr
      const zdrAvailable = strict > 0
      const availability = zdrAvailable
        ? `available — ${strict} of ${plural(counts.total, "endpoint")} ${strict === 1 ? "is" : "are"} strict ZDR`
        : counts.safetyRetention > 0
          ? `not available — no strict ZDR endpoints (${counts.safetyRetention} Safety Retention only)`
          : "not available — no strict ZDR endpoints"
      const prefix = account?.zdrEnforced ? "Account ZDR is enforced" : "If account ZDR were enabled"
      children.push(
        ui.text(`${prefix}: ZDR ${availability}.`, {
          key: "or-zdr-if-enabled",
          size: 12,
          wrap: true,
        }),
      )
      children.push(
        ui.text("Source: OpenRouter /api/v1/endpoints/zdr", {
          key: "or-source",
          size: 11,
          color: "text-weak",
          wrap: true,
        }),
      )
    }
    if (result?.basis === "opencode") {
      children.push(
        ui.text("Source: opencode.ai/docs/zen (OpenCode Console models)", {
          key: "opencode-source",
          size: 11,
          color: "text-weak",
          wrap: true,
        }),
      )
    }
    statusNoteLines(modelKey).forEach((line, index) => {
      children.push(
        ui.text(line, { key: `note-${index}`, size: 11, color: "text-weak", wrap: true }),
      )
    })
    children.push(
      ui.row({ key: "actions", gap: 8, align: "center" }, [
        ui.button({
          key: "refresh",
          text: "Refresh status",
          icon: "refresh",
          size: "normal",
          variant: "ghost",
          onPress: view.Handler(() => {
            Popover.Close()
            void refresh(true)
          }),
        }),
      ]),
    )
    return ui.col({ gap: 8, w: "full", pad: 10 }, children)
  }

  // One pill: "ZDR" stands alone (zero retention needs no further breakdown).
  // Known Non-ZDR adds the training verdict: "Non-ZDR: No Training" (log
  // retention only) or "Non-ZDR: Training" (log retention + training).
  // Models with no data at all (not in the Go list, no provider policy) show
  // "ZDR: Unknown" in danger/red instead of a worst-case guess.
  pill = ctx.AddComposerPill({
    id: "status",
    order: 100,
    show: (props) => {
      const resolved = resolveModel(props.sessionId)
      if (!resolved) return null
      const { providerId, modelId } = resolved
      const modelKey = keyOf(providerId, modelId)
      const result = resultsByKey.get(modelKey)
      const checkingSwitch = checkingModelKey === modelKey
      const failed = !result && statusError !== ""
      const unavailable = result?.unavailable === true
      const safetyRetentionOnly =
        result !== undefined &&
        result.basis === "openrouter" &&
        result.known &&
        result.unavailable !== true &&
        !result.zdr &&
        !result.training &&
        (result.endpointCounts?.safetyRetention ?? 0) > 0 &&
        result.account?.zdrEnforced === true
      const staleNow = result !== undefined && dataIsStale()
      const checkingStale = staleNow && (revalidating || statusError === "")
      const staleFailed = staleNow && !checkingStale && statusError !== ""

      // Verdict for a known result, computed up front so a failed stale
      // refresh can tell green/yellow last-known verdicts (which must not be
      // shown as current) from red ones (already fail-safe, stay red).
      let verdictLabel = ""
      let verdictTone: "success" | "danger" | "warning" | undefined
      if (result) {
        verdictLabel = unavailable
          ? "ZDR: Unavailable"
          : result.zdr
            ? "ZDR"
            : result.known
              ? `Non-ZDR: ${result.training ? "Training" : "No Training"}`
              : "ZDR: Unknown"
        verdictTone = unavailable
          ? "danger"
          : result.zdr
            ? "success"
            : result.known
              ? safetyRetentionOnly
                ? "warning"
                : "danger"
              : "danger"
      }
      const staleFailedVerdict = staleFailed && (verdictTone === "success" || verdictTone === "warning")

      let label: string
      let tone: "success" | "danger" | "warning" | undefined
      let detail: string
      if (checkingSwitch) {
        label = "ZDR: Checking…"
        tone = "warning"
        detail = `Checking ZDR and training status for ${resolved.name}…`
      } else if (checkingStale) {
        label = "ZDR: Checking…"
        tone = "warning"
        detail = `Re-checking ZDR and training status for ${resolved.name}…`
      } else if (staleFailedVerdict) {
        label = "ZDR ?"
        tone = "warning"
        const lastKnown =
          result && (result.zdr || !result.known || result.unavailable)
            ? zdrDetail(resolved)
            : `${zdrDetail(resolved)} ${trainingDetail(resolved)}`
        detail = `Last known: ${lastKnown}`
      } else if (result) {
        label = verdictLabel
        tone = verdictTone
        detail =
          result.zdr || !result.known || result.unavailable
            ? zdrDetail(resolved)
            : `${zdrDetail(resolved)} ${trainingDetail(resolved)}`
      } else {
        label = failed ? "ZDR: Unavailable" : "ZDR …"
        tone = failed ? "danger" : undefined
        detail = `${zdrDetail(resolved)} ${trainingDetail(resolved)}`
      }
      return {
        label,
        icon: "zdr-indicator:shield",
        tone,
        title: `${detail}${statusNotes(modelKey)}`,
      }
    },
    renderMenu: (view, props) => detailPopover(view, props),
  })

  ctx.AddCommand({
    id: "refresh",
    title: "ZDR Indicator: Refresh status",
    bind: "mod+shift+z",
    slash: { name: "zdr" },
    run: () => void refresh(true),
  })

  // Each subscription is isolated: a host that rejects one signal must not
  // abort setup and withdraw the pill/command registered above.
  const safeConnect = (label: string, connect: () => void) => {
    try {
      connect()
    } catch (err) {
      console.warn(
        `[zdr-indicator] ${label} unavailable: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
  safeConnect("Models.Changed", () => Models.Changed.Connect(kick))
  safeConnect("Sessions.RoutedChanged", () => Sessions.RoutedChanged.Connect(kick))
  safeConnect("Sessions.Changed", () => Sessions.Changed.Connect(kick))
  safeConnect("Composer.PickerChanged", () => Composer.PickerChanged.Connect(kick))
  safeConnect("session.updated", () => Server.OnEvent("session.updated").Connect(kick))
  safeConnect("session.model.selected", () =>
    Server.OnEvent("session.model.selected").Connect(kick),
  )

  // Wake/return detection: force a fresh check when the user comes back after
  // the data went stale (window focus/visibility, composer focus/typing,
  // server reconnect, or a timer gap from sleep/suspend).
  safeConnect("ctx.FocusChanged", () =>
    ctx.FocusChanged.Connect((focused: boolean) => {
      if (focused) refreshIfStale()
    }),
  )
  safeConnect("App.VisibilityChanged", () =>
    App.VisibilityChanged.Connect((visible: boolean) => {
      if (visible) refreshIfStale()
    }),
  )
  safeConnect("Composer.FocusChanged", () =>
    Composer.FocusChanged.Connect((focused: boolean) => {
      if (focused) refreshIfStale()
    }),
  )
  safeConnect("Composer.TextChanged", () => Composer.TextChanged.Connect(() => refreshIfStale()))
  safeConnect("Server.Connected", () =>
    Server.Connected.Connect((up: boolean) => {
      if (up) refreshIfStale()
    }),
  )

  console.log("[zdr-indicator] window half loaded")

  void refresh(true)
  setInterval(() => {
    const now = Date.now()
    const gap = now - lastTickAt
    lastTickAt = now
    if (gap > MISSED_TICK_MS) {
      // Sleep/suspend: timers paused. Treat as a wake and force fresh data.
      void refresh(true)
      return
    }
    void refresh()
  }, POLL_MS)
})
