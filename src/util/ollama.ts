/** Only positively identified Ollama endpoints are eligible for URL correction. */
export function isOllamaUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.hostname === "ollama.com" ||
      (["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname) && url.port === "11434");
  } catch {
    return false;
  }
}

export function normalizeOpenAIBaseUrl(value: string): string {
  const base = value.trim().replace(/\/+$/, "");
  if (!isOllamaUrl(base)) return base;
  const url = new URL(base);
  // Preserve explicit API paths, query strings and fragments. Never rewrite v4, etc.
  if ((!url.pathname || url.pathname === "/") && !url.search && !url.hash) return `${base}/v1`;
  return base;
}

type KeyProfile = { provider: string; baseUrl?: string; apiKeyRef: string; apiKey?: string };

export function hasLegacyOllamaKeyRef(profile: KeyProfile): boolean {
  return profile.provider === "openai-compatible" && isOllamaUrl(profile.baseUrl ?? "") &&
    profile.apiKeyRef === "openai-compatible-default";
}

/** Older Ollama profiles shared a vault slot with unrelated compatible services. */
export function resolveProfileApiKey(profile: KeyProfile, vaultKey?: string): string {
  if (hasLegacyOllamaKeyRef(profile) && profile.apiKey) return profile.apiKey;
  return vaultKey ?? profile.apiKey ?? "";
}
