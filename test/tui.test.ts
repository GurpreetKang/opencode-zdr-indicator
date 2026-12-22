// Run with: bun --conditions=browser run test/tui.test.ts
// (the browser condition is required so solid-js effects execute)
import { createSignal, For, Show } from "solid-js"
import { mock } from "bun:test"

// Read the actual footer text and color without starting a terminal renderer.
let detailTexts: string[] = []
const jsx = (tag: any, props: any) => {
  if (tag === For) detailTexts = props.each.map((line: any) => line.text)
  if (tag === Show && typeof props.children === "function") return props.children(() => props.when)
  return typeof tag === "function" ? tag(props) : props
}
mock.module("@opentui/solid/jsx-runtime", () => ({ jsx, jsxs: jsx, jsxDEV: jsx, Fragment: (p: any) => p.children }))
const { default: tui } = await import("../src/tui.tsx")

type ModelRef = { providerID: string; modelID: string }
type LookupInput = { force?: boolean; models: ModelRef[]; focus?: ModelRef[] }

let failed = 0
function check(name: string, condition: boolean, extra?: unknown) {
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${condition ? "" : ` :: ${JSON.stringify(extra)}`}`)
  if (!condition) failed++
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const [model, setModel] = createSignal<ModelRef | undefined>({
  providerID: "opencode-go",
  modelID: "deepseek-v4.1-flash",
})

const calls: LookupInput[] = []
let failMode: "none" | "undefined-output" | "throw" | "stale" | "error" = "none"
let gate: Promise<void> | undefined
let policyError: string | undefined
let verifiedAt: number | undefined
let basis: "go" | "openai" = "go"

const lookup = async (input: LookupInput) => {
  calls.push(JSON.parse(JSON.stringify(input)) as LookupInput)
  if (gate) await gate
  if (failMode === "throw") throw new Error("rpc failed")
  if (failMode === "undefined-output") return undefined
  const ref = input.models[0]
  const openai = basis === "openai"
  return {
    fetchedAt: 1700000000000,
    stale: failMode === "stale",
    error: failMode === "error" ? "account check failed" : "",
    results: [
      {
        providerID: ref.providerID,
        modelID: ref.modelID,
        zdr: !openai,
        training: openai,
        known: !openai,
        basis,
        policyError,
        verifiedAt,
      },
    ],
  }
}

let slotArgs: any
let unregisterSlotCalls = 0
let commands: any[] = []
let dialogShows = 0
let renderDialog: () => unknown
let dialogClears = 0

const context: any = {
  client: {
    rpc: (_def: unknown) => ({ lookup }),
  },
  ui: {
    model: { current: () => model() },
    slot: (args: any) => {
      slotArgs = args
      return () => {
        unregisterSlotCalls++
      }
    },
    dialog: {
      show: (factory: () => unknown, _close?: unknown) => {
        renderDialog = factory
        dialogShows++
      },
      clear: () => {
        dialogClears++
      },
    },
  },
  keymap: {
    layer: (factory: () => any) => {
      const layer = factory()
      commands = layer?.commands ?? []
    },
  },
  theme: {
    text: {
      base: "#ffffff",
      muted: "#808080",
      feedback: {
        success: { base: "#6bd586" },
        error: { base: "#f17471" },
        warning: { base: "#f2cf76" },
        info: { base: "#a2bcff" },
      },
    },
  },
  location: undefined,
  data: {
    location: {
      model: {
        list: () => [],
      },
    },
  },
}

const dispose = tui.setup(context)
await tick()

check(
  "registers the prompt.footer.status slot",
  typeof slotArgs?.render === "function" && slotArgs?.append === "prompt.footer.status",
  slotArgs && { append: slotArgs.append, renderType: typeof slotArgs.render },
)
check(
  "registers /zdr and palette commands",
  commands.some((c) => c.slash?.name === "zdr" && c.palette === true) &&
    commands.some((c) => c.id === "zdr-indicator.refresh" && c.palette === true),
  commands.map((c) => ({ id: c.id, title: c.title, slash: c.slash })),
)
check(
  "initial lookup is forced for the selected model with focus",
  calls.length === 1 &&
    calls[0].force === true &&
    calls[0].models.length === 1 &&
    calls[0].models[0].providerID === "opencode-go" &&
    calls[0].models[0].modelID === "deepseek-v4.1-flash" &&
    calls[0].focus?.length === 1 &&
    calls[0].focus[0].modelID === "deepseek-v4.1-flash",
  calls,
)

const zdrCommand = commands.find((c) => c.slash?.name === "zdr")
zdrCommand.run()
await tick()
check(
  "/zdr forces a second refresh and opens the details dialog",
  calls.length === 2 &&
    calls[1].force === true &&
    dialogShows === 1 &&
    calls[1].models[0].modelID === "deepseek-v4.1-flash",
  { calls, dialogShows },
)

const refreshCommand = commands.find((c) => c.id === "zdr-indicator.refresh")
refreshCommand.run()
await tick()
check(
  "palette refresh command forces a lookup",
  calls.length === 3 && calls[2].force === true,
  calls,
)

// Model switch forces a fresh lookup for the new model.
setModel({ providerID: "openrouter", modelID: "meta/only-strict" })
await tick()
await tick()
check(
  "model switch forces a lookup for the new model",
  calls.length === 4 &&
    calls[3].force === true &&
    calls[3].models[0].providerID === "openrouter" &&
    calls[3].models[0].modelID === "meta/only-strict" &&
    calls[3].focus?.[0].modelID === "meta/only-strict",
  calls,
)

// Deselecting and reselecting the same model must still force a lookup.
setModel(undefined)
await tick()
await tick()
const callsWhileDeselected = calls.length
setModel({ providerID: "openrouter", modelID: "meta/only-strict" })
await tick()
await tick()
check(
  "reselecting the same model after deselect forces a lookup",
  callsWhileDeselected === 4 &&
    calls.length === 5 &&
    calls[4].force === true &&
    calls[4].models[0].modelID === "meta/only-strict",
  { callsWhileDeselected, calls },
)

// Malformed/undefined output must not crash or mark the result verified.
failMode = "undefined-output"
refreshCommand.run()
await tick()
failMode = "none"
refreshCommand.run()
await tick()
check(
  "malformed lookup output is handled and the next refresh recovers",
  calls.length === 7 && calls[6].force === true,
  calls,
)

function expectPill(label: string, color: string) {
  const box = slotArgs.render({ mode: "normal" })
  const [dot, text] = (typeof box === "function" ? box() : box).children
  check(`footer ${label} ${color}`, dot.fg === color && text.children === label, [dot.fg, text.children])
}
expectPill("ZDR", "#6bd586")
const original = model()
const first = Promise.withResolvers<void>()
gate = first.promise
setModel({ providerID: "openrouter", modelID: "meta/b" })
expectPill("ZDR: Checking…", "#f2cf76")
setModel(original)
expectPill("ZDR: Checking…", "#f2cf76")
const second = Promise.withResolvers<void>()
gate = second.promise
first.resolve()
await tick()
expectPill("ZDR: Checking…", "#f2cf76")
check("queued return to original model forces a lookup", calls.at(-1)?.force === true &&
  calls.at(-1)?.focus?.[0].modelID === original?.modelID)
second.resolve()
gate = undefined
await tick()
expectPill("ZDR", "#6bd586")
for (const mode of ["stale", "error", "throw"] as const) {
  failMode = mode
  refreshCommand.run()
  await tick()
  expectPill("ZDR ?", "#f2cf76")
  failMode = "none"
  refreshCommand.run()
  await tick()
  expectPill("ZDR", "#6bd586")
}
failMode = "error"
policyError = ""
verifiedAt = Date.now() - 290_000
zdrCommand.run()
await tick()
expectPill("ZDR", "#6bd586")
renderDialog()
check("verified model shows upstream timestamp", detailTexts.includes(`Last verified ${new Date(verifiedAt).toLocaleTimeString()}.`))
policyError = "endpoint unavailable"
setModel({ providerID: "openrouter", modelID: "meta/failed" })
await tick()
expectPill("ZDR ?", "#f2cf76")
renderDialog()
check("failed switch omits prior model timestamp", detailTexts.some(t => t.includes("endpoint unavailable")) &&
  !detailTexts.some(t => t.startsWith("Last verified")), detailTexts)
// ChatGPT-style result: no policy source (verifiedAt 0). The result must
// still expire and a stale pill click must force a fresh lookup.
basis = "openai"
policyError = ""
verifiedAt = 0
failMode = "none"
setModel({ providerID: "openai", modelID: "gpt-6.3-astra" })
await tick()
expectPill("ZDR: Unknown", "#f17471")
const clickGate = Promise.withResolvers<void>()
gate = clickGate.promise
const realNowTui = Date.now
Date.now = () => realNowTui() + 5 * 60_000 + 1_000
const rendered = slotArgs.render({ mode: "normal" })
const pillBox = typeof rendered === "function" ? rendered() : rendered
pillBox.onMouseUp({ button: 0 })
expectPill("ZDR: Checking…", "#f2cf76")
check("stale ChatGPT click forces a lookup", calls.at(-1)?.force === true &&
  calls.at(-1)?.focus?.[0].modelID === "gpt-6.3-astra", calls.at(-1))
clickGate.resolve()
gate = undefined
await tick()
expectPill("ZDR: Unknown", "#f17471")
Date.now = realNowTui
basis = "go"
policyError = undefined
verifiedAt = undefined
const pending = Promise.withResolvers<void>()
gate = pending.promise
setModel({ providerID: "opencode-go", modelID: "new-model" })
renderDialog()
check("pending switch hides previous model errors and notes",
  detailTexts.length === 1 && detailTexts[0] === "Checking model data policy…", detailTexts)
policyError = "new model error"
pending.resolve()
await tick()
renderDialog()
check("completed switch shows only the current error", detailTexts.some(t => t.includes("new model error")) &&
  !detailTexts.some(t => t.includes("endpoint unavailable")), detailTexts)
// Failed lookup with no previous result: red "ZDR: Unavailable" pill.
// Stale refresh failures with last-known data stay yellow "ZDR ?" (checked above).
failMode = "throw"
setModel({ providerID: "openrouter", modelID: "meta/never-loaded" })
await tick()
expectPill("ZDR: Unavailable", "#f17471")
failMode = "none"
// Stale failure over a red last-known verdict keeps the red verdict.
// (Green/yellow last-known verdicts still show ZDR ? warning, checked above.)
basis = "openai"
policyError = undefined
verifiedAt = 0
failMode = "none"
setModel({ providerID: "openai", modelID: "gpt-red-stale" })
await tick()
expectPill("ZDR: Unknown", "#f17471")
failMode = "error"
refreshCommand.run()
await tick()
expectPill("ZDR: Unknown", "#f17471")
failMode = "none"
basis = "go"
verifiedAt = undefined
const beforeDispose = calls.length
dispose()
check("cleanup unregisters the slot", unregisterSlotCalls === 1, unregisterSlotCalls)
setModel({ providerID: "opencode-go", modelID: "after-dispose" })
await tick()
await tick()
check(
  "cleanup disposes reactive effects (no lookups after dispose)",
  calls.length === beforeDispose && calls.every((c) => c.models[0]?.modelID !== "after-dispose"),
  calls,
)

console.log(failed === 0 ? "ALL PASS" : `${failed} FAILURE(S)`)
process.exit(failed === 0 ? 0 : 1)
