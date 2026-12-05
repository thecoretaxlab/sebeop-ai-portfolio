import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { UPDATE_SOURCES, assessUpdateHealth, createUpdateMonitor, fromLegacy, lastCompletedUpdate, readUpdateHealth, type UpdateRecord, type UpdateState } from "../src/ops/updateHealth.ts";
import { LOCK_MAX_AGE_MS, inspectUpdateLock, type LockProbe } from "../scripts/update-lock.ts";

const record = (at: string, failures: string[] = [], skipped: string[] = []): UpdateRecord => ({ at, finishedAt: at, ok: !failures.length, failures, skipped, newVersions: [], added: {} });
const now = Date.parse("2026-10-13T00:00:00Z");
const good = () => fromLegacy([record("2026-10-12T00:00:00Z")]);
test("주간 자료는 다음날 실행 대상이 아니어도 성공일과 실패 횟수를 유지", () => {
  const weekly = UPDATE_SOURCES.filter(s => s.days === 9).map(s => s.name);
  const state = fromLegacy([record("2026-10-12T00:00:00Z"), record("2026-10-13T00:00:00Z", [], weekly)]);
  const health = assessUpdateHealth(state, now, false);
  assert.equal(health.needsAttention, false);
  assert.equal(state.sources["기본통칙(주간)"].lastSuccess, "2026-10-12T00:00:00Z");
  assert.equal(assessUpdateHealth(state, Date.parse("2026-10-20T00:00:00Z"), false).sources.find(s => s.name === "기본통칙(주간)")?.status, "ok");
  assert.equal(assessUpdateHealth(state, Date.parse("2026-10-21T00:00:00Z"), false).sources.find(s => s.name === "기본통칙(주간)")?.status, "stale");
});
test("부분 실패와 선행 단계 실패는 마지막 성공을 덮지 않고 성공 때 연속 실패를 해소", () => {
  const first = record("2026-10-10T00:00:00Z");
  const failed = ["법령", "3단비교(건너뜀)"];
  const state = fromLegacy([first, record("2026-10-11T00:00:00Z", failed), record("2026-10-12T00:00:00Z", failed)]);
  assert.equal(state.sources["법령"].failures, 2); assert.equal(state.sources["법령"].lastSuccess, first.at);
  const h = assessUpdateHealth(state, now, false);
  assert.equal(h.sources.find(s => s.name === "3단비교")?.status, "blocked");
  assert.equal(h.sources.find(s => s.name === "예규 목록")?.status, "ok");
  const recovered = fromLegacy([first, record("2026-10-11T00:00:00Z", failed), record("2026-10-13T00:00:00Z")]);
  assert.equal(recovered.sources["법령"].failures, 0); assert.equal(assessUpdateHealth(recovered, now, false).needsAttention, false);
});
test("갱신 진행·3시간 지연·프로세스 중단을 구분하며 지연을 강제 종료하지 않는다", () => {
  const state = good(); state.run = { startedAt: "2026-10-12T22:00:00Z", status: "running", step: "법령" };
  state.sources["법령"].result = "running";
  assert.equal(assessUpdateHealth(state, now, true).sources[0].status, "running");
  assert.equal(assessUpdateHealth(state, now + 3600_000, true).delayed, true);
  assert.equal(assessUpdateHealth(state, now, false).sources[0].status, "interrupted");
  assert.equal(state.run.status, "running");
});
test("자료가 없는 상태는 성공으로 표시하지 않으며 조건부 색인은 미실행만으로 경고하지 않는다", () => {
  const empty: UpdateState = { version: 1, sources: {} };
  assert.equal(assessUpdateHealth(empty, now, false).needsAttention, true);
  assert.equal(assessUpdateHealth(good(), now, false).sources.length, 9);
});
test("구형 기록의 주간 실행 여부가 없으면 임의로 성공일을 채우지 않는다", () => {
  const r = record("2026-10-12T00:00:00Z"); delete r.skipped;
  assert.equal(fromLegacy([r]).sources["기본통칙(주간)"], undefined);
});
test("혼합·잘린 로그 뒤에서도 마지막 정상 갱신을 찾고 손상된 상태 파일은 알린다", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "update-health-"));
  try {
    await mkdir(path.join(dir, "logs"));
    await writeFile(path.join(dir, "logs/updates.jsonl"), [JSON.stringify(record("2026-10-12T00:00:00Z")), JSON.stringify({ what: "events-text rotate", removed: ["2026-01"] }), "null", '{"at":"2026-10'].join("\n"));
    assert.equal(lastCompletedUpdate(dir)?.at, "2026-10-12T00:00:00Z");
    assert.equal(readUpdateHealth(dir, now).needsAttention, false);
    await writeFile(path.join(dir, "logs/update-state.json"), '{"version":1');
    assert.match(readUpdateHealth(dir, now).message, /기록을 읽지 못/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("단계별 결과는 새 프로세스에서도 이어지고 중단된 단계는 성공으로 바뀌지 않는다", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "update-monitor-"));
  try {
    const m = createUpdateMonitor(dir); await m.start(new Date(now).toISOString());
    await m.step("법령", "success", new Date(now).toISOString());
    await m.step("예규 목록", "running", new Date(now).toISOString());
    assert.equal(readUpdateHealth(dir, now).interrupted, true);
    const resumed = createUpdateMonitor(dir); await resumed.start(new Date(now + 1000).toISOString());
    assert.equal(readUpdateHealth(dir, now).sources.find(s => s.name === "예규 목록")?.failures, 1);
    await resumed.step("예규 목록", "running"); await resumed.finish(false);
    const result = readUpdateHealth(dir, now);
    assert.equal(result.sources.find(s => s.name === "법령")?.lastSuccess, new Date(now).toISOString());
    assert.equal(result.sources.find(s => s.name === "예규 목록")?.status, "failed");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("갱신 잠금: pid 생존만으로 잠그지 않는다 — 소유자 확인과 12시간 상한", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "update-lock-")), lock = path.join(dir, "update.lock");
  const probe = (cmd: string | undefined, alive: boolean | "unknown"): LockProbe => ({ cmdline: () => cmd, alive: () => alive });
  try {
    assert.equal(inspectUpdateLock(lock, now).held, false);
    await writeFile(lock, "1234"); await utimes(lock, new Date(now), new Date(now));
    // 재부팅 뒤 같은 pid가 root 데몬에 배정됨: kill(pid,0)이 성공하거나 EPERM이어도 cmdline이 다르면 잠금이 아니다
    const reused = inspectUpdateLock(lock, now, probe("/usr/sbin/cron -f", true));
    assert.deepEqual([reused.held, reused.owner], [false, "foreign"]);
    const dead = inspectUpdateLock(lock, now, probe(undefined, false));
    assert.deepEqual([dead.held, dead.owner], [false, "dead"]);
    // 실제 갱신 프로세스면 잠금, 12시간이 넘으면 만료
    const self = probe("node --env-file-if-exists=.env scripts/update.ts", true);
    assert.deepEqual([inspectUpdateLock(lock, now, self).held, inspectUpdateLock(lock, now, self).owner], [true, "self"]);
    assert.equal(inspectUpdateLock(lock, now + LOCK_MAX_AGE_MS - 1, self).held, true);
    assert.equal(inspectUpdateLock(lock, now + LOCK_MAX_AGE_MS, self).held, false);
    // 확인할 수 없음(/proc 없음 · EPERM)은 '살아 있음'이 아니라 나이로만 판단
    for (const unknown of [probe(undefined, true), probe(undefined, "unknown")]) {
      assert.equal(inspectUpdateLock(lock, now, unknown).owner, "unknown");
      assert.equal(inspectUpdateLock(lock, now + 3600_000, unknown).held, true);
      assert.equal(inspectUpdateLock(lock, now + LOCK_MAX_AGE_MS, unknown).held, false);
    }
    await writeFile(lock, ""); await utimes(lock, new Date(now), new Date(now));
    assert.equal(inspectUpdateLock(lock, now, probe(undefined, true)).owner, "unknown");
    assert.equal(inspectUpdateLock(lock, now + LOCK_MAX_AGE_MS, probe(undefined, true)).held, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
