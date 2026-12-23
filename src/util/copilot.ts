// ─── GitHub Copilot 엔드포인트 보정 ───
// 서드파티용으로 공식 문서화된 API가 아니다. GitHub이 언제든 막거나 바꿀 수 있다.

/** api.githubcopilot.com 및 api.business.githubcopilot.com 등 플랜별 호스트. */
export function isCopilotUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname.endsWith(".githubcopilot.com");
  } catch {
    return false;
  }
}

/** 이 헤더가 없으면 fine-grained PAT(github_pat_)이 400으로 거부된다. 다른 호스트에는 보내지 않는다. */
export function copilotRequestHeaders(value: string): Record<string, string> {
  return isCopilotUrl(value) ? { "Copilot-Integration-Id": "copilot-developer-cli" } : {};
}

/** 코어는 /chat/completions만 호출하므로, 이를 지원하지 않는다고 명시된 모델은 목록에서 뺀다. */
export function isCopilotChatModel(model: Record<string, unknown>): boolean {
  const endpoints = model.supported_endpoints;
  return !Array.isArray(endpoints) || endpoints.includes("/chat/completions");
}
