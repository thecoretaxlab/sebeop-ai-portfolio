// 질문 모드(src/web/ask.ts) 테스트 — 가짜 answer를 끼워 돌린다(API · 세법 자료 없이, 비용 0).
// 마지막 묶음은 화면(index.html)의 답 글 변환기가 글을 HTML로 끼워 넣지 않는지 본다.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { recordUsage } from "../src/ai/budget.ts";
import { aiAcquire, aiHeldUsd } from "../src/ai/search.ts";
import type { AnswerOptions, AnswerResult } from "../src/answer/answer.ts";
import { MODELS, PROMPT_VERSION } from "../src/answer/config.ts";
import type { ToolCallRecord } from "../src/answer/tools.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { addUser } from "../src/web/auth.ts";
import {
  articleAsOf,
  createAskJobs,
  extractRulingNos,
  loadPrecedentDeps,
  precedentChecks,
  safeUser,
  toolsAsOf,
  undashCases,
  unverifiedSegments,
  unverifiedStats,
  withAsOf,
  type AskDeps,
  type AskRecord,
  type PrecedentCheck,
} from "../src/web/ask.ts";

const tmp = () => mkdtempSync(path.join(tmpdir(), "sebeop-ask-"));
test("계정별 한도 거부 후에는 답변 엔진을 호출하지 않는다", async () => {
  const dir = tmp(), fake = fakeAnswer();
  const jobs = createAskJobs(deps(dir, { answer: fake.fn, beforePaid: async () => { throw Error('계정 한도'); } }));
  const start = await jobs.start('test', { question: '가상 질문' });
  assert.equal(start.status, 'not_available'); assert.equal(start.message, '계정 한도'); assert.equal(fake.calls.length, 0); assert.equal(aiHeldUsd(dir), 0);
});

function result(text: string, extra: Partial<AnswerResult> = {}): AnswerResult {
  return {
    text,
    model: MODELS.default,
    servedBy: [MODELS.default],
    fallbackRan: false,
    stopReason: "end_turn",
    toolCalls: [],
    usage: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 },
    costUsd: 1.5,
    promptVersion: PROMPT_VERSION,
    effort: "high",
    turns: 3,
    durationMs: 10,
    ...extra,
  };
}

/** 부른 질문 · 옵션을 적어 두는 가짜 answer */
function fakeAnswer(make: (q: string, o: AnswerOptions) => Promise<AnswerResult> = async () => result("결론: 된다.")) {
  const calls: { question: string; opts: AnswerOptions }[] = [];
  const fn = (question: string, opts: AnswerOptions) => {
    calls.push({ question, opts });
    return make(question, opts);
  };
  return { fn, calls };
}

function deps(dir: string, over: Partial<AskDeps> = {}): AskDeps {
  return {
    dir,
    hasKey: true,
    budgetUsd: 100,
    syncedAt: () => "2026-09-29",
    today: () => "2026-09-30",
    checkCitations: async () => [],
    checkCaseNumbers: () => [],
    checkVersionLabels: () => [],
    rulingListed: () => true,
    // 받아 둔 원문 찾기 — 기본은 자료를 읽으므로 가짜로(이 묶음은 자료 없이 돈다)
    docAvailable: () => undefined,
    ...over,
  };
}

const usageLines = (dir: string) =>
  readFileSync(path.join(dir, "logs", "ai-usage.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe("질문 모드 — 보내기 전", () => {
  test("가린 질문만 모델에 보내고 저장한다", async () => {
    const dir = tmp();
    const a = fakeAnswer();
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    const r = await jobs.start("김세무", { question: "주민번호 900101-1234567인 사람, 사업자 123-45-67890 폐업 시 부가세?" });
    assert.equal(r.status, "started");
    await jobs.wait(r.id!);
    assert.equal(a.calls.length, 1);
    assert.ok(!a.calls[0].question.includes("900101"), a.calls[0].question);
    assert.ok(!a.calls[0].question.includes("123-45-67890"));
    assert.ok(a.calls[0].question.includes("[가림]"));
    // 저장된 파일 어디에도 원래 번호가 없다
    const files = readdirSync(path.join(dir, "answers", "김세무"));
    const raw = readFileSync(path.join(dir, "answers", "김세무", files[0]), "utf8");
    assert.ok(!raw.includes("900101") && !raw.includes("123-45-67890"));
    const rec = (await jobs.get("김세무", r.id!)) as AskRecord;
    assert.equal(rec.question, a.calls[0].question);
  });

  test("기준일을 주면 질문 뒤에 '기준일: YYYY-MM-DD'를 붙인다(평가 스크립트와 같은 모양)", async () => {
    assert.equal(withAsOf("질문", "2024-05-01"), "질문\n\n기준일: 2024-05-01");
    assert.equal(withAsOf("질문", undefined), "질문");
    const dir = tmp();
    const a = fakeAnswer();
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    const r = await jobs.start("u", { question: "양도세 비과세?", asOf: "2024-05-01" });
    await jobs.wait(r.id!);
    assert.ok(a.calls[0].question.endsWith("기준일: 2024-05-01"));
  });

  test("열쇠가 없으면 시작하지 않고 이유를 돌려준다", async () => {
    const a = fakeAnswer();
    const jobs = createAskJobs(deps(tmp(), { answer: a.fn, hasKey: false }));
    const r = await jobs.start("u", { question: "질문" });
    assert.equal(r.status, "not_available");
    assert.equal(r.reason, "no_key");
    assert.equal(a.calls.length, 0);
  });

  test("이번 달 한도(AI 검색과 같은 한도)를 넘었으면 시작하지 않는다", async () => {
    const dir = tmp();
    await recordUsage(dir, { at: new Date().toISOString(), kind: "search", model: MODELS.search, input: 1, output: 1, usd: 30 });
    const a = fakeAnswer();
    const jobs = createAskJobs(deps(dir, { answer: a.fn, budgetUsd: 20 }));
    const r = await jobs.start("u", { question: "질문" });
    assert.equal(r.reason, "over_budget");
    assert.equal(a.calls.length, 0);
  });

  test("잘못된 입력은 시작하지 않는다", async () => {
    const a = fakeAnswer();
    const jobs = createAskJobs(deps(tmp(), { answer: a.fn }));
    for (const body of [null, "문자열", {}, { question: "   " }, { question: 3 }, { question: "질문", asOf: "2024-13-40" }, { question: "질문", asOf: "어제" }]) {
      const r = await jobs.start("u", body);
      assert.equal(r.status, "not_available", JSON.stringify(body));
      assert.equal(r.reason, "invalid_input");
    }
    assert.equal(a.calls.length, 0);
  });

  test("모델: 기본은 MODELS.default, 심층 검토는 MODELS.deep. effort high · 왕복 45 · 도구 사용", async () => {
    const a = fakeAnswer();
    const jobs = createAskJobs(deps(tmp(), { answer: a.fn }));
    await jobs.wait((await jobs.start("u", { question: "질문 하나" })).id!);
    await jobs.wait((await jobs.start("u", { question: "질문 둘", deep: true })).id!);
    const { onTurn, ...opts } = a.calls[0].opts;
    assert.deepEqual(opts, { model: MODELS.default, grounded: true, effort: "high", maxTurns: 45 });
    assert.equal(typeof onTurn, "function"); // 왕복마다 비용을 바로 적는다
    assert.equal(a.calls[1].opts.model, MODELS.deep);
  });
});

describe("질문 모드 — 작업", () => {
  test("한 사람은 동시에 하나만. 다른 사람은 따로 돌릴 수 있다", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = fakeAnswer(async () => {
      await gate;
      return result("답");
    });
    const jobs = createAskJobs(deps(tmp(), { answer: a.fn }));
    const first = await jobs.start("u", { question: "첫 질문" });
    assert.equal(first.status, "started");
    const second = await jobs.start("u", { question: "둘째 질문" });
    assert.equal(second.reason, "busy");
    assert.equal((await jobs.start("v", { question: "다른 사람" })).status, "started");
    const running = (await jobs.get("u", first.id!)) as AskRecord;
    assert.equal(running.status, "running");
    release();
    await jobs.wait(first.id!);
    assert.equal(((await jobs.get("u", first.id!)) as AskRecord).status, "done");
    assert.equal((await jobs.start("u", { question: "셋째 질문" })).status, "started");
  });

  test("실패한 작업은 failed + 메시지로 남고, 그때까지 과금된 만큼 기록한다", async () => {
    const dir = tmp();
    const a = fakeAnswer(async () => {
      throw Object.assign(new Error("overloaded"), {
        partial: { costUsd: 0.75, usage: { input: 9000, output: 100, cacheRead: 0, cacheWrite: 0 }, servedBy: [MODELS.default], toolCalls: [], turns: 4 },
      });
    });
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.equal(rec.status, "failed");
    assert.match(rec.error!, /overloaded/);
    assert.equal(rec.costUsd, 0.75);
    const u = usageLines(dir);
    assert.equal(u.length, 1);
    assert.equal(u[0].kind, "answer");
    assert.equal(u[0].usd, 0.75);
    assert.equal(u[0].user, "u");
    // 실패한 뒤에는 다시 물을 수 있다
    assert.equal((await jobs.start("u", { question: "다시" })).status, "started");
  });

  test("끝난 답은 과금을 kind 'answer'로 기록한다", async () => {
    const dir = tmp();
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer().fn }));
    await jobs.wait((await jobs.start("u", { question: "질문" })).id!);
    const u = usageLines(dir);
    assert.equal(u.length, 1);
    assert.deepEqual([u[0].kind, u[0].model, u[0].input, u[0].output, u[0].usd], ["answer", MODELS.default, 1000, 500, 1.5]);
  });

  test("저장된 기록에 재현 정보(model · servedBy · promptVersion · syncedAt · 비용 · 시각 · 도구 기록)가 있다", async () => {
    const dir = tmp();
    const calls: ToolCallRecord[] = [
      { name: "get_article", input: { law: "소득세법", article: "제89조", as_of: "2024-05-01" }, status: "found" },
      { name: "get_document", input: { ref: "조심 2099서1" }, status: "not_available", reason: "not_found", message: "없음" },
    ];
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer(async () => result("답", { toolCalls: calls })).fn }));
    const r = await jobs.start("u", { question: "질문", asOf: "2024-05-01" });
    await jobs.wait(r.id!);
    const rec = JSON.parse(readFileSync(path.join(dir, "answers", "u", `${r.id}.json`), "utf8")) as AskRecord;
    assert.equal(rec.status, "done");
    assert.equal(rec.text, "답");
    assert.equal(rec.model, MODELS.default);
    assert.deepEqual(rec.servedBy, [MODELS.default]);
    assert.equal(rec.promptVersion, PROMPT_VERSION);
    assert.equal(rec.syncedAt, "2026-09-29");
    assert.equal(rec.asOf, "2024-05-01");
    assert.equal(rec.costUsd, 1.5);
    assert.equal(typeof rec.costKrw, "number");
    assert.ok(rec.startedAt && rec.finishedAt && rec.finishedAt >= rec.startedAt);
    assert.deepEqual(rec.toolCalls, [
      { name: "get_article", input: { law: "소득세법", article: "제89조", as_of: "2024-05-01" }, status: "found" },
      { name: "get_document", input: { ref: "조심 2099서1" }, status: "not_available", reason: "not_found" },
    ]);
  });

  test("서버가 다시 켜지면 running으로 남은 작업은 failed로 읽힌다", async () => {
    const dir = tmp();
    const never = fakeAnswer(() => new Promise<AnswerResult>(() => {}));
    const before = createAskJobs(deps(dir, { answer: never.fn }));
    const r = await before.start("u", { question: "질문" });
    assert.equal(((await before.get("u", r.id!)) as AskRecord).status, "running");
    // 새 서버(같은 자료 폴더)
    const after = createAskJobs(deps(dir, { answer: fakeAnswer().fn }));
    const rec = (await after.get("u", r.id!)) as AskRecord;
    assert.equal(rec.status, "failed");
    assert.match(rec.error!, /서버가 다시 켜져 중단됨/);
    assert.equal((await after.list("u"))[0].status, "failed");
    // 그 사람은 새로 물을 수 있다
    assert.equal((await after.start("u", { question: "다시" })).status, "started");
  });

  test("같은 사람이 거의 동시에 두 번 보내도 하나만 시작한다", async () => {
    const a = fakeAnswer(() => new Promise<AnswerResult>(() => {}));
    const jobs = createAskJobs(deps(tmp(), { answer: a.fn }));
    const [x, y] = await Promise.all([jobs.start("u", { question: "하나" }), jobs.start("u", { question: "둘" })]);
    assert.deepEqual([x.status, y.status].sort(), ["not_available", "started"]);
    assert.equal(a.calls.length, 1);
  });

  test("끝나는 순간에 상태를 물어도 '중단됨'으로 잘못 읽지 않는다", async () => {
    const dir = tmp();
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer(async () => { await new Promise((r) => setTimeout(r, 20)); return result("답"); }).fn }));
    for (let n = 0; n < 5; n++) {
      const r = await jobs.start("u", { question: `질문 ${n}` });
      const seen = new Set<string>();
      let stop = false;
      const poll = (async () => { while (!stop) { const g = (await jobs.get("u", r.id!)) as AskRecord; seen.add(g.status); await new Promise((z) => setImmediate(z)); } })();
      await jobs.wait(r.id!);
      stop = true;
      await poll;
      assert.ok(!seen.has("failed"), [...seen].join(","));
      assert.equal(((await jobs.get("u", r.id!)) as AskRecord).status, "done");
    }
  });

  test("결과를 파일에 못 써도 서버가 켜져 있는 동안은 답을 보여 주고 그 사실을 밝힌다", async () => {
    let n = 0;
    const jobs = createAskJobs(deps(tmp(), {
      answer: fakeAnswer(async () => result("소중한 답")).fn,
      writeFile: async (file, data) => {
        if (++n >= 2) throw new Error("디스크 가득 참");
        const { writeFile } = await import("node:fs/promises");
        await writeFile(file, data);
      },
    }));
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.equal(rec.status, "done");
    assert.equal(rec.text, "소중한 답");
    assert.match(rec.unsaved!, /디스크 가득 참/);
  });

  test("비용은 왕복마다 바로 적고, 끝에 두 번 적지 않는다", async () => {
    const dir = tmp();
    const a = fakeAnswer(async (_q, o) => {
      await o.onTurn?.({ model: MODELS.default, input: 100, output: 10, usd: 0.5 });
      await o.onTurn?.({ model: MODELS.default, input: 200, output: 20, usd: 1 });
      return result("답", { costUsd: 1.5 });
    });
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    await jobs.wait((await jobs.start("u", { question: "질문" })).id!);
    assert.deepEqual(usageLines(dir).map((u) => u.usd), [0.5, 1]);
  });

  test("끊긴 시도의 어림 비용은 estimated로 적는다", async () => {
    const dir = tmp();
    const a = fakeAnswer(async (_q, o) => {
      await o.onTurn?.({ model: MODELS.default, input: 5000, output: 1, usd: 0.03, estimated: true });
      await o.onTurn?.({ model: MODELS.default, input: 5000, output: 900, usd: 0.05 });
      return result("답", { costUsd: 0.08 });
    });
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    await jobs.wait((await jobs.start("u", { question: "질문" })).id!);
    assert.deepEqual(usageLines(dir).map((u) => [u.usd, u.estimated ?? false]), [[0.03, true], [0.05, false]]);
  });

  test("'local'은 계정 이름으로 쓸 수 없다 — 로그인 없이 쓴 사무실 질문 기록과 섞이지 않게", async () => {
    await assert.rejects(addUser(tmp(), "local", "password-123"), /local/);
    await assert.rejects(addUser(tmp(), "Local", "password-123"), /local/);
  });

  test("도중에 실패하면 이미 적은 왕복 비용에 더해 남은 몫만 적는다", async () => {
    const dir = tmp();
    const a = fakeAnswer(async (_q, o) => {
      await o.onTurn?.({ model: MODELS.default, input: 100, output: 10, usd: 0.5 });
      throw Object.assign(new Error("끊김"), { partial: { costUsd: 0.8, usage: { input: 300, output: 30, cacheRead: 0, cacheWrite: 0 }, servedBy: [MODELS.default], toolCalls: [], turns: 2 } });
    });
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    assert.deepEqual(usageLines(dir).map((u) => Number(u.usd.toFixed(6))), [0.5, 0.3]);
    assert.equal(((await jobs.get("u", r.id!)) as AskRecord).costUsd, 0.8);
  });

  test("돌고 있는 질문의 예상 비용까지 더해 한도를 넘으면 다른 사람의 새 질문을 막는다", async () => {
    const dir = tmp();
    await recordUsage(dir, { at: new Date().toISOString(), kind: "search", model: MODELS.search, input: 1, output: 1, usd: 18 });
    const a = fakeAnswer(() => new Promise<AnswerResult>(() => {}));
    const jobs = createAskJobs(deps(dir, { answer: a.fn, budgetUsd: 20 }));
    assert.equal((await jobs.start("u", { question: "첫 질문" })).status, "started"); // 18 < 20
    const r = await jobs.start("v", { question: "둘째 질문" }); // 18 + 예상 3 ≥ 20
    assert.equal(r.reason, "over_budget");
    assert.equal(a.calls.length, 1);
  });

  test("목록은 그 사람 것만, 최신순, 질문 앞부분 · 상태 · 비용", async () => {
    const dir = tmp();
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer().fn }));
    await jobs.wait((await jobs.start("u", { question: "첫째 질문입니다" })).id!);
    await new Promise((r) => setTimeout(r, 5));
    await jobs.wait((await jobs.start("u", { question: "둘째 질문 ".repeat(40) })).id!);
    await jobs.wait((await jobs.start("v", { question: "남의 질문" })).id!);
    const list = await jobs.list("u");
    assert.equal(list.length, 2);
    assert.match(list[0].title, /^둘째 질문/);
    assert.ok(list[0].title.length <= 81);
    assert.equal(list[1].title, "첫째 질문입니다");
    assert.equal(list[0].status, "done");
    assert.equal(typeof list[0].costKrw, "number");
    // 남의 작업 번호로는 열 수 없다
    const other = (await jobs.list("v"))[0];
    assert.equal((await jobs.get("u", other.id)).status, "not_available");
  });

  test("답을 파일에 저장한 뒤에는 메모리에 남기지 않고(파일이 기준), 목록 요약은 바뀐 파일만 다시 푼다", async () => {
    const { rmSync, writeFileSync, utimesSync } = await import("node:fs");
    const dir = tmp();
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer().fn }));
    const r = await jobs.start("u", { question: "첫째 질문" });
    await jobs.wait(r.id!);
    const file = path.join(dir, "answers", "u", `${r.id}.json`);
    assert.ok(existsSync(file));
    assert.equal((await jobs.list("u"))[0].status, "done");
    // 파일을 지우면 메모리에서 되살리지 않는다 — 저장 뒤 live를 비웠다는 뜻(안 비우면 질문 수만큼 답 본문이 쌓인다)
    rmSync(file);
    assert.equal((await jobs.get("u", r.id!)).status, "not_available");
    assert.equal((await jobs.list("u")).length, 0);
    // 목록 요약은 파일 크기 · mtime으로 기억한다 — 파일이 바뀌면 요약도 바뀐다
    const r2 = await jobs.start("u", { question: "둘째 질문" });
    await jobs.wait(r2.id!);
    const file2 = path.join(dir, "answers", "u", `${r2.id}.json`);
    assert.equal((await jobs.list("u"))[0].title, "둘째 질문");
    const rec = JSON.parse(readFileSync(file2, "utf8"));
    rec.question = "바뀐 질문";
    writeFileSync(file2, JSON.stringify(rec));
    const later = new Date(Date.now() + 5000); utimesSync(file2, later, later);
    assert.equal((await jobs.list("u"))[0].title, "바뀐 질문");
  });

  test("이상한 작업 번호 · 사용자 이름은 경로로 쓰지 않는다", async () => {
    const jobs = createAskJobs(deps(tmp(), { answer: fakeAnswer().fn }));
    for (const id of ["../x", "..", "a/b", "", "x".repeat(200)]) assert.equal((await jobs.get("u", id)).status, "not_available");
    assert.equal(safeUser("김세무"), "김세무");
    assert.equal(safeUser("kim_tax-2"), "kim_tax-2");
    for (const bad of ["../../etc", "..", "", "a/b", "a\\b", "CON"]) {
      const s = safeUser(bad);
      assert.match(s, /^[\p{L}\p{N}_-]*~[0-9a-f]{12}$/u, `${bad} → ${s}`);
    }
  });

  test("이름을 바꾼 모양이 같아도 다른 사람이면 다른 폴더 — 서로의 질문을 볼 수 없다", async () => {
    assert.notEqual(safeUser("김 세무"), safeUser("김_세무"));
    assert.notEqual(safeUser("김 세무"), safeUser("김.세무"));
    const dir = tmp();
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer().fn }));
    const r = await jobs.start("김 세무", { question: "띄어 쓴 이름의 질문" });
    await jobs.wait(r.id!);
    assert.equal((await jobs.list("김_세무")).length, 0);
    assert.equal((await jobs.get("김_세무", r.id!)).status, "not_available");
    // 새 서버(메모리 없음)에서도 파일 경로로 남의 것을 열 수 없다
    const fresh = createAskJobs(deps(dir, { answer: fakeAnswer().fn }));
    assert.equal((await fresh.get("김_세무", r.id!)).status, "not_available");
    assert.equal((await fresh.get("김 세무", r.id!)).status, "done");
  });
});

// lessons 19: 나가 있는 요청의 예약은 한 장부에 — AI 검색 · 사건 요약(aiAcquire)과 질문 모드가 서로의 예약을 본다
describe("질문 모드 — 예약 장부(AI 검색과 하나)", () => {
  const gateOpts = (dir: string, budgetUsd: number) => ({ dir, hasKey: true, budgetUsd });

  test("검색 예약 + 질문 예약이 합쳐져 한도를 넘으면 질문이 시작되지 않는다", async () => {
    const dir = tmp();
    const a = fakeAnswer(() => new Promise<AnswerResult>(() => {}));
    const jobs = createAskJobs(deps(dir, { answer: a.fn, budgetUsd: 3.1 }));
    assert.equal((await jobs.start("u", { question: "첫 질문" })).status, "started"); // 0 < 3.1, 예약 3
    const search = aiAcquire(gateOpts(dir, 3.1)); // 3 < 3.1 → 검색 예약 0.2
    assert.ok(search.ok);
    const r = await jobs.start("v", { question: "둘째 질문" }); // 질문 3 + 검색 0.2 ≥ 3.1
    assert.equal(r.reason, "over_budget");
    // 다 쓴 것이 아니라 나가 있는 요청 때문이다 — 다음 달까지 꺼진다고 말하지 않는다
    assert.match(r.message!, /진행 중/);
    assert.doesNotMatch(r.message!, /다음 달/);
    assert.equal(a.calls.length, 1);
    // 검색이 끝나면 그 몫을 돌려받아 다시 시작할 수 있다
    search.ok && search.release();
    assert.equal((await jobs.start("v", { question: "둘째 질문" })).status, "started");
  });

  test("질문이 돌고 있으면 AI 검색 · 사건 요약의 예약도 그 질문의 예상 비용을 본다", async () => {
    const dir = tmp();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer(async () => { await gate; return result("답", { costUsd: 0 }); }).fn, budgetUsd: 2.9 }));
    const r = await jobs.start("u", { question: "질문" });
    assert.equal(r.status, "started");
    const blocked = aiAcquire(gateOpts(dir, 2.9)); // 예약 3 ≥ 2.9
    assert.equal(blocked.ok, false);
    assert.equal(!blocked.ok && blocked.miss.reason, "over_budget");
    release();
    await jobs.wait(r.id!);
    // 끝나면 질문의 예약을 돌려준다
    assert.equal(aiHeldUsd(dir), 0);
    const ok = aiAcquire(gateOpts(dir, 2.9));
    assert.ok(ok.ok);
    ok.ok && ok.release();
  });

  test("왕복마다 적은 비용만큼 예약을 줄인다 — 기록된 몫을 두 번 세지 않는다", async () => {
    const dir = tmp();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = -1;
    const a = fakeAnswer(async (_q, o) => {
      await o.onTurn?.({ model: MODELS.default, input: 100, output: 10, usd: 1 });
      held = aiHeldUsd(dir);
      await gate;
      return result("답", { costUsd: 1 });
    });
    const jobs = createAskJobs(deps(dir, { answer: a.fn }));
    const r = await jobs.start("u", { question: "질문" });
    assert.equal(aiHeldUsd(dir), 3); // 기본 모델의 예상 비용
    // 작업이 첫 왕복을 적을 때까지 기다린다(고정 20ms는 테스트가 한꺼번에 돌 때 모자랐다 — 2026-10-06)
    for (let i = 0; held < 0 && i < 200; i++) await new Promise((z) => setTimeout(z, 10));
    assert.equal(Number(held.toFixed(6)), 2); // 3 - 적은 1
    release();
    await jobs.wait(r.id!);
    assert.equal(aiHeldUsd(dir), 0);
  });

  test("시작하지 못한 질문(저장 실패)은 예약을 남기지 않는다", async () => {
    const dir = tmp();
    const jobs = createAskJobs(deps(dir, { answer: fakeAnswer().fn, writeFile: async () => { throw new Error("쓰기 금지"); } }));
    const r = await jobs.start("u", { question: "질문" });
    assert.equal(r.reason, "error");
    assert.equal(aiHeldUsd(dir), 0);
  });

  test("자료 폴더(비용 기록)가 다르면 예약도 따로다", () => {
    const one = tmp();
    const two = tmp();
    const big = aiAcquire(gateOpts(one, 1), 5);
    assert.ok(big.ok);
    assert.equal(aiHeldUsd(one), 5);
    assert.equal(aiHeldUsd(two), 0);
    const small = aiAcquire(gateOpts(two, 1));
    assert.ok(small.ok);
    small.ok && small.release();
    big.ok && big.release();
    big.ok && big.release(); // 두 번 돌려줘도 한 번만
    assert.equal(aiHeldUsd(one), 0);
  });
});

describe("질문 모드 — 인용 검증", () => {
  test("기준일이 없으면 답이 조문을 조회한 기준일(가장 많이 쓴 것)로 대조하고 그 사실을 적는다", async () => {
    const seen: string[] = [];
    const calls: ToolCallRecord[] = [
      { name: "get_article", input: { law: "소득세법", article: "제89조", as_of: "2023-06-30" }, status: "found" },
      { name: "get_article", input: { law: "소득세법", article: "제95조", as_of: "2023-06-30" }, status: "found" },
      { name: "get_article", input: { law: "소득세법", article: "제89조", as_of: "2026-09-30" }, status: "found" },
      { name: "get_article", input: { law: "소득세법", article: "제1조", as_of: "2020-01-01" }, status: "not_available" },
    ];
    assert.equal(toolsAsOf(calls), "2023-06-30");
    const jobs = createAskJobs(deps(tmp(), {
      answer: fakeAnswer(async () => result("소득세법 제89조", { toolCalls: calls })).fn,
      checkCitations: async (_t, asOf) => { seen.push(asOf); return []; },
    }));
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.deepEqual(seen, ["2023-06-30"]);
    assert.equal(rec.check!.asOfFrom, "tools");
    assert.equal(rec.check!.asOfAssumed, true);
  });

  test("기준일이 없으면 인용마다 답이 그 조문을 조회한 기준일로 대조한다(시점이 둘인 답)", async () => {
    const calls: ToolCallRecord[] = [
      { name: "get_article", input: { law: "소법", article: "제89조제1항", as_of: "2019-05-15" }, status: "found" },
      { name: "get_article", input: { law: "소득세법", article: "제95조", as_of: "2023-06-30" }, status: "found" },
      { name: "get_article", input: { law: "소득세법", article: "제95조제2항", as_of: "2023-06-30" }, status: "found" },
    ];
    assert.equal(articleAsOf(calls).get("소득세법|제89조"), "2019-05-15");
    const seen: string[] = [];
    const jobs = createAskJobs(deps(tmp(), {
      answer: fakeAnswer(async () => result("소득세법 제89조, 소득세법 제95조", { toolCalls: calls })).fn,
      checkCitations: async (_t, asOf) => {
        seen.push(asOf);
        return [
          { cited: "소득세법 제89조", law: "소득세법", article: "제89조", status: asOf === "2019-05-15" ? "ok" : "missing" },
          { cited: "소득세법 제95조", law: "소득세법", article: "제95조", status: asOf === "2023-06-30" ? "ok" : "missing" },
        ];
      },
    }));
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const c = ((await jobs.get("u", r.id!)) as AskRecord).check!;
    assert.equal(c.asOf, "2023-06-30");
    assert.deepEqual(seen.sort(), ["2019-05-15", "2023-06-30"]);
    assert.deepEqual(c.citations!.map((x) => [x.cited, x.status, x.asOf ?? null]), [["소득세법 제89조", "ok", "2019-05-15"], ["소득세법 제95조", "ok", null]]);
  });

  test("기준일을 주면 모든 인용을 그 기준일로 대조한다(조회한 날짜가 달라도)", async () => {
    const seen: string[] = [];
    const jobs = createAskJobs(deps(tmp(), {
      answer: fakeAnswer(async () => result("소득세법 제89조", { toolCalls: [{ name: "get_article", input: { law: "소득세법", article: "제89조", as_of: "2019-05-15" }, status: "found" }] })).fn,
      checkCitations: async (_t, asOf) => { seen.push(asOf); return []; },
    }));
    const r = await jobs.start("u", { question: "질문", asOf: "2024-01-01" });
    await jobs.wait(r.id!);
    assert.deepEqual(seen, ["2024-01-01"]);
  });

  test("기준일도 조문 조회도 없으면 오늘 시행본으로 대조하고 그 사실을 적는다", async () => {
    const seen: string[] = [];
    const jobs = createAskJobs(
      deps(tmp(), {
        answer: fakeAnswer(async () => result("소득세법 제89조")).fn,
        checkCitations: async (_t, asOf) => {
          seen.push(asOf);
          return [{ cited: "소득세법 제89조", law: "소득세법", article: "제89조", status: "ok" }];
        },
      }),
    );
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.deepEqual(seen, ["2026-09-30"]);
    assert.equal(rec.check!.asOf, "2026-09-30");
    assert.equal(rec.check!.asOfAssumed, true);
    assert.equal(rec.check!.asOfFrom, "today");
    assert.equal(rec.check!.citations![0].status, "ok");
  });

  test("검증 함수가 예외를 던져도 답은 저장된다", async () => {
    const jobs = createAskJobs(
      deps(tmp(), {
        answer: fakeAnswer(async () => result("조심 2024서5496")).fn,
        checkCitations: async () => {
          throw new Error("manifest 깨짐");
        },
        checkCaseNumbers: () => {
          throw new Error("목록 깨짐");
        },
      }),
    );
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.equal(rec.status, "done");
    assert.equal(rec.text, "조심 2024서5496");
    assert.equal(rec.check!.citations, null);
    assert.equal(rec.check!.precedents, null);
    assert.equal(rec.check!.errors.length, 2);
  });

  // 2026-10-05: 평가 15번 비교 — 기준일을 시행본으로 옮겨 적은 표기(src/eval/versionLabels.ts)도 답 뒤에 대조한다
  test("시행본 표기 대조 결과를 check.versionLabels에 남기고, 화면이 경고할 수 있게 한다", async () => {
    const seen: string[] = [];
    const jobs = createAskJobs(
      deps(tmp(), {
        answer: fakeAnswer(async () => result("조세특례제한법 시행령 제97조의3(2018.7.16. 시행본)")).fn,
        checkVersionLabels: (t) => {
          seen.push(t);
          return [{ cited: "2018.7.16. 시행본", law: "조세특례제한법 시행령", date: "2018-07-16", status: "not_version", note: "그날 시행 중이던 것은 2018-04-01 시행본" }];
        },
      }),
    );
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.deepEqual(seen, ["조세특례제한법 시행령 제97조의3(2018.7.16. 시행본)"]);
    assert.equal(rec.check!.versionLabels![0].status, "not_version");
    const page = readFileSync(path.join(import.meta.dirname, "..", "src", "web", "public", "index.html"), "utf8");
    assert.ok(page.includes("versionLabels"), "화면이 시행본 표기 대조를 보인다");
  });

  test("시행본 표기 대조가 예외를 던져도 답은 저장되고, 그 대조만 null + 오류", async () => {
    const jobs = createAskJobs(
      deps(tmp(), {
        answer: fakeAnswer(async () => result("결론")).fn,
        checkVersionLabels: () => {
          throw new Error("매니페스트 깨짐");
        },
      }),
    );
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const rec = (await jobs.get("u", r.id!)) as AskRecord;
    assert.equal(rec.status, "done");
    assert.equal(rec.check!.versionLabels, null);
    assert.ok(rec.check!.errors.some((e) => e.includes("시행본")), JSON.stringify(rec.check!.errors));
  });

  test("예규 번호를 글에서 찾는다(새 번호 · 대괄호 속 옛 번호 · 옛 번호)", () => {
    assert.deepEqual(
      extractRulingNos("서면-2022-부동산-1930[부동산납세과-1912] 및 사전-2026-법규부가-0965, 법인세과-123(2009.5.1.) 참조. 소득46011-485도 있다. 제1항-3은 아니다."),
      ["서면-2022-부동산-1930", "사전-2026-법규부가-0965", "부동산납세과-1912", "법인세과-123", "소득46011-485"],
    );
  });

  test("사건 · 예규 번호마다 get_document로 원문을 열었는지 대조한다", () => {
    const text = "조심 2024서5496과 대법원 2013두18438, 서면-2022-부동산-1930[부동산납세과-1912], 사전-2026-법규부가-0965 참조. 조심2023중7은 열지 않았다.";
    const toolCalls: ToolCallRecord[] = [
      { name: "get_document", input: { ref: "조심2024서5496" }, status: "found", opened: ["조심 2024서5496"] },
      // 검색 결과의 ref(src:id)로 열어도 연 문서의 번호로 맞춘다
      { name: "get_document", input: { ref: "prec:12345" }, status: "found", opened: ["대법원-2013-두-18438"] },
      // 목록 표기 그대로(대괄호 포함) 넘긴 경우
      { name: "get_document", input: { ref: "서면-2022-부동산-1930[부동산납세과-1912]" }, status: "found" },
      // 찾지 못한 호출은 연 것이 아니다
      { name: "get_document", input: { ref: "사전-2026-법규부가-0965" }, status: "not_available", reason: "not_found" },
      // 검색 결과에 뜬 것은 연 것이 아니다
      { name: "search_materials", input: { query: "조심 2023중7" }, status: "found" },
    ];
    const checks = precedentChecks(text, toolCalls, {
      checkCaseNumbers: () => [
        { cited: "조심 2024서5496", key: "조심2024서5496", kind: "재결례", status: "found" },
        { cited: "2013두18438", key: "2013두18438", kind: "판례", status: "found" },
        { cited: "조심2023중7", key: "조심2023중7", kind: "재결례", status: "not_found" },
      ],
      rulingListed: (no) => no !== "사전-2026-법규부가-0965",
    });
    const byKey = Object.fromEntries(checks.map((c) => [c.key, c]));
    assert.equal(byKey["조심2024서5496"].opened, true);
    assert.equal(byKey["2013두18438"].opened, true);
    assert.equal(byKey["조심2023중7"].opened, false);
    assert.equal(byKey["서면-2022-부동산-1930"].opened, true);
    assert.equal(byKey["부동산납세과-1912"].opened, true);
    assert.equal(byKey["사전-2026-법규부가-0965"].opened, false);
    assert.equal(byKey["사전-2026-법규부가-0965"].status, "not_found");
    assert.equal(byKey["서면-2022-부동산-1930"].kind, "예규");
  });

  test("국세법령정보시스템 표기의 사건번호(대법원-2026-두-30895)는 예규가 아니라 판례로 대조한다", () => {
    assert.deepEqual(extractRulingNos("대법원-2026-두-30895, 조심-2024-서-5496, 서울행정법원-2024-구합-12345"), []);
    assert.equal(undashCases("대법원-2026-두-30895 판결"), "대법원 2026두30895 판결");
    const seen: string[] = [];
    const checks = precedentChecks(
      "대법원-2026-두-30895 참조",
      [{ name: "get_document", input: { ref: "prec:1" }, status: "found", opened: ["대법원-2026-두-30895"] }],
      { checkCaseNumbers: (t) => { seen.push(t); return [{ cited: "2026두30895", key: "2026두30895", kind: "판례", status: "found" }]; }, rulingListed: () => false },
    );
    assert.match(seen[0], /2026두30895/);
    assert.deepEqual(checks.map((c) => [c.kind, c.key, c.opened]), [["판례", "2026두30895", true]]);
  });

  test("모양이 분명한 옛 예규 번호는 목록에 없어도 '목록에 없음'으로 알린다(조용히 빼지 않는다)", () => {
    const checks = precedentChecks("법인세과-99999와 서면2팀-77777", [], { checkCaseNumbers: () => [], rulingListed: () => false });
    assert.deepEqual(checks.map((c) => [c.key, c.status]), [["법인세과-99999", "not_found"], ["서면2팀-77777", "not_found"]]);
    // 국세청 · 기재부 부서 이름 끝말도 분명한 모양으로 본다
    const more = precedentChecks("부동산거래관리과-9999, 법령해석과-9999, 조세법령운용과-999, 조세정책과-999", [], { checkCaseNumbers: () => [], rulingListed: () => false });
    assert.deepEqual(more.map((c) => c.status), ["not_found", "not_found", "not_found", "not_found"]);
    // 목록을 못 읽으면 '대조 못 함' — 모양이 약한 번호도 빼지 않는다
    const unk = precedentChecks("법인세과-99999, 관리과-12", [], { checkCaseNumbers: () => [], rulingListed: () => { throw new Error("목록 없음"); } });
    assert.deepEqual(unk.map((c) => [c.key, c.status]), [["법인세과-99999", "unchecked"], ["관리과-12", "unchecked"]]);
  });

  test("'서면인터넷방문상담1팀'으로 연 문서는 답의 '서면1팀'과 같은 것으로 본다", () => {
    const checks = precedentChecks("서면1팀-728 참조", [{ name: "get_document", input: { ref: "x:1" }, status: "found", opened: ["서면인터넷방문상담1팀-728"] }], {
      checkCaseNumbers: () => [],
      rulingListed: () => true,
    });
    assert.equal(checks[0].opened, true);
  });

  test("본문 없이 제목 · 요지만 받은 문서는 '열어 봄'이 아니라 '요지만 봄'", () => {
    const checks = precedentChecks("조심 2024서5496 참조", [{ name: "get_document", input: { ref: "조심 2024서5496" }, status: "found", opened: [], openedGist: ["조심 2024서5496"] }], {
      checkCaseNumbers: () => [{ cited: "조심 2024서5496", key: "조심2024서5496", kind: "재결례", status: "found" }],
      rulingListed: () => true,
    });
    assert.equal(checks[0].opened, false);
    assert.equal(checks[0].gistOnly, true);
  });

  test("옛 예규 번호 모양이어도 목록에 없고 열지도 않았으면 번호로 보지 않는다(오탐 방지)", () => {
    const checks = precedentChecks("관리과-12 참고", [], { checkCaseNumbers: () => [], rulingListed: () => false });
    assert.deepEqual(checks, []);
  });
});

// 예규 번호 찾기 · 열쇠는 검색 모드 · AI 요약 검증과 같은 공용 모듈(src/search/ntsNo.ts)을 쓴다 — lessons 15 · 21 · 25
describe("질문 모드 — 예규 번호(공용 규칙)", () => {
  const none = { checkCaseNumbers: () => [], rulingListed: () => true };
  const opened = (...nos: string[]): ToolCallRecord[] => [{ name: "get_document", input: { ref: "ntsCgmExpc:1" }, status: "found", opened: nos }];

  test("연 문서 번호와 답의 번호가 0 채움만 다르면 같은 번호다(목록 '…-0020' ↔ 인용 '…-20')", () => {
    const checks = precedentChecks("서면-2099-법규법인-20 참조", opened("서면-2099-법규법인-0020"), none);
    assert.deepEqual(checks.map((c) => [c.key, c.opened]), [["서면-2099-법규법인-20", true]]);
  });

  test("연 문서 번호에 부처 이름이 붙어 있어도 답의 번호(부처 뺌)와 맞춘다", () => {
    const checks = precedentChecks("소득세제과-99 참조", opened("재정경제부 소득세제과-99"), none);
    assert.equal(checks[0].opened, true);
  });

  test("띄어 쓴 옛 번호('법인 46220-3687')도 번호로 읽는다", () => {
    const checks = precedentChecks("법인 46220-9999 회신에 따르면", [], none);
    assert.deepEqual(checks.map((c) => [c.kind, c.cited]), [["예규", "법인46220-9999"]]);
  });

  test("목록 부서 접두를 알면, 접두는 맞고 끝 번호만 지어낸 번호도 '목록에 없음'으로 잡는다", () => {
    const checks = precedentChecks("원천세-99999에 따르면", [], { checkCaseNumbers: () => [], rulingListed: () => false, ntsPrefix: (p) => p === "원천세" });
    assert.deepEqual(checks.map((c) => [c.key, c.status]), [["원천세-99999", "not_found"]]);
  });

  test("글에 붙어 온 앞 낱말을 떼고 번호만 읽는다", () => {
    const checks = precedentChecks("따라서소득세과-99999에 의하면", [], { checkCaseNumbers: () => [], rulingListed: () => true, ntsPrefix: (p) => p === "소득세과" });
    assert.deepEqual(checks.map((c) => c.key), ["소득세과-99999"]);
  });

  test("0 채움만 다른 같은 번호를 두 번 세지 않는다", () => {
    const checks = precedentChecks("서면-2099-법규법인-0020과 서면-2099-법규법인-20", [], none);
    assert.equal(checks.length, 1);
  });

  test("마크다운 글머리표('- ')와 띄어 쓴 줄표 구분(' - ') 바로 뒤의 번호도 읽는다", () => {
    // 공용 추출기는 줄표 앞뒤 공백을 붙여 읽는다("법규과 - 3304" → "법규과-3304") — 글머리표가 번호 앞에 붙으면 못 읽는다
    assert.deepEqual(extractRulingNos("- 서면-2099-법규재산-0404: 같은 취지\n  - 법인세과-99999 참조\n* 소득46011-9999"), ["서면-2099-법규재산-0404", "법인세과-99999", "소득46011-9999"]);
    assert.deepEqual(extractRulingNos("같은 취지 - 서면-2099-법규재산-0505 참조"), ["서면-2099-법규재산-0505"]);
    // 번호 속 띄어 쓴 줄표는 그대로 붙여 읽는다
    assert.deepEqual(extractRulingNos("법규과 - 3304 해석"), ["법규과-3304"]);
  });
});

// CLAUDE.md 9: '확인할 수 없음'은 줄여야 할 결함 — 답이 '원문 미확인'이라 적었지만 받아 둔 원문이 있었던 것을 센다
describe("질문 모드 — '원문 미확인'인데 열 수 있었던 선례", () => {
  test("'미확인 · 요지만 확인'이 적힌 문장 · 칸 · 그 제목 아래 목록을 고른다", () => {
    const segs = unverifiedSegments(
      [
        "조심 2099서707을 보았다. 그러나 조심 2099서808은 원문 미확인이다.",
        "| 대응 | 위험 |",
        "|---|---|",
        "| 특례 신고 | 가산세(조심 2099서909 — 요지만 확인) |",
        "",
        "**요지만 확인(원문 미확인)**",
        "- 대법원 2099두111",
        "",
        "- 서면-2099-법규재산-0222",
        "**확인한 것**",
        "- 조심 2099서333",
        "다음 문단은 대법원 2099두444를 인용한다.",
      ].join("\n"),
    ).join("\n");
    for (const s of ["2099서808", "2099서909", "2099두111", "서면-2099-법규재산-0222"]) assert.ok(segs.includes(s), `${s} 빠짐: ${segs}`);
    for (const s of ["2099서707", "2099서333", "2099두444", "대응"]) assert.ok(!segs.includes(s), `${s} 들어감: ${segs}`);
  });

  test("열지 않은 선례 중 받아 둔 원문이 있는 것은 couldOpen(열 문서), 답이 미확인이라 적은 것은 saidUnverified", () => {
    const text = [
      "1. 감면 요건은 엄격해석한다(대법원 2099두101 — 처분청 인용, **원문 미확인**).",
      "2. 조심 2099서202(원문 확인)는 같은 취지다. 조심 2099서606은 목록에 없다(원문 미확인).",
      "",
      "**요지만 확인(원문 미확인)**",
      "- 조심 2099서303: 등록 요건 흠결 시 배제",
      "- 서면-2099-법규재산-0404: 같은 취지",
      "",
      "**확인한 선례**",
      "- 조심 2099서505",
    ].join("\n");
    const avail = new Map([
      ["2099두101", "prec:1"],
      ["조심2099서202", "ttSpecialDecc:2"],
      ["조심2099서303", "ttSpecialDecc:3"],
      ["서면-2099-법규재산-0404", "ntsCgmExpc:4"],
      ["조심2099서505", "ttSpecialDecc:5"],
    ]);
    const asked: string[] = [];
    const checks = precedentChecks(text, [{ name: "get_document", input: { ref: "조심 2099서202" }, status: "found", opened: ["조심 2099서202"] }], {
      checkCaseNumbers: () => [
        { cited: "조심 2099서202", key: "조심2099서202", kind: "재결례", status: "found" },
        { cited: "조심 2099서606", key: "조심2099서606", kind: "재결례", status: "not_found" },
        { cited: "조심 2099서303", key: "조심2099서303", kind: "재결례", status: "found" },
        { cited: "조심 2099서505", key: "조심2099서505", kind: "재결례", status: "found" },
        { cited: "2099두101", key: "2099두101", kind: "판례", status: "found" },
      ],
      rulingListed: () => true,
      docAvailable: (_kind, no) => {
        asked.push(no);
        return avail.get(no);
      },
    });
    const by = Object.fromEntries(checks.map((c) => [c.key, c])) as Record<string, PrecedentCheck>;
    assert.deepEqual([by["2099두101"].couldOpen, by["2099두101"].saidUnverified], ["prec:1", true]);
    assert.deepEqual([by["조심2099서303"].couldOpen, by["조심2099서303"].saidUnverified], ["ttSpecialDecc:3", true]);
    assert.deepEqual([by["서면-2099-법규재산-0404"].couldOpen, by["서면-2099-법규재산-0404"].saidUnverified], ["ntsCgmExpc:4", true]);
    // 연 것은 묻지도 표시하지도 않는다
    assert.equal(by["조심2099서202"].couldOpen, undefined);
    assert.equal(by["조심2099서202"].saidUnverified, undefined);
    // 미확인이라 적지 않았어도 열지 않은 선례의 원문이 있으면 알린다
    assert.deepEqual([by["조심2099서505"].couldOpen, by["조심2099서505"].saidUnverified], ["ttSpecialDecc:5", undefined]);
    // 목록에 없는 번호는 원문을 찾지 않는다(미확인이라 적은 사실만)
    assert.deepEqual([by["조심2099서606"].couldOpen, by["조심2099서606"].saidUnverified], [undefined, true]);
    assert.ok(!asked.includes("조심2099서202") && !asked.includes("조심2099서606"), asked.join(","));
    assert.deepEqual(unverifiedStats(checks), { couldOpen: 4, saidUnverified: 4, saidButCouldOpen: 3 });
  });

  test("요지만 받은 문서(gistOnly)는 그때 원문이 없었던 것 — 열 수 있었다고 하지 않는다", () => {
    const checks = precedentChecks("조심 2099서202(요지만 확인)", [{ name: "get_document", input: { ref: "조심 2099서202" }, status: "found", opened: [], openedGist: ["조심 2099서202"] }], {
      checkCaseNumbers: () => [{ cited: "조심 2099서202", key: "조심2099서202", kind: "재결례", status: "found" }],
      rulingListed: () => true,
      docAvailable: () => "ttSpecialDecc:2",
    });
    assert.equal(checks[0].gistOnly, true);
    assert.equal(checks[0].couldOpen, undefined);
    assert.equal(checks[0].saidUnverified, true);
  });

  test("원문 찾기가 예외를 던져도 대조는 끝난다(열 수 있었는지만 비운다)", () => {
    const checks = precedentChecks("조심 2099서202(원문 미확인)", [], {
      checkCaseNumbers: () => [{ cited: "조심 2099서202", key: "조심2099서202", kind: "재결례", status: "found" }],
      rulingListed: () => true,
      docAvailable: () => {
        throw new Error("목록 깨짐");
      },
    });
    assert.deepEqual([checks[0].status, checks[0].couldOpen, checks[0].saidUnverified], ["found", undefined, true]);
  });

  test("작업 기록의 인용 대조에 들어간다", async () => {
    const jobs = createAskJobs(
      deps(tmp(), {
        answer: fakeAnswer(async () => result("결론. 조심 2099서303은 요지만 확인했다.")).fn,
        checkCaseNumbers: () => [{ cited: "조심 2099서303", key: "조심2099서303", kind: "재결례", status: "found" }],
        docAvailable: (_k, no) => (no === "조심2099서303" ? "ttSpecialDecc:3" : undefined),
      }),
    );
    const r = await jobs.start("u", { question: "질문" });
    await jobs.wait(r.id!);
    const p = ((await jobs.get("u", r.id!)) as AskRecord).check!.precedents!;
    assert.deepEqual(p.map((x) => [x.key, x.couldOpen, x.saidUnverified]), [["조심2099서303", "ttSpecialDecc:3", true]]);
  });
});

// 평가 15번 비교(eval/compare15/보고.md 9): 답이 '원문 미확인 · 요지만 확인'이라 적은 선례 중 받아 둔 본문이 있던 것.
// 기대값은 받아 둔 자료에서 확인(2026-10-05: prec 140092 · ttSpecialDecc 1007680 · 94754 · ntsCgmExpc 202970 본문 있음).
const HAVE_DATA = existsSync(path.join(DATA_DIR, "ttSpecialDecc", "index.jsonl")) && existsSync(path.join(DATA_DIR, "prec", "index.jsonl"));
describe("질문 모드 — 받아 둔 자료로 '원문 미확인' 대조", { skip: HAVE_DATA ? false : "자료 없음" }, () => {
  test("받아 둔 본문이 있는 판례 · 재결례 · 예규를 '원문 미확인'이라 적었으면 열 수 있었다고 표시한다", async () => {
    const text = [
      "- 감면 요건은 엄격해석한다(대법원 2008두7830 — 처분청 인용, 원문 미확인).",
      "- 조심 2021서5515, 조심 2016서3437: 요건 흠결 시 배제(모두 요지만 확인).",
      "- 같은 취지(서면-2020-법령해석재산-3286, 2021.5.11. — 원문은 미확인).",
      // 본문 파일은 있어도 이유가 비어 있는 재결례(lessons 33: '@f_str2#'뿐 · '(내용없음)') — 열어도 요지만 보인다
      "- 조심 2024전2963 · 국심1992서1504 — 원문 미확인.",
    ].join("\n");
    const checks = precedentChecks(text, [], await loadPrecedentDeps());
    const by = Object.fromEntries(checks.map((c) => [c.key, c])) as Record<string, PrecedentCheck>;
    assert.equal(by["2008두7830"]?.couldOpen, "prec:140092", JSON.stringify(checks));
    assert.equal(by["조심2021서5515"]?.couldOpen, "ttSpecialDecc:1007680");
    assert.equal(by["조심2016서3437"]?.couldOpen, "ttSpecialDecc:94754");
    assert.equal(by["서면-2020-법령해석재산-3286"]?.couldOpen, "ntsCgmExpc:202970");
    assert.equal(by["조심2024전2963"]?.status, "found");
    assert.equal(by["조심2024전2963"]?.couldOpen, undefined);
    assert.equal(by["국심1992서1504"]?.status, "found");
    assert.equal(by["국심1992서1504"]?.couldOpen, undefined);
    assert.ok(checks.every((c) => c.saidUnverified), JSON.stringify(checks.map((c) => [c.key, c.saidUnverified])));
    assert.equal(unverifiedStats(checks).saidButCouldOpen, 4);
  });
});

describe("질문 모드 — 서버", () => {
  const ROOT = path.resolve(import.meta.dirname, "..");
  const DIR = tmp();
  let child: ChildProcess;
  let base = "";

  before(async () => {
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer();
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address() as { port: number };
        s.close(() => resolve(port));
      });
      s.on("error", reject);
    });
    base = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = { ...process.env, LAW_DATA_DIR: DIR, PORT: String(port), SEMANTIC: "off" };
    delete env.ANTHROPIC_API_KEY; // 열쇠 없는 서버 — 절대 밖으로 나가지 않는다
    child = spawn(process.execPath, ["src/web/server.ts", "--no-update"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout!.on("data", (d) => (log += d));
    child.stderr!.on("data", (d) => (log += d));
    for (let i = 0; i < 100; i++) {
      if (/세법 검색 서버/.test(log)) return;
      if (child.exitCode !== null) throw new Error(`서버가 바로 꺼짐: ${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`서버가 10초 안에 뜨지 않음: ${log}`);
  });

  after(() => {
    child?.kill();
  });

  const post = (body: string, type = "application/json", header = true) =>
    fetch(`${base}/api/ask`, { method: "POST", headers: { "content-type": type, ...(header && { "x-sebeop-ai": "1" }) }, body, signal: AbortSignal.timeout(5000) });

  test("GET으로는 답변을 시작하지 않는다", async () => {
    const r = await fetch(`${base}/api/ask?question=x`);
    assert.equal(r.status, 400);
    assert.equal((await r.json()).reason, "invalid_input");
  });

  test("JSON이 아니면 400, 16KB가 넘으면 413", async () => {
    assert.equal((await post("{깨짐")).status, 400);
    assert.equal((await post("question=x", "application/x-www-form-urlencoded")).status, 415);
    assert.equal((await post(JSON.stringify({ question: "가".repeat(6000) }))).status, 413);
    // 서버는 계속 답한다
    assert.equal((await fetch(`${base}/api/status`)).status, 200);
  });

  test("화면 머리글(x-sebeop-ai) 없이 보낸 질문은 403 — 다른 사이트가 사무실 PC 브라우저로 보내지 못하게", async () => {
    const r = await post(JSON.stringify({ question: "질문" }), "application/json", false);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).reason, "forbidden");
  });

  test("바깥 도메인 이름(DNS 리바인딩)으로 온 요청은 403 — IP · 점 없는 PC 이름은 받는다", async () => {
    const { request } = await import("node:http");
    const port = Number(new URL(base).port);
    const ask = (host: string) =>
      new Promise<number>((resolve, reject) => {
        const r = request({ host: "127.0.0.1", port, path: "/api/ask/list", headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        r.on("error", reject);
        r.end();
      });
    assert.equal(await ask("evil.example.com"), 403);
    assert.equal(await ask("evil.example.com:" + port), 403);
    assert.equal(await ask("192.168.0.10:" + port), 200);
    assert.equal(await ask("sebeop-pc:" + port), 200);
    assert.equal(await ask("localhost:" + port), 200);
  });

  test("열쇠가 없으면 시작하지 않고 이유를 준다", async () => {
    const r = await post(JSON.stringify({ question: "질문" }));
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.status, "not_available");
    assert.equal(j.reason, "no_key");
  });

  test("목록 · 없는 작업", async () => {
    const l = await fetch(`${base}/api/ask/list`);
    assert.equal(l.status, 200);
    assert.deepEqual((await l.json()).items, []);
    const g = await fetch(`${base}/api/ask?id=../../x`);
    assert.equal((await g.json()).status, "not_available");
  });

  test("다른 주소는 여전히 POST를 받지 않는다", async () => {
    const r = await fetch(`${base}/api/search`, { method: "POST", body: "{}" });
    assert.equal(r.status, 405);
  });
});

describe("질문 모드 화면 — 답 글 변환기", () => {
  // tests/web.page.test.ts처럼 화면 파일에서 스크립트를 꺼내, esc와 변환기만 떼어 돌린다.
  const html = readFileSync(path.join(import.meta.dirname, "..", "src", "web", "public", "index.html"), "utf8");
  const escLine = html.match(/^const esc = .*$/m)?.[0];
  const block = html.match(/\/\/ ── 답 글 변환기 시작[\s\S]*?\/\/ ── 답 글 변환기 끝/)?.[0];
  const md = (s: string): string => runInNewContext(`${escLine}\n${block}\nmdHtml(input)`, { input: s });

  test("변환기가 화면 파일에 있다", () => {
    assert.ok(escLine && block);
  });

  test("<script> · <img onerror> 는 글자로 나온다", () => {
    const out = md('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n**<b>굵게</b>**\n\n| <i>칸</i> | 나 |\n|---|---|\n| <svg onload=x> | 2 |');
    assert.ok(!/<script|<img|<svg|<i>|<b>/i.test(out), out);
    assert.ok(out.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(out.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  });

  test("링크는 만들지 않는다", () => {
    const out = md("[눌러](javascript:alert(1)) <https://evil.example>");
    assert.ok(!/<a\b/i.test(out), out);
  });

  test("번호 목록 안에 들여 쓴 글머리표는 그 항목 안의 목록 — 번호가 끊기지 않는다", () => {
    const out = md("1. 첫째\n   - 가\n   - 나\n2. 둘째\n3. 셋째");
    assert.equal(out, "<ol><li>첫째<ul><li>가</li><li>나</li></ul></li><li>둘째</li><li>셋째</li></ol>");
    // 같은 깊이에서 종류가 바뀌면 새 목록
    assert.equal(md("- 가\n1. 하나"), "<ul><li>가</li></ul><ol><li>하나</li></ol>");
    // 빈 줄로 끊긴 번호 목록은 이어지는 번호로 시작
    assert.ok(md("1. 가\n\n2. 나").includes('<ol start="2"><li>나</li></ol>'));
  });

  test("``` 칸은 줄 모양 그대로(계산식의 '- 공제' 줄이 글머리표가 되지 않는다), 안의 태그도 글자로", () => {
    const out = md("```\n양도가액   1,000\n- 취득가액   600\n<b>x</b>\n```\n끝");
    assert.ok(out.startsWith('<pre class="mdpre">양도가액   1,000\n- 취득가액   600\n&lt;b&gt;x&lt;/b&gt;</pre>'), out);
    assert.ok(!out.includes("<li>"));
  });

  test("제목 · 굵게 · 목록 · 표 · 인용 · 구분선", () => {
    const out = md("# 결론\n## 근거 조문\n### 세부\n본문 **중요** 끝\n\n- 가\n- 나\n\n1. 첫째\n2. 둘째\n\n> 인용문\n\n---\n\n| 견해 | 결론 |\n|---|---|\n| 갑설 | 과세 |");
    for (const tag of ["<h3", "<h4", "<h5", "<strong>중요</strong>", "<ul", "<li>가</li>", "<ol", "<blockquote", "<hr", "<table", "<th>견해</th>", "<td>갑설</td>"]) {
      assert.ok(out.includes(tag), `${tag} 없음: ${out}`);
    }
  });
});

describe("질문 모드 화면 — 선례 경고", () => {
  // 화면 파일에서 경고 · 인용 대조 상자 함수만 떼어 돌린다(답 글 변환기와 같은 방식)
  const html = readFileSync(path.join(import.meta.dirname, "..", "src", "web", "public", "index.html"), "utf8");
  const escLine = html.match(/^const esc = .*$/m)?.[0];
  const block = html.match(/\/\/ ── 인용 경고 시작[\s\S]*?\/\/ ── 인용 경고 끝/)?.[0];
  const run = (expr: string, check: unknown): string => runInNewContext(`${escLine}\n${block}\n${expr}`, { check });
  const pre = (over: Partial<PrecedentCheck>): PrecedentCheck => ({ cited: "조심 2099서1", key: "조심2099서1", kind: "재결례", status: "found", opened: false, ...over });
  const check = {
    asOf: "2026-09-30",
    asOfAssumed: false,
    asOfFrom: "input",
    citations: [],
    errors: [],
    precedents: [
      pre({ cited: "조심 2099서1", key: "조심2099서1", couldOpen: "ttSpecialDecc:11", saidUnverified: true }),
      pre({ cited: "대법원 2099두2", key: "2099두2", kind: "판례", couldOpen: "prec:22" }),
      pre({ cited: "조심 2099서3", key: "조심2099서3" }),
      pre({ cited: "조심 2099서4", key: "조심2099서4", opened: true }),
    ],
  };

  test("경고 함수가 화면 파일에 있다", () => {
    assert.ok(escLine && block);
  });

  test("열지 않은 선례 중 받아 둔 원문이 있는 것과, 답이 '원문 미확인'이라 적은 것을 센다", () => {
    const out = run("askWarn(check)", check);
    assert.match(out, /원문을 열어 보지 않은 선례 3건/);
    assert.match(out, /받아 둔 원문이 있어 열 수 있었던 것 2건/);
    assert.match(out, /'원문 미확인'이라 적은 것 1건/);
  });

  test("인용 대조 상자는 열 수 있었던 선례를 그 원문으로 잇는다", () => {
    const out = run("verifyBox(check)", check);
    assert.ok(out.includes('href="?doc=ttSpecialDecc:11"'), out);
    assert.ok(out.includes('href="?doc=prec:22"'));
    assert.match(out, /받아 둔 원문 있음/);
    // 열 문서를 모르는 것은 전처럼 번호 검색으로
    assert.ok(out.includes(`href="?q=${encodeURIComponent("조심 2099서3")}"`));
  });
});
