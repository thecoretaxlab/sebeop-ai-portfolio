// 실제 HTTP로 선불 계정의 요금 경로를 본다: 최소 잔액 전 거절(횟수 미차감) · 한도 거절 사유 · 내부 예산 면제 · 장부 손상 시 상태 화면.
// 가상 계정 · 빈 자료 · 닫힌 포트의 가짜 API 주소만 쓴다 — 유료 호출은 없다.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { addUser, updateAccount } from "../src/web/auth.ts";
import { BILLING_POLICY } from "../src/billing/wallet.ts";
import { MODELS } from "../src/answer/config.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
describe("선불 요금 HTTP", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-billing-http-"));
  const password = "fictional-test-password";
  let child: ChildProcess, base = "", owner = "", guest = "";
  const req = (p: string, cookie = "", init: RequestInit = {}) => fetch(base + p, { redirect: "manual", signal: AbortSignal.timeout(15000), ...init, headers: { cookie, ...init.headers } });
  const post = (p: string, cookie: string, body: unknown, header = "x-sebeop-ui") => req(p, cookie, { method: "POST", headers: { "content-type": "application/json", [header]: "1" }, body: JSON.stringify(body) });
  const json = async (r: Response) => ({ status: r.status, body: await r.json() as any });
  const login = async (name: string) => { const r = await req("/login", "", { method: "POST", body: new URLSearchParams({ name, password }) }); assert.equal(r.status, 302); return r.headers.get("set-cookie")!.split(";")[0]; };
  const ledgerFile = path.join(dir, "billing", "ledger.sqlite");
  const readLedger = () => { const db = new DatabaseSync(ledgerFile); try { return String(db.prepare("SELECT json FROM wallet_state WHERE id=1").get()!.json); } finally { db.close(); } };
  const writeLedger = (s: string) => { const db = new DatabaseSync(ledgerFile); try { db.prepare("UPDATE wallet_state SET json=? WHERE id=1").run(s); } finally { db.close(); } };
  before(async () => {
    await addUser(dir, "owner", password, "admin"); await addUser(dir, "guest", password, "ext"); await updateAccount(dir, "guest", password, undefined, true);
    // 내부 원가 예산(기본 30,000원 ≈ 21.4달러)을 이미 넘긴 내부 사용 기록
    mkdirSync(path.join(dir, "logs"), { recursive: true });
    writeFileSync(path.join(dir, "logs", "ai-usage.jsonl"), JSON.stringify({ at: new Date().toISOString(), kind: "answer", model: MODELS.default, input: 1, output: 1, usd: 30 }) + "\n");
    const port = await new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const port = (s.address() as { port: number }).port; s.close(() => resolve(port)); }); });
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["src/web/server.ts", "--no-update"], { cwd: ROOT, env: { ...process.env, LAW_DATA_DIR: dir, PORT: String(port), AUTH: "on", SEMANTIC: "off", EVENTS: "on", ANTHROPIC_API_KEY: "fictional-local-only", ANTHROPIC_BASE_URL: "http://127.0.0.1:9" }, stdio: ["ignore", "pipe", "pipe"] });
    let log = ""; child.stdout!.on("data", (s) => log += s); child.stderr!.on("data", (s) => log += s);
    for (let i = 0; i < 150; i++) { if (/세법 검색 서버/.test(log)) break; if (child.exitCode !== null) throw Error(log); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(log, /세법 검색 서버/);
    owner = await login("owner"); guest = await login("guest");
    const deposit = { action: "payment", name: "guest", amount: BILLING_POLICY.monthlyKrw + 2000, reference: "FICTIONAL-HTTP-1", month: true, key: "http_payment_0001", confirmed: true };
    assert.equal((await post("/api/admin/billing", owner, deposit)).status, 409);
    assert.equal((await post("/api/admin/billing", owner, { ...deposit, policyVersion: BILLING_POLICY.version })).status, 200);
    assert.equal((await json(await post("/api/admin/billing", owner, deposit))).body.duplicate, true);
    assert.equal((await post("/api/billing", guest, { accept: true, version: BILLING_POLICY.version })).status, 200);
  });
  after(() => child?.kill());

  test("잔액 2,000원: 질문 · AI 검색은 첫 호출 예약 상한에 못 미쳐 시작 전에 거절하고 횟수를 차감하지 않는다", async () => {
    const ask = await json(await post("/api/ask", guest, { question: "가상 질문" }, "x-sebeop-ai"));
    assert.equal(ask.status, 200); assert.equal(ask.body.status, "not_available"); assert.equal(ask.body.reason, "over_budget"); assert.match(ask.body.message, /최소 [\d,]+원/); assert.equal(ask.body.id, undefined);
    const deep = await json(await post("/api/ask", guest, { question: "가상 질문", deep: true }, "x-sebeop-ai"));
    const need = (m: string) => Number(m.match(/최소 ([\d,]+)원/)![1].replaceAll(",", ""));
    assert.ok(need(deep.body.message) > need(ask.body.message)); // 심층 모델은 더 큰 최소액
    // AI 검색의 최소액은 수백 원 — 환불로 잔액을 200원으로 줄이면 검색도 시작 전에 거절
    assert.equal((await post("/api/admin/billing", owner, { action: "refund", name: "guest", amount: 1800, reference: "FICTIONAL-REFUND-1", key: "http_refund_00001", confirmed: true })).status, 200);
    const search = await json(await post("/api/ai/search", guest, { q: "이월결손금" }, "x-sebeop-ai"));
    assert.equal(search.status, 402); assert.equal(search.body.reason, "over_budget"); assert.match(search.body.message, /최소/);
    const account = await json(await req("/api/account", guest));
    assert.deepEqual(account.body.quota.used, { questions: 0, summaries: 0 }); assert.equal(account.body.billing.available, 200);
    assert.equal((await json(await req("/api/ask/list", guest))).body.items.length, 0); // 실패 기록도 남기지 않는다
  });

  test("선불 계정은 서비스 전체 예산이 바닥나도 AI가 켜져 있고, 내부 계정만 막힌다", async () => {
    const g = await json(await req("/api/status", guest)); assert.equal(g.body.ai.on, true); assert.equal(g.body.billing.mode, "prepaid");
    const o = await json(await req("/api/status", owner)); assert.equal(o.body.ai.on, false); assert.equal(o.body.ai.reason, "over_budget"); assert.equal(o.body.billing.mode, "internal");
  });

  test("충전 뒤 AI 검색은 예산 게이트를 지나 유료 호출 직전까지 가고(입력량 확인 실패는 ai_failed), 횟수 한도 거절은 429 over_budget으로 돌려준다", async () => {
    assert.equal((await post("/api/admin/billing", owner, { action: "payment", name: "guest", amount: 20000, reference: "FICTIONAL-HTTP-2", month: false, key: "http_payment_0002", confirmed: true })).status, 200);
    const r = await json(await post("/api/ai/search", guest, { q: "이월결손금" }, "x-sebeop-ai"));
    assert.equal(r.status, 200); assert.equal(r.body.reason, "ai_failed"); assert.match(r.body.message, /입력량/); // 닫힌 포트 — 유료 생성 호출 전 단계에서 멈춤
    assert.equal(r.body.billing.available, 20200); assert.equal(r.body.chargedKrw, 0);
    assert.equal((await json(await req("/api/account", guest))).body.quota.used.summaries, 1);
    assert.equal((await post("/api/admin/users", owner, { action: "limits", name: "guest", questions: 20, summaries: 1 })).status, 200);
    const limited = await json(await post("/api/ai/search", guest, { q: "이월결손금" }, "x-sebeop-ai"));
    assert.equal(limited.status, 429); assert.equal(limited.body.reason, "over_budget"); assert.match(limited.body.message, /한도\(1회\)/);
    const caseLimited = await json(await post("/api/ai/case", guest, { src: "ttSpecialDecc", id: "1" }, "x-sebeop-ai"));
    assert.equal(caseLimited.body.reason, "not_found"); // 자료가 없는 서버 — 저장본 확인 뒤에야 한도를 본다
  });

  test("장부가 깨져도 /api/status와 관리자 계정 목록은 200이며 billing 칸에 오류를 적고, 복구하면 바로 돌아온다", async () => {
    const good = readLedger(); writeLedger("{broken");
    try {
      for (const cookie of [owner, guest]) { const s = await json(await req("/api/status", cookie)); assert.equal(s.status, 200); assert.equal(s.body.billing.mode, "unknown"); assert.match(s.body.billing.error, /장부/); }
      const users = await json(await req("/api/admin/users", owner)); assert.equal(users.status, 200);
      assert.equal(users.body.items.find((u: any) => u.name === "guest").billing.mode, "unknown");
      // 선불 계정의 새 유료 요청은 그대로 막힌다
      assert.equal((await post("/api/ask", guest, { question: "가상 질문" }, "x-sebeop-ai")).status, 503);
    } finally { writeLedger(good); }
    const s = await json(await req("/api/status", guest)); assert.equal(s.body.billing.mode, "prepaid"); assert.equal(s.body.billing.available, 20200);
  });
});
