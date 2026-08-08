// ─── 상세 요청 로그 저장소 (요청/응답 원문) ───
//
// provider가 call.log()로 남기는 request/response/error 본문을 보관한다. 로그 뷰가
// "보낸 컨텍스트 / 받은 컨텍스트"를 원문 그대로 보여주는 원천이다.
//
// 이 저장소의 내용은 data.json이 아니라 플러그인 폴더의 별도 파일에 기록된다
// (storage/request-log-file.ts). data.json은 프로필·API 키·설정이 함께 사는 파일이라
// 로그가 섞이면 요청 한 번마다 그 큰 파일을 통째로 다시 써야 했고, 모바일에서
// 메모리 초과로 앱이 죽는 원인이었다.
//
// 용량은 세 겹으로 막는다:
//  1) 보관 건수 — 사용자 설정(기본 50, 최대 100). "건"은 로그 줄이 아니라 요청(호출) 1회.
//  2) 엔트리 1건당 본문 문자 수 상한 (MAX_ENTRY_CHARS)
//  3) 저장소 전체 본문 문자 수 상한 (MAX_TOTAL_CHARS) — 1)과 무관하게 항상 적용
// 그리고 화면에 렌더되지 않는 필드(raw, events)는 애초에 저장하지 않는다.

import type { RequestLogEvent } from "../providers/base.ts";

export interface RequestLogEntry extends RequestLogEvent {
  id: string;
  createdAt: number;
  profileId: string;
  profileName: string;
  provider: string;
  model: string;
  /** 요청을 유발한 기능 이름(플러그인이 지정한 label). 없을 수 있음. */
  label?: string;
  /** 이 엔트리가 보관 중인 본문 문자 수. 용량 관리용으로 저장 시 자동 계산된다. */
  chars?: number;
}

/** 보관 건수 기본값 / 상한. "건" = 요청(호출) 1회. */
export const REQUEST_LOG_LIMIT_DEFAULT = 50;
export const REQUEST_LOG_LIMIT_MAX = 100;

/** 엔트리 1건이 보관할 수 있는 본문 문자 수 상한 */
const MAX_ENTRY_CHARS = 128_000;
/** 저장소 전체 본문 문자 수 상한 (보관 건수와 별개로 항상 적용되는 안전장치) */
const MAX_TOTAL_CHARS = 4_000_000;
/** 중첩 객체 탐색 깊이 상한 */
const MAX_DEPTH = 24;

const TRUNCATED = "…(용량 상한으로 생략됨)";
const TOO_DEEP = "…(중첩 깊이 상한)";

/**
 * 로그 본문에서 제외할 키.
 * - raw    : provider 응답 JSON 원본. 정규화된 text/usage/stopReason과 내용이 겹친다.
 * - events : 스트리밍 SSE 청크 전량. 응답 1건에 수천 개가 쌓여 용량 폭증의 주범이었다.
 * 둘 다 로그 뷰(formatPayload)가 렌더에서 건너뛰므로 저장해도 볼 수 없었다.
 */
const OMITTED_KEYS = new Set(["raw", "events"]);

/** 사용자 설정값을 유효 범위로 정규화한다. */
export function normalizeRequestLogLimit(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return REQUEST_LOG_LIMIT_DEFAULT;
  return Math.max(0, Math.min(REQUEST_LOG_LIMIT_MAX, Math.floor(n)));
}

export class RequestLogStore {
  private entries: RequestLogEntry[];

  constructor(
    entries: RequestLogEntry[],
    private onChange: () => void,
    private getLimit: () => number = () => REQUEST_LOG_LIMIT_DEFAULT
  ) {
    this.entries = (Array.isArray(entries) ? entries : []).map(condenseEntry);
    this.trim();
  }

  list(): RequestLogEntry[] {
    return this.entries.slice().sort((a, b) => b.createdAt - a.createdAt);
  }

  add(base: Omit<RequestLogEntry, "id" | "createdAt">): void {
    this.entries.push(
      condenseEntry({
        ...base,
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        createdAt: Date.now(),
      })
    );
    this.trim();
    void this.onChange();
  }

  /** 보관 건수 설정이 바뀐 뒤 호출 — 줄어든 만큼 즉시 정리한다. */
  applyLimit(): void {
    const before = this.entries.length;
    this.trim();
    if (this.entries.length !== before) void this.onChange();
  }

  clear(): void {
    this.entries = [];
    void this.onChange();
  }

  snapshot(): RequestLogEntry[] {
    return this.entries.slice();
  }

  /** 보관 건수 + 전체 용량 상한을 적용해 오래된 호출부터 덜어낸다. */
  private trim(): void {
    const limit = normalizeRequestLogLimit(this.getLimit());
    if (limit <= 0) {
      this.entries = [];
      return;
    }

    // 호출(callId) 단위로 묶는다 — 요청/응답/에러 줄이 한 건으로 세어진다.
    const order: string[] = [];
    const charsByCall = new Map<string, number>();
    for (const e of this.entries) {
      const key = callKey(e);
      if (!charsByCall.has(key)) {
        order.push(key);
        charsByCall.set(key, 0);
      }
      charsByCall.set(key, charsByCall.get(key)! + (e.chars ?? 0));
    }

    let from = Math.max(0, order.length - limit);
    let total = 0;
    for (let i = from; i < order.length; i++) total += charsByCall.get(order[i])!;
    // 가장 최근 호출 한 건은 용량과 무관하게 남긴다.
    while (from < order.length - 1 && total > MAX_TOTAL_CHARS) {
      total -= charsByCall.get(order[from])!;
      from++;
    }

    if (from === 0) return;
    const keep = new Set(order.slice(from));
    this.entries = this.entries.filter((e) => keep.has(callKey(e)));
  }
}

/** 요청/응답/에러 줄을 한 호출로 묶는 키. callId가 없는 레거시 줄은 자기 자신이 한 건. */
function callKey(entry: RequestLogEntry): string {
  return entry.callId != null ? `call:${entry.callId}` : `id:${entry.id}`;
}

/**
 * 엔트리 1건에서 렌더되지 않는 필드를 걷어내고 용량 상한까지 절단한다.
 * chars가 이미 계산돼 있으면(파일에서 읽은 엔트리) 그대로 통과시킨다.
 */
function condenseEntry(entry: RequestLogEntry): RequestLogEntry {
  if (typeof entry.chars === "number") return entry;
  const budget: Budget = { left: MAX_ENTRY_CHARS };
  const next: RequestLogEntry = { ...entry };
  if (next.body !== undefined) next.body = condense(next.body, budget, 0);
  if (next.response !== undefined) next.response = condense(next.response, budget, 0);
  if (typeof next.error === "string") next.error = condense(next.error, budget, 0) as string;
  next.chars = MAX_ENTRY_CHARS - budget.left;
  return next;
}

interface Budget {
  left: number;
}

function condense(value: unknown, budget: Budget, depth: number): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    if (budget.left <= 0) return TRUNCATED;
    if (value.length <= budget.left) {
      budget.left -= value.length;
      return value;
    }
    const kept = value.slice(0, budget.left);
    budget.left = 0;
    return kept + TRUNCATED;
  }

  if (typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return TOO_DEEP;

  if (Array.isArray(value)) {
    return value.map((v) => condense(v, budget, depth + 1));
  }

  const rec = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(rec)) {
    if (OMITTED_KEYS.has(key)) continue;
    // 텍스트 요약 객체 {length, head, tail, full}: full이 있으면 head/tail은 같은 내용의 중복.
    if ((key === "head" || key === "tail") && typeof rec.full === "string") continue;
    out[key] = condense(v, budget, depth + 1);
  }
  return out;
}
