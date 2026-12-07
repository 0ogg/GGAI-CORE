// ─── GGAI Core 프로필 타입 ───

export type ProviderKind =
  | "anthropic"
  | "openai"
  | "google"
  | "vertex"
  | "openai-compatible"
  | "novelai"
  | "elevenlabs";
// 'google'    = Gemini API (AI Studio, generativelanguage.googleapis.com)
// 'vertex'    = Google Vertex AI Gemini (aiplatform.googleapis.com). 바디는 Gemini와 동일, URL/인증만 다름
// 'openai-compatible' = Ollama, LM Studio, LocalAI, vLLM, LiteLLM 등
// 'novelai'   = NovelAI text completion + image generation (/ai/generate-image)
// 'elevenlabs' = ElevenLabs TTS (/v1/text-to-speech/{voice_id})

export type ProfileKind = "chat" | "text" | "image" | "voice";

export interface ModelProfileBase {
  id: string;                 // 내부 UUID
  name: string;               // 사용자 표시명
  kind: ProfileKind;
  provider: ProviderKind;
  baseUrl?: string;
  /**
   * 인증 헤더 방식. 현재 anthropic provider에서만 해석된다.
   * - undefined | "x-api-key": `x-api-key: <key>` (Anthropic 공식 API 기본값)
   * - "bearer": `Authorization: Bearer <key>`
   *   AWS Bedrock의 Anthropic Messages 호환 엔드포인트(bedrock-mantle)처럼
   *   Bearer 토큰을 요구하는 게이트웨이용.
   */
  authScheme?: "x-api-key" | "bearer";
  apiKeyRef: string;          // 설계상은 참조키, 실구현에서는 secrets map의 id로 사용
  model: string;
  /**
   * 이 프로필을 만든 외부 플러그인 ID (api.createProfile 경유).
   * 사용자가 코어 설정 UI에서 직접 만든 프로필에는 없다.
   * - 설정 화면에서 "어느 플러그인이 만들었는지" 표시
   * - api.deleteProfile 은 이 값이 일치할 때만 삭제를 허용한다
   */
  createdBy?: string;
  createdAt: number;
  updatedAt: number;
}

// 게이트 가능한 샘플링 파라미터.
// - 체크된 키만 프로필 params와 plugin paramsOverride에서 살아남는다.
// - undefined인 경우 backward compat: 모두 허용 (기존 프로필 동작 보존).
// - temperature / maxTokens는 항상 허용 (게이트 대상 아님).
export interface AllowedParams {
  topK?: boolean;
  topP?: boolean;
  minP?: boolean;
}

export const GATEABLE_PARAM_KEYS = ["topK", "topP", "minP"] as const;
export type GateableParamKey = typeof GATEABLE_PARAM_KEYS[number];

export interface ChatProfile extends ModelProfileBase {
  kind: "chat";
  isDefault?: boolean;         // true면 profileId 미지정 chat 요청의 fallback 프로필
  params: {
    temperature?: number;
    topP?: number;
    topK?: number;
    minP?: number;
    maxTokens?: number;
    /** 입력(프롬프트) 토큰 상한. 초과 시 요청 전송 전 에러로 거부. undefined=제한 없음. */
    maxContextTokens?: number;
    stopSequences?: string[];
    /** 추론 레벨. 서비스별 유효 값은 data/provider-params.ts의 ReasoningSupport 참조.
     *  전송 시 해당 서비스의 유효 목록으로 자동 보정(clamp)된다. */
    reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "max" | "xhigh";
    thinkingBudget?: number;
    /**
     * 사고(thinking/reasoning) 명시적 비활성화.
     * provider별 해석:
     *  - anthropic: thinking = { type: "disabled" } 전송
     *  - openai / openai-compatible: 감지된 서비스별 끄기 파라미터 전송
     *    (data/provider-params.ts ReasoningSupport 참조. 끄기 미지원 서비스는
     *     최저 레벨로 대체하거나 파라미터를 생략해 400을 방지)
     *  - google / vertex: Gemini 2.5 이하는 thinkingConfig.thinkingBudget = 0,
     *    Gemini 3 이상은 끌 수 없어 지원되는 최저 thinkingLevel 전송
     */
    thinkingDisabled?: boolean;
  };
  /** 외부 플러그인 paramsOverride에서 어떤 샘플링 파라미터를 허용할지. undefined=all allowed (legacy). */
  allowedParams?: AllowedParams;
  supports: {
    tools: boolean;
    vision: boolean;
    streaming: boolean;
    systemPrompt: boolean;
  };
  streamingEnabled?: boolean;  // 사용자 설정: true면 chatStream 사용, false면 비스트리밍 경로
}

// NovelAI 전용 text completion 프로필.
// (상용 OpenAI /completions 는 대부분 deprecated — text completion 카테고리는 NAI로 축소)
export interface TextProfile extends ModelProfileBase {
  kind: "text";
  provider: "novelai";
  isDefault?: boolean;         // true면 profileId 미지정 text 요청의 fallback 프로필
  params: {
    temperature?: number;
    maxTokens?: number;
    /** 입력(프롬프트) 토큰 상한. 초과 시 요청 전송 전 에러로 거부. undefined=제한 없음. */
    maxContextTokens?: number;
    topP?: number;
    topK?: number;
    minP?: number;
    stopSequences?: string[];
  };
  allowedParams?: AllowedParams;
}

/**
 * v4_prompt.caption.char_captions 한 항목.
 * NAI 공식 형식 그대로: 캐릭터별 프롬프트 + (선택) 배치 좌표.
 * centers 가 하나라도 있으면 요청 시 use_coords 가 자동으로 true 가 된다.
 */
export interface NaiCharCaption {
  char_caption: string;
  centers?: Array<{ x: number; y: number }>;
}

// NovelAI v4.5 / v5 기준 이미지 생성 파라미터.
// 공식 body 구조: { input, model, action: "generate", parameters: {...} }
// v3 전용(sm, sm_dyn, ucPreset, qualityToggle, legacy, action)은 제거.
// v4.5 핵심: v4_prompt / v4_negative_prompt 객체 구조로 전송 (v5도 동일 키 유지).
// v5 신규: straight_alpha. (eta / negative_momentum / r 이 들어있는
// extra_passthrough_testing 은 웹 클라이언트 내부용이라 API가 거부한다.)
export interface ImageProfile extends ModelProfileBase {
  kind: "image";
  provider: "novelai";
  isDefault?: boolean;         // true면 profileId 미지정 image 요청의 fallback 프로필
  params: {
    // ── 해상도 ──
    width?: number;
    height?: number;
    // ── 샘플링 ──
    scale?: number;              // prompt guidance (CFG)
    sampler?: string;            // k_euler_ancestral 외
    steps?: number;
    nSamples?: number;
    seed?: number;
    noiseSchedule?: "karras" | "native" | "exponential" | "polyexponential";
    // ── CFG ──
    cfgRescale?: number;
    uncondScale?: number;
    skipCfgAboveSigma?: number | null;
    skipCfgBelowSigma?: number;
    // ── Dynamic Thresholding ──
    dynamicThresholding?: boolean;
    dynamicThresholdingPercentile?: number;
    dynamicThresholdingMimicScale?: number;
    // ── Prompt ──
    /** 메인 프롬프트(v4_prompt.base_caption). 요청에 prompt가 비어 있을 때 fallback으로 사용. */
    prompt?: string;
    negativePrompt?: string;
    // ── v4 prompt 플래그 ──
    useOrder?: boolean;
    useCoords?: boolean;
    legacyUc?: boolean;
    /**
     * 캐릭터별 프롬프트(v4_prompt.caption.char_captions).
     * 현재 프로필 UI는 없고, 외부 플러그인이 ImageRequest.charCaptions 로 넘기거나
     * 프로필 params 를 직접 써서 채우는 용도로만 존재한다.
     */
    charCaptions?: NaiCharCaption[];
    /** 캐릭터별 네거티브(v4_negative_prompt.caption.char_captions). */
    negativeCharCaptions?: NaiCharCaption[];
    // ── 프리셋 토글 (NAI 웹UI의 Quality Tags / UC Preset 대응) ──
    // 주의: 이 토글들은 서버가 기본 태그를 덧붙이게 한다. NAI 이미지 임포트 시에는
    // 그 태그가 이미 프롬프트/UC 텍스트에 포함돼 들어오므로 임포트 대상에서 제외된다.
    /** quality_boost. 기본 false */
    qualityBoost?: boolean;
    /** tag_hint_qt. 품질 태그 힌트 인덱스 (공홈 "Quality Tags" 드롭다운. 1 = Standard) */
    tagHintQt?: number;
    /** tag_hint_uc_preset. UC 프리셋 인덱스 (공홈 "UC Preset" 드롭다운. 4 = Human Focus) */
    tagHintUcPreset?: number;
    /**
     * tag_hint_transparent_background. 투명 배경용 태그 힌트.
     * 공홈 페이로드에 존재하는 필드로, straight_alpha(Transparent BG)와 짝을 이룬다.
     * 관측된 값이 null 뿐이라 의미/범위는 미확인 — 설정한 경우에만 전송한다.
     */
    tagHintTransparentBackground?: number;
    // ── v5 신규 ──
    /**
     * straight_alpha. v5 모델에서, 값을 설정한 경우에만 전송한다.
     * 서버가 parameters 를 화이트리스트로 검증해서 허용되지 않은 키는 400이 나므로
     * 미설정 시에는 키 자체를 넣지 않는다.
     */
    straightAlpha?: boolean;
    // ── 고급 ──
    controlnetStrength?: number;
    preferBrownian?: boolean;
    cfgSchedEligibility?: string;
    deliberateEulerAncestralBug?: boolean;
    explikeFineDetail?: boolean;
    minimizeSigmaInf?: boolean;
    uncondPerVibe?: boolean;
    wonkyVibeCorrelation?: boolean;
  };
}

export interface VoiceProfile extends ModelProfileBase {
  kind: "voice";
  provider: "elevenlabs";
  subKind: "tts";
  params: {
    voice?: string;              // voice_id (ElevenLabs)
    format?: string;             // output_format (예: mp3_44100_128, pcm_16000)
    stability?: number;          // 0~1
    similarityBoost?: number;    // 0~1
    style?: number;              // 0~1
    useSpeakerBoost?: boolean;
    language?: string;           // 일부 모델에서 사용
  };
}

export type GGAIModelProfile = ChatProfile | TextProfile | ImageProfile | VoiceProfile;

// 외부 플러그인에 노출하는 뷰 (apiKeyRef 제거)
export type PublicProfile = Omit<GGAIModelProfile, "apiKeyRef">;

export function toPublicProfile(p: GGAIModelProfile): PublicProfile {
  const copy: Record<string, unknown> = { ...(p as unknown as Record<string, unknown>) };
  delete copy.apiKeyRef;
  return copy as unknown as PublicProfile;
}
