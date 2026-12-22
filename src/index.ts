import { Plugin } from "@opencode/plugin"
import { ZdrIndicator } from "./rpc.js"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models"
/** Public OpenCode Console (provider `opencode`) model catalog (free + paid). */
const ZEN_MODELS_URL = "https://opencode.ai/inference/v1/models"
/** Console docs markdown; its Privacy section lists the zero-retention/no-training exceptions. */
const ZEN_POLICY_URL = "https://opencode.ai/docs/zen.md"
const OR_ZDR_URL = "https://openrouter.ai/api/v1/endpoints/zdr"
const OR_MODELS_BASE = "https://openrouter.ai/api/v1/models"
const OR_KEY_URL = "https://openrouter.ai/api/v1/key"
const USER_AGENT = "opencode-zdr-indicator/0.1.0"
const CACHE_TTL_MS = 5 * 60_000
const GO_FETCH_TIMEOUT_MS = 10_000
const ZEN_FETCH_TIMEOUT_MS = 15_000
const OR_FETCH_TIMEOUT_MS = 25_000
const ACCOUNT_FETCH_TIMEOUT_MS = 10_000
const KEY_EXPORT_TIMEOUT_MS = 10_000
/** Only this provider's models carry go.zdr / go.training flags. */
const GO_PROVIDER_ID = "opencode-go"
/** OpenCode Console (Zen) models, both free and paid. */
const OPENCODE_PROVIDER_ID = "opencode"
const OR_PROVIDER_ID = "openrouter"
/** OpenAI models connected through ChatGPT/Codex OAuth. */
const OPENAI_PROVIDER_ID = "openai"

type GoEntry = { zdr: boolean; training: boolean }

type GoCache = {
  byID: Map<string, GoEntry>
  fetchedAt: number
  error: string
}

type ZenModel = { id: string; name: string; canonicalID?: string }

type ZenVerdict = { zdr: boolean; training: boolean }

type ZenApiProvider = "openai" | "anthropic" | "google" | "xai" | "mistral"

type ZenPolicy = {
  /** Base Console policy: zero retention and no training. */
  base: ZenVerdict
  /** Model-specific Privacy exceptions keyed by normalized display name. */
  byName: Map<string, ZenVerdict>
  /** Provider API Privacy exceptions (OpenAI, Anthropic, Google, xAI, Mistral). */
  byProvider: Map<ZenApiProvider, ZenVerdict>
}

type ZenCache = {
  models: Map<string, ZenModel>
  policy: ZenPolicy
  fetchedAt: number
  error: string
}

/** OpenRouter ZDR-list rows: model id -> endpoint tag -> policy. */
type OrPolicyList = {
  byModel: Map<string, Map<string, { safetyRetention: boolean }>>
  fetchedAt: number
  error: string
}

type OrEndpoints = {
  tags: string[]
  fetchedAt: number
  error: string
}

type EndpointCounts = {
  total: number
  strictZdr: number
  safetyRetention: number
  training: number
}

type OrGroup = "anthropic" | "openai" | "google" | "xai" | "other"
type OrModelTier = "free" | "paid"

type AccountPolicy = {
  zdrRequired: Record<OrGroup, boolean>
  freeTrainingDisabled: boolean
  paidTrainingDisabled: boolean
}

type AccountCache = {
  policy?: AccountPolicy
  fetchedAt: number
  /** Epoch ms of the last credential/policy attempt, including no-key checks. */
  checkedAt: number
  error: string
}

type FetchInit = { headers?: Record<string, string>; timeoutMs: number }

function fresh(cache: { fetchedAt: number; error: string }): boolean {
  return !cache.error && cache.fetchedAt > 0 && Date.now() - cache.fetchedAt < CACHE_TTL_MS
}

async function fetchJson(url: string, init: FetchInit): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(init.timeoutMs),
  })
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status}`) as Error & { status?: number }
    err.status = response.status
    throw err
  }
  return response.json()
}

async function fetchText(url: string, init: FetchInit): Promise<string> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(init.timeoutMs),
  })
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status}`) as Error & { status?: number }
    err.status = response.status
    throw err
  }
  return response.text()
}

// -------------------------------------------------------- OpenRouter credentials

/** Key resolution (never logged): env → OpenCode credential store → auth.json fallback. */
let cachedExe: string | undefined

function opencodeDataDir(): string {
  const dataHome = process.env.XDG_DATA_HOME?.trim()
  const base = dataHome ? dataHome : path.join(os.homedir(), ".local", "share")
  return path.join(base, "opencode")
}

function readAuthFileKey(): string | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(opencodeDataDir(), "auth.json"), "utf8"))
    if (!parsed || typeof parsed !== "object") return undefined
    const entry = (parsed as Record<string, unknown>)["openrouter"]
    if (!entry || typeof entry !== "object") return undefined
    const key = (entry as Record<string, unknown>)["key"]
    return typeof key === "string" && key.trim() ? key.trim() : undefined
  } catch {
    return undefined
  }
}

function exeCandidates(): string[] {
  const list: string[] = []
  if (cachedExe) list.push(cachedExe)
  if (process.platform === "win32") {
    const appData = process.env.APPDATA?.trim()
    if (appData) {
      const exe = path.join(appData, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe")
      if (!list.includes(exe)) list.push(exe)
    }
  }
  if (!list.includes("opencode")) list.push("opencode")
  return list
}

function keyFromExport(payload: unknown): string | undefined {
  if (!Array.isArray(payload)) throw new Error("Invalid credential export")
  let unmarked: string | undefined
  let unmarkedCount = 0
  for (const item of payload) {
    if (!item || typeof item !== "object") throw new Error("Invalid credential entry")
    const record = item as Record<string, unknown>
    if (record["active"] === false) continue
    const value = record["value"]
    const key =
      value && typeof value === "object" && typeof (value as Record<string, unknown>)["key"] === "string"
        ? ((value as Record<string, unknown>)["key"] as string).trim() || undefined
        : undefined
    if (record["active"] === true) {
      // A corrupt active entry fails verification loudly instead of degrading
      // to an ambiguous or stale credential.
      if (!key) throw new Error("Invalid active credential")
      return key
    }
    // Older CLI builds omit `active`; a single unmarked entry is unambiguous.
    if (key) {
      unmarkedCount++
      unmarked ??= key
    }
  }
  return unmarkedCount === 1 ? unmarked : undefined
}

async function resolveOpenRouterKey(): Promise<string | undefined> {
  const fromEnv = process.env.OPENROUTER_API_KEY?.trim()
  if (fromEnv) return fromEnv
  for (const exe of exeCandidates()) {
    try {
      const { stdout } = await execFileAsync(exe, ["auth", "export", "openrouter"], {
        timeout: KEY_EXPORT_TIMEOUT_MS,
        maxBuffer: 1_000_000,
        windowsHide: true,
      })
      const text = stdout.replace(/^\uFEFF/, "").trim()
      const key = keyFromExport(JSON.parse(text))
      cachedExe = exe
      return key
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue
      // A numeric exit code means the CLI ran and refused (for example the
      // integration is not connected). That is a normal no-credential state,
      // not a failure: degrade to keyless model-level classification.
      if (typeof (err as { code?: unknown }).code === "number") return undefined
      // Command errors and JSON parse errors can contain credential material.
      throw new Error("Unable to verify the active OpenRouter credential")
    }
  }
  // Legacy installations only: no CLI executable was found.
  return readAuthFileKey()
}

// -------------------------------------------------------------- OpenRouter policy

const OR_GROUPS: readonly OrGroup[] = ["anthropic", "openai", "google", "xai", "other"]

function orGroup(modelID: string): OrGroup {
  const author = modelID.replace(/^~/, "").split("/")[0]?.toLowerCase() ?? ""
  if (author === "anthropic") return "anthropic"
  if (author === "openai") return "openai"
  if (author === "google") return "google"
  if (author === "xai" || author === "x-ai" || author === "spacexsi") return "xai"
  return "other"
}

function orModelTier(modelID: string): OrModelTier {
  return modelID.toLowerCase().endsWith(":free") ? "free" : "paid"
}

function parseAccountPolicy(payload: unknown): AccountPolicy {
  if (!payload || typeof payload !== "object") throw new Error("unexpected account policy response")
  const data = ((payload as Record<string, unknown>)["data"] ?? payload) as Record<string, unknown>
  const policy = data["data_policy"]
  if (!policy || typeof policy !== "object") throw new Error("account policy unavailable")
  const record = policy as Record<string, unknown>
  const zdr = record["zdr_required"]
  if (!zdr || typeof zdr !== "object") throw new Error("unexpected account policy shape")
  const flags = zdr as Record<string, unknown>
  function requiredFlag(source: Record<string, unknown>, field: string): boolean {
    const value = source[field]
    if (typeof value !== "boolean") throw new Error(`Missing or invalid account policy flag: ${field}`)
    return value
  }
  const zdrRequired = {} as Record<OrGroup, boolean>
  for (const group of OR_GROUPS) zdrRequired[group] = requiredFlag(flags, group)
  return {
    zdrRequired,
    freeTrainingDisabled: requiredFlag(record, "free_model_training_disabled"),
    paidTrainingDisabled: requiredFlag(record, "paid_model_training_disabled"),
  }
}

function parseGoModels(payload: unknown): Map<string, GoEntry> {
  const byID = new Map<string, GoEntry>()
  if (!payload || typeof payload !== "object") return byID
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return byID
  for (const item of data) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    const id = record["id"]
    const go = record["go"]
    if (typeof id !== "string" || !id || !go || typeof go !== "object") continue
    const flags = go as Record<string, unknown>
    byID.set(id.toLowerCase(), {
      zdr: flags["zdr"] === true,
      // Only an explicit `training: false` counts as no-training.
      training: flags["training"] !== false,
    })
  }
  return byID
}

function parseZenModels(payload: unknown): Map<string, ZenModel> {
  const byID = new Map<string, ZenModel>()
  if (!payload || typeof payload !== "object") return byID
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return byID
  for (const item of data) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    const id = record["id"]
    if (typeof id !== "string" || !id) continue
    const name = typeof record["name"] === "string" && record["name"] ? record["name"] : id
    const canonicalID =
      typeof record["canonical_id"] === "string" && record["canonical_id"]
        ? record["canonical_id"]
        : undefined
    byID.set(id.toLowerCase(), { id, name, ...(canonicalID ? { canonicalID } : {}) })
  }
  return byID
}

/** Normalize display names from model catalogs and docs' bullet labels. */
function normalizePolicyName(name: string): string {
  return name
    .replace(/\s*\([^)]*\)\s*$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function defaultZenPolicy(): ZenPolicy {
  return {
    base: { zdr: true, training: false },
    byName: new Map(),
    byProvider: new Map(),
  }
}

function matchZenApiProvider(name: string): ZenApiProvider | undefined {
  const match = /^(openai|anthropic|google|xai|mistral)\s+apis?\b/.exec(name)
  return match ? (match[1] as ZenApiProvider) : undefined
}

function parseZenPolicy(markdown: string): ZenPolicy {
  const policy = defaultZenPolicy()
  const heading = /^##\s+Privacy\s*$/m.exec(markdown)
  if (!heading) throw new Error("unexpected privacy page shape: missing Privacy section")
  const rest = markdown.slice(heading.index + heading[0].length)
  const nextHeading = /^##\s+/m.exec(rest)
  const section = nextHeading ? rest.slice(0, nextHeading.index) : rest
  if (!/zero-retention/i.test(section) || !/do not use your data for model training/i.test(section)) {
    throw new Error("unexpected privacy page shape: missing base policy")
  }
  for (const rawLine of section.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!/^(?:[-+*]|\d+[.)])(?:\s|$)/.test(line)) continue
    const match = /^-\s+([^:]+):\s+(.+)$/.exec(line)
    if (!match || /\s[–—-]\s/.test(match[1]) || !normalizePolicyName(match[1])) {
      throw new Error("unexpected privacy page shape: unrecognized exception bullet")
    }
    const name = normalizePolicyName(match[1])
    // Batch mode is opt-in and not part of a normal model request.
    if (name === "batches") continue
    const text = match[2]
    const noTraining =
      /not used for (?:model )?training/i.test(text) ||
      /does not use your data for (?:model )?training/i.test(text) ||
      /no data training/i.test(text) ||
      /not used to train/i.test(text)
    // Every exception disables ZDR (the exception is to the zero-retention base).
    // Training only becomes true when the exception says data is used to improve
    // or train a model; retention-only exceptions inherit the base no-training rule.
    const verdict: ZenVerdict = {
      zdr: false,
      training: !noTraining && /(?:improve|train)/i.test(text),
    }
    const provider = matchZenApiProvider(name)
    if (provider) policy.byProvider.set(provider, verdict)
    else policy.byName.set(name, verdict)
  }
  if (policy.byName.size === 0 && policy.byProvider.size === 0) {
    throw new Error("unexpected privacy page shape: no exceptions parsed")
  }
  return policy
}

function zenApiProviderFor(model: ZenModel): ZenApiProvider | undefined {
  const canonical = model.canonicalID?.toLowerCase() ?? ""
  const author = canonical.split("/")[0] ?? ""
  if (author === "openai") return "openai"
  if (author === "anthropic") return "anthropic"
  if (author === "google") return "google"
  if (author === "xai" || author === "x-ai" || author === "spacexsi") return "xai"
  if (author === "mistral") return "mistral"
  if (canonical) return undefined
  // Fallback when a catalog entry has no canonical_id.
  const id = model.id.toLowerCase()
  if (id.startsWith("gpt-") || id.startsWith("text-embedding-") || id.startsWith("whisper-")) {
    return "openai"
  }
  if (id.startsWith("claude-")) return "anthropic"
  if (id.startsWith("gemini-") || id.startsWith("veo-")) return "google"
  if (id.startsWith("grok-")) return "xai"
  if (id.startsWith("mistral-") || id.startsWith("codestral-") || id.startsWith("voxtral-")) {
    return "mistral"
  }
  return undefined
}

function zenVerdictFor(model: ZenModel, policy: ZenPolicy): ZenVerdict | undefined {
  const named = policy.byName.get(normalizePolicyName(model.name))
  if (named) return named
  const provider = zenApiProviderFor(model)
  // A mapped API provider without a parsed exception stays unknown rather than
  // silently claiming the base zero-retention policy.
  if (provider) return policy.byProvider.get(provider)
  return policy.base
}

function parseOrPolicyList(payload: unknown): Map<string, Map<string, { safetyRetention: boolean }>> {
  const byModel = new Map<string, Map<string, { safetyRetention: boolean }>>()
  if (!payload || typeof payload !== "object") return byModel
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return byModel
  for (const item of data) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    const modelID = record["model_id"]
    const tag = record["tag"]
    if (typeof modelID !== "string" || !modelID || typeof tag !== "string" || !tag) continue
    const key = modelID.toLowerCase()
    let endpoints = byModel.get(key)
    if (!endpoints) {
      endpoints = new Map()
      byModel.set(key, endpoints)
    }
    // Fail safe: only an explicit boolean `false` is strict ZDR. A missing or
    // malformed flag is treated as Safety Retention (non-ZDR, no training).
    endpoints.set(tag.toLowerCase(), { safetyRetention: record["safety_retention"] !== false })
  }
  return byModel
}

function parseOrEndpointTags(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return []
  const data = (payload as { data?: unknown }).data
  if (!data || typeof data !== "object") return []
  const endpoints = (data as { endpoints?: unknown }).endpoints
  if (!Array.isArray(endpoints)) return []
  const tags: string[] = []
  for (const item of endpoints) {
    const tag = (item as { tag?: unknown } | null)?.tag
    if (typeof tag !== "string" || !tag.trim()) throw new Error("Invalid OpenRouter endpoint tag")
    tags.push(tag.toLowerCase())
  }
  return tags
}

function orEndpointsUrl(modelID: string): string {
  const pathPart = modelID
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/")
  return `${OR_MODELS_BASE}/${pathPart}/endpoints`
}

const keyOf = (providerID: string, modelID: string) => `${providerID}/${modelID}`

function unknownResult(providerID: string, modelID: string) {
  return { providerID, modelID, zdr: false, training: true, known: false, basis: "unknown" as const }
}

function openAIUnknownResult(providerID: string, modelID: string) {
  // ChatGPT/Codex OAuth follows the ChatGPT workspace policy. OpenAI's
  // published ZDR controls are for eligible API organizations and do not
  // establish a ZDR verdict for this OAuth path.
  return { providerID, modelID, zdr: false, training: true, known: false, basis: "openai" as const }
}

export default Plugin.define({
  id: "zdr-indicator",
  async setup(ctx) {
    let goCache: GoCache = { byID: new Map(), fetchedAt: 0, error: "" }
    let goInflight: Promise<GoCache> | undefined

    let zenCache: ZenCache = { models: new Map(), policy: defaultZenPolicy(), fetchedAt: 0, error: "" }
    let zenInflight: Promise<ZenCache> | undefined

    let orListCache: OrPolicyList = { byModel: new Map(), fetchedAt: 0, error: "" }
    let orListInflight: Promise<OrPolicyList> | undefined
    const orEndpointsCache = new Map<string, OrEndpoints>()
    const orEndpointsInflight = new Map<string, Promise<OrEndpoints>>()

    let accountCache: AccountCache = { fetchedAt: 0, checkedAt: 0, error: "" }
    let accountInflight: Promise<AccountCache> | undefined

    async function refreshGo(force: boolean): Promise<GoCache> {
      if (!force && fresh(goCache)) return goCache
      if (goInflight) return goInflight
      goInflight = (async (): Promise<GoCache> => {
        try {
          const byID = parseGoModels(await fetchJson(GO_MODELS_URL, { timeoutMs: GO_FETCH_TIMEOUT_MS }))
          if (byID.size === 0) throw new Error("unexpected response shape")
          goCache = { byID, fetchedAt: Date.now(), error: "" }
        } catch (err) {
          // Keep serving the last good list; surface the failure instead.
          goCache = { ...goCache, error: err instanceof Error ? err.message : String(err) }
        }
        return goCache
      })()
      try {
        return await goInflight
      } finally {
        goInflight = undefined
      }
    }

    async function refreshZen(force: boolean): Promise<ZenCache> {
      if (!force && fresh(zenCache)) return zenCache
      if (zenInflight) return zenInflight
      zenInflight = (async (): Promise<ZenCache> => {
        try {
          const [modelsPayload, policyMarkdown] = await Promise.all([
            fetchJson(ZEN_MODELS_URL, { timeoutMs: ZEN_FETCH_TIMEOUT_MS }),
            fetchText(ZEN_POLICY_URL, {
              timeoutMs: ZEN_FETCH_TIMEOUT_MS,
              headers: { Accept: "text/markdown, text/plain;q=0.9, */*;q=0.1" },
            }),
          ])
          const models = parseZenModels(modelsPayload)
          if (models.size === 0) throw new Error("unexpected model list shape")
          const policy = parseZenPolicy(policyMarkdown)
          zenCache = { models, policy, fetchedAt: Date.now(), error: "" }
        } catch (err) {
          // Keep serving the last good catalog/policy; surface the failure.
          zenCache = { ...zenCache, error: err instanceof Error ? err.message : String(err) }
        }
        return zenCache
      })()
      try {
        return await zenInflight
      } finally {
        zenInflight = undefined
      }
    }

    async function refreshOrList(force: boolean): Promise<OrPolicyList> {
      if (!force && fresh(orListCache)) return orListCache
      if (orListInflight) return orListInflight
      orListInflight = (async (): Promise<OrPolicyList> => {
        try {
          const byModel = parseOrPolicyList(await fetchJson(OR_ZDR_URL, { timeoutMs: OR_FETCH_TIMEOUT_MS }))
          if (byModel.size === 0) throw new Error("unexpected response shape")
          orListCache = { byModel, fetchedAt: Date.now(), error: "" }
        } catch (err) {
          // Keep the last good list; the error is surfaced in the popover notes.
          orListCache = { ...orListCache, error: err instanceof Error ? err.message : String(err) }
        }
        return orListCache
      })()
      try {
        return await orListInflight
      } finally {
        orListInflight = undefined
      }
    }

    async function refreshOrEndpoints(modelID: string, force: boolean): Promise<OrEndpoints> {
      const key = modelID.toLowerCase()
      const cached = orEndpointsCache.get(key)
      if (cached && !force && fresh(cached)) return cached
      const pending = orEndpointsInflight.get(key)
      if (pending) return pending
      const request = (async (): Promise<OrEndpoints> => {
        try {
          const tags = parseOrEndpointTags(await fetchJson(orEndpointsUrl(modelID), { timeoutMs: OR_FETCH_TIMEOUT_MS }))
          if (tags.length === 0) throw new Error("no OpenRouter endpoints listed")
          const next: OrEndpoints = { tags, fetchedAt: Date.now(), error: "" }
          orEndpointsCache.set(key, next)
          return next
        } catch (err) {
          const previous = orEndpointsCache.get(key)
          const next: OrEndpoints = {
            tags: previous?.tags ?? [],
            fetchedAt: previous?.fetchedAt ?? 0,
            error: err instanceof Error ? err.message : String(err),
          }
          orEndpointsCache.set(key, next)
          return next
        }
      })()
      orEndpointsInflight.set(key, request)
      try {
        return await request
      } finally {
        orEndpointsInflight.delete(key)
      }
    }

    async function refreshAccountPolicy(force: boolean): Promise<AccountCache> {
      // An earlier request may have started before a credential switch.
      while (accountInflight) {
        if (!force) return accountInflight
        await accountInflight
      }
      const fresh =
        accountCache.checkedAt > 0 && Date.now() - accountCache.checkedAt < CACHE_TTL_MS
      if (fresh && !force) return accountCache
      accountInflight = (async (): Promise<AccountCache> => {
        const now = Date.now()
        const attempt = (candidate: string) =>
          fetchJson(OR_KEY_URL, {
            timeoutMs: ACCOUNT_FETCH_TIMEOUT_MS,
            headers: { Authorization: `Bearer ${candidate}` },
          }).then(parseAccountPolicy)
        try {
          const key = await resolveOpenRouterKey()
          if (!key) {
            accountCache = { fetchedAt: 0, checkedAt: now, error: "" }
            return accountCache
          }
          let policy: AccountPolicy
          try {
            policy = await attempt(key)
          } catch (err) {
            const status = (err as { status?: number } | null)?.status
            if (status === 401 || status === 403) {
              // auth.json may be stale after a key rotation; retry once with the live store.
              const liveKey = await resolveOpenRouterKey()
              if (!liveKey || liveKey === key) throw err
              policy = await attempt(liveKey)
            } else {
              throw err
            }
          }
          const fetchedAt = Date.now()
          accountCache = { policy, fetchedAt, checkedAt: fetchedAt, error: "" }
        } catch (err) {
          // Never exclude training endpoints using unverified restrictions.
          // Retry on the next lookup, even within the previous policy's TTL.
          accountCache = {
            fetchedAt: 0,
            checkedAt: 0,
            error: err instanceof Error ? err.message : String(err),
          }
        }
        return accountCache
      })()
      try {
        return await accountInflight
      } finally {
        accountInflight = undefined
      }
    }

    const registration = await ctx.rpc.register(ZdrIndicator, {
      lookup: async (input) => {
        const body = (input ?? {}) as { force?: unknown; models?: unknown; focus?: unknown }
        const force = body.force === true
        const rawModels = Array.isArray(body.models) ? body.models : []
        const rawFocus = Array.isArray(body.focus) ? body.focus : []

        const parseRef = (item: unknown): { providerID: string; modelID: string } | undefined => {
          if (!item || typeof item !== "object") return undefined
          const record = item as Record<string, unknown>
          const providerID = typeof record.providerID === "string" ? record.providerID : ""
          const modelID = typeof record.modelID === "string" ? record.modelID : ""
          if (!providerID || !modelID) return undefined
          return { providerID, modelID }
        }
        const models = rawModels.flatMap((item) => {
          const ref = parseRef(item)
          return ref ? [ref] : []
        })
        const focusKeys = new Set<string>()
        for (const item of rawFocus) {
          const ref = parseRef(item)
          if (ref) focusKeys.add(keyOf(ref.providerID, ref.modelID))
        }

        const needsGo = models.some((m) => m.providerID === GO_PROVIDER_ID)
        const needsOr = models.some(
          (m) => m.providerID === OR_PROVIDER_ID && focusKeys.has(keyOf(m.providerID, m.modelID)),
        )
        const needsZen = models.some((m) => m.providerID === OPENCODE_PROVIDER_ID)
        const [goState, zen, orList, account] = await Promise.all([
          needsGo ? refreshGo(force) : undefined,
          needsZen ? refreshZen(force) : undefined,
          needsOr ? refreshOrList(force) : undefined,
          needsOr ? refreshAccountPolicy(force) : undefined,
        ])
        const endpointStates = new Map<string, OrEndpoints>()

        const results: Array<Record<string, unknown>> = []
        for (const model of models) {
          const { providerID, modelID } = model
          const key = keyOf(providerID, modelID)

          if (providerID === GO_PROVIDER_ID && goState) {
            const entry = goState.byID.get(modelID.toLowerCase())
            if (!entry) {
              results.push(unknownResult(providerID, modelID))
              continue
            }
            results.push({
              providerID,
              modelID,
              zdr: entry.zdr,
              training: entry.training,
              known: true,
              basis: "go",
            })
            continue
          }

          // OpenCode Console/Zen models: the catalog gives display names and
          // upstream providers; the docs Privacy section defines the base
          // zero-retention/no-training rule plus model and provider-API exceptions.
          if (providerID === OPENCODE_PROVIDER_ID && zen) {
            const entry = zen.models.get(modelID.toLowerCase())
            const verdict = entry ? zenVerdictFor(entry, zen.policy) : undefined
            if (!verdict) {
              results.push(unknownResult(providerID, modelID))
              continue
            }
            results.push({
              providerID,
              modelID,
              zdr: verdict.zdr,
              training: verdict.training,
              known: true,
              basis: "opencode",
            })
            continue
          }

          // OpenRouter is checked in detail only for the focused (active) model;
          // per-model endpoint lookups are too expensive for the whole catalog.
          if (providerID === OR_PROVIDER_ID && focusKeys.has(key) && orList) {
            const endpoints = await refreshOrEndpoints(modelID, force)
            endpointStates.set(key, endpoints)
            // Without a successfully fetched list or any endpoint tag, we have no verdict.
            if (orList.fetchedAt === 0 || endpoints.tags.length === 0) {
              results.push(unknownResult(providerID, modelID))
              continue
            }
            const policy = orList.byModel.get(modelID.toLowerCase())
            let strictZdr = 0
            let safetyRetention = 0
            let training = 0
            for (const tag of endpoints.tags) {
              const entry = policy?.get(tag)
              if (!entry) {
                // Absent from the ZDR list: OpenRouter conservatively treats the
                // endpoint as retaining and training on data.
                training++
              } else if (entry.safetyRetention) {
                safetyRetention++
              } else {
                strictZdr++
              }
            }
            const total = endpoints.tags.length
            const endpointCounts: EndpointCounts = { total, strictZdr, safetyRetention, training }

            const group = orGroup(modelID)
            const modelTier = orModelTier(modelID)
            const accountPolicy = account?.policy
            const zdrEnforced = accountPolicy ? accountPolicy.zdrRequired[group] === true : false
            const trainingDisabled = accountPolicy
              ? modelTier === "free"
                ? accountPolicy.freeTrainingDisabled
                : accountPolicy.paidTrainingDisabled
              : false
            const accountInfo = accountPolicy
              ? { zdrEnforced, trainingDisabled, group, modelTier }
              : undefined

            let zdr: boolean
            let resultTraining: boolean
            let unavailable = false
            if (zdrEnforced || trainingDisabled) {
              // Both constraints exclude the Retention & Training tier. What remains
              // is strict-ZDR endpoints plus Safety Retention endpoints (retained for
              // abuse monitoring only, never used for training). If Safety Retention is
              // allowed under ZDR enforcement it prevents a guaranteed-ZDR verdict, so
              // it is treated conservatively as non-ZDR/no-training.
              const nonTraining = strictZdr + safetyRetention
              if (nonTraining === 0) {
                unavailable = true
                zdr = false
                resultTraining = false
              } else if (safetyRetention > 0) {
                zdr = false
                resultTraining = false
              } else {
                zdr = true
                resultTraining = false
              }
            } else {
              zdr = strictZdr === total
              resultTraining = training > 0
            }

            results.push({
              providerID,
              modelID,
              zdr,
              training: resultTraining,
              known: true,
              basis: "openrouter",
              endpointCounts,
              ...(unavailable ? { unavailable: true } : {}),
              ...(accountInfo ? { account: accountInfo } : {}),
            })
            continue
          }

          // ChatGPT/Codex OAuth is a recognized OpenAI path, but its
          // account/workspace retention and training settings are not exposed
          // through a stable public policy API. Stay conservatively unknown;
          // do not apply OpenAI API ZDR claims to ChatGPT OAuth.
          if (providerID === OPENAI_PROVIDER_ID) {
            results.push(openAIUnknownResult(providerID, modelID))
            continue
          }

          results.push(unknownResult(providerID, modelID))
        }

        // Check freshness at delivery, including last-good data retained on failure.
        const errors = new Set<string>()
        function issue(label: string, source?: { fetchedAt: number; error: string }) {
          if (!source || fresh(source)) return ""
          const message = `${label}: ${source.error || "Policy data is stale."}`
          errors.add(message)
          return message
        }
        const goError = issue("Go list", goState)
        const zenError = issue("OpenCode Console", zen)
        const routerErrors = [
          issue("OpenRouter list", orList),
          issue("OpenRouter account", account?.policy || account?.error ? account : undefined),
        ]
        for (const [index, { providerID, modelID }] of models.entries()) {
          const endpoints = endpointStates.get(keyOf(providerID, modelID))
          let policyError = ""
          let verifiedAt = 0
          if (providerID === GO_PROVIDER_ID) verifiedAt = goState?.fetchedAt ?? 0
          if (providerID === OPENCODE_PROVIDER_ID) verifiedAt = zen?.fetchedAt ?? 0
          if (providerID === GO_PROVIDER_ID) policyError = goError
          if (providerID === OPENCODE_PROVIDER_ID) policyError = zenError
          if (endpoints) {
            verifiedAt = Math.min(orList?.fetchedAt ?? 0, endpoints.fetchedAt, account?.checkedAt ?? 0)
            policyError = [...routerErrors, issue(`OpenRouter endpoints (${modelID})`, endpoints)]
              .filter(Boolean).join("; ")
          }
          results[index].policyError = policyError
          results[index].verifiedAt = policyError ? 0 : verifiedAt
        }
        return {
          fetchedAt: goState?.fetchedAt ?? 0,
          stale: errors.size > 0,
          error: [...errors].join("; "),
          results,
        }
      },
    })

    return () => {
      void registration.dispose().catch(() => {})
    }
  },
})
