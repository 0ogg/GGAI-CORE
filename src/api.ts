// ─── GGAI Public API (설계 문서 §2.2, §7.2) ───

import type GGAICorePlugin from "./main.ts";
import type {
  ChatRequest,
  ChatResponse,
  ChatEvent,
  TextRequest,
  TextResponse,
  ImageRequest,
  ImageResponse,
  TTSRequest,
  TTSResponse,
  STTRequest,
  STTResponse,
  GenerateRequest,
  GenerateResponse,
} from "./types/chat.ts";
import type { AgentRequest, AgentEvent } from "./types/agent.ts";
import type { ToolDef } from "./types/tool.ts";
import type {
  GGAIModelProfile,
  ProfileKind,
  PublicProfile,
  ProviderKind,
} from "./types/profile.ts";
import { toPublicProfile } from "./types/profile.ts";
import { countTokens as countTokensImpl } from "./tokens/counter.ts";
import type { CountTokensInput, CountTokensOptions } from "./tokens/counter.ts";
import type { ErrorLogEntry } from "./services/error-log.ts";

/** 로그 목록용 요약 — body/response 원문은 포함하지 않는다 (토큰 절약). */
export interface RequestLogSummary {
  id: string;
  createdAt: number;
  profileName: string;
  provider: string;
  model: string;
  transport: string;
  phase: "request" | "response" | "error";
  status?: number;
  error?: string;
  /** body/response를 JSON 문자열화했을 때의 길이. 원문이 필요한지 판단용 */
  bodyChars: number;
  responseChars: number;
}

/**
 * 외부 플러그인이 만드는 프로필의 입력값.
 *
 * API 키를 직접 받지 않는다. 대신 `credentialFrom`으로 **기존 프로필의 자격증명을
 * 물려받는다**(apiKeyRef 복사). 덕분에 외부 플러그인은 키 값을 보지 않고도
 * 같은 계정으로 동작하는 프로필을 만들 수 있고, toPublicProfile의 보안 모델이 유지된다.
 */
export interface CreateProfileInput {
  name: string;
  /** 현재는 "image"만 지원한다. 다른 값은 null 반환. */
  kind: "image";
  /** 자격증명(apiKeyRef)을 물려받을 기존 프로필 ID. provider가 일치해야 한다. */
  credentialFrom: string;
  model: string;
  /** ImageProfile["params"] 형태. 알 수 없는 키는 그대로 저장되지만 전송되지 않는다. */
  params?: Record<string, unknown>;
  /** true면 해당 kind의 기본 프로필로 지정 */
  isDefault?: boolean;
}

/** 외부 플러그인이 수정할 수 있는 필드. kind/provider/apiKeyRef는 변경 불가. */
export interface UpdateProfilePatch {
  name?: string;
  model?: string;
  params?: Record<string, unknown>;
  isDefault?: boolean;
}

export interface GGAIApi {
  version: string;

  listProfiles(kind?: ProfileKind): PublicProfile[];
  getProfile(id: string): PublicProfile | null;

  /**
   * 프로필 생성. 성공 시 새 프로필 ID, 실패 시 null.
   *
   * 만들어진 프로필에는 `createdBy: pluginId`가 기록되어 코어 설정 화면에서
   * 어느 플러그인이 만든 것인지 구분된다.
   *
   * 실패 조건: kind가 "image"가 아님 / credentialFrom 프로필이 없음 /
   * 해당 프로필의 provider가 novelai가 아님.
   */
  createProfile(pluginId: string, input: CreateProfileInput): Promise<string | null>;

  /**
   * 프로필의 name/model/params/isDefault를 수정. 성공 시 true.
   * 사용자가 코어 UI에서 만든 프로필도 수정할 수 있다 —
   * 플러그인 UI에서 "덮어쓰기"는 사용자의 명시적 행동이기 때문이다.
   */
  updateProfile(pluginId: string, id: string, patch: UpdateProfilePatch): Promise<boolean>;

  /**
   * 프로필 삭제. **자기 플러그인이 만든 프로필만** 지울 수 있다
   * (`createdBy === pluginId`). 사용자가 직접 만든 프로필은 보호된다.
   */
  deleteProfile(pluginId: string, id: string): Promise<boolean>;

  /**
   * chat/text 프로필을 구분 없이 쓰는 단순 텍스트 생성.
   * profileId 생략 시 isDefault인 chat 또는 text 프로필이 자동 선택됨.
   * 내부에서 프로필 kind를 보고 chat → messages 래핑, text → 그대로 전달.
   */
  generate(req: GenerateRequest): Promise<GenerateResponse>;
  chat(req: ChatRequest): Promise<ChatResponse>;
  chatStream(req: ChatRequest): AsyncIterable<ChatEvent>;
  text(req: TextRequest): Promise<TextResponse>;
  image(req: ImageRequest): Promise<ImageResponse>;
  tts(req: TTSRequest): Promise<TTSResponse>;
  stt(req: STTRequest): Promise<STTResponse>;

  agent(req: AgentRequest): AsyncIterable<AgentEvent>;

  registerTool(pluginId: string, tool: ToolDef): () => void;

  /**
   * 요청 로그 요약 목록 (최신순). body/response 원문 없음.
   * 원문이 필요하면 getRequestLogEntry()로 필드 단위·절단 조회.
   */
  getRequestLog(limit?: number): RequestLogSummary[];

  /**
   * 로그 한 건의 특정 필드를 절단 조회.
   * @param field   "body" | "response" | "error"
   * @param opts    maxChars 기본 1500, offset 기본 0
   * @returns 필드 문자열 (없으면 null)
   */
  getRequestLogEntry(
    id: string,
    field: "body" | "response" | "error",
    opts?: { maxChars?: number; offset?: number }
  ): { text: string; totalChars: number } | null;

  /** 에러 전용 로그 (압축 저장, 최신순). 원인 분석의 기본 진입점. */
  getErrorLog(limit?: number): ErrorLogEntry[];

  /**
   * 근사 토큰 수 계산 (동기, 네트워크 없음).
   *
   * @param input  문자열, 메시지 배열, 또는 {messages, tools, system} 객체
   * @param opts   profileId 또는 (provider, model) 중 하나로 제공자 계수 선택.
   *               아무것도 없으면 중립 계수(1.0) 사용.
   *
   * 오차: 실측 대비 평균 ±10% 내외. 컨텍스트 패킹 루프처럼
   * 고빈도 호출에 최적화된 경로.
   */
  countTokens(
    input: CountTokensInput,
    opts?: { profileId?: string } | CountTokensOptions
  ): number;

  on(event: "profiles-changed", handler: () => void): () => void;
}

export function createApi(plugin: GGAICorePlugin): GGAIApi {
  return {
    version: plugin.manifest.version,

    listProfiles: (kind) => plugin.profileStore.list(kind).map(toPublicProfile),
    getProfile: (id) => {
      const p = plugin.profileStore.get(id);
      return p ? toPublicProfile(p) : null;
    },

    createProfile: async (pluginId, input) => {
      if (input.kind !== "image") return null;
      const cred = plugin.profileStore.get(input.credentialFrom);
      // 이미지 생성은 novelai 어댑터만 지원한다. 다른 provider의 키를 물려받으면
      // 만들어도 요청이 실패하므로 여기서 막는다.
      if (!cred || cred.provider !== "novelai") return null;

      const now = Date.now();
      const profile = {
        id: newProfileId(),
        name: input.name,
        kind: "image",
        provider: "novelai",
        ...(cred.baseUrl ? { baseUrl: cred.baseUrl } : {}),
        apiKeyRef: cred.apiKeyRef,
        // 레거시 인라인 키를 쓰는 프로필에서 물려받는 경우도 그대로 이어준다.
        ...((cred as unknown as { apiKey?: string }).apiKey !== undefined
          ? { apiKey: (cred as unknown as { apiKey?: string }).apiKey }
          : {}),
        model: input.model,
        ...(input.isDefault ? { isDefault: true } : {}),
        params: input.params ?? {},
        createdBy: pluginId,
        createdAt: now,
        updatedAt: now,
      } as unknown as GGAIModelProfile;

      try {
        await plugin.profileStore.add(profile);
        return (profile as { id: string }).id;
      } catch (e) {
        console.error("[GGAI] createProfile failed", e);
        return null;
      }
    },

    updateProfile: async (_pluginId, id, patch) => {
      const existing = plugin.profileStore.get(id);
      if (!existing) return false;
      // 화이트리스트 — kind/provider/apiKeyRef/id는 외부에서 못 바꾼다.
      const safe: Record<string, unknown> = {};
      if (patch.name !== undefined) safe.name = patch.name;
      if (patch.model !== undefined) safe.model = patch.model;
      if (patch.params !== undefined) safe.params = patch.params;
      if (patch.isDefault !== undefined) safe.isDefault = patch.isDefault;
      if (Object.keys(safe).length === 0) return true;
      try {
        await plugin.profileStore.update(id, safe as Partial<GGAIModelProfile>);
        return true;
      } catch (e) {
        console.error("[GGAI] updateProfile failed", e);
        return false;
      }
    },

    deleteProfile: async (pluginId, id) => {
      const existing = plugin.profileStore.get(id);
      if (!existing) return false;
      // 사용자가 코어 UI에서 만든 프로필(createdBy 없음)이나 다른 플러그인의
      // 프로필은 지우지 않는다.
      if ((existing as unknown as { createdBy?: string }).createdBy !== pluginId) {
        return false;
      }
      try {
        await plugin.profileStore.remove(id);
        return true;
      } catch (e) {
        console.error("[GGAI] deleteProfile failed", e);
        return false;
      }
    },

    generate: async (req) => {
      const profile = req.profileId
        ? plugin.profileStore.get(req.profileId)
        : plugin.profileStore.getDefaultGeneration();
      if (!profile) {
        throw new Error(
          req.profileId
            ? `프로필을 찾을 수 없습니다: ${req.profileId}`
            : "기본 생성 프로필(chat/text)이 설정되지 않았습니다"
        );
      }
      if (profile.kind === "text") {
        return plugin.generation.text({
          profileId: profile.id,
          prompt: req.prompt,
          paramsOverride: req.paramsOverride,
          signal: req.signal,
          label: req.label,
        });
      }
      // chat 프로필 → user 메시지 한 개로 래핑
      const res = await plugin.generation.chat({
        profileId: profile.id,
        messages: [{ role: "user", content: req.prompt }],
        paramsOverride: req.paramsOverride,
        signal: req.signal,
        label: req.label,
      });
      return { text: res.text, raw: res.raw };
    },

    chat: (req) => plugin.generation.chat(req),
    chatStream: (req) => plugin.generation.chatStream(req),
    text: (req) => plugin.generation.text(req),
    image: (req) => plugin.generation.image(req),
    tts: (req) => plugin.generation.tts(req),
    stt: (req) => plugin.generation.stt(req),

    agent: (req) => plugin.agentRuntime.run(req),

    registerTool: (pluginId, tool) =>
      plugin.agentRuntime.registerPersistentTool(pluginId, tool),

    getRequestLog: (limit) => {
      const rows = plugin.requestLogs.list();
      const sliced = typeof limit === "number" ? rows.slice(0, limit) : rows;
      return sliced.map((e) => ({
        id: e.id,
        createdAt: e.createdAt,
        profileName: e.profileName,
        provider: e.provider,
        model: e.model,
        transport: e.transport,
        phase: e.phase,
        status: e.status,
        error: e.error,
        bodyChars: e.body ? safeStringify(e.body).length : 0,
        responseChars: e.response ? safeStringify(e.response).length : 0,
      }));
    },

    getRequestLogEntry: (id, field, opts) => {
      const entry = plugin.requestLogs.list().find((e) => e.id === id);
      if (!entry) return null;
      const raw =
        field === "error"
          ? entry.error
          : field === "body"
            ? entry.body
            : entry.response;
      if (raw === undefined || raw === null) return null;
      const text = typeof raw === "string" ? raw : safeStringify(raw);
      const offset = Math.max(0, opts?.offset ?? 0);
      const maxChars = Math.max(1, opts?.maxChars ?? 1_500);
      return { text: text.slice(offset, offset + maxChars), totalChars: text.length };
    },

    getErrorLog: (limit) => plugin.errorLogs.listErrors(limit),

    countTokens: (input, opts) => {
      // profileId가 오면 provider/model로 해석, 아니면 직접 지정값 사용.
      let provider: ProviderKind | undefined;
      let model: string | undefined;
      if (opts && "profileId" in opts && opts.profileId) {
        const p = plugin.profileStore.get(opts.profileId);
        if (p) {
          provider = p.provider;
          model = p.model;
        }
      } else if (opts) {
        provider = (opts as CountTokensOptions).provider;
        model = (opts as CountTokensOptions).model;
      }
      return countTokensImpl(input, { provider, model });
    },

    on: (event, handler) => plugin.profileStore.on(event, handler),
  };
}

/** 프로필 ID. 코어 설정 UI(profile-modal)와 동일한 규칙을 쓴다. */
function newProfileId(): string {
  return `profile_${Math.random().toString(36).slice(2, 11)}`;
}

function safeStringify(v: unknown): string {
  try {
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return String(v);
  }
}
