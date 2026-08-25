const STORAGE_KEY = "codebase-graph-llm";

export const DEFAULT_LLM_SETTINGS = {
  provider: "openai", // openai | local | ollama
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  reasoningEffort: "off", // off | low | medium | high
};

export const REASONING_EFFORT_VALUES = ["off", "low", "medium", "high"];

/** Qwen3 / Qwen3.8 (Dirk-Qwen3.8…), o-series, GPT-OSS, DeepSeek-R1, etc. */
const REASONING_MODEL_RE =
  /qwen3|qwen[-_.]?3|qwq|deepseek-?r1|\br1[-_.]|o1\b|o3\b|o4\b|gpt-5|gpt-oss|kimi|grok-3|reasoning|thinking/i;

export function normalizeReasoningEffort(value) {
  const v = String(value || "").trim().toLowerCase();
  return REASONING_EFFORT_VALUES.includes(v) ? v : "off";
}

export function modelSupportsReasoningEffort(model) {
  return Boolean(model && REASONING_MODEL_RE.test(String(model)));
}

/**
 * Model presets per provider.
 * Groups show as <optgroup> labels in ModelPicker.
 * Custom ids are always allowed via "Custom…".
 */
export const MODEL_PRESETS = {
  openai: [
    {
      label: "Frontier",
      models: ["gpt-4o", "gpt-4.1", "o3-mini", "o4-mini"],
    },
    {
      label: "Efficient",
      models: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4.1-nano"],
    },
  ],
  local: [
    {
      label: "llama.cpp / local OpenAI",
      models: [
        "granite-4.1-8b",
        "llama3.2",
        "qwen2.5",
        "mistral",
        "codellama",
      ],
    },
  ],
  ollama: [
    {
      label: "Local instruct",
      models: [
        "llama3.2",
        "llama3.1",
        "qwen2.5",
        "mistral",
        "codellama",
        "deepseek-coder-v2",
      ],
    },
    {
      label: "Granite (local)",
      models: ["granite4.1:8b-instruct-q4_K_M", "granite-4.1-instruct-q4"],
    },
  ],
};

/** Flat list (back-compat for callers that only need ids). */
export const MODEL_OPTIONS = Object.fromEntries(
  Object.entries(MODEL_PRESETS).map(([provider, groups]) => [
    provider,
    groups.flatMap((g) => g.models),
  ])
);

/** Cloud OpenAI (and compatible hosts that need a key). */
export function providerNeedsApiKey(provider) {
  return (provider || "openai").toLowerCase() === "openai";
}

/** OpenAI-compatible /v1/chat/completions (openai + local llama.cpp, etc.). */
export function providerUsesOpenAiProtocol(provider) {
  const p = (provider || "openai").toLowerCase();
  return p === "openai" || p === "local";
}

export function loadLlmSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LLM_SETTINGS };
    const parsed = JSON.parse(raw);
    const next = { ...DEFAULT_LLM_SETTINGS, ...parsed };
    next.reasoningEffort = normalizeReasoningEffort(next.reasoningEffort);
    return next;
  } catch {
    return { ...DEFAULT_LLM_SETTINGS };
  }
}

export function saveLlmSettings(settings) {
  const next = { ...DEFAULT_LLM_SETTINGS, ...settings };
  next.reasoningEffort = normalizeReasoningEffort(next.reasoningEffort);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function providerPresets(provider) {
  if (provider === "ollama") {
    return {
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "llama3.2",
      apiKey: "",
    };
  }
  if (provider === "local") {
    return {
      provider: "local",
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "granite-4.1-8b",
      apiKey: "",
    };
  }
  return {
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  };
}

export function modelsForProvider(provider) {
  return MODEL_OPTIONS[provider] || MODEL_OPTIONS.openai;
}

export function modelGroupsForProvider(provider) {
  return MODEL_PRESETS[provider] || MODEL_PRESETS.openai;
}
