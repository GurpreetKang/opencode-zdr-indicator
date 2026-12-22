// Run with: bun run test/openrouter.test.ts
import os from "node:os"
import path from "node:path"
import fs from "node:fs"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

// Simulate the promisified CLI without accessing the user's credential store.
let exportMode:
  | "missing" | "timeout" | "malformed" | "empty" | "active" | "not-configured"
  | "unmarked-single" | "unmarked-multi" | "inactive-plus-unmarked"
  | "unmarked-no-key" | "active-empty" = "missing"
let exportCalls = 0
const original = Object.getOwnPropertyDescriptor(execFile, promisify.custom)!
Object.defineProperty(execFile, promisify.custom, {
  configurable: true,
  value: async () => {
    exportCalls++
    if (exportMode === "missing") throw Object.assign(new Error(), { code: "ENOENT" })
    if (exportMode === "not-configured") {
      // Mirrors a real disconnected integration: the CLI runs and exits 1.
      const err: any = new Error("Command failed: opencode auth export openrouter\nIntegration not found: openrouter")
      err.code = 1
      throw err
    }
    if (exportMode === "timeout") throw new Error("timeout fixture-secret")
    if (exportMode === "malformed") return { stdout: "fixture-secret" }
    if (exportMode === "empty") return { stdout: "[]" }
    if (exportMode === "unmarked-single") return { stdout: JSON.stringify([{ value: { key: "fixture-b" } }]) }
    if (exportMode === "unmarked-multi") {
      return { stdout: JSON.stringify([{ value: { key: "fixture-a" } }, { value: { key: "fixture-b" } }]) }
    }
    if (exportMode === "inactive-plus-unmarked") {
      return { stdout: JSON.stringify([{ active: false, value: { key: "fixture-a" } }, { value: { key: "fixture-b" } }]) }
    }
    if (exportMode === "unmarked-no-key") return { stdout: JSON.stringify([{ value: {} }]) }
    if (exportMode === "active-empty") return { stdout: JSON.stringify([{ active: true, value: { key: "" } }]) }
    return { stdout: JSON.stringify([{ active: true, value: { key: "fixture-b" } }]) }
  },
})
const { default: plugin } = await import("../src/index.ts").finally(() => {
  Object.defineProperty(execFile, promisify.custom, original)
})

const GO_PAYLOAD = {
  object: "list",
  data: [
    { id: "deepseek-v4.1-flash", go: { zdr: true, training: false } },
  ],
}

type EndpointTag = string
type EndpointResponse = EndpointTag[] | { status: number }

const zdrRows: Array<Record<string, unknown>> = [
  { model_id: "meta/only-strict", tag: "p1", safety_retention: false },
  { model_id: "meta/only-strict", tag: "p2", safety_retention: false },
  { model_id: "meta/strict-and-training", tag: "p1", safety_retention: false },
  { model_id: "meta/strict-and-training", tag: "p2", safety_retention: false },
  { model_id: "meta/strict-sr-training", tag: "p1", safety_retention: false },
  { model_id: "meta/strict-sr-training", tag: "p2", safety_retention: false },
  { model_id: "meta/strict-sr-training", tag: "s1", safety_retention: true },
  { model_id: "meta/only-sr", tag: "s1", safety_retention: true },
  { model_id: "meta/mixed-sr-no-training", tag: "p1", safety_retention: false },
  { model_id: "meta/mixed-sr-no-training", tag: "s1", safety_retention: true },
  { model_id: "openai/openai-strict-training", tag: "p1", safety_retention: false },
  // Missing safety_retention must fail safe to Safety Retention, not strict ZDR.
  { model_id: "meta/malformed-sr", tag: "m1" },
]

const endpointTags: Record<string, EndpointResponse> = {
  "meta/only-strict": ["p1", "p2"],
  "meta/strict-and-training": ["p1", "p2", "t1", "t2"],
  "meta/strict-sr-training": ["p1", "p2", "s1", "t1", "t2"],
  "meta/only-training": ["t1", "t2"],
  "meta/only-sr": ["s1"],
  "meta/mixed-sr-no-training": ["p1", "s1"],
  "openai/openai-strict-training": ["p1", "t1"],
  "meta/malformed-sr": ["m1"],
  "meta/free-training:free": ["t1"],
}

let keyStatus = 200
let keyPayload: unknown = null
let keyCalls = 0
let zdrCalls = 0
let failList = false

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function setAccountPolicy(options: {
  zdr?: Partial<Record<"anthropic" | "openai" | "google" | "xai" | "other", boolean>>
  freeTrainingDisabled?: boolean
  paidTrainingDisabled?: boolean
}) {
  keyStatus = 200
  keyPayload = {
    data: {
      data_policy: {
        zdr_required: {
          anthropic: false,
          openai: false,
          google: false,
          xai: false,
          other: false,
          ...options.zdr,
        },
        free_model_training_disabled: options.freeTrainingDisabled === true,
        paid_model_training_disabled: options.paidTrainingDisabled === true,
      },
    },
  }
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  if (url === "https://opencode.ai/inference/go/v1/models") return jsonResponse(GO_PAYLOAD)
  if (url === "https://openrouter.ai/api/v1/endpoints/zdr") {
    zdrCalls++
    if (failList) return new Response("list unavailable", { status: 503 })
    return jsonResponse({ data: zdrRows })
  }
  if (url === "https://openrouter.ai/api/v1/key") {
    keyCalls++
    const auth = new Headers(init?.headers).get("Authorization")
    if (auth === "Bearer fixture-a") setAccountPolicy({ zdr: { other: true } })
    if (auth === "Bearer fixture-b") setAccountPolicy({})
    return jsonResponse(keyPayload, keyStatus)
  }
  const match = /^https:\/\/openrouter\.ai\/api\/v1\/models\/(.+)\/endpoints$/.exec(url)
  if (match) {
    const modelID = match[1]
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/")
    const entry = endpointTags[modelID] ?? []
    if (!Array.isArray(entry)) {
      return new Response("upstream failure", { status: entry.status })
    }
    const endpoints = entry.map((tag) => tag === "missing-tag" ? { provider_name: "Other" } : { tag })
    return jsonResponse({ data: { endpoints } })
  }
  return new Response("not found", { status: 404 })
}) as typeof fetch

function mockCtx(handlersOut: { lookup?: (input: unknown) => Promise<any> }) {
  return {
    rpc: {
      register: async (_def: unknown, handlers: { lookup: (input: unknown) => Promise<any> }) => {
        handlersOut.lookup = handlers.lookup
        return { dispose: async () => {} }
      },
    },
  }
}

let failed = 0
function check(name: string, condition: boolean, extra?: unknown) {
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${condition ? "" : ` :: ${JSON.stringify(extra)}`}`)
  if (!condition) failed++
}

const ref = (modelID: string) => ({ providerID: "openrouter", modelID })
const models = [
  ref("meta/only-strict"),
  ref("meta/strict-and-training"),
  ref("meta/strict-sr-training"),
  ref("meta/only-training"),
  ref("meta/only-sr"),
  ref("meta/mixed-sr-no-training"),
  ref("openai/openai-strict-training"),
  ref("meta/malformed-sr"),
  ref("meta/free-training:free"),
]

const byModel = (out: any) =>
  new Map<string, any>(out.results.map((r: any) => [`${r.providerID}/${r.modelID}`, r]))

// Use an env key so tests never touch the user's OpenCode credential store.
process.env.OPENROUTER_API_KEY = "test-openrouter-key"

const h1: { lookup?: (input: unknown) => Promise<any> } = {}
const dispose1 = await (plugin as any).setup(mockCtx(h1))
const lookup1 = h1.lookup!

// A. No account constraints: model-level rules (strict, SR, training).
setAccountPolicy({})
const outA = await lookup1({ force: true, models, focus: models })
const mA = byModel(outA)
check("clean OR lookup has no error and is fresh", outA.error === "" && outA.stale === false, outA)
check(
  "model-level all-strict → ZDR",
  mA.get("openrouter/meta/only-strict")?.zdr === true &&
    mA.get("openrouter/meta/only-strict")?.training === false &&
    mA.get("openrouter/meta/only-strict")?.basis === "openrouter" &&
    JSON.stringify(mA.get("openrouter/meta/only-strict")?.endpointCounts) ===
      JSON.stringify({ total: 2, strictZdr: 2, safetyRetention: 0, training: 0 }),
  mA.get("openrouter/meta/only-strict"),
)
check(
  "model-level strict + training → Non-ZDR Training",
  mA.get("openrouter/meta/strict-and-training")?.zdr === false &&
    mA.get("openrouter/meta/strict-and-training")?.training === true,
  mA.get("openrouter/meta/strict-and-training"),
)
check(
  "model-level strict + SR + training counts all tiers",
  JSON.stringify(mA.get("openrouter/meta/strict-sr-training")?.endpointCounts) ===
    JSON.stringify({ total: 5, strictZdr: 2, safetyRetention: 1, training: 2 }) &&
    mA.get("openrouter/meta/strict-sr-training")?.zdr === false &&
    mA.get("openrouter/meta/strict-sr-training")?.training === true,
  mA.get("openrouter/meta/strict-sr-training"),
)
check(
  "model-level SR without training → Non-ZDR No Training",
  mA.get("openrouter/meta/mixed-sr-no-training")?.zdr === false &&
    mA.get("openrouter/meta/mixed-sr-no-training")?.training === false &&
    mA.get("openrouter/meta/mixed-sr-no-training")?.account?.zdrEnforced === false,
  mA.get("openrouter/meta/mixed-sr-no-training"),
)
check(
  "model-level training-only model",
  mA.get("openrouter/meta/only-training")?.zdr === false &&
    mA.get("openrouter/meta/only-training")?.training === true,
  mA.get("openrouter/meta/only-training"),
)
check(
  "missing safety_retention fails safe to Safety Retention",
  mA.get("openrouter/meta/malformed-sr")?.zdr === false &&
    mA.get("openrouter/meta/malformed-sr")?.training === false &&
    mA.get("openrouter/meta/malformed-sr")?.endpointCounts?.strictZdr === 0 &&
    mA.get("openrouter/meta/malformed-sr")?.endpointCounts?.safetyRetention === 1,
  mA.get("openrouter/meta/malformed-sr"),
)
check(
  "OpenAI group mapping and paid tier",
  mA.get("openrouter/openai/openai-strict-training")?.account?.group === "openai" &&
    mA.get("openrouter/openai/openai-strict-training")?.account?.modelTier === "paid",
  mA.get("openrouter/openai/openai-strict-training"),
)

// B. Account ZDR enforced: T excluded; strict-only becomes ZDR, SR remains yellow-conservative.
setAccountPolicy({ zdr: { other: true, openai: true } })
const outB = await lookup1({ force: true, models, focus: models })
const mB = byModel(outB)
check("ZDR-enforced lookup is clean", outB.error === "" && outB.stale === false, outB)
check(
  "ZDR enforced: strict + training → ZDR (training endpoints excluded)",
  mB.get("openrouter/meta/strict-and-training")?.zdr === true &&
    mB.get("openrouter/meta/strict-and-training")?.training === false &&
    mB.get("openrouter/meta/strict-and-training")?.account?.zdrEnforced === true,
  mB.get("openrouter/meta/strict-and-training"),
)
check(
  "ZDR enforced: strict + SR + training → Non-ZDR No Training",
  mB.get("openrouter/meta/strict-sr-training")?.zdr === false &&
    mB.get("openrouter/meta/strict-sr-training")?.training === false &&
    mB.get("openrouter/meta/strict-sr-training")?.unavailable !== true,
  mB.get("openrouter/meta/strict-sr-training"),
)
check(
  "ZDR enforced: only training endpoints → Unavailable",
  mB.get("openrouter/meta/only-training")?.unavailable === true &&
    mB.get("openrouter/meta/only-training")?.zdr === false &&
    mB.get("openrouter/meta/only-training")?.training === false,
  mB.get("openrouter/meta/only-training"),
)
check(
  "ZDR enforced: only SR endpoint → Non-ZDR No Training",
  mB.get("openrouter/meta/only-sr")?.zdr === false &&
    mB.get("openrouter/meta/only-sr")?.training === false &&
    mB.get("openrouter/meta/only-sr")?.unavailable !== true,
  mB.get("openrouter/meta/only-sr"),
)
check(
  "ZDR enforced: OpenAI group strict + training → ZDR",
  mB.get("openrouter/openai/openai-strict-training")?.zdr === true &&
    mB.get("openrouter/openai/openai-strict-training")?.account?.zdrEnforced === true,
  mB.get("openrouter/openai/openai-strict-training"),
)

// C. Only training disabled: T excluded, SR remains eligible (red in GUI).
setAccountPolicy({ paidTrainingDisabled: true })
const outC = await lookup1({ force: true, models, focus: models })
const mC = byModel(outC)
check(
  "training disabled: strict + training → ZDR",
  mC.get("openrouter/meta/strict-and-training")?.zdr === true &&
    mC.get("openrouter/meta/strict-and-training")?.account?.trainingDisabled === true &&
    mC.get("openrouter/meta/strict-and-training")?.account?.zdrEnforced === false,
  mC.get("openrouter/meta/strict-and-training"),
)
check(
  "training disabled: only training → Unavailable",
  mC.get("openrouter/meta/only-training")?.unavailable === true,
  mC.get("openrouter/meta/only-training"),
)
check(
  "training disabled: paid-only rule does not exclude free model training",
  mC.get("openrouter/meta/free-training:free")?.unavailable !== true &&
    mC.get("openrouter/meta/free-training:free")?.account?.modelTier === "free" &&
    mC.get("openrouter/meta/free-training:free")?.training === true,
  mC.get("openrouter/meta/free-training:free"),
)

// D. Endpoint fetch failure must surface in both error and stale.
endpointTags["meta/endpoint-fail"] = { status: 500 }
const outD = await lookup1({
  force: true,
  models: [ref("meta/endpoint-fail")],
  focus: [ref("meta/endpoint-fail")],
})
check(
  "endpoint failure surfaces error and stale",
  outD.error.includes("OpenRouter endpoints (meta/endpoint-fail): HTTP 500") &&
    outD.stale === true &&
    outD.results[0]?.known === false &&
    outD.results[0]?.basis === "unknown",
  outD,
)

// E. No OpenRouter key: missing key is not stale and must not call /key.
const savedEnv = {
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  APPDATA: process.env.APPDATA,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  PATH: process.env.PATH,
}
const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "zdr-no-key-"))
delete process.env.OPENROUTER_API_KEY
process.env.APPDATA = isolatedDir
process.env.XDG_DATA_HOME = isolatedDir
process.env.PATH = isolatedDir
try {
  const h2: { lookup?: (input: unknown) => Promise<any> } = {}
  const dispose2 = await (plugin as any).setup(mockCtx(h2))
  const keyCallsBefore = keyCalls
  const outE = await h2.lookup!({
    force: true,
    models: [ref("meta/only-strict")],
    focus: [ref("meta/only-strict")],
  })
  check(
    "no key: optional account policy is not stale and does not call /key",
    outE.stale === false &&
      outE.error === "" &&
      keyCalls === keyCallsBefore &&
      outE.results[0]?.zdr === true &&
      outE.results[0]?.account === undefined,
    { outE, keyCallsBefore, keyCalls },
  )
  const zdrCallsBefore = zdrCalls
  const outE2 = await h2.lookup!({
    force: false,
    models: [ref("meta/only-strict")],
    focus: [ref("meta/only-strict")],
  })
  check(
    "no key: cached lookup remains fresh and does not refetch the ZDR list",
    outE2.stale === false && zdrCalls === zdrCallsBefore,
    { outE2, zdrCallsBefore, zdrCalls },
  )
  const mixed = [ref("meta/strict-and-training")]
  const lookupMixed = () => h2.lookup!({ force: true, models: mixed, focus: mixed })
  const dir = path.join(isolatedDir, "opencode")
  fs.mkdirSync(dir)
  const file = path.join(dir, "auth.json")
  const select = (key: string) => fs.writeFileSync(file, JSON.stringify({ openrouter: { key } }))
  select("fixture-a")
  check("first account enforces ZDR", (await lookupMixed()).results[0].zdr === true)
  select("fixture-b")
  const second = (await lookupMixed()).results[0]
  check("forced lookup uses the new valid key", second.account?.zdrEnforced === false && second.training && !second.zdr)
  select("fixture-a")
  await lookupMixed()
  const beforeFailure = keyCalls
  for (const mode of ["timeout", "malformed"] as const) {
    exportMode = mode
    const failed = await lookupMixed()
    check(`${mode} export never uses the old file key`, failed.stale && failed.error.includes("credential") &&
      !failed.error.includes("fixture-secret") && keyCalls === beforeFailure &&
      !failed.results[0].account && failed.results[0].training && !failed.results[0].zdr, failed)
  }
  exportMode = "empty"
  const empty = await lookupMixed()
  check("empty live store skips file key", !empty.stale && keyCalls === beforeFailure && !empty.results[0].account)
  exportMode = "not-configured"
  const unlinked = await lookupMixed()
  check("disconnected integration degrades to keyless", !unlinked.stale && unlinked.error === "" &&
    !unlinked.results[0].account && unlinked.results[0].training && !unlinked.results[0].zdr, unlinked)
  const exportCallsBeforeTtl = exportCalls
  const unlinkedCached = await h2.lookup!({ force: false, models: mixed, focus: mixed })
  check("keyless account check honors TTL", exportCalls === exportCallsBeforeTtl &&
    !unlinkedCached.stale && !unlinkedCached.results[0].account, { exportCallsBeforeTtl, exportCalls })
  exportMode = "active"
  const live = await lookupMixed()
  check("active live key takes precedence over file", live.results[0].account?.zdrEnforced === false)
  for (const [name, mode, expectKeyless] of [
    ["unmarked single entry", "unmarked-single", false],
    ["multiple unmarked entries", "unmarked-multi", true],
    ["inactive plus unmarked entries", "inactive-plus-unmarked", false],
    ["unmarked entry without key", "unmarked-no-key", true],
  ] as const) {
    exportMode = mode
    const out = await lookupMixed()
    const r = out.results[0]
    check(`${name} export resolves safely`, !out.stale &&
      (expectKeyless ? !r.account && r.training && !r.zdr : r.account?.zdrEnforced === false && !r.zdr && r.training),
      out)
  }
  exportMode = "active-empty"
  const brokenActive = await lookupMixed()
  check("active entry with empty key fails sanitized", brokenActive.stale &&
    brokenActive.error.includes("credential") && !brokenActive.results[0].account, brokenActive)
  exportMode = "missing"
  fs.unlinkSync(file)
  const disconnected = (await lookupMixed()).results[0]
  check("disconnect clears previous restrictions", !disconnected.account && disconnected.training && !disconnected.zdr)
  await dispose2?.()
} finally {
  if (savedEnv.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY
  else process.env.OPENROUTER_API_KEY = savedEnv.OPENROUTER_API_KEY
  if (savedEnv.APPDATA === undefined) delete process.env.APPDATA
  else process.env.APPDATA = savedEnv.APPDATA
  if (savedEnv.XDG_DATA_HOME === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedEnv.XDG_DATA_HOME
  if (savedEnv.PATH === undefined) delete process.env.PATH
  else process.env.PATH = savedEnv.PATH
  fs.rmSync(isolatedDir, { recursive: true, force: true })
}

// F. Account fetch failure with no last-good policy degrades to model-level verdict.
keyStatus = 500
keyPayload = { error: { message: "upstream failure" } }
const h3: { lookup?: (input: unknown) => Promise<any> } = {}
const dispose3 = await (plugin as any).setup(mockCtx(h3))
const outF = await h3.lookup!({
  force: true,
  models: [ref("meta/only-training")],
  focus: [ref("meta/only-training")],
})
check(
  "account fetch failure degrades to model-level verdict with error",
  outF.stale === true &&
    outF.error.includes("OpenRouter account: HTTP 500") &&
    outF.results[0]?.basis === "openrouter" &&
    outF.results[0]?.training === true &&
    outF.results[0]?.account === undefined,
  outF,
)
// A failed account fetch must stay due so the next non-forced lookup retries.
setAccountPolicy({})
const keyCallsBeforeNoPolicyRetry = keyCalls
const outFRetry = await h3.lookup!({
  force: false,
  models: [ref("meta/only-training")],
  focus: [ref("meta/only-training")],
})
check(
  "failed account fetch is retried by the next non-forced lookup",
  outFRetry.error === "" &&
    outFRetry.stale === false &&
    outFRetry.results[0]?.account !== undefined &&
    keyCalls > keyCallsBeforeNoPolicyRetry,
  { outFRetry, keyCallsBeforeNoPolicyRetry, keyCalls },
)
await dispose3?.()

// Expired account cache must also retry immediately after a transient failure.
setAccountPolicy({})
const outG0 = await lookup1({
  force: true,
  models: [ref("meta/only-strict")],
  focus: [ref("meta/only-strict")],
})
check("account policy baseline before TTL expiry", outG0.error === "" && outG0.stale === false, outG0)
const realNow = Date.now
let skew = 0
Date.now = () => realNow() + skew
try {
  skew += 5 * 60_000 + 1_000
  keyStatus = 500
  const outG1 = await lookup1({
    force: false,
    models: [ref("meta/only-strict")],
    focus: [ref("meta/only-strict")],
  })
  check(
    "expired account cache failure surfaces error and stale",
    outG1.stale === true && outG1.error.includes("OpenRouter account: HTTP 500"),
    outG1,
  )
  const keyCallsBeforeRecovery = keyCalls
  setAccountPolicy({})
  const outG2 = await lookup1({
    force: false,
    models: [ref("meta/only-strict")],
    focus: [ref("meta/only-strict")],
  })
  check(
    "next non-forced lookup retries and clears a transient account failure",
    outG2.error === "" &&
      outG2.stale === false &&
      outG2.results[0]?.account !== undefined &&
      keyCalls > keyCallsBeforeRecovery,
    { outG2, keyCallsBeforeRecovery, keyCalls },
  )
} finally {
  Date.now = realNow
}
const mixed = [ref("meta/strict-and-training")]
const lookupMixed = (force: boolean) => lookup1({ force, models: mixed, focus: mixed })
setAccountPolicy({ zdr: { other: true } })
check("mixed endpoints with enforcement are ZDR", (await lookupMixed(true)).results[0].zdr)
keyStatus = 403
const rejected = await lookupMixed(true)
const fallback = rejected.results[0]
check("403 drops cached enforcement immediately", rejected.stale && rejected.error.includes("403") &&
  !fallback.account && !fallback.zdr && fallback.training, rejected)
setAccountPolicy({})
const recovered = await lookupMixed(false)
check("non-forced lookup retries within previous TTL", !recovered.stale && recovered.results[0].account?.zdrEnforced === false)
for (const [name, change] of [
  ["empty group map", (p: any) => { p.zdr_required = {} }],
  ["invalid group flag", (p: any) => { p.zdr_required.other = "false" }],
  ["missing free flag", (p: any) => { delete p.free_model_training_disabled }],
  ["invalid paid flag", (p: any) => { p.paid_model_training_disabled = 0 }],
] as const) {
  setAccountPolicy({ zdr: { other: true } })
  change((keyPayload as any).data.data_policy)
  const invalid = await lookupMixed(true)
  const result = invalid.results[0]
  check(`${name} invalidates account policy`, invalid.stale && result.policyError.includes("account policy flag") &&
    result.verifiedAt === 0 && !result.account && !result.zdr && result.training, invalid)
  setAccountPolicy({})
  const retry = await lookupMixed(false)
  check(`${name} retries immediately`, !retry.stale && retry.results[0].account?.zdrEnforced === false)
}
const pair = [ref("meta/only-strict"), ref("meta/strict-and-training")]
const lookupPair = (force: boolean) => lookup1({ force, models: pair, focus: pair })
await lookupPair(true)
const savedTags = endpointTags["meta/only-strict"]
endpointTags["meta/only-strict"] = { status: 503 }
const partial = await lookupPair(true)
check("endpoint error isolated to affected model", partial.results[0].policyError.includes("503") &&
  partial.results[1].policyError === "")
endpointTags["meta/only-strict"] = savedTags
check("endpoint cache retries immediately", !(await lookupPair(false)).stale)
failList = true
check("list failure flags both models", (await lookupPair(true)).results.every((r: any) => r.policyError.includes("503")))
failList = false
check("list cache retries immediately", !(await lookupPair(false)).stale)
endpointTags["meta/incomplete"] = ["p1", "missing-tag"]
zdrRows.push({ model_id: "meta/incomplete", tag: "p1", safety_retention: false })
const incomplete = [ref("meta/incomplete")]
const malformed = await lookup1({ models: incomplete, focus: incomplete, force: true })
check("incomplete endpoint list cannot grant ZDR", malformed.stale && !malformed.results[0].zdr &&
  malformed.results[0].policyError.includes("endpoint tag") && malformed.results[0].verifiedAt === 0, malformed)
const baseline = await lookupPair(true)
try {
  Date.now = () => realNow() + 290_000
  const cached = await lookupPair(false)
  check("cached OpenRouter lookup preserves original verification time",
    baseline.results[0].verifiedAt > 0 && cached.results[0].verifiedAt === baseline.results[0].verifiedAt)
} finally {
  Date.now = realNow
}
await dispose1?.()

console.log(failed === 0 ? "ALL PASS" : `${failed} FAILURE(S)`)
process.exit(failed === 0 ? 0 : 1)
