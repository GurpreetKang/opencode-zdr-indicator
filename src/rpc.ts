import { Rpc } from "@opencode/plugin/rpc"

const modelRef = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    modelID: { type: "string" },
  },
  required: ["providerID", "modelID"],
  additionalProperties: false,
}

const endpointCounts = {
  type: "object",
  properties: {
    total: { type: "number" },
    strictZdr: { type: "number" },
    safetyRetention: { type: "number" },
    training: { type: "number" },
  },
  required: ["total", "strictZdr", "safetyRetention", "training"],
  additionalProperties: false,
}

const openRouterAccount = {
  type: "object",
  properties: {
    zdrEnforced: { type: "boolean" },
    trainingDisabled: { type: "boolean" },
    group: { type: "string" },
    modelTier: { type: "string", enum: ["free", "paid"] },
  },
  required: ["zdrEnforced", "trainingDisabled", "group", "modelTier"],
  additionalProperties: false,
}

const lookupResult = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    modelID: { type: "string" },
    /** True only when the policy source marks this exact model ZDR. */
    zdr: { type: "boolean" },
    /** True unless the policy source marks the model as no-training; unknown/non-covered models are worst-case. */
    training: { type: "boolean" },
    /** True when a policy source produced a verdict for this model. */
    known: { type: "boolean" },
    /** Only failures relevant to this result. Empty means no source failure. */
    policyError: { type: "string" },
    /** Oldest successful check contributing to this result, in epoch ms; 0 if unavailable. */
    verifiedAt: { type: "number" },
    /** Which source classified the model. */
    basis: { type: "string", enum: ["go", "openrouter", "opencode", "openai", "unknown"] },
    /** OpenRouter endpoint tier counts (present for basis "openrouter"). */
    endpointCounts,
    /** True when account policy leaves no eligible endpoint for this OpenRouter model. */
    unavailable: { type: "boolean" },
    /** Effective OpenRouter account policy applied to the focused model. */
    account: openRouterAccount,
  },
  required: ["providerID", "modelID", "zdr", "training", "known", "basis"],
  additionalProperties: false,
}

export const ZdrIndicator = Rpc.define({
  id: "zdr-indicator",
  methods: {
    lookup: {
      input: {
        type: "object",
        properties: {
          force: { type: "boolean" },
          models: { type: "array", items: modelRef },
          /** Models needing detailed classification (the active composer's model). */
          focus: { type: "array", items: modelRef },
        },
        required: ["models"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          /** Epoch ms of the last successful Go-list fetch, 0 if never. */
          fetchedAt: { type: "number" },
          stale: { type: "boolean" },
          error: { type: "string" },
          results: { type: "array", items: lookupResult },
        },
        required: ["fetchedAt", "stale", "error", "results"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
