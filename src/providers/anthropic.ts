// ─── Anthropic Adapter (설계 문서 §7.4) ───
//
// 구현 메모:
// - 비스트리밍: Obsidian의 requestUrl() 사용 (CORS 우회, 데스크탑/모바일 공용)
// - 스트리밍: fetch() + SSE 파싱 (데스크탑 한정, 모바일은 requestUrl 폴백 후 재조립)

import { requestUrl } from "obsidian";
import { requestUrlAbortable } from "../util/request.ts";
import type { ProviderAdapter, ResolvedCall } from "./base.ts";
import type {
  ChatRequest,
  ChatResponse,
  ChatEvent,
} from "../types/chat.ts";
import type { ChatProfile, GGAIModelProfile } from "../types/profile.ts";
import {
  translateForAnthropic,
  translateToolsForAnthropic,
  translateAnthropicToolChoice,
} from "../util/translate.ts";
import { parseSSE } from "../util/sse-parser.ts";

export class AnthropicAdapter implements ProviderAdapter {
  kind = "anthropic" as const;
  supports = { chat: true };

  async chat(call: ResolvedCall<ChatRequest>): Promise<ChatResponse> {
    const body = buildAnthropicBody(call, /*stream*/ false);
    const url = resolveAnthropicBaseUrl(call.profile) + "/v1/messages";
    call.log?.({ phase: "request", transport: "chat", url, body: summarizeAnthropicBody(body) });

    const res = await requestUrlAbortable({
      url,
      method: "POST",
      headers: anthropicHeaders(call.profile, call.apiKey),
      body: JSON.stringify(body),
      throw: false,
    }, call.signal);

    if (res.status < 200 || res.status >= 300) {
      call.log?.({ phase: "error", transport: "chat", url, status: res.status, error: res.text ?? "" });
      throw new Error(`Anthropic ${res.status}: ${res.text ?? ""}`);
    }

    const data = res.json as AnthropicResponseRaw;
    const normalized = normalizeAnthropicResponse(data);
    call.log?.({
      phase: "response",
      transport: "chat",
      url,
      status: res.status,
      response: {
        text: summarizeText(normalized.text),
        stopReason: normalized.stopReason,
        usage: normalized.usage,
        raw: data,
        ...(normalized.reasoning ? { reasoning: summarizeText(normalized.reasoning) } : {}),
      },
    });
    return normalized;
  }

  async *chatStream(call: ResolvedCall<ChatRequest>): AsyncIterable<ChatEvent> {
    const body = buildAnthropicBody(call, /*stream*/ true);
    const url = resolveAnthropicBaseUrl(call.profile) + "/v1/messages";
    call.log?.({ phase: "request", transport: "chatStream", url, body: summarizeAnthropicBody(body) });

    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: anthropicHeaders(call.profile, call.apiKey),
        body: JSON.stringify(body),
        signal: call.signal,
      });
    } catch (e) {
      call.log?.({ phase: "error", transport: "chatStream", url, error: (e as Error).message });
      yield { type: "error", error: { message: (e as Error).message } };
      return;
    }
    if (!res.ok || !res.body) {
      const text = res.body ? await res.text() : "";
      call.log?.({ phase: "error", transport: "chatStream", url, status: res.status, error: text });
      yield { type: "error", error: { message: `Anthropic ${res.status}: ${text}` } };
      return;
    }

    let fullText = "";
    let fullReasoning = "";
    const toolCallsAccum: Record<
      string,
      { id: string; name: string; input: unknown; rawJson: string }
    > = {};
    let stopReason: ChatResponse["stopReason"] = "end";
    const usage = { inputTokens: 0, outputTokens: 0 };

    for await (const evt of parseSSE(res.body)) {
      if (!evt.data) continue;
      let data: AnthropicStreamEvent;
      try {
        data = JSON.parse(evt.data) as AnthropicStreamEvent;
      } catch {
        continue;
      }

      if (data.type === "content_block_start" && data.content_block?.type === "tool_use") {
        const cb = data.content_block;
        toolCallsAccum[String(data.index)] = {
          id: cb.id,
          name: cb.name,
          input: {},
          rawJson: "",
        };
        yield { type: "tool-call-start", toolCallId: cb.id, name: cb.name };
      } else if (data.type === "content_block_delta") {
        if (data.delta?.type === "text_delta") {
          fullText += data.delta.text ?? "";
          yield { type: "text-delta", delta: data.delta.text ?? "" };
        } else if (data.delta?.type === "thinking_delta") {
          const d = (data.delta as { thinking?: string }).thinking ?? "";
          if (d) fullReasoning += d;
        } else if (data.delta?.type === "input_json_delta") {
          const acc = toolCallsAccum[String(data.index)];
          if (acc) {
            const d = data.delta.partial_json ?? "";
            acc.rawJson += d;
            yield { type: "tool-call-args-delta", toolCallId: acc.id, delta: d };
          }
        }
      } else if (data.type === "content_block_stop") {
        const acc = toolCallsAccum[String(data.index)];
        if (acc) {
          try {
            acc.input = JSON.parse(acc.rawJson || "{}");
          } catch {
            acc.input = {};
          }
          yield {
            type: "tool-call-end",
            toolCallId: acc.id,
            name: acc.name,
            input: acc.input,
          };
        }
      } else if (data.type === "message_delta") {
        if (data.delta?.stop_reason) stopReason = mapAnthropicStopReason(data.delta.stop_reason);
        if (data.usage) {
          usage.inputTokens += data.usage.input_tokens ?? 0;
          usage.outputTokens += data.usage.output_tokens ?? 0;
        }
      } else if (data.type === "message_start" && data.message?.usage) {
        usage.inputTokens += data.message.usage.input_tokens ?? 0;
        usage.outputTokens += data.message.usage.output_tokens ?? 0;
      }
    }

    const response: ChatResponse = {
      text: fullText,
      ...(fullReasoning ? { reasoning: fullReasoning } : {}),
      toolCalls: Object.values(toolCallsAccum).map((t) => ({
        id: t.id,
        name: t.name,
        input: t.input,
      })),
      stopReason,
      usage,
      raw: null,
    };
    call.log?.({
      phase: "response",
      transport: "chatStream",
      url,
      status: res.status,
      response: {
        text: summarizeText(fullText),
        stopReason,
        usage,
        raw: null,
        ...(fullReasoning ? { reasoning: summarizeText(fullReasoning) } : {}),
      },
    });
    yield { type: "done", response };
  }

  async validate(profile: GGAIModelProfile, apiKey: string) {
    try {
      const res = await requestUrl({
        url: resolveAnthropicBaseUrl(profile) + "/v1/messages",
        method: "POST",
        headers: anthropicHeaders(profile, apiKey),
        body: JSON.stringify({
          model: profile.model,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }],
        }),
        throw: false,
      });
      if (res.status >= 200 && res.status < 300) return { ok: true };
      return { ok: false, error: `${res.status} ${res.text ?? ""}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
}

// ── 공용 빌더/정규화 ──

/** 사용자가 손으로 입력한 baseUrl의 끝 슬래시를 제거 (`//v1/messages` 방지). */
function resolveAnthropicBaseUrl(profile: GGAIModelProfile): string {
  return (profile.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
}

/**
 * Messages API 공통 헤더.
 * profile.authScheme === "bearer"면 Authorization: Bearer로 보낸다.
 * (AWS Bedrock의 Anthropic 호환 엔드포인트 등 Bedrock API 키를 쓰는 게이트웨이용.
 *  Bedrock은 x-api-key를 받지 않고, 반대로 공식 API는 Bearer를 받지 않으므로 둘 중 하나만 보낸다.)
 */
function anthropicHeaders(profile: GGAIModelProfile, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
  };
  if (profile.authScheme === "bearer") headers["Authorization"] = `Bearer ${apiKey}`;
  else headers["x-api-key"] = apiKey;
  return headers;
}

function buildAnthropicBody(call: ResolvedCall<ChatRequest>, stream: boolean) {
  const { profile, request } = call;
  const chatProfile = profile as ChatProfile;
  const profileParams = chatProfile.params ?? {};
  const params = { ...profileParams, ...(request.paramsOverride ?? {}) } as ChatProfile["params"];

  const { system, messages } = translateForAnthropic(request.messages);
  const tools = translateToolsForAnthropic(request.tools);

  const body: Record<string, unknown> = {
    model: profile.model,
    max_tokens: params.maxTokens ?? 32000,
    messages,
    stream,
  };
  if (system) body.system = system;
  if (params.temperature !== undefined) body.temperature = params.temperature;
  if (params.topP !== undefined) body.top_p = params.topP;
  if (params.topK !== undefined) body.top_k = params.topK;
  if (params.stopSequences?.length) body.stop_sequences = params.stopSequences;
  if (tools?.length) body.tools = tools;
  const tc = translateAnthropicToolChoice(request.toolChoice);
  if (tc) body.tool_choice = tc;
  if (params.thinkingDisabled) {
    body.thinking = { type: "disabled" };
  } else if (params.thinkingBudget) {
    body.thinking = { type: "enabled", budget_tokens: params.thinkingBudget };
  }
  return body;
}

interface AnthropicResponseRaw {
  content?: Array<
    | { type: "text"; text: string }
    | { type: "thinking"; thinking: string; signature?: string }
    | { type: "tool_use"; id: string; name: string; input: unknown }
  >;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

function normalizeAnthropicResponse(data: AnthropicResponseRaw): ChatResponse {
  const blocks = data.content ?? [];
  const text = blocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");
  const thinkingBlocks = blocks.filter((b): b is { type: "thinking"; thinking: string } => b.type === "thinking");
  const reasoning = thinkingBlocks.length ? thinkingBlocks.map((b) => b.thinking).join("") : undefined;
  const toolCalls = blocks
    .filter((b): b is { type: "tool_use"; id: string; name: string; input: unknown } => b.type === "tool_use")
    .map((b) => ({ id: b.id, name: b.name, input: b.input }));
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    toolCalls,
    stopReason: mapAnthropicStopReason(data.stop_reason ?? "end_turn"),
    usage: {
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    },
    raw: data,
  };
}

function mapAnthropicStopReason(r: string): ChatResponse["stopReason"] {
  if (r === "tool_use") return "tool_use";
  if (r === "max_tokens") return "max_tokens";
  if (r === "stop_sequence") return "stop_sequence";
  return "end";
}

// ── SSE 이벤트 타입 ──

// ── 로그용 요약 ──

function summarizeAnthropicBody(body: Record<string, unknown>): Record<string, unknown> {
  return {
    ...body,
    messages: Array.isArray(body.messages) ? body.messages.map(summarizeAnthropicMessage) : body.messages,
  };
}

function summarizeAnthropicMessage(message: unknown): unknown {
  if (!message || typeof message !== "object") return message;
  const rec = message as Record<string, unknown>;
  return {
    ...rec,
    content:
      typeof rec.content === "string"
        ? summarizeText(rec.content)
        : summarizeText(flattenAnthropicContent(rec.content)),
  };
}

/** 블록 배열(text/tool_use/tool_result/thinking)을 로그에 표시할 단일 문자열로 압축. */
function flattenAnthropicContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  return content
    .map((b) => {
      if (!b || typeof b !== "object") return String(b);
      const block = b as Record<string, unknown>;
      switch (block.type) {
        case "text":
          return String(block.text ?? "");
        case "tool_use":
          return `[tool_use ${block.name}(${block.id}) input=${JSON.stringify(block.input)}]`;
        case "tool_result":
          return `[tool_result ${block.tool_use_id}: ${typeof block.content === "string" ? block.content : JSON.stringify(block.content)}]`;
        case "thinking":
          return `[thinking] ${String((block as { thinking?: string }).thinking ?? "")}`;
        default:
          return JSON.stringify(block);
      }
    })
    .join("\n");
}

function summarizeText(text: string): Record<string, unknown> {
  return {
    length: text.length,
    head: text.slice(0, 1200),
    tail: text.length > 1200 ? text.slice(-1200) : "",
    full: text,
  };
}

interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  content_block?: { type: string; id: string; name: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
}
