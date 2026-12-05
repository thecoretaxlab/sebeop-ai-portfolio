// AI 사용 비용: 호출마다 기록하고(DATA_DIR/logs/ai-usage.jsonl), 이번 달 합계가 한도를 넘으면 AI 기능만 끈다.
// 단가는 src/answer/config.ts 한 곳에 있다.
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { PRICING, type ModelId } from "../answer/config.ts";

export interface UsageRecord {
  at: string;
  /** rewrite(검색어 풀이) · search(요약) · case(사건 요약) */
  kind: string;
  model: string;
  input: number;
  output: number;
  usd: number;
  user?: string;
  /** 사용량을 못 받아 어림한 기록(시간 초과) */
  estimated?: boolean;
}

export interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null;
}

/** 한 번 호출의 비용(달러). 캐시 읽기 단가는 모델별로 다르고 1시간 쓰기는 2배다. */
export function costUsd(model: ModelId, u: ApiUsage): number {
  const p = PRICING[model];
  const write = u.cache_creation ? u.cache_creation.ephemeral_5m_input_tokens * 1.25 + u.cache_creation.ephemeral_1h_input_tokens * 2 : (u.cache_creation_input_tokens ?? 0) * 1.25;
  const usd = (u.input_tokens * p.input + write * p.input + (u.cache_read_input_tokens ?? 0) * p.cacheRead + u.output_tokens * p.output) / 1e6;
  // 캐시 한 토큰도 보존한다. USD를 먼저 6자리로 반올림하면 원화 올림 경계가 달라진다.
  return Number(usd.toFixed(9));
}

const usageFile = (dir: string) => path.join(dir, "logs", "ai-usage.jsonl");

export async function recordUsage(dir: string, rec: UsageRecord): Promise<void> {
  await mkdir(path.join(dir, "logs"), { recursive: true });
  await appendFile(usageFile(dir), JSON.stringify(rec) + "\n", "utf8");
}

/** 기록 시각(UTC)을 한국 시간의 "YYYY-MM"으로 */
export const kstMonth = (iso: string) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 7);

/**
 * 한 덩어리 글의 기록을 사용자별로 더한다. 기록 파일이 없거나 줄이 깨졌으면 읽을 수 있는 만큼만 더한다.
 * 쓰는 도중 꺼져 줄바꿈 없이 잘린 기록 뒤에는 다음 기록이 같은 줄에 이어 붙는다 — 그 뒤 기록까지 버리면 한도가 느슨해지므로
 * 한 줄 안의 기록 머리({"at":)마다 나눠 읽는다. 음수 · 숫자가 아닌 비용은 세지 않는다(합계를 줄이지 않게).
 */
function addRecords(text: string, month: string, into: Map<string, number>) {
  for (const line of text.split("\n")) {
    for (const piece of line.split(/(?=\{"at":)/)) {
      if (!piece.trim()) continue;
      try {
        const r = JSON.parse(piece) as UsageRecord;
        if (typeof r.usd === "number" && Number.isFinite(r.usd) && r.usd > 0 && typeof r.at === "string" && kstMonth(r.at) === month) {
          const user = typeof r.user === "string" ? r.user : "";
          into.set(user, (into.get(user) ?? 0) + r.usd);
        }
      } catch {
        // 끊긴 조각 · 날짜가 아닌 at
      }
    }
  }
}

/**
 * 기록 파일은 덧붙이기만 한다(recordUsage). 요청마다 전체를 다시 읽지 않도록, 마지막으로 읽은 줄바꿈까지의 사용자별 합계를 두고
 * 커진 만큼만 이어 읽는다. 줄바꿈 없이 끝난 꼬리는 합계에 넣되 다음에 다시 읽는다(쓰는 도중이던 기록이 뒤에 완성될 수 있다).
 * 크기가 줄었거나 같은 크기로 수정 시각이 바뀌었으면(교체·회전) 처음부터 다시 읽는다. 달이 바뀌어도 다시 읽는다.
 */
type UsageCache = { month: string; size: number; mtimeMs: number; done: number; byUserDone: Map<string, number>; byUser: Map<string, number> };
const usageCache = new Map<string, UsageCache>();
const usageStats = { hits: 0, full: 0, incremental: 0 };
/** 테스트용: 읽기 방식 횟수 */
export const usageCacheStats = () => ({ ...usageStats });

function readRange(file: string, from: number, to: number): string {
  if (to <= from) return "";
  const buf = Buffer.alloc(to - from);
  const fd = openSync(file, "r");
  let n = 0;
  try { n = readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
  return buf.subarray(0, n).toString("utf8");
}

/** 그 달(한국 시간 "YYYY-MM")에 쓴 돈을 사용자별로(user가 없는 기록은 "" 열쇠). 읽기 전용 Map. */
export function monthSpentByUser(dir: string, month: string): ReadonlyMap<string, number> {
  const file = usageFile(dir);
  if (!existsSync(file)) { usageCache.delete(file); return new Map(); }
  let st;
  try { st = statSync(file); } catch { usageCache.delete(file); return new Map(); }
  const size = st.size, mtimeMs = st.mtimeMs;
  const c = usageCache.get(file);
  if (c && c.month === month && c.size === size && c.mtimeMs === mtimeMs) { usageStats.hits++; return c.byUser; }
  const incremental = !!c && c.month === month && size > c.size;
  const from = incremental ? c!.done : 0;
  const byUserDone = incremental ? new Map(c!.byUserDone) : new Map<string, number>();
  const text = readRange(file, from, size);
  const lastNl = text.lastIndexOf("\n");
  const complete = lastNl >= 0 ? text.slice(0, lastNl + 1) : "";
  addRecords(complete, month, byUserDone);
  const byUser = new Map(byUserDone);
  addRecords(text.slice(lastNl + 1), month, byUser);
  if (incremental) usageStats.incremental++; else usageStats.full++;
  usageCache.set(file, { month, size, mtimeMs, done: from + Buffer.byteLength(complete), byUserDone, byUser });
  return byUser;
}

/**
 * 그 달(한국 시간 "YYYY-MM")에 쓴 돈. exclude를 주면 그 사용자의 기록은 빼고 더한다(선불 계정의 사용량은 본인 잔액에서 차감되므로
 * 서비스 전체 내부 원가 예산에 넣지 않는다 — src/ai/search.ts).
 */
export function monthSpentUsd(dir: string, month: string, exclude?: (user: string) => boolean): number {
  let sum = 0;
  for (const [user, usd] of monthSpentByUser(dir, month)) if (!exclude || !user || !exclude(user)) sum += usd;
  return sum;
}
