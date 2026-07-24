const STORAGE_KEY = "codebase-graph-llm";

export const DEFAULT_LLM_SETTINGS = {
  provider: "openai", // openai | ollama
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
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
