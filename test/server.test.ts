// Run with: bun run test/server.test.ts
import plugin from "../src/index.ts"

const GO_PAYLOAD = {
  object: "list",
  data: [
    { id: "deepseek-v4.1-flash", go: { zdr: true, training: false } },
    { id: "grok-4.7", go: { zdr: false, training: true } },
  ],
}

const ZEN_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "deepseek-v4.1-flash-free",
      name: "DeepSeek V4.1 Flash 1214 Free",
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    },
    {
      id: "big-pickle",
      name: "Big Pickle",
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    },
    {
      id: "muse-ember-1.1-free",
      name: "Muse Ember 1.1 Free",
      canonical_id: "meta/muse-ember-1.1",
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    },
    {
      id: "nemotron-3.5-lightning-free",
      name: "Nemotron 3.5 Lightning Free",
      canonical_id: "nvidia/nemotron-3.5-lightning",
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    },
    {
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash 1214",
      canonical_id: "deepseek/deepseek-v4.1-flash-1214",
      cost: { text: { input: { price: 0.12 }, output: { price: 0.48 } } },
    },
    {
      id: "glm-5.3",
      name: "GLM-5.3",
      canonical_id: "zhipuai/glm-5.3",
      cost: { text: { input: { price: 0.56 }, output: { price: 1.76 } } },
    },
    {
      id: "gpt-5.4",
      name: "GPT-5.4",
      canonical_id: "openai/gpt-5.4",
      cost: { text: { input: { price: 2.5 }, output: { price: 15 } } },
    },
    {
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      canonical_id: "anthropic/claude-sonnet-5-5",
      cost: { text: { input: { price: 2 }, output: { price: 10 } } },
    },
    {
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      canonical_id: "google/gemini-4-neon",
      cost: { text: { input: { price: 3 }, output: { price: 15 } } },
    },
    {
      id: "grok-4.7",
      name: "Grok 4.7",
      canonical_id: "xai/grok-4.7",
      cost: { text: { input: { price: 2 }, output: { price: 6 } } },
    },
    {
      id: "mistral-large-4",
      name: "Mistral Large 4",
      canonical_id: "mistral/mistral-large-4",
      cost: { text: { input: { price: 0.68 }, output: { price: 2.09 } } },
    },
    {
      id: "muse-ember-1.1",
      name: "Muse Ember 1.1",
      canonical_id: "meta/muse-ember-1.1",
      cost: { text: { input: { price: 0.07 }, output: { price: 0.35 } } },
    },
    {
      id: "muse-ember-1.0",
      name: "Muse Ember 1.0",
      canonical_id: "meta/muse-ember-1.0",
      cost: { text: { input: { price: 0.1 }, output: { price: 0.5 } } },
    },
    {
      id: "seedream-5.5",
      name: "Seedream 5.5",
      canonical_id: "bytedance-seed/seedream-5.5",
      cost: { text: { input: { price: 0.008 }, output: { price: 0.02 } } },
    },
  ],
}

const ZEN_POLICY_MARKDOWN = `# Console models

## Privacy

All our models are hosted in the US and EU. Our providers follow a zero-retention policy and do not use your data for model training, with the following exceptions:

- Big Pickle: During its free period, collected data may be used to improve the model.
- Muse Ember 1.1: Not used for model training. Data is retained for 30 days.
- Muse Ember 1.1 Free: Not used for model training. Data is retained for 30 days.
- Nemotron 3.5 Lightning Free (NVIDIA free endpoints): Trial use only. Your use is logged for security purposes and to improve NVIDIA products and services.
- OpenAI APIs: Requests are retained for 30 days in accordance with OpenAI's Data Policies.
- Anthropic APIs: Requests are retained for 30 days in accordance with Anthropic's Data Policies.
- Mistral APIs: Prompts and other inputs are not used for training. Data is retained in accordance with Mistral's Data Retention Policy.
- Google APIs: Requests are retained for up to 55 days for abuse monitoring in accordance with Google's Gemini API Terms.
- xAI APIs: Requests are retained for 30 days in accordance with xAI's Privacy Policy.
- Seedream 5.5: Not eligible for zero data retention.
- Batches: The provider running a batch keeps its requests and results for up to about 30 days.

## For teams
`

const models = [
  { providerID: "opencode", modelID: "deepseek-v4.1-flash-free" },
  { providerID: "opencode", modelID: "big-pickle" },
  { providerID: "opencode", modelID: "muse-ember-1.1-free" },
  { providerID: "opencode", modelID: "nemotron-3.5-lightning-free" },
  { providerID: "opencode", modelID: "deepseek-v4.1-flash" },
  { providerID: "opencode", modelID: "glm-5.3" },
  { providerID: "opencode", modelID: "gpt-5.4" },
  { providerID: "opencode", modelID: "claude-sonnet-5-5" },
  { providerID: "opencode", modelID: "gemini-4-neon" },
  { providerID: "opencode", modelID: "grok-4.7" },
  { providerID: "opencode", modelID: "mistral-large-4" },
  { providerID: "opencode", modelID: "muse-ember-1.1" },
  { providerID: "opencode", modelID: "muse-ember-1.0" },
  { providerID: "opencode", modelID: "seedream-5.5" },
  { providerID: "opencode", modelID: "unknown-model" },
  { providerID: "opencode-go", modelID: "deepseek-v4.1-flash" },
  { providerID: "openai", modelID: "gpt-5.4" },
  { providerID: "example-provider", modelID: "example-model" },
]

let failed = 0
function check(name: string, condition: boolean, extra?: unknown) {
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${condition ? "" : ` :: ${JSON.stringify(extra)}`}`)
  if (!condition) failed++
}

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

const calls: string[] = []
let failPolicy = false
let policyText = ZEN_POLICY_MARKDOWN
let failGo = false
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input)
  calls.push(url)
  if (url === "https://opencode.ai/inference/go/v1/models") {
    if (failGo) return new Response("unavailable", { status: 503 })
    return new Response(JSON.stringify(GO_PAYLOAD), { status: 200 })
  }
  if (url === "https://opencode.ai/inference/v1/models") {
    return new Response(JSON.stringify(ZEN_PAYLOAD), { status: 200 })
  }
  if (url === "https://opencode.ai/docs/zen.md") {
    if (failPolicy) return new Response("upstream failure", { status: 500 })
    return new Response(policyText, { status: 200 })
  }
  return new Response("not found", { status: 404 })
}) as typeof fetch

const h1: { lookup?: (input: unknown) => Promise<any> } = {}
await (plugin as any).setup(mockCtx(h1))
const out1 = await h1.lookup!({ models, focus: [] })
const byModel = new Map(out1.results.map((r: any) => [`${r.providerID}/${r.modelID}`, r]))

const expect = (key: string, zdr: boolean, training: boolean, known: boolean, basis: string) => {
  const r: any = byModel.get(key)
  check(
    key,
    r?.zdr === zdr && r?.training === training && r?.known === known && r?.basis === basis,
    r,
  )
}

// Free Console models: base policy vs name exceptions.
expect("opencode/deepseek-v4.1-flash-free", true, false, true, "opencode")
expect("opencode/big-pickle", false, true, true, "opencode")
expect("opencode/muse-ember-1.1-free", false, false, true, "opencode")
expect("opencode/nemotron-3.5-lightning-free", false, true, true, "opencode")
// Paid Console models without an exception inherit base ZDR/no-training.
expect("opencode/deepseek-v4.1-flash", true, false, true, "opencode")
expect("opencode/glm-5.3", true, false, true, "opencode")
expect("opencode/muse-ember-1.0", true, false, true, "opencode")
// Paid model exception.
expect("opencode/muse-ember-1.1", false, false, true, "opencode")
expect("opencode/seedream-5.5", false, false, true, "opencode")
// Provider API exceptions.
expect("opencode/gpt-5.4", false, false, true, "opencode")
expect("opencode/claude-sonnet-5-5", false, false, true, "opencode")
expect("opencode/gemini-4-neon", false, false, true, "opencode")
expect("opencode/grok-4.7", false, false, true, "opencode")
expect("opencode/mistral-large-4", false, false, true, "opencode")
// Unknown catalog id stays unknown; Go behavior is unchanged.
expect("opencode/unknown-model", false, true, false, "unknown")
expect("example-provider/example-model", false, true, false, "unknown")
expect("opencode-go/deepseek-v4.1-flash", true, false, true, "go")
expect("openai/gpt-5.4", false, true, false, "openai")
check("clean lookup", out1.error === "" && out1.stale === false, out1)

const callCount = calls.length
await h1.lookup!({ models, focus: [] })
check("cached lookup does not refetch", calls.length === callCount, calls.length - callCount)

failPolicy = true
const out2 = await h1.lookup!({ force: true, models, focus: [] })
const byModel2 = new Map(out2.results.map((r: any) => [`${r.providerID}/${r.modelID}`, r]))
check(
  "forced failure keeps last-good policy and surfaces error",
  out2.stale === true &&
    out2.error.includes("OpenCode Console: HTTP 500") &&
    (byModel2.get("opencode/big-pickle") as any)?.training === true &&
    (byModel2.get("opencode/deepseek-v4.1-flash-free") as any)?.zdr === true &&
    (byModel2.get("opencode/gpt-5.4") as any)?.zdr === false,
  out2,
)

// Initial failure has no last-good policy: Console models stay unknown.
const h2: { lookup?: (input: unknown) => Promise<any> } = {}
await (plugin as any).setup(mockCtx(h2))
const out3 = await h2.lookup!({
  force: true,
  models: [models[0], models[6], models[15]],
  focus: [],
})
check(
  "initial policy failure degrades to unknown with error",
  out3.stale === true &&
    out3.error.includes("OpenCode Console: HTTP 500") &&
    out3.results[0].known === false &&
    out3.results[0].basis === "unknown" &&
    out3.results[1].known === false &&
    out3.results[2].known === true &&
    out3.results[2].basis === "go",
  out3,
)

check("Console failure isolated from Go", out3.results[0].policyError.includes("500") &&
  out3.results[2].policyError === "")
failPolicy = false
check("Console retries immediately", !(await h1.lookup!({ models })).stale)
failGo = true
const failedGo = await h1.lookup!({ models, force: true })
check("failed Go refresh only flags Go results", failedGo.results.every((r: any) =>
  r.providerID === "opencode-go" ? r.policyError.includes("503") : r.policyError === ""))
const beforeOpenAI = calls.length
const openai = await h1.lookup!({ models: [{ providerID: "openai", modelID: "gpt-6.3-astra" }], force: true })
check("OpenAI lookup skips unrelated providers", !openai.stale && openai.error === "" &&
  calls.length === beforeOpenAI && !openai.results[0].known)
failGo = false
check("Go retries immediately", !(await h1.lookup!({ models })).stale)
policyText = ZEN_POLICY_MARKDOWN.replace("Big Pickle:", "Big Pickle —")
const broken = await h1.lookup!({ models: [models[1]], force: true })
check("malformed exception retains prior non-ZDR policy with warning",
  broken.stale && broken.results[0].policyError.includes("unrecognized exception") &&
  broken.results[0].known && !broken.results[0].zdr && broken.results[0].training, broken)
policyText = ZEN_POLICY_MARKDOWN
const verified = await h1.lookup!({ models, force: true })
const now = Date.now
try {
  Date.now = () => now() + 290_000
  const cached = await h1.lookup!({ models })
  check("Go and Console cache hits preserve upstream timestamps", [0, 15].every(i =>
    verified.results[i].verifiedAt > 0 && verified.results[i].verifiedAt === cached.results[i].verifiedAt))
} finally {
  Date.now = now
}
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILURE(S)`)
process.exit(failed === 0 ? 0 : 1)
