// ─── 요청 로그 파일 저장소 ───
//
// 상세 요청 로그(요청/응답 원문)를 data.json이 아닌 플러그인 폴더의 별도 파일
// (request-logs.json)에 보관한다.
//
// data.json에 함께 두면 로그 한 줄을 추가할 때마다 프로필·API 키·설정이 든 파일
// 전체를 다시 직렬화해 써야 한다. 로그가 쌓일수록 그 비용이 커져 모바일에서
// 메모리 초과로 앱이 종료되던 문제의 직접 원인이었다.
//
// 쓰기는 디바운스한다 — 한 번의 생성이 요청/응답 두 줄을 남기고, 동시에 여러 건이
// 진행되기도 하므로, 몰린 변경은 파일 쓰기 한 번으로 합친다.

import { normalizePath } from "obsidian";
import type { App } from "obsidian";
import type { RequestLogEntry } from "../services/request-log.ts";

const FILE_NAME = "request-logs.json";
const WRITE_DEBOUNCE_MS = 1_500;

export class RequestLogFile {
  private readonly path: string;
  private timer: number | null = null;
  private pending: RequestLogEntry[] | null = null;
  // 쓰기 순서 보장용 체인 — 앞선 쓰기가 끝난 뒤 다음 쓰기가 실행된다.
  private chain: Promise<void> = Promise.resolve();

  constructor(private app: App, pluginDir: string) {
    this.path = normalizePath(`${pluginDir}/${FILE_NAME}`);
  }

  /** 저장된 로그를 읽는다. 파일이 없거나 손상됐으면 null. */
  async load(): Promise<RequestLogEntry[] | null> {
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(this.path))) return null;
      const parsed: unknown = JSON.parse(await adapter.read(this.path));
      return Array.isArray(parsed) ? (parsed as RequestLogEntry[]) : null;
    } catch (e) {
      console.warn("[GGAI] 요청 로그 파일을 읽지 못했습니다", e);
      return null;
    }
  }

  /** 저장 예약. 디바운스 구간 안의 연속 호출은 마지막 스냅샷 한 번만 기록된다. */
  schedule(entries: RequestLogEntry[]): void {
    this.pending = entries;
    if (this.timer !== null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, WRITE_DEBOUNCE_MS);
  }

  /** 예약된 저장을 즉시 반영한다 (로그 삭제·플러그인 언로드 시). */
  flush(): Promise<void> {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    const entries = this.pending;
    if (entries === null) return this.chain;
    this.pending = null;
    this.chain = this.chain.then(() => this.write(entries));
    return this.chain;
  }

  private async write(entries: RequestLogEntry[]): Promise<void> {
    try {
      await this.app.vault.adapter.write(this.path, JSON.stringify(entries));
    } catch (e) {
      console.warn("[GGAI] 요청 로그 파일을 쓰지 못했습니다", e);
    }
  }
}
