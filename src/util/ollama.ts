import { isCopilotUrl } from "./copilot.ts";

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
  // Copilot은 /v1 경로가 없다(404). OpenAI 관례대로 /v1을 붙여 넣은 경우를 보정한다.
  if (isCopilotUrl(base)) return base.replace(/\/v1$/, "");
  if (!isOllamaUrl(base)) return base;
  const url = new URL(base);
  // Preserve explicit API paths, query strings and fragments. Never rewrite v4, etc.
  if ((!url.pathname || url.pathname === "/") && !url.search && !url.hash) return `${base}/v1`;
  return base;
}

type KeyProfile = { provider: string; baseUrl?: string; apiKeyRef: string; apiKey?: string };

/** Ollama Cloud rejects Android's default Dalvik User-Agent before API authentication. */
export function ollamaRequestHeaders(value: string): Record<string, string> {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && url.hostname === "ollama.com") {
      return { "User-Agent": "GGAI-Core" };
    }
  } catch { /* Invalid URLs are reported by the transport. */ }
  return {};
}

export function hasLegacyOllamaKeyRef(profile: KeyProfile): boolean {
  return profile.provider === "openai-compatible" && isOllamaUrl(profile.baseUrl ?? "") &&
    profile.apiKeyRef === "openai-compatible-default";
}

/** Older Ollama profiles shared a vault slot with unrelated compatible services. */
export function resolveProfileApiKey(profile: KeyProfile, vaultKey?: string): string {
  if (hasLegacyOllamaKeyRef(profile) && profile.apiKey) return profile.apiKey;
  return vaultKey ?? profile.apiKey ?? "";
}
