// 검색 서버(src/web/server.ts)를 빈 임시 자료 폴더로 띄워 잘못된 입력 · 깨진 기록 파일에 500이나 멈춤 없이 답하는지 본다(2026-09-30 검토에서 추가).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-server-"));
let child: ChildProcess;
let base = "";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

const get = async (p: string) => {
  const r = await fetch(base + p, { signal: AbortSignal.timeout(5000) });
  return { status: r.status, body: await r.text() };
};

before(async () => {
  mkdirSync(path.join(DIR, "logs"), { recursive: true });
  // 마지막 줄이 잘린 갱신 기록(정전 · 강제 종료)
  writeFileSync(
    path.join(DIR, "logs", "updates.jsonl"),
    JSON.stringify({ at: "2026-09-29T20:30:00.000Z", finishedAt: "2026-09-29T20:40:00.000Z", ok: true, failures: [], newVersions: [], added: {} }) + "\n" + JSON.stringify({ what: "events-text rotate", removed: ["2026-01"] }) + "\n" + '{"at":"2026-09-30T20:3',
  );
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["src/web/server.ts", "--no-update"], {
    cwd: ROOT,
    // AI 열쇠는 빼고 띄운다 — 테스트가 밖으로 요청을 보내지 않게
    env: { ...process.env, LAW_DATA_DIR: DIR, PORT: String(port), ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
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

describe("검색 서버", () => {
  test("계산 API의 알 수 없는 참거짓 값과 중과 판단 누락은 입력 오류", async () => {
    const qs = [
      "/api/calc/cgt?asset=land&transferDate=2024-07-01&acquisitionDate=2014-07-01&transferPrice=1000000000&acquisitionPrice=500000000&oneHouse=maybe",
      "/api/calc/gift?giftDate=2024-07-01&value=200000000&relation=ascendant&recipientNonResident=maybe",
      "/api/calc/acq?acquisitionDate=2025-08-01&cause=purchase&property=house&value=500000000&exclusiveArea=84&houseCount=2&standardValue=300000000",
      "/api/calc/dividend?shareholder=individual&event=redemption&incomeDate=2025-07-01&domesticIssuer=maybe&basisReview=ordinary&factsConfirmed=1&cash=100&propertyValue=0&taxBasis=50",
    ];
    for (const url of qs) {
      const r = await get(url);
      assert.equal(r.status, 200, r.body);
      assert.equal(JSON.parse(r.body).reason, "invalid_input", url);
    }
  });
  test("의제배당은 금액이 있어도 적용 법령 자료가 없으면 계산을 보류한다", async()=>{
    const r=await get('/api/calc/dividend?shareholder=individual&event=redemption&incomeDate=2025-07-01&domesticIssuer=1&basisReview=ordinary&factsConfirmed=1&cash=150000000&propertyValue=0&taxBasis=100000000');
    assert.equal(r.status,200);const body=JSON.parse(r.body);assert.equal(body.reason,'article_missing');assert.equal(body.summary,undefined);assert.ok(body.resultId);
  });
  test("갱신 기록의 마지막 줄이 잘려 있어도 /api/status는 200", async () => {
    const r = await get("/api/status");
    assert.equal(r.status, 200, r.body);
    const s = JSON.parse(r.body);
    // 잘린 마지막 줄은 건너뛰고 그 앞의 온전한 기록을 쓴다
    assert.equal(s.lastUpdate?.at, "2026-09-29T20:30:00.000Z");
    assert.equal(typeof s.today, "string");
    assert.equal(s.updates.needsAttention, true);
  });

  test("세무일정: 날짜가 아닌 기간은 400 + 확인할 수 없음 (500 · 멈춤이 아니라)", async () => {
    const r = await get("/api/schedule?from=abc");
    assert.equal(r.status, 400, r.body);
    assert.equal(JSON.parse(r.body).status, "not_available");
    // 달 번호가 12를 넘는 기간은 예전에 서버 전체를 멈추게 했다
    const hang = await get("/api/schedule?from=2020-13-01&to=2021-13-01");
    assert.equal(hang.status, 400, hang.body);
    // 그래도 정상 요청은 계속 답한다
    assert.equal((await get("/api/status")).status, 200);
  });

  test("세무일정: 정상 기간은 200", async () => {
    const r = await get("/api/schedule?from=2026-10-01&to=2026-10-31");
    assert.equal(r.status, 200, r.body);
    assert.ok(Array.isArray(JSON.parse(r.body).deadlines));
  });

  test("검색 offset · 뜻 검색 limit이 음수여도 500이 나지 않는다", async () => {
    assert.equal((await get("/api/search?q=x&section=articles&offset=-3")).status, 200);
    assert.equal((await get("/api/meaning?q=x&limit=-5")).status, 200);
  });

  test("주민번호 모양 검색어는 어느 기록 파일에도 그대로 남지 않는다(search · misses · errors — 가린 뒤 적는다)", async () => {
    const secret = "900101-1234567";
    assert.equal((await get(`/api/search?q=${encodeURIComponent("홍길동 " + secret)}`)).status, 200);
    // 오류 기록도 주소를 가린 뒤 적는다 — 서버 오류를 내는 주소를 하나 부른다(세무일정의 깨진 날짜는 400이라 오류 기록이 아님 → 없는 조문 조회 400도 아님)
    await new Promise((r) => setTimeout(r, 300));
    const { readdirSync, readFileSync: rf } = await import("node:fs");
    const logs = path.join(DIR, "logs");
    for (const f of readdirSync(logs)) {
      const text = rf(path.join(logs, f), "utf8");
      assert.ok(!text.includes(secret), `${f}에 가리지 않은 번호가 남아 있다`);
    }
    const search = rf(path.join(logs, "search.jsonl"), "utf8");
    assert.ok(search.includes("[가림]"), "검색 기록에 가린 표시가 있어야 한다");
  });

  test("계산 응답에는 resultId · meta(동기화 시각 · 계산기 판 · 입력 해시)가 붙는다 — 자료 없는 서버라 결과 자체는 not_available", async () => {
    const r = await get("/api/calc/acq?acquisitionDate=2025-11-01&cause=purchase&property=land&value=100000000");
    assert.equal(r.status, 200, r.body);
    const j = JSON.parse(r.body);
    assert.match(j.resultId, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
    assert.equal(typeof j.meta.calcVersion, "string");
    assert.equal(typeof j.meta.inputHash, "string");
    assert.equal(j.status, "not_available");
  });

  test("경우 비교: 비교 틀 목록 · 빠진 입력은 invalid_input · 깨진 c는 400", async () => {
    const presets = JSON.parse((await get("/api/compare/presets")).body);
    assert.ok(presets.items.length >= 3);
    assert.ok(presets.items.every((x: any) => !("build" in x) && Array.isArray(x.shared)));
    const r = JSON.parse((await get("/api/compare/cases?preset=gift-vs-sale&value=abc")).body);
    assert.equal(r.status, "not_available");
    assert.equal(r.reason, "invalid_input");
    assert.equal((await get("/api/compare/cases?c=%%%")).status, 400);
    assert.equal((await get("/api/compare/cases?preset=없는틀")).status, 200);
  });

  test("피드백: GET은 대상 필수 · 머리글 없는 POST는 403 · 단추 POST는 recorded, 사건 파일에 설명 글이 없다", async () => {
    assert.equal((await get("/api/feedback")).status, 400);
    const noHeader = await fetch(base + "/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(5000) });
    assert.equal(noHeader.status, 403);
    const post = (body: unknown) => fetch(base + "/api/feedback", { method: "POST", headers: { "content-type": "application/json", "x-sebeop-ui": "1", "x-sebeop-sid": "abcd1234" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    assert.equal((await post({ targetKind: "calc", target: "x", vote: "maybe" })).status, 400);
    const ok = await post({ targetKind: "calc", target: "20261011-000000-abcdef", vote: "wrong", issue: "세율", scope: "취득세율", expected: 1000, text: "설명 900101-1234567 끝" });
    assert.equal(ok.status, 200);
    const j = await ok.json();
    assert.equal(j.status, "recorded");
    assert.equal(j.counts.wrong, 1);
    const again = JSON.parse((await get("/api/feedback?target=20261011-000000-abcdef")).body);
    assert.equal(again.counts.wrong, 1);
    // 장기 보존 사건 파일에는 자유 글 · 번호가 없고, 자유 글 파일에는 번호가 가려져 있다
    await new Promise((r) => setTimeout(r, 300));
    const { readdirSync, readFileSync: rf, existsSync: ex } = await import("node:fs");
    const evDir = path.join(DIR, "events");
    const evText = readdirSync(evDir).filter((f) => f.endsWith(".jsonl")).map((f) => rf(path.join(evDir, f), "utf8")).join("\n");
    assert.ok(evText.includes('"kind":"feedback"'));
    assert.ok(!evText.includes("설명 900101"), "사건 파일에 자유 글이 들어갔다");
    const textDir = path.join(DIR, "events-text");
    assert.ok(ex(textDir));
    const t = readdirSync(textDir).map((f) => rf(path.join(textDir, f), "utf8")).join("\n");
    assert.ok(t.includes("[가림]") && !t.includes("900101-1234567"));
  });

  test("문서 조회: 상속 속성 이름을 자료 종류로 주면 invalid_input", async () => {
    const r = await get("/api/doc?src=constructor&id=1");
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).reason, "invalid_input");
  });

  // AI 요청은 돈이 든다: 링크 · 미리 읽기(GET/HEAD) · 다른 사이트의 폼(머리글 없음)으로는 불리지 않는다
  test("AI: GET · HEAD는 405 — 주소만으로는 AI를 부르지 않는다", async () => {
    for (const p of ["/api/ai/search?q=이월결손금", "/api/ai/case?src=ttSpecialDecc&id=1"]) {
      assert.equal((await get(p)).status, 405, p);
      assert.equal((await fetch(base + p, { method: "HEAD", signal: AbortSignal.timeout(5000) })).status, 405, p);
    }
  });

  test("AI: 화면 머리글 없는 POST(다른 사이트의 폼)는 403", async () => {
    const r = await fetch(base + "/api/ai/search", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "q=x", signal: AbortSignal.timeout(5000) });
    assert.equal(r.status, 403);
  });

  test("AI: 단추가 보내는 요청(POST + 머리글)은 받는다 — 열쇠가 없으면 no_key", async () => {
    const post = (p: string, body: string) =>
      fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "x-sebeop-ai": "1" }, body, signal: AbortSignal.timeout(5000) });
    const r = await post("/api/ai/search", JSON.stringify({ q: "이월결손금" }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).reason, "no_key");
    assert.equal((await post("/api/ai/search", "{깨진")).status, 400);
    assert.equal((await post("/api/ai/nothing", "{}")).status, 404);
  });

  test("정적 화면(index.html · assets)은 ETag로 재검증(304)하고 API는 no-store", async () => {
    const home = await fetch(base + "/", { signal: AbortSignal.timeout(5000) });
    assert.equal(home.status, 200); assert.match(home.headers.get("cache-control")!, /no-cache/);
    const etag = home.headers.get("etag"); assert.ok(etag); assert.match(await home.text(), /activity-ui\.js/);
    const again = await fetch(base + "/", { headers: { "if-none-match": etag! }, signal: AbortSignal.timeout(5000) });
    assert.equal(again.status, 304);
    const js = await fetch(base + "/assets/activity-ui.js", { signal: AbortSignal.timeout(5000) });
    assert.equal(js.status, 200); assert.ok(js.headers.get("etag")); assert.match(js.headers.get("content-type")!, /javascript/); assert.match(await js.text(), /withholdingView/);
    const api = await fetch(base + "/api/status", { signal: AbortSignal.timeout(5000) });
    assert.equal(api.headers.get("cache-control"), "no-store"); assert.equal(api.headers.get("etag"), null);
  });
});

describe("자주 찾는 조문", () => {
  test("search.jsonl이 커도 끝 8MB만 읽어 최근 60일 라벨을 센다(통째로 읽지 않는다)", async () => {
    const { writeFileSync: wf, mkdirSync: md } = await import("node:fs");
    md(path.join(DIR, "logs"), { recursive: true });
    const now = new Date().toISOString();
    const line = (label: string, i: number) => JSON.stringify({ at: now, q: `가상 ${i}`, type: "keyword", misses: 0, label });
    const head = Array.from({ length: 3 }, (_, i) => line("머리에만 있는 라벨", i));
    const filler = Array.from({ length: 48_000 }, (_, i) => JSON.stringify({ at: now, q: `가상 채움 ${i} ${"x".repeat(150)}`, type: "keyword", misses: 0 }));
    const tail = Array.from({ length: 3 }, (_, i) => line("소득세법 제45조", i));
    wf(path.join(DIR, "logs", "search.jsonl"), [...head, ...filler, ...tail].join("\n") + "\n");
    const t = Date.now();
    const r = await get("/api/popular");
    assert.equal(r.status, 200, r.body);
    const items = JSON.parse(r.body).items as { label: string; n: number }[];
    assert.equal(items.find((x) => x.label === "소득세법 제45조")?.n, 3);
    assert.equal(items.some((x) => x.label === "머리에만 있는 라벨"), false, "8MB 밖의 머리는 읽지 않는다");
    assert.ok(Date.now() - t < 3000);
  });
});
