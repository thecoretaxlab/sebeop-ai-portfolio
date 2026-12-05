// 이용 기록 장부(src/web/events.ts · src/web/id.ts) 테스트 — 임시 폴더(mkdtemp)로, 자료 · API 없이 돈다.
// 구현보다 먼저 썼다. 월 파일은 한국 시간 달, at은 UTC — 경계 사건으로 둘을 따로 확인한다.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { createEvents, inputHash, kstMonth, type EventDraft, type EventsStore, type UsageEvent } from "../src/web/events.ts";
import { newId } from "../src/web/id.ts";

const ID = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/;
const tmp = () => mkdtempSync(path.join(tmpdir(), "sebeop-events-"));
const T0 = new Date("2026-10-10T03:00:00Z"); // 한국 시간 2026-10-10 12:00

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  actor: "local",
  kind: "search",
  via: "search_ui",
  outcome: { status: "found" },
  payload: { q: "소득세법 45조" },
  ...over,
});

async function all(gen: AsyncGenerator<UsageEvent>): Promise<UsageEvent[]> {
  const out: UsageEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

function make(dir: string, over: Partial<Parameters<typeof createEvents>[0]> = {}): { store: EventsStore; errors: unknown[] } {
  const errors: unknown[] = [];
  const store = createEvents({ dir, syncedAt: () => "2026-10-10", now: () => T0, onError: (e) => errors.push(e), ...over });
  return { store, errors };
}

const eventsFile = (dir: string, month: string) => path.join(dir, "events", `${month}.jsonl`);
const textFile = (dir: string, month: string) => path.join(dir, "events-text", `${month}.jsonl`);

describe("id", () => {
  test("ask.ts와 같은 모양(YYYYMMDD-HHMMSS-6hex) · 날짜 · 시각은 한국 시간", () => {
    assert.match(newId(T0), ID);
    assert.ok(newId(new Date("2026-09-30T14:30:00Z")).startsWith("20260930-233000-"));
    assert.ok(newId(new Date("2026-09-30T15:30:00Z")).startsWith("20261001-003000-"));
    assert.notEqual(newId(T0), newId(T0));
    assert.match(newId(), ID);
  });

  test("kstMonth — UTC 자정 전후가 한국 달로 갈린다", () => {
    assert.equal(kstMonth(new Date("2026-09-30T14:59:59Z")), "2026-09");
    assert.equal(kstMonth(new Date("2026-09-30T15:00:00Z")), "2026-10");
  });
});

describe("기록 · 읽기", () => {
  test("폴더가 없어도 읽기는 빈 결과, 예외 없음", async () => {
    const { store, errors } = make(tmp());
    assert.deepEqual(await all(store.readEvents()), []);
    assert.equal(await store.readText("20260101-000000-abcdef"), undefined);
    assert.equal((await store.recent(["calc"])).size, 0);
    assert.deepEqual(await store.rotateText(), { removed: [] });
    assert.equal(store.failed(), 0);
    assert.deepEqual(errors, []);
  });

  test("기록 뒤 읽기 — 순서 · 기본값 · 줄 머리 {\"v\":1,\"at\":…}", async () => {
    const dir = tmp();
    const { store, errors } = make(dir, { revision: "abc1234" });
    const id1 = await store.record(draft({ payload: { q: "1" } }));
    const id2 = await store.record(draft({ kind: "calc", via: "calc_ui", asOf: "2025-11-01", payload: { calc: "acq" }, meta: { calcVersion: "2026-10-10" }, ms: 12 }));
    assert.match(id1, ID);
    assert.match(id2, ID);
    const got = await all(store.readEvents());
    assert.deepEqual(got.map((e) => e.id), [id1, id2]);
    const e = got[1];
    assert.equal(e.v, 1);
    assert.equal(e.at, T0.toISOString());
    assert.equal(e.site, "local");
    assert.equal(e.actor, "local");
    assert.equal(e.kind, "calc");
    assert.equal(e.asOf, "2025-11-01");
    assert.equal(e.ttl, "2y");
    assert.equal(e.ms, 12);
    assert.deepEqual(e.meta, { syncedAt: "2026-10-10", revision: "abc1234", calcVersion: "2026-10-10" });
    assert.equal(e.text, undefined);
    assert.equal(store.dir, dir);
    const raw = readFileSync(eventsFile(dir, "2026-10"), "utf8");
    const lines = raw.split("\n").filter(Boolean);
    assert.equal(lines.length, 2);
    for (const l of lines) assert.ok(l.startsWith('{"v":1,"at":"2026-10-10T03:00:00.000Z","id":"'), l.slice(0, 60));
    assert.ok(raw.endsWith("\n"));
    assert.deepEqual(errors, []);
  });

  test("월 경계 — KST 23:30 사건은 KST 날짜의 월 파일, at은 UTC 그대로", async () => {
    const dir = tmp();
    let now = new Date("2026-09-30T14:30:00Z"); // KST 09-30 23:30
    const { store } = make(dir, { now: () => now });
    const a = await store.record(draft());
    now = new Date("2026-09-30T15:30:00Z"); // KST 10-01 00:30
    const b = await store.record(draft());
    assert.ok(existsSync(eventsFile(dir, "2026-09")));
    assert.ok(existsSync(eventsFile(dir, "2026-10")));
    assert.ok(a.startsWith("20260930-"));
    assert.ok(b.startsWith("20261001-"));
    const got = await all(store.readEvents());
    assert.deepEqual(got.map((e) => [e.id, e.at]), [
      [a, "2026-09-30T14:30:00.000Z"],
      [b, "2026-09-30T15:30:00.000Z"],
    ]);
    // 달 범위로 거르기(from · to는 UTC ISO)
    assert.deepEqual((await all(store.readEvents({ from: "2026-09-30T15:00:00Z" }))).map((e) => e.id), [b]);
    assert.deepEqual((await all(store.readEvents({ to: "2026-09-30T15:00:00Z" }))).map((e) => e.id), [a]);
  });

  test("끊긴 마지막 줄 · JSON 아닌 줄은 건너뛰고, 그 뒤에 붙은 기록은 살린다", async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, "events"), { recursive: true });
    const ok = JSON.stringify({ v: 1, at: "2026-10-01T00:00:00.000Z", id: "20261001-090000-aaaaaa", site: "local", actor: "local", kind: "search", via: "search_ui", outcome: { status: "found" }, payload: {}, meta: { syncedAt: "" }, ttl: "2y" });
    // 정상 줄 · JSON 아닌 줄 · 쓰다 꺼진 조각(줄바꿈 없음) — 다음 기록이 같은 줄에 이어 붙는다
    writeFileSync(eventsFile(dir, "2026-10"), `${ok}\n이건 JSON이 아님\n{"v":1,"at":"2026-10-02T00:00:00.000Z","id":"20261002-0900`, "utf8");
    const { store } = make(dir);
    const id = await store.record(draft({ payload: { q: "복구" } }));
    const got = await all(store.readEvents());
    assert.deepEqual(got.map((e) => e.id), ["20261001-090000-aaaaaa", id]);
    assert.equal(got[1].payload.q, "복구");
  });

  test("events/ 파일에는 자유 글이 없다 — events-text/에만, 가려서, 2,000자까지", async () => {
    const dir = tmp();
    const { store } = make(dir);
    const text = `고객이 010-1234-5678로 전화해 사정을 설명함 ${"상".repeat(2500)}`;
    const id = await store.record(draft({ kind: "feedback", payload: { verdict: "wrong" } }), text);
    const ev = (await all(store.readEvents()))[0];
    assert.deepEqual(ev.text, { stored: true });
    const raw = readFileSync(eventsFile(dir, "2026-10"), "utf8");
    assert.ok(!raw.includes("전화해"));
    assert.ok(!raw.includes("1234-5678"));
    const tx = readFileSync(textFile(dir, "2026-10"), "utf8");
    assert.ok(tx.includes("[가림]"));
    assert.ok(!tx.includes("1234-5678"));
    const stored = await store.readText(id);
    assert.ok(stored?.startsWith("고객이 [가림]로 전화해"));
    assert.equal(stored?.length, 2000);
    assert.equal(await store.readText("20261010-120000-ffffff"), undefined);
    // 자유 글 없이 적은 사건은 text 칸이 없다
    const id2 = await store.record(draft());
    assert.equal(await store.readText(id2), undefined);
  });

  test("EVENTS off — id만 돌려주고 아무것도 쓰지 않는다(enabled:false · 환경변수)", async () => {
    const dir = tmp();
    const { store } = make(dir, { enabled: false });
    assert.match(await store.record(draft(), "글"), ID);
    assert.ok(!existsSync(path.join(dir, "events")));
    assert.ok(!existsSync(path.join(dir, "events-text")));
    assert.equal(store.failed(), 0);
    const before = process.env.EVENTS;
    process.env.EVENTS = "off";
    try {
      const { store: s2 } = make(dir);
      assert.match(await s2.record(draft()), ID);
      assert.ok(!existsSync(path.join(dir, "events")));
    } finally {
      if (before === undefined) delete process.env.EVENTS;
      else process.env.EVENTS = before;
    }
  });

  test("payload의 200자 넘는 문자열은 [잘림] + outcome.truncated", async () => {
    const dir = tmp();
    const { store } = make(dir);
    await store.record(draft({ payload: { note: "가".repeat(201), ok: "짧음", nested: { deep: "x".repeat(500) }, arr: ["y".repeat(300), 3] } }));
    await store.record(draft({ payload: { note: "가".repeat(200) } }));
    const [a, b] = await all(store.readEvents());
    assert.deepEqual(a.payload, { note: "[잘림]", ok: "짧음", nested: { deep: "[잘림]" }, arr: ["[잘림]", 3] });
    assert.equal((a.outcome as { truncated?: true }).truncated, true);
    assert.equal(b.payload.note, "가".repeat(200));
    assert.equal("truncated" in b.outcome, false);
  });

  test("줄 4KB 상한 — 넘으면 payload를 {truncated, keys}로", async () => {
    const dir = tmp();
    const { store } = make(dir);
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) big[`k${i}`] = "z".repeat(150);
    await store.record(draft({ payload: big }));
    const raw = readFileSync(eventsFile(dir, "2026-10"), "utf8").trimEnd();
    assert.ok(Buffer.byteLength(raw) <= 4096, `줄 ${Buffer.byteLength(raw)}바이트`);
    const [e] = await all(store.readEvents());
    assert.equal(e.payload.truncated, true);
    assert.deepEqual((e.payload.keys as string[]).slice(0, 3), ["k0", "k1", "k2"]);
    assert.equal((e.outcome as { truncated?: true }).truncated, true);
  });

  test("redact — 가리킨 사건은 readEvents · recent · readText에서 빠진다(파일에는 남는다)", async () => {
    const dir = tmp();
    const { store } = make(dir);
    const a = await store.record(draft({ kind: "calc", via: "calc_ui", payload: { calc: "cgt", inputHash: "abc" } }), "지울 글");
    const b = await store.record(draft());
    const r = await store.record(draft({ kind: "redact", via: "api", payload: { why: "customer_request" }, link: { target: a, targetKind: "event" }, ttl: "keep" }));
    assert.deepEqual((await all(store.readEvents())).map((e) => e.id), [b, r]);
    assert.deepEqual((await all(store.readEvents({ includeRedacted: true }))).map((e) => e.id), [a, b, r]);
    assert.equal(await store.readText(a), undefined);
    assert.equal((await store.recent(["calc"])).has("abc"), false);
    assert.ok(readFileSync(eventsFile(dir, "2026-10"), "utf8").includes(a));
    assert.ok(readFileSync(textFile(dir, "2026-10"), "utf8").includes(a));
    // 다른 저장소 객체(서버 재시작)로 읽어도 같다
    assert.deepEqual((await all(make(dir).store.readEvents())).map((e) => e.id), [b, r]);
  });

  test("rotateText — 월 전체가 기한을 지난 자유 글 파일만 지운다", async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, "events-text"), { recursive: true });
    for (const m of ["2025-06", "2026-07", "2026-09"]) writeFileSync(textFile(dir, m), "{}\n", "utf8");
    const { store } = make(dir); // 오늘 2026-10-10
    await store.record(draft(), "이달 글");
    assert.deepEqual(await store.rotateText(), { removed: ["2025-06"] }); // 2026-07은 7-31부터 71일 — 90일 안
    assert.deepEqual(readdirSync(path.join(dir, "events-text")).sort(), ["2026-07.jsonl", "2026-09.jsonl", "2026-10.jsonl"]);
    assert.deepEqual(await store.rotateText(30), { removed: ["2026-07"] }); // 2026-09는 9-30부터 10일
    assert.deepEqual(readdirSync(path.join(dir, "events-text")).sort(), ["2026-09.jsonl", "2026-10.jsonl"]);
    assert.ok(!existsSync(textFile(dir, "2025-06")));
  });

  test("recent — link.target 또는 payload.inputHash로 묶고, 기본 3개월 밖은 뺀다", async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, "events"), { recursive: true });
    const old = { v: 1, at: "2026-01-05T00:00:00.000Z", id: "20260105-090000-aaaaaa", site: "local", actor: "local", kind: "calc", via: "calc_ui", outcome: { status: "found" }, payload: { calc: "cgt", inputHash: "h1" }, meta: { syncedAt: "" }, ttl: "2y" };
    writeFileSync(eventsFile(dir, "2026-01"), JSON.stringify(old) + "\n", "utf8");
    const { store } = make(dir);
    const c1 = await store.record(draft({ kind: "calc", via: "calc_ui", payload: { calc: "cgt", inputHash: "h1" } }));
    const c2 = await store.record(draft({ kind: "calc", via: "calc_ui", payload: { calc: "cgt", inputHash: "h1" } }));
    await store.record(draft({ kind: "calc", via: "calc_ui", payload: { calc: "cgt" } })); // 열쇠 없음 — 묶이지 않는다
    const f = await store.record(draft({ kind: "feedback", payload: { verdict: "useful" }, link: { target: c1, targetKind: "calc" } }));
    const calc = await store.recent(["calc"]);
    assert.deepEqual([...calc.keys()], ["h1"]);
    assert.deepEqual(calc.get("h1")!.map((e) => e.id), [c1, c2]);
    const both = await store.recent(["calc", "feedback"]);
    assert.deepEqual(both.get(c1)!.map((e) => e.id), [f]);
    assert.equal((await store.recent(["calc"], 12)).get("h1")!.length, 3);
  });

  test("readEvents 거르기 — kinds · actor", async () => {
    const dir = tmp();
    const { store } = make(dir);
    const me = store.actorOf("김세무");
    await store.record(draft({ actor: me }));
    await store.record(draft({ kind: "calc", via: "calc_ui", payload: {} }));
    await store.record(draft({ actor: me, kind: "ask", via: "ask", payload: {} }));
    assert.deepEqual((await all(store.readEvents({ kinds: ["calc", "ask"] }))).map((e) => e.kind), ["calc", "ask"]);
    assert.deepEqual((await all(store.readEvents({ actor: me }))).map((e) => e.kind), ["search", "ask"]);
  });

  test("record는 직렬화된다 — 동시에 50번 불러도 줄이 섞이지 않는다", async () => {
    const dir = tmp();
    const { store } = make(dir);
    const ids = await Promise.all(Array.from({ length: 50 }, (_, i) => store.record(draft({ payload: { i } }), i % 2 ? `글 ${i}` : undefined)));
    assert.equal(new Set(ids).size, 50);
    const lines = readFileSync(eventsFile(dir, "2026-10"), "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, 50);
    assert.deepEqual(lines.map((l) => (JSON.parse(l) as UsageEvent).payload.i), Array.from({ length: 50 }, (_, i) => i));
    assert.equal(readFileSync(textFile(dir, "2026-10"), "utf8").split("\n").filter(Boolean).length, 25);
  });

  test("쓰지 못해도 던지지 않는다 — id는 돌려주고 failed()가 센다", async () => {
    const base = tmp();
    const file = path.join(base, "not-a-dir");
    writeFileSync(file, "x", "utf8");
    const { store, errors } = make(file); // 파일 밑에는 폴더를 만들 수 없다
    assert.match(await store.record(draft()), ID);
    assert.equal(store.failed(), 1);
    assert.equal(errors.length, 1);
    assert.deepEqual(await all(store.readEvents()), []);
  });

  test("syncedAt이 던져도 기록은 남는다(빈 값)", async () => {
    const dir = tmp();
    const { store } = make(dir, {
      syncedAt: () => {
        throw new Error("자료 없음");
      },
    });
    await store.record(draft());
    assert.equal((await all(store.readEvents()))[0].meta.syncedAt, "");
  });
});

describe("가명 · 입력 해시", () => {
  test("actorOf — 같은 이름은 같은 가명, 다른 이름은 다르고, 빈 이름은 local, 열쇠는 파일에 남아 재시작 뒤에도 같다", () => {
    const dir = tmp();
    const { store } = make(dir);
    const a = store.actorOf("김세무");
    assert.match(a, /^[0-9a-f]{12}$/);
    assert.equal(store.actorOf("김세무"), a);
    assert.notEqual(store.actorOf("이직원"), a);
    assert.equal(store.actorOf(""), "local");
    assert.equal(store.actorOf(undefined), "local");
    assert.equal(store.actorOf("local"), "local");
    assert.ok(existsSync(path.join(dir, "auth", "actor-key")));
    assert.equal(make(dir).store.actorOf("김세무"), a);
    assert.notEqual(make(tmp()).store.actorOf("김세무"), a); // 다른 열쇠
    assert.ok(!readFileSync(path.join(dir, "auth", "actor-key"), "utf8").includes("김세무"));
  });

  test("inputHash — 열쇠 순서와 무관, 계산기 · 값이 다르면 다르다, undefined는 없는 것과 같다", () => {
    const h = inputHash("cgt", { a: 1, b: { c: 2, d: [1, { e: 3, f: 4 }] } });
    assert.match(h, /^[0-9a-f]{16}$/);
    assert.equal(inputHash("cgt", { b: { d: [1, { f: 4, e: 3 }], c: 2 }, a: 1 }), h);
    assert.equal(inputHash("cgt", { a: 1, b: { c: 2, d: [1, { e: 3, f: 4 }] }, g: undefined }), h);
    assert.notEqual(inputHash("gift", { a: 1, b: { c: 2, d: [1, { e: 3, f: 4 }] } }), h);
    assert.notEqual(inputHash("cgt", { a: 2, b: { c: 2, d: [1, { e: 3, f: 4 }] } }), h);
    assert.notEqual(inputHash("cgt", { a: 1, b: { c: 2, d: [{ e: 3, f: 4 }, 1] } }), h); // 배열 순서는 뜻이 있다
  });
});
