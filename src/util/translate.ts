// ─── 공용 ChatMessage ↔ 각 프로바이더 포맷 변환 유틸 ───

import type { GGAIChatMessage, ContentBlock, ToolDefPublic } from "../types/chat.ts";

// ─── Anthropic ───

export interface AnthropicTranslated {
  system?: string;
  messages: AnthropicMessage[];
}

interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicContentBlock[] | string;
}

type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string | AnthropicContentBlock[]; is_error?: boolean };

export function translateForAnthropic(messages: GGAIChatMessage[]): AnthropicTranslated {
  let system: string | undefined;
  const out: AnthropicMessage[] = [];

  // system은 별도 필드로 분리 (여러 system은 합침)
  const sysTexts: string[] = [];
  const rest: GGAIChatMessage[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      sysTexts.push(typeof m.content === "string" ? m.content : flattenBlocksToText(m.content));
    } else {
      rest.push(m);
    }
  }
  if (sysTexts.length) system = sysTexts.join("\n\n");

  // tool role은 user의 tool_result 블록으로 변환
  // assistant의 toolCalls는 tool_use 블록으로 변환
  for (const m of rest) {
    if (m.role === "tool") {
      const text = typeof m.content === "string" ? m.content : flattenBlocksToText(m.content);
      out.push({
        role: "user",
        content: [{
          type: "tool_result",
          tool_use_id: m.toolCallId ?? "",
          content: text,
        }],
      });
      continue;
    }

    if (m.role === "assistant") {
      const blocks: AnthropicContentBlock[] = [];
      if (typeof m.content === "string") {
        if (m.content) blocks.push({ type: "text", text: m.content });
      } else {
        for (const b of m.content) blocks.push(toAnthropicBlock(b));
      }
      if (m.toolCalls) {
        for (const tc of m.toolCalls) {
          blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input });
        }
      }
      out.push({ role: "assistant", content: blocks.length ? blocks : "" });
      continue;
    }

    // user
    if (typeof m.content === "string") {
      out.push({ role: "user", content: m.content });
    } else {
      out.push({ role: "user", content: m.content.map(toAnthropicBlock) });
    }
  }

  return { system, messages: out };
}

function toAnthropicBlock(b: ContentBlock): AnthropicContentBlock {
  if (b.type === "text") return { type: "text", text: b.text };
  if (b.source.kind === "base64") {
    return { type: "image", source: { type: "base64", media_type: b.source.mediaType, data: b.source.data } };
  }
  return { type: "image", source: { type: "url", url: b.source.url } };
}

export function translateToolsForAnthropic(tools?: ToolDefPublic[]) {
  if (!tools) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
  }));
}

export function translateAnthropicToolChoice(
  tc: "auto" | "none" | "required" | { type: "tool"; name: string } | undefined
): unknown | undefined {
  if (!tc) return undefined;
  if (tc === "auto") return { type: "auto" };
  if (tc === "none") return { type: "none" };
  if (tc === "required") return { type: "any" };
  return { type: "tool", name: tc.name };
}

// ─── OpenAI (chat/completions) ───

export interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

export function translateForOpenAI(messages: GGAIChatMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  for (const m of messages) {
    if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId ?? "",
        content: typeof m.content === "string" ? m.content : flattenBlocksToText(m.content),
      });
      continue;
    }
    if (m.role === "assistant") {
      const content = typeof m.content === "string" ? m.content : flattenBlocksToText(m.content);
      const msg: OpenAIMessage = { role: "assistant", content };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: { name: tc.name, arguments: JSON.stringify(tc.input ?? {}) },
        }));
      }
      out.push(msg);
      continue;
    }
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
    } else {
      out.push({
        role: m.role,
        content: m.content.map((b) =>
          b.type === "text"
            ? { type: "text" as const, text: b.text }
            : {
                type: "image_url" as const,
                image_url: {
                  url:
                    b.source.kind === "url"
                      ? b.source.url
                      : `data:${b.source.mediaType};base64,${b.source.data}`,
                },
              }
        ),
      });
    }
  }
  return out;
}

export function translateToolsForOpenAI(tools?: ToolDefPublic[]) {
  if (!tools) return undefined;
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

export function translateOpenAIToolChoice(
  tc: "auto" | "none" | "required" | { type: "tool"; name: string } | undefined
): unknown | undefined {
  if (!tc) return undefined;
  if (tc === "auto" || tc === "none" || tc === "required") return tc;
  return { type: "function", function: { name: tc.name } };
}

// ─── Google Gemini ───

export interface GeminiTranslated {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{
    role: "user" | "model";
    parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
      | { functionCall: { name: string; args: unknown } }
      | { functionResponse: { name: string; response: { content: string } } }
    >;
  }>;
}

type GeminiContent = GeminiTranslated["contents"][number];
type GeminiPart = GeminiContent["parts"][number];

const isGeminiToolPart = (p: GeminiPart) => "functionCall" in p || "functionResponse" in p;

/**
 * contents 끝에 턴을 붙인다. 바로 앞 턴과 역할이 같으면 한 턴으로 합친다
 * (앞 턴의 마지막 텍스트와 새 턴의 첫 텍스트는 빈 줄 하나로 잇고, 나머지 part는 순서대로 뒤에 붙인다).
 * 도구 호출·도구 결과가 든 턴은 합치지 않고 원래 턴 경계를 유지한다.
 */
function pushGeminiContent(contents: GeminiContent[], next: GeminiContent): void {
  const prev = contents[contents.length - 1];
  if (
    !prev ||
    prev.role !== next.role ||
    prev.parts.some(isGeminiToolPart) ||
    next.parts.some(isGeminiToolPart)
  ) {
    contents.push(next);
    return;
  }
  const [first, ...rest] = next.parts;
  const last = prev.parts[prev.parts.length - 1];
  if (first && last && "text" in first && "text" in last) last.text += "\n\n" + first.text;
  else if (first) prev.parts.push(first);
  prev.parts.push(...rest);
}

/**
 * 공용 메시지 → Gemini 요청 모양.
 *
 * system 메시지의 자리는 SillyTavern `convertGooglePrompt`(src/prompt-converters.js)와 같다:
 *  - 맨 앞에 연속으로 놓인 system만 `systemInstruction`으로 보낸다.
 *    contents가 비지 않도록 마지막 메시지 하나는 system이어도 contents에 남긴다.
 *  - 그 뒤(대화 중간·끝)의 system은 놓인 자리 그대로 user 턴으로 보낸다.
 *    Gemini에는 대화 중간 system 역할이 없어서, 전부 systemInstruction으로 올리면
 *    본문을 감싸는 태그·요약·작가 노트처럼 위치가 의미인 조각이 본문과 떨어진다.
 *  - 연속된 같은 역할 턴은 한 턴으로 합친다.
 *
 * ST와 다른 점: systemInstruction은 메시지마다 part를 나누지 않고 빈 줄로 이은 한 part로 보낸다
 * (이전부터의 Core 동작). 도구 호출·결과 턴은 합치지 않는다.
 */
export function translateForGemini(messages: GGAIChatMessage[]): GeminiTranslated {
  let systemText = "";
  const contents: GeminiContent[] = [];
  const textOf = (m: GGAIChatMessage) =>
    typeof m.content === "string" ? m.content : flattenBlocksToText(m.content);

  let start = 0;
  while (start < messages.length - 1 && messages[start].role === "system") {
    systemText += (systemText ? "\n\n" : "") + textOf(messages[start]);
    start++;
  }

  for (const m of messages.slice(start)) {
    if (m.role === "system") {
      pushGeminiContent(contents, { role: "user", parts: [{ text: textOf(m) }] });
      continue;
    }
    if (m.role === "tool") {
      contents.push({
        role: "user",
        parts: [
          {
            functionResponse: {
              name: m.toolCallId ?? "",
              response: {
                content:
                  typeof m.content === "string" ? m.content : flattenBlocksToText(m.content),
              },
            },
          },
        ],
      });
      continue;
    }
    if (m.role === "assistant") {
      const parts: GeminiTranslated["contents"][number]["parts"] = [];
      const textContent =
        typeof m.content === "string" ? m.content : flattenBlocksToText(m.content);
      if (textContent) parts.push({ text: textContent });
      if (m.toolCalls) {
        for (const tc of m.toolCalls) {
          parts.push({ functionCall: { name: tc.name, args: tc.input } });
        }
      }
      pushGeminiContent(contents, { role: "model", parts: parts.length ? parts : [{ text: "" }] });
      continue;
    }
    // user
    if (typeof m.content === "string") {
      pushGeminiContent(contents, { role: "user", parts: [{ text: m.content }] });
    } else {
      const parts: GeminiTranslated["contents"][number]["parts"] = [];
      for (const b of m.content) {
        if (b.type === "text") parts.push({ text: b.text });
        else if (b.source.kind === "base64") {
          parts.push({
            inlineData: { mimeType: b.source.mediaType, data: b.source.data },
          });
        } else {
          // Gemini는 URL 이미지를 직접 받지 않으므로 텍스트 프레임워크로 대체
          parts.push({ text: `[image: ${b.source.url}]` });
        }
      }
      pushGeminiContent(contents, { role: "user", parts });
    }
  }

  const out: GeminiTranslated = { contents };
  if (systemText) out.systemInstruction = { parts: [{ text: systemText }] };
  return out;
}

export function translateToolsForGemini(tools?: ToolDefPublic[]) {
  if (!tools?.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      })),
    },
  ];
}

// ─── 공용 유틸 ───

export function flattenBlocksToText(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");
}
