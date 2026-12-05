// 실제 HTTP 인증·권한·기록 분리 검사. 가상 계정과 빈 자료만 사용하며 외부 AI 호출 없음.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { addUser, setRole } from "../src/web/auth.ts";
import { BILLING_POLICY } from '../src/billing/wallet.ts';
import { DatabaseSync } from 'node:sqlite';
const ROOT = path.resolve(import.meta.dirname, "..");
describe("관리자·초대 계정 통합", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-admin-http-"));
  const password = "fictional-test-password";
  let child: ChildProcess, base = "", owner = "", staff = "", guest = "", temporaryPassword = "", resultId = "";
  const req = (p: string, cookie = "", init: RequestInit = {}) => fetch(base + p, { redirect: "manual", signal: AbortSignal.timeout(8000), ...init, headers: { cookie, ...init.headers } });
  const post = (p: string, cookie: string, body: unknown, extra: Record<string, string> = {}) => req(p, cookie, { method: "POST", headers: { "content-type": "application/json", "x-sebeop-ui": "1", ...extra }, body: JSON.stringify(body) });
  const login = async (name: string, pass: string) => {
    const r = await req("/login", "", { method: "POST", body: new URLSearchParams({ name, password: pass }) });
    assert.equal(r.status, 302); return { cookie: r.headers.get("set-cookie")!.split(";")[0], location: r.headers.get("location") };
  };
  before(async () => {
    await addUser(dir, "owner", password, "admin"); await addUser(dir, "staff", password);
    const port = await new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const port = (s.address() as { port: number }).port; s.close(() => resolve(port)); }); });
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["src/web/server.ts", "--no-update"], { cwd: ROOT, env: { ...process.env, LAW_DATA_DIR: dir, PORT: String(port), AUTH: "on", SEMANTIC: "off", ANTHROPIC_API_KEY: "", EVENTS: "on" }, stdio: ["ignore", "pipe", "pipe"] });
    let log = ""; child.stdout!.on("data", (s) => log += s); child.stderr!.on("data", (s) => log += s);
    for (let i = 0; i < 120; i++) { if (/세법 검색 서버/.test(log)) break; if (child.exitCode !== null) throw Error(log); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(log, /세법 검색 서버/); owner = (await login("owner", password)).cookie; staff = (await login("staff", password)).cookie;
  });
  after(() => child?.kill());
  test("관리자만 화면·계정 목록·기록·검수를 사용할 수 있으며 인증 자료를 응답하지 않는다", async () => {
    for (const p of ["/admin", "/api/admin/users", "/api/admin/activity", "/api/admin/activity?id=20261001-000000-aaaaaa"]) assert.equal((await req(p, staff)).status, 403, p);
    assert.equal((await req("/api/admin/users")).status, 401);
    assert.equal((await post("/api/admin/review", staff, {})).status, 403);
    const r = await req("/api/admin/users", owner); assert.equal(r.status, 200); assert.equal(r.headers.get("cache-control"), "no-store");
    const data = await r.text(); assert.ok(!data.includes('"salt"')); assert.ok(!data.includes('"hash"')); assert.ok(!data.includes(password));
  });
  test("다른 사이트 요청과 사용자 정의 머리글 없는 계정 변경을 거부한다", async () => {
    assert.equal((await post("/api/admin/users", owner, {}, { origin: "https://example.com" })).status, 403);
    assert.equal((await post("/api/admin/users", owner, {}, { "x-sebeop-ui": "" })).status, 403);
  });
  test("관리자가 발급한 임시 계정은 설정 전 모든 서비스 API가 막힌다", async () => {
    const r = await post("/api/admin/users", owner, { action: "create", name: "tax_guest", displayName: "가상 외부 세무사", firm: "시험용" });
    assert.equal(r.status, 200); const data = await r.json(); temporaryPassword = data.temporaryPassword;
    const g = await login("tax_guest", temporaryPassword); guest = g.cookie; assert.equal(g.location, "/account");
    for (const p of ["/api/status", "/api/ask/list", "/api/calc/gift", "/api/activity"]) assert.equal((await req(p, guest)).status, 403);
    assert.equal((await req("/account", guest)).status, 200);
    assert.equal((await req("/assets/activity.css", guest)).status, 200);
    assert.equal((await post("/api/account", guest, { currentPassword: temporaryPassword, newPassword: password })).status, 400);
    const done = await post("/api/account", guest, { currentPassword: temporaryPassword, newPassword: password, acceptNotice: true });
    assert.equal(done.status, 200); const old = guest; guest = done.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await req("/api/status", old)).status, 401); assert.equal((await req("/api/status", guest)).status, 200);
    assert.equal((await req("/api/admin/users", guest)).status, 403);
    // 초대 외부 계정은 월 이용료 등록과 요금 안내 확인 전 새 검색·계산을 시작할 수 없다.
    assert.equal((await req('/api/search?q=소득세법',guest)).status,402);
    assert.equal((await post('/api/admin/billing',staff,{action:'payment'})).status,403);
    const payment={action:'payment',name:'tax_guest',amount:29900,policyVersion:BILLING_POLICY.version,reference:'FICTIONAL-001',month:true,key:'test_payment_001',confirmed:true};
    assert.equal((await post('/api/admin/billing',owner,payment,{origin:'https://example.com'})).status,403);
    assert.equal((await post('/api/admin/billing',owner,payment)).status,200);
    assert.equal((await post('/api/admin/billing',owner,payment)).status,200);
    assert.equal((await req('/api/calc/gift',guest)).status,402);
    const bill=await(await req('/api/billing?user=staff',guest)).json();assert.equal(bill.balance,20000);
    assert.equal((await req('/api/admin/billing?user=tax_guest',staff)).status,403);
    assert.equal((await req('/api/admin/billing?user=tax_guest&format=csv',staff)).status,403);
    const csv=await req('/api/billing?user=staff&format=csv',guest);assert.equal(csv.status,200);assert.match(csv.headers.get('content-type')!,/text\/csv/);assert.match(csv.headers.get('content-disposition')!,/attachment/);
    const csvText=await csv.text();assert.match(csvText,/tax_guest/);assert.ok(!csvText.includes('"staff"'));assert.match(csvText,/-9900,20000/);
    const adminCsv=await(await req('/api/admin/billing?user=tax_guest&format=csv',owner)).text();assert.equal(adminCsv,csvText);
    assert.equal((await req('/api/billing?before=missing',guest)).status,400);
    assert.equal((await post('/api/billing',guest,{accept:true,version:bill.policy.version})).status,200);
  });
  test("계산 순간의 결과를 저장해 관리자에게 제공하며 다른 일반 이용자는 접근할 수 없다", async () => {
    const calc = await (await req("/api/calc/gift?value=100000000&giftDate=2026-10-12", guest)).json();
    assert.ok(calc.resultId); assert.equal(calc.historySaved, true); resultId = calc.resultId;
    const d = await (await req(`/api/admin/activity?id=${resultId}`, owner)).json();
    assert.equal(d.user.name, "tax_guest"); assert.equal(d.originalAvailable, true); assert.equal(d.original.result.status, calc.status);
    assert.equal((await req(`/api/admin/activity?id=${resultId}`, staff)).status, 403);
    assert.equal((await req(`/api/feedback?target=${resultId}`, staff)).status, 404);
    assert.equal((await post("/api/feedback", staff, { target: resultId, targetKind: "calc", vote: "wrong" })).status, 404);
    assert.equal((await req(`/api/feedback?target=${resultId}`, guest)).status, 200);
    const r = await post("/api/admin/review", owner, { id: resultId, verdict: "needs_fix", note: "가상 검수 의견", tags: ["공제"] }); assert.equal(r.status, 200);
    const list = await (await req("/api/admin/activity?user=tax_guest", owner)).json();
    assert.equal(list.items[0].review, "needs_fix"); assert.ok(list.items.every((x: any) => x.user.name === "tax_guest"));
  });
  test("본인 이력은 로그인·소유자를 확인하고 관리자 메모와 다른 계정 원본을 반환하지 않는다",async()=>{
    assert.equal((await req('/api/activity')).status,401);
    assert.equal((await req('/history',staff)).status,200);
    for(const p of ['/assets/activity-ui.js','/assets/activity.css'])assert.equal((await req(p,staff)).status,200);
    const own=await(await req('/api/activity?user=staff&category=calc',guest)).json();assert.ok(own.items.some((x:any)=>x.id===resultId));assert.ok(own.items.every((x:any)=>x.user.name==='tax_guest'));assert.equal('byUser' in own,false);
    const detail=await(await req('/api/activity?id='+resultId,guest)).json();assert.equal(detail.originalAvailable,true);assert.equal('review' in detail,false);assert.ok(!JSON.stringify(detail).includes('가상 검수 의견'));
    for(const cookie of [staff,owner])assert.equal((await req('/api/activity?id='+resultId,cookie)).status,404);
    const spoof=await(await req('/api/activity?user=tax_guest',staff)).json();assert.ok(spoof.items.every((x:any)=>x.user.name==='staff'));
    assert.equal((await post('/api/activity',guest,{id:resultId})).status,404);
  });
  test('월 이용 기간 만료 후 새 계산·질문은 차단하지만 본인 저장 원본·잔액은 계속 읽는다',async()=>{
    const db=new DatabaseSync(path.join(dir,'billing','ledger.sqlite'));const s=JSON.parse(String(db.prepare('SELECT json FROM wallet_state WHERE id=1').get()!.json));s.accounts.tax_guest.paidThrough='2025-01-01T00:00:00Z';db.prepare('UPDATE wallet_state SET json=? WHERE id=1').run(JSON.stringify(s));db.close();
    assert.equal((await req('/api/calc/gift?value=100000000&giftDate=2026-10-12',guest)).status,402);
    assert.equal((await post('/api/ask',guest,{question:'가상 질문'})).status,402);
    for(const p of ['/history','/api/activity?id='+resultId,'/api/ask/list','/account','/api/billing'])assert.equal((await req(p,guest)).status,200,p);
    const b=await(await req('/api/billing',guest)).json();assert.equal(b.balance,20000);assert.equal(b.active,false);
  });
  test("정지는 기존 세션에도 즉시 적용되며 재허용 후 옛 쿠키는 쓸 수 없다", async () => {
    assert.equal((await post("/api/admin/users", owner, { action: "disable", name: "tax_guest" })).status, 200);
    assert.equal((await req("/api/status", guest)).status, 401);
    assert.equal((await post("/api/admin/users", owner, { action: "enable", name: "tax_guest" })).status, 200);
    assert.equal((await req("/api/status", guest)).status, 401);
    guest = (await login("tax_guest", password)).cookie; assert.equal((await req("/api/status", guest)).status, 200);
    const reset = await post("/api/admin/users", owner, { action: "reset", name: "tax_guest" }); assert.equal(reset.status, 200);
    assert.equal((await req("/api/status", guest)).status, 401);
    const audit = readFileSync(path.join(dir, "auth/admin-audit.jsonl"), "utf8");
    assert.ok(audit.includes('"view_record"')); assert.ok(audit.includes('"disable"')); assert.ok(!audit.includes(password)); assert.ok(!audit.includes(temporaryPassword));
  });
  test("사용 한도는 관리자만 변경하고 본인 화면에 적용되며 백업 정보도 관리자 전용이다", async () => {
    assert.equal((await post("/api/admin/users", staff, { action: "limits", name: "staff", questions: 999, summaries: 999 })).status, 403);
    assert.equal((await post("/api/admin/users", owner, { action: "limits", name: "staff", questions: 0, summaries: 2 })).status, 200);
    const own = await (await req("/api/account", staff)).json(); assert.equal(own.quota.limits.questions, 0); assert.equal(own.quota.limits.summaries, 2);
    assert.equal((await req("/api/admin/operations", staff)).status, 403);
    const operations = await req("/api/admin/operations", owner);
    assert.equal(operations.status, 200);
    const health = (await operations.json()).updates;
    assert.equal(health.sources.length, 9); assert.equal(health.needsAttention, true);
  });
  test("로그인 제한은 계정 이름별 — 한 계정이 여러 번 틀려도 같은 곳의 다른 계정은 들어오고, 그 계정은 맞는 비밀번호로도 잠시 막힌다", async () => {
    await addUser(dir, "lock_target", password);
    const attempt = (name: string, pass: string) => req("/login", "", { method: "POST", body: new URLSearchParams({ name, password: pass }) });
    for (let i = 0; i < 5; i++) assert.equal((await attempt("lock_target", `wrong-${i}`)).status, 401);
    assert.equal((await attempt("lock_target", password)).status, 429);
    assert.equal((await attempt("owner", password)).status, 302, "같은 IP의 다른 계정은 막지 않는다");
    assert.equal((await attempt("staff", password)).status, 302);
  });
  test("정적 자산은 한 곳에서 ETag 재검증(304)으로 제공하고 API 응답은 no-store", async () => {
    const js = await req("/assets/activity-ui.js", staff);
    assert.equal(js.status, 200); assert.match(js.headers.get("cache-control")!, /no-cache/); const etag = js.headers.get("etag"); assert.ok(etag); await js.text();
    assert.equal((await req("/assets/activity-ui.js", staff, { headers: { "if-none-match": etag! } })).status, 304);
    const css = await req("/assets/activity.css", staff); assert.equal(css.status, 200); assert.match(css.headers.get("content-type")!, /text\/css/); await css.text();
    const bill = await req("/assets/billing-ui.js", staff); assert.equal(bill.status, 200); assert.match(bill.headers.get("content-type")!, /javascript/); await bill.text();
    assert.equal((await req("/assets/activity.css")).status, 302, "로그인 없이는 자산도 로그인 화면으로");
    assert.equal((await req("/api/status", staff)).headers.get("cache-control"), "no-store");
    assert.equal((await req("/api/activity?limit=1", staff)).headers.get("cache-control"), "no-store");
  });
  test("이미 로그인했더라도 관리자 권한 해제는 다음 요청부터 반영한다", async () => {
    await addUser(dir, "second_admin", password, "admin"); await setRole(dir, "owner", "staff");
    assert.equal((await req("/api/admin/users", owner)).status, 403);
    assert.equal((await (await req("/api/status", owner)).json()).role, "staff");
  });
});
