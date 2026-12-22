import { strict as assert } from "node:assert"
import { mock } from "bun:test"

mock.module("@opencode/plugin", () => ({ default: { defineWindow: (setup: any) => setup } }))
mock.module("@opencode/ui", () => ({ default: {} }))
const { default: setup } = await import("../gui/init.ts")

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const entries = ["a", "b"].map(modelId => ({ providerId: "openrouter", modelId, name: modelId }))
let current = entries[0]
let pick: () => void
let refresh: () => void
let show: () => any
const requests: any[] = []
let badges: any[] = []
const signal = { Connect() {} }
const services = {
  Composer: {
    Model: () => current,
    PickerChanged: { Connect(fn: () => void) { pick = fn } },
    FocusChanged: signal, TextChanged: signal,
  },
  Models: { List: () => entries, SetBadges(next: any[]) { badges = next }, Changed: signal },
  Sessions: { Routed: () => undefined, Changed: signal, RoutedChanged: signal },
  App: { VisibilityChanged: signal },
  Server: {
    OnEvent: () => signal, Connected: signal,
    RpcAsync(_id: string, _method: string, input: any) {
      const request = Promise.withResolvers()
      requests.push({ ...request, input })
      return request.promise
    },
  },
}
const interval = globalThis.setInterval
try {
  globalThis.setInterval = (() => 0) as any
  setup({
    GetService: (id: keyof typeof services) => services[id],
    CreateSignal: () => ({ Fire() {} }),
    FocusChanged: signal,
    AddComposerPill(pill: any) {
      show = () => pill.show({ sessionId: "test" })
      return { Refresh() {} }
    },
    AddCommand(command: any) { refresh = command.run },
  })
} finally {
  globalThis.setInterval = interval
}

async function finish(id: string, override = {}) {
  const request = requests.shift()
  assert.equal(request.input.focus[0].modelID, id)
  assert.equal(request.input.force, true)
  const results = request.input.models.map((ref: any) => ({
    ...ref, known: ref.modelID === id, zdr: ref.modelID === id, training: false,
    basis: ref.modelID === id ? "openrouter" : "unknown",
  }))
  request.resolve({ ok: true, json: { output: { results, fetchedAt: Date.now(), stale: false, error: "", ...override } } })
  await tick()
}
function expectPill(label: string, tone = "warning") {
  const pill = show()
  assert.deepEqual([pill.label, pill.tone], [label, tone])
}
await finish("a")
expectPill("ZDR", "success")
current = entries[1]
pick()
expectPill("ZDR: Checking…")
current = entries[0]
pick()
expectPill("ZDR: Checking…")
await finish("b")
expectPill("ZDR: Checking…")
await finish("a")
expectPill("ZDR", "success")
for (const failure of [{ stale: true }, { error: "account check failed" }, null]) {
  refresh()
  if (failure) await finish("a", failure)
  else {
    requests.shift().reject(new Error("mock RPC failure"))
    await tick()
  }
  expectPill("ZDR ?")
  assert.equal(badges.length, 0)
  assert.match(show().title, /Last known:.*Status error:/)
  refresh()
  await finish("a")
  expectPill("ZDR", "success")
  assert.equal(badges.find(b => b.modelId === "a")?.label, "ZDR")
}
refresh()
const upstreamTime = Date.now() - 290_000
const results = entries.map(({ providerId, modelId }) => ({
  verifiedAt: upstreamTime,
  providerID: providerId, modelID: modelId, known: true, zdr: true, training: false,
  basis: "openrouter", policyError: modelId === "b" ? "endpoint unavailable" : "",
}))
const partial = { stale: true, error: "endpoint unavailable", results }
await finish("a", partial)
expectPill("ZDR", "success")
assert.ok(show().title.includes(new Date(upstreamTime).toLocaleTimeString()))
const now = Date.now
try {
  Date.now = () => upstreamTime + 300_000
  expectPill("ZDR: Checking…")
} finally {
  Date.now = now
}
assert.deepEqual(badges.map(b => b.modelId), ["a"])
// Expiry should remove only the stale badge before the RPC returns.
const freshTime = now()
refresh()
await finish("a", {
  results: results.map(r => ({
    ...r, policyError: "", verifiedAt: r.modelID === "a" ? freshTime - 290_000 : freshTime,
  })),
})
assert.deepEqual(badges.map(b => b.modelId), ["a", "b"])
try {
  Date.now = () => freshTime + 10_000
  refresh()
  expectPill("ZDR: Checking…")
  assert.deepEqual(badges.map(b => b.modelId), ["b"])
  await finish("a")
  assert.equal(badges.find(b => b.modelId === "a")?.label, "ZDR")
} finally {
  Date.now = now
}
refresh()
await finish("a", partial)
current = entries[1]
pick()
assert.doesNotMatch(show().title, /Last verified/)
await finish("b", partial)
expectPill("ZDR ?")
assert.doesNotMatch(show().title, /Last verified/)
assert.deepEqual(badges.map(b => b.modelId), ["a"])
// Failed lookup with no previous result for the model: red "ZDR: Unavailable".
// (Stale refresh failures with last-known data stay yellow "ZDR ?", checked above.)
current = { providerId: "openrouter", modelId: "never-loaded", name: "never-loaded" }
pick()
requests.shift().reject(new Error("lookup unavailable"))
await tick()
expectPill("ZDR: Unavailable", "danger")
// Stale refresh failure over a yellow (warning) last-known verdict still
// degrades to ZDR ? warning; over a red verdict the red verdict stays.
const baseYellow = {
  providerID: "openrouter", modelID: "yellow-model", known: true, zdr: false, training: false,
  basis: "openrouter", verifiedAt: Date.now(),
  endpointCounts: { total: 2, strictZdr: 1, safetyRetention: 1, training: 0 },
  account: { zdrEnforced: true, trainingDisabled: false, group: "other", modelTier: "paid" },
}
current = { providerId: "openrouter", modelId: "yellow-model", name: "yellow-model" }
pick()
await finish("yellow-model", { results: [baseYellow] })
expectPill("Non-ZDR: No Training", "warning")
refresh()
await finish("yellow-model", { results: [baseYellow], stale: true, error: "stale failure" })
expectPill("ZDR ?", "warning")
const redVerdict = {
  ...baseYellow, training: true, account: undefined,
  endpointCounts: { total: 2, strictZdr: 0, safetyRetention: 0, training: 2 },
}
refresh()
await finish("yellow-model", { results: [redVerdict], stale: true, error: "stale failure" })
expectPill("Non-ZDR: Training", "danger")
console.log("PASS Desktop switching, stale data, failures and recovery")
