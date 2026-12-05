// 갱신 결과를 작은 상태 파일에 보존한다. 조회만으로 수집을 실행하거나 실패를 성공으로 바꾸지 않는다.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../corpus/atomicWrite.ts";
import { inspectUpdateLock } from "../../scripts/update-lock.ts";

export const UPDATE_SOURCES = [
  { name: "법령", days: 3 }, { name: "3단비교", days: 3 }, { name: "재결례 · 판례", days: 3 },
  { name: "예규 목록", days: 3 }, { name: "해석례 · 헌재결정례", days: 3 },
  { name: "국세청 판례 · 심사례 · 예규 요지", days: 3 },
  { name: "기본통칙(주간)", days: 9 }, { name: "집행기준(주간)", days: 9 }, { name: "행정규칙(주간)", days: 9 },
];
const INDEX_NAMES = ["조문 참조 색인", "인용 사슬 색인", "의미 검색 색인"];
const NAMES = new Set([...UPDATE_SOURCES.map(s => s.name), ...INDEX_NAMES]);
type Result = "running" | "success" | "failed" | "blocked";
interface SourceState { lastAttempt?: string; lastSuccess?: string; result?: Result; failures: number }
export interface UpdateState {
  version: 1;
  sources: Record<string, SourceState>;
  run?: { startedAt: string; finishedAt?: string; status: "running" | "success" | "failed"; step?: string };
}
export interface UpdateRecord { at: string; finishedAt: string; ok: boolean; failures: string[]; skipped?: string[]; newVersions: unknown[]; added: Record<string, number> }
const validDate = (s: unknown): s is string => typeof s === "string" && Number.isFinite(Date.parse(s));
export function isUpdateRecord(v: any): v is UpdateRecord {
  return !!v && validDate(v.at) && validDate(v.finishedAt) && typeof v.ok === "boolean" && Array.isArray(v.failures) && v.failures.every((s: unknown) => typeof s === "string") && Array.isArray(v.newVersions) && !!v.added && typeof v.added === "object";
}
export function readUpdateRecords(dir: string): UpdateRecord[] {
  const file = path.join(dir, "logs/updates.jsonl");
  if (!existsSync(file)) return [];
  // 로그가 늘어도 매번 전부 읽지 않는다. 잘린 행이나 다른 종류의 기록은 성공으로 세지 않는다.
  const fd = openSync(file, "r");
  try {
    const size = statSync(file).size, start = Math.max(0, size - 1024 * 1024), buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start) lines.shift();
    const out: UpdateRecord[] = [];
    for (const line of lines) { try { const v = JSON.parse(line); if (isUpdateRecord(v)) out.push(v); } catch { /* 잘린 마지막 줄 */ } }
    return out;
  } finally { closeSync(fd); }
}
export function lastCompletedUpdate(dir: string): UpdateRecord | undefined { return readUpdateRecords(dir).at(-1); }

export function fromLegacy(records: UpdateRecord[]): UpdateState {
  const state: UpdateState = { version: 1, sources: {} };
  for (const record of records) {
    for (const source of UPDATE_SOURCES) {
      // 예전 주간 단계는 skipped가 없으면 실행 여부를 입증할 수 없으므로 채우지 않는다.
      if (record.skipped?.includes(source.name) || (source.days === 9 && !Array.isArray(record.skipped))) continue;
      const old = state.sources[source.name] ?? { failures: 0 };
      const blocked = record.failures.includes(`${source.name}(건너뜀)`);
      const failed = blocked || record.failures.includes(source.name);
      state.sources[source.name] = { lastAttempt: record.at, lastSuccess: failed ? old.lastSuccess : record.finishedAt, result: blocked ? "blocked" : failed ? "failed" : "success", failures: failed ? old.failures + 1 : 0 };
    }
    state.run = { startedAt: record.at, finishedAt: record.finishedAt, status: record.ok ? "success" : "failed" };
  }
  return state;
}
function validState(v: any): v is UpdateState {
  if (v?.version !== 1 || !v.sources || typeof v.sources !== "object" || Array.isArray(v.sources)) return false;
  if (v.run && (!validDate(v.run.startedAt) || (v.run.finishedAt !== undefined && !validDate(v.run.finishedAt)) || !["running", "success", "failed"].includes(v.run.status) || (v.run.step !== undefined && !NAMES.has(v.run.step)))) return false;
  return Object.entries(v.sources).every(([name, s]: [string, any]) => NAMES.has(name) && !!s && Number.isInteger(s.failures) && s.failures >= 0 && (!s.lastAttempt || validDate(s.lastAttempt)) && (!s.lastSuccess || validDate(s.lastSuccess)) && (!s.result || ["running", "success", "failed", "blocked"].includes(s.result)));
}
function readState(dir: string): { state: UpdateState; damaged: boolean } {
  const file = path.join(dir, "logs/update-state.json");
  if (existsSync(file)) {
    try { const state = JSON.parse(readFileSync(file, "utf8")); if (validState(state)) return { state, damaged: false }; } catch { /* 기존 실행 기록으로 조회만 복구 */ }
    return { state: fromLegacy(readUpdateRecords(dir)), damaged: true };
  }
  return { state: fromLegacy(readUpdateRecords(dir)), damaged: false };
}
export function assessUpdateHealth(state: UpdateState, now: number, alive: boolean, damaged = false) {
  const running = state.run?.status === "running";
  const delayed = !!running && now - Date.parse(state.run!.startedAt) >= 3 * 3600_000;
  const interrupted = !!running && !alive;
  const sources = [...UPDATE_SOURCES, ...INDEX_NAMES.filter(name => state.sources[name]).map(name => ({ name, days: 0 }))].map(source => {
    const s = state.sources[source.name] ?? { failures: 0 };
    const stale = source.days > 0 && !!s.lastSuccess && now - Date.parse(s.lastSuccess) >= source.days * 86400_000;
    const status = s.result === "running" ? (interrupted ? "interrupted" : delayed ? "delayed" : "running") : s.result === "failed" || s.result === "blocked" ? s.result : stale ? "stale" : s.lastSuccess ? "ok" : "unknown";
    return { name: source.name, lastSuccess: s.lastSuccess ?? null, lastAttempt: s.lastAttempt ?? null, failures: s.failures, status, needsAttention: !["ok", "running"].includes(status) || stale };
  });
  const needsAttention = damaged || delayed || interrupted || state.run?.status === "failed" || sources.some(s => s.needsAttention);
  const message = damaged ? "갱신 상태 기록을 읽지 못했습니다. 운영 담당자가 확인해야 합니다." : interrupted ? "자료 갱신이 도중에 멈췄습니다. 운영 담당자가 확인해야 합니다." : delayed ? "자료 갱신이 3시간 넘게 진행 중입니다. 운영 담당자가 확인해야 합니다." : needsAttention ? "일부 자료의 갱신 확인이 필요합니다. 아래 항목을 운영 담당자에게 알려 주세요." : running ? "자료를 갱신하고 있습니다. 별도로 할 일은 없습니다." : "자료 갱신 정상 · 별도로 할 일은 없습니다.";
  return { needsAttention: !!needsAttention, message, running: !!running && alive, delayed, interrupted, sources };
}
export function readUpdateHealth(dir: string, now = Date.now()) {
  try {
    const { state, damaged } = readState(dir);
    // 잠금 판정은 scripts/update-lock.ts 한 곳(갱신 스크립트와 같은 기준 — 재사용된 pid · 12시간 상한). 점검 2026-10-17 확정 20.
    const alive = inspectUpdateLock(path.join(dir, "logs/update.lock"), now).held;
    return assessUpdateHealth(state, now, alive, damaged);
  } catch { return { needsAttention: true, message: "자료 갱신 상태를 읽지 못했습니다. 운영 담당자가 확인해야 합니다.", running: false, delayed: false, interrupted: false, sources: [] }; }
}
export function createUpdateMonitor(dir: string) {
  const state = readState(dir).state;
  const save = async () => { await mkdir(path.join(dir, "logs"), { recursive: true }); await writeFileAtomic(path.join(dir, "logs/update-state.json"), JSON.stringify(state)); };
  return {
    async start(at: string) {
      for (const s of Object.values(state.sources)) if (s.result === "running") { s.result = "failed"; s.failures++; }
      state.run = { startedAt: at, status: "running" }; await save();
    },
    async step(name: string, result: Result, at = new Date().toISOString()) {
      if (!NAMES.has(name)) throw new Error(`갱신 상태에 등록되지 않은 단계: ${name}`);
      const old = state.sources[name] ?? { failures: 0 };
      state.sources[name] = { lastAttempt: at, lastSuccess: result === "success" ? at : old.lastSuccess, result, failures: result === "success" ? 0 : old.failures + (result === "failed" || result === "blocked" ? 1 : 0) };
      if (state.run) state.run.step = name;
      await save();
    },
    async finish(ok: boolean) {
      if (!ok) for (const s of Object.values(state.sources)) if (s.result === "running") { s.result = "failed"; s.failures++; }
      if (state.run) { state.run.status = ok ? "success" : "failed"; state.run.finishedAt = new Date().toISOString(); delete state.run.step; }
      await save();
    },
  };
}
