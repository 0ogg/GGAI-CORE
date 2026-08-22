// ─── Chat 요청/응답/이벤트 (설계 문서 §2.3) ───

import type { NaiCharCaption } from "./profile.ts";

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      source:
        | { kind: "base64"; mediaType: string; data: string }
        | { kind: "url"; url: string };
    };

export interface GGAIChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentBlock[];
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ChatRequest {
  profileId?: string;  // 생략 시 isDefault=true인 chat 프로필이 사용됨
  messages: GGAIChatMessage[];
  tools?: ToolDefPublic[];
  toolChoice?: "auto" | "none" | "required" | { type: "tool"; name: string };
  paramsOverride?: Record<string, unknown>;
  signal?: AbortSignal;
  /**
   * 이 요청을 유발한 기능의 표시 이름(예: "번역", "이어쓰기").
   * "생성 중" 토스트에 `라벨 (모델명)` 형태로 표시된다. 생략 시 모델명만 표시.
   */
  label?: string;
}

// ToolDef의 handler 없는 공개판 (요청 시 보낸 툴 중 어댑터는 스키마만 보면 됨)
export interface ToolDefPublic {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ChatResponse {
  text: string;
  reasoning?: string;
  toolCalls: ToolCall[];
  stopReason: "end" | "tool_use" | "max_tokens" | "stop_sequence";
  usage: { inputTokens: number; outputTokens: number };
  raw: unknown;
}

export type ChatEvent =
  | { type: "text-delta"; delta: string }
  | { type: "tool-call-start"; toolCallId: string; name: string }
  | { type: "tool-call-args-delta"; toolCallId: string; delta: string }
  | { type: "tool-call-end"; toolCallId: string; name: string; input: unknown }
  | { type: "done"; response: ChatResponse }
  | { type: "error"; error: { message: string; code?: string } };

// ─── Text / Image / Voice ───

export interface TextRequest {
  profileId?: string;  // 생략 시 isDefault=true인 text 프로필이 사용됨
  prompt: string;
  paramsOverride?: Record<string, unknown>;
  signal?: AbortSignal;
  /** "생성 중" 토스트에 표시할 기능 이름. @see ChatRequest.label */
  label?: string;
}
export interface TextResponse {
  text: string;
  raw: unknown;
}

export interface ImageRequest {
  profileId?: string;  // 생략 시 isDefault=true인 image 프로필이 사용됨
  /** 장면 프롬프트. 프로필에 등록된 메인 프롬프트 뒤에 이어붙여 전송된다. */
  prompt: string;
  /** 런타임 UC 재지정. 프로필 negativePrompt 기본값보다 우선 적용됨. */
  negativePrompt?: string;
  /**
   * 캐릭터별 프롬프트. 지정 시 프로필의 charCaptions 를 대체한다(병합 아님).
   * 프로필 UI는 없고 외부 플러그인용 경로다.
   */
  charCaptions?: NaiCharCaption[];
  /** 캐릭터별 네거티브. 지정 시 프로필의 negativeCharCaptions 를 대체한다. */
  negativeCharCaptions?: NaiCharCaption[];
  size?: string;
  n?: number;
  paramsOverride?: Record<string, unknown>;
  /**
   * 이 요청에서만 사용할 모델 ID. 생략 시 프로필의 model.
   * v5 전용 필드(straight_alpha 등)의 게이트도 이 값으로 판정한다.
   *
   * 자격증명(API 키)은 프로필에서 가져오되 모델만 요청마다 바꾸고 싶을 때 쓴다.
   * 프로필 하나로 여러 모델을 돌리는 생성기 UI가 대표적인 경우다.
   */
  modelOverride?: string;
  /**
   * 프로필의 params.prompt / params.negativePrompt 를 어떻게 다룰지.
   * - "append" (기본, 기존 동작): `${프로필 prompt}, ${요청 prompt}` 로 이어붙인다
   * - "replace": 프로필 값을 무시하고 요청 값만 사용한다
   *
   * 프롬프트 전체를 호출자가 직접 관리하는 경우 "replace" 를 쓴다.
   */
  promptMode?: "append" | "replace";
  signal?: AbortSignal;
  /** "생성 중" 토스트에 표시할 기능 이름. @see ChatRequest.label */
  label?: string;
}

export interface GenerateRequest {
  /** chat 또는 text 프로필 ID. 생략 시 isDefault인 프로필 자동 선택. */
  profileId?: string;
  prompt: string;
  paramsOverride?: Record<string, unknown>;
  signal?: AbortSignal;
  /** "생성 중" 토스트에 표시할 기능 이름. @see ChatRequest.label */
  label?: string;
}
export interface GenerateResponse {
  text: string;
  raw: unknown;
}
export interface ImageResponse {
  images: Array<{ kind: "base64"; mediaType: string; data: string } | { kind: "url"; url: string }>;
  raw: unknown;
}

export interface TTSRequest {
  profileId: string;
  text: string;
  voice?: string;
  format?: "mp3" | "wav" | "opus";
  signal?: AbortSignal;
  /** "생성 중" 토스트에 표시할 기능 이름. @see ChatRequest.label */
  label?: string;
}
export interface TTSResponse {
  audio: { kind: "base64"; mediaType: string; data: string };
  raw: unknown;
}

export interface STTRequest {
  profileId: string;
  audio: { kind: "base64"; mediaType: string; data: string };
  language?: string;
  signal?: AbortSignal;
  /** "생성 중" 토스트에 표시할 기능 이름. @see ChatRequest.label */
  label?: string;
}
export interface STTResponse {
  text: string;
  raw: unknown;
}
