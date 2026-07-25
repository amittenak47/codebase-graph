const STORAGE_KEY = "codebase-graph-llm";

export const DEFAULT_LLM_SETTINGS = {
  provider: "openai", // openai | ollama
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
};

/** Common models per provider for pickers (custom values still allowed). */
export const MODEL_OPTIONS = {
  openai: [
    "gpt-4o-mini",
    "gpt-4o",
    "gpt-4.1-mini",
    "gpt-4.1",
    "o4-mini",
    "o3-mini",
  ],
  ollama: [
    "granite4.1:8b-instruct-q4_K_M",
    "granite-4.1-instruct-q4",
    "llama3.2",
    "llama3.1",
    "qwen2.5",
    "mistral",
    "codellama",
    "deepseek-coder-v2",
  ],
};

export function loadLlmSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LLM_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_LLM_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_LLM_SETTINGS };
  }
}

export function saveLlmSettings(settings) {
  const next = { ...DEFAULT_LLM_SETTINGS, ...settings };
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
  return {
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  };
}

export function modelsForProvider(provider) {
  return MODEL_OPTIONS[provider] || MODEL_OPTIONS.openai;
}
