import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createActivity } from "../src/web/activity.ts";
import { addUser } from "../src/web/auth.ts";
import { createEvents } from "../src/web/events.ts";
import type { AskRecord } from "../src/web/ask.ts";

async function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-activity-"));
  await addUser(dir, "owner", "test-password", "admin"); await addUser(dir, "tax_a", "test-password"); await addUser(dir, "tax_b", "test-password");
  const events = createEvents({ dir, enabled: true, syncedAt: () => "2026-10-01" });
  const gets: string[] = [];
  const activity = createActivity(dir, events, { get: async (u, id) => { gets.push(u); return { status: "not_available", reason: "not_found", message: id }; } });
  const record = (name: string, kind: "calc" | "ask" = "calc") => events.record({ kind, actor: events.actorOf(name), via: "api", outcome: { status: "found" }, payload: { calc: "gift", input: { value: 123 } }, ...(kind === "ask" && { link: { askId: "20261001-000000-aaaaaa" } }) });
  return { dir, activity, events, gets, record };
}
test("원본은 계산 당시 값으로 고정되며 개인정보 번호를 가린다", async () => {
  const { activity, record } = await fixture(); const id = await record("tax_a");
  assert.equal(await activity.capture(id, "calc", { note: "010-1234-5678" }, { summary: { total: 123 } }), true);
  assert.equal(await activity.capture(id, "calc", {}, { summary: { total: 999 } }), false);
  const d = await activity.detail(id); assert.equal(d.originalAvailable, true);
  assert.match(JSON.stringify(d.original), /123/); assert.ok(!JSON.stringify(d.original).includes("010-1234-5678"));
  assert.ok(!JSON.stringify(d.original).includes("999"));
  const old = await activity.detail(await record("tax_a")); assert.equal(old.originalAvailable, false);
});
test("이용자 필터·페이지·집계를 분리하고 질문은 해당 소유자 폴더에서만 읽는다", async () => {
  const { activity, record, gets } = await fixture();
  for (let i = 0; i < 5; i++) await record("tax_a");
  await record("tax_b"); const ask = await record("tax_b", "ask");
  const first = await activity.list(new URLSearchParams({ user: "tax_a", limit: "2" }));
  assert.equal(first.summary.count, 5); assert.equal(first.items.length, 2); assert.ok(first.next);
  const second = await activity.list(new URLSearchParams({ user: "tax_a", limit: "2", before: first.next! }));
  assert.equal(second.items.length, 2); assert.ok(second.items.every((e) => !first.items.some((f) => f.id === e.id)));
  assert.ok(first.items.every((e) => e.user?.name === "tax_a"));
  await activity.detail(ask); assert.deepEqual(gets, ["tax_b"]);
  await assert.rejects(activity.list(new URLSearchParams({ user: "unknown" })));
  await assert.rejects(activity.detail("../../auth/users"));
});
test("검수 상태·의견을 저장하며 가림 처리된 사건은 상세·목록·원본 열람에서 빠진다", async () => {
  const { dir, activity, record, events } = await fixture(); const id = await record("tax_a");
  await activity.capture(id, "calc", {}, { total: 1 });
  await activity.review("owner", id, "needs_fix", "공제 확인 필요", ["공제"]);
  const detail = await activity.detail(id); assert.ok(detail.review); assert.equal(detail.review.verdict, "needs_fix"); assert.equal(detail.review.text, "공제 확인 필요"); assert.deepEqual(detail.review.tags, ["공제"]);
  await assert.rejects(activity.review("owner", id, "automatic", "", []));
  // 분류는 정해진 목록에서만 — 자유 글(사람 이름이 될 수 있다)은 장기 장부 payload에 남지 않는다. 그 밖의 분류는 의견 글로.
  await assert.rejects(activity.review("owner", id, "needs_fix", "", ["홍길동"]), /분류/);
  await assert.rejects(activity.review("owner", id, "needs_fix", "", ["세율", "공제", "기한", "시행본", "인용", "쟁점누락"]), /분류/);
  const { readdirSync, readFileSync } = await import("node:fs");
  const ledger = readdirSync(path.join(dir, "events")).filter((f) => f.endsWith(".jsonl")).map((f) => readFileSync(path.join(dir, "events", f), "utf8")).join("\n");
  assert.ok(!ledger.includes("홍길동")); assert.ok(!ledger.includes("공제 확인 필요"), "의견 글은 장부에 없다");
  await events.record({ kind: "redact", actor: events.actorOf("owner"), via: "api", outcome: { status: "found" }, payload: {}, link: { target: id } });
  await assert.rejects(activity.detail(id)); assert.equal((await activity.list(new URLSearchParams())).summary.count, 0);
});

test("본인 목록과 원본은 세션 소유자로 고정하고 관리자 검토 의견은 내보내지 않는다", async () => {
  const {activity,record,events}=await fixture();const mine=await record('tax_a'),other=await record('tax_b');
  await activity.capture(mine,'calc',{value:123},{summary:{total:123}});
  await activity.review('owner',mine,'needs_fix','관리자 내부 검토 메모',['기타']);
  const page=await activity.list(new URLSearchParams({user:'tax_b',review:'verified'}),'tax_a');
  assert.equal(page.summary.count,1);assert.equal(page.items[0].id,mine);assert.equal('review' in page.items[0],false);assert.equal('byUser' in page,false);
  const detail=await activity.detail(mine,'tax_a');assert.ok(detail.original);assert.equal('review' in detail,false);assert.ok(!JSON.stringify(detail).includes('관리자 내부'));
  await assert.rejects(activity.detail(other,'tax_a'),/열람할 수 없는/);
  await assert.rejects(activity.detail(other,'owner'),/열람할 수 없는/);
  const feedback=await events.record({kind:'feedback',actor:events.actorOf('tax_a'),via:'api',payload:{verdict:'wrong'},outcome:{status:'found'},link:{target:other,targetKind:'calc'}});
  assert.equal((await activity.detail(feedback,'tax_a')).target,undefined);
});

test("분류·계산기·검토 필터를 페이지 나누기 전에 적용하고 평가와 관리자 확인을 구분한다",async()=>{
  const {activity,record,events}=await fixture();const ids=[];
  for(let i=0;i<3;i++){const id=await record('tax_a');ids.push(id);await events.record({kind:'feedback',actor:events.actorOf('tax_a'),via:'api',payload:{verdict:'wrong'},outcome:{status:'found'},link:{target:id,targetKind:'calc'}});}
  await activity.review('owner',ids[0],'verified','근거 대조 완료',[]);
  await events.record({kind:'calc',actor:events.actorOf('tax_b'),via:'api',payload:{calc:'dividend'},outcome:{status:'found'}});
  await events.record({kind:'search',actor:events.actorOf('tax_a'),via:'api',payload:{},outcome:{status:'found'}},'소득세법 55조');
  const p=new URLSearchParams({category:'calc',calc:'gift',review:'attention',limit:'1'}),a=await activity.list(p);
  assert.equal(a.summary.count,2);assert.equal(a.items.length,1);assert.ok(a.next);assert.equal(a.items[0].feedback.wrong,1);assert.equal(a.items[0].review,'pending');
  p.set('before',a.next);const b=await activity.list(p);assert.equal(b.summary.count,2);assert.equal(b.items.length,1);assert.notEqual(a.items[0].id,b.items[0].id);
  const lookup=await activity.list(new URLSearchParams({category:'lookup'}));assert.equal(lookup.summary.count,1);assert.equal(lookup.items[0].review,null);assert.equal(lookup.items[0].preview,'소득세법 55조');
  assert.equal((await activity.list(new URLSearchParams({calc:'dividend'}))).summary.count,1);
  await assert.rejects(activity.list(new URLSearchParams({category:'unknown'})));
});

test("질문 평가는 질문 ID로 연결되고 본인 평가에서 원래 질문 기록을 열 수 있다",async()=>{
  const {activity,record,events}=await fixture();const id=await record('tax_a','ask');
  const feedback=await events.record({kind:'feedback',actor:events.actorOf('tax_a'),via:'api',payload:{verdict:'unsure'},outcome:{status:'found'},link:{target:'20261001-000000-aaaaaa',targetKind:'ask'}});
  const page=await activity.list(new URLSearchParams({category:'ask',review:'attention'}));assert.equal(page.summary.count,1);assert.equal(page.items[0].id,id);assert.equal(page.items[0].feedback.unsure,1);
  assert.equal((await activity.detail(feedback,'tax_a')).target?.id,id);
});
test("기록을 끄면 계산 원본도 저장하지 않으며 검수 성공으로 응답하지 않는다", async () => {
  const { dir } = await fixture();
  const events = createEvents({ dir, enabled: false, syncedAt: () => "" });
  const activity = createActivity(dir, events, { get: async () => ({ status: "not_available", reason: "not_found", message: "" }) });
  const id = await events.record({ kind: "calc", actor: "local", via: "api", outcome: { status: "found" }, payload: {} });
  assert.equal(await activity.capture(id, "calc", {}, {}), false);
  assert.equal(existsSync(path.join(dir, "events/results", `${id}.json`)), false);
  await assert.rejects(activity.review("owner", id, "verified", "", []), /꺼져/);
});

test("예전 저장 질문을 중복 없이 합치고 가린 질문은 복원하지 않으며 계정별로 연다", async () => {
  const {dir,events,record}=await fixture();
  const linked='20261001-000000-aaaaaa', legacy='20261001-000000-bbbbbb', other='20261001-000000-cccccc';
  const now=new Date().toISOString();
  const make=(name:string,id:string):AskRecord=>({id,user:name,question:'가상 질문 '+name,status:'done',startedAt:now,deep:false,model:'fake',servedBy:[],promptVersion:'fake',syncedAt:'',effort:'',maxTurns:1,text:'가상 답변'});
  const answers=[make('tax_a',linked),make('tax_a',legacy),make('tax_b',other)];
  const activity=createActivity(dir,events,{
    get:async(name,id)=>answers.find(a=>a.user===name&&a.id===id)??{status:'not_available',reason:'not_found',message:''},
    list:async name=>answers.filter(a=>a.user===name).map(a=>({id:a.id,title:a.question,startedAt:a.startedAt,status:a.status,deep:false}))
  });
  const evId=await record('tax_a','ask');
  const page=await activity.list(new URLSearchParams({category:'work'}));
  assert.equal(page.summary.asks,3);assert.equal(page.items.filter(x=>x.source==='saved_question').length,2);
  assert.equal((await activity.list(new URLSearchParams({user:'tax_b'}),'tax_a')).summary.count,2);
  assert.equal((await activity.savedDetail(legacy,'tax_a')).answer.question,'가상 질문 tax_a');
  await assert.rejects(activity.savedDetail(other,'tax_a'));
  await assert.rejects(activity.savedDetail(linked,'tax_a'));
  await events.record({kind:'redact',actor:events.actorOf('owner'),via:'api',outcome:{status:'found'},payload:{},link:{target:evId}});
  const after=await activity.list(new URLSearchParams({category:'work'}),'tax_a');
  assert.deepEqual(after.items.map(x=>x.id),[legacy]);
  await assert.rejects(activity.savedDetail(linked,'tax_a'));
});

test("목록·상세는 요청 범위의 달만 읽어도 다른 달에 적힌 검수·의견을 같은 결과로 보여 준다", async () => {
  // 사건은 두 달 전, 검수·의견은 지금 — 후속 사건은 대상보다 늦게 적히므로 범위(from) 안 달들만으로 충분하다
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-activity-"));
  await addUser(dir, "owner", "test-password", "admin"); await addUser(dir, "tax_a", "test-password");
  const past = new Date(Date.now() - 65 * 86_400_000);
  const evPast = createEvents({ dir, enabled: true, syncedAt: () => "", now: () => past });
  const old = await evPast.record({ kind: "calc", actor: evPast.actorOf("tax_a"), via: "api", outcome: { status: "found" }, payload: { calc: "gift" } });
  const events = createEvents({ dir, enabled: true, syncedAt: () => "" });
  const activity = createActivity(dir, events, { get: async () => ({ status: "not_available", reason: "not_found", message: "" }) });
  const recent = await events.record({ kind: "calc", actor: events.actorOf("tax_a"), via: "api", outcome: { status: "found" }, payload: { calc: "gift" } });
  await activity.review("owner", old, "needs_fix", "두 달 전 계산의 검수", ["공제"]);
  await events.record({ kind: "feedback", actor: events.actorOf("tax_a"), via: "api", payload: { verdict: "wrong" }, outcome: { status: "found" }, link: { target: old, targetKind: "calc" } });
  const wide = await activity.list(new URLSearchParams({ days: "90", category: "calc" }));
  assert.deepEqual(wide.items.map((x) => x.id), [recent, old]);
  const oldRow = wide.items.find((x) => x.id === old)!; assert.equal(oldRow.review, "needs_fix"); assert.equal(oldRow.feedback.wrong, 1);
  assert.equal((await activity.list(new URLSearchParams({ days: "90", review: "needs_fix" }))).summary.count, 1);
  assert.equal((await activity.list(new URLSearchParams({ days: "90" }))).summary.count, 3, "의견 사건도 전체 목록에 센다");
  const narrow = await activity.list(new URLSearchParams({ days: "30", category: "calc" }));
  assert.deepEqual(narrow.items.map((x) => x.id), [recent]); assert.equal(narrow.summary.count, 1);
  const d = await activity.detail(old); assert.equal(d.review?.verdict, "needs_fix"); assert.equal(d.review?.text, "두 달 전 계산의 검수"); assert.equal(d.opinions.length, 1);
  // 같은 달 파일을 다시 요청하면 집계는 기억한 것을 쓰되, 새로 덧붙은 사건은 놓치지 않는다
  await activity.review("owner", old, "verified", "", []);
  assert.equal((await activity.detail(old)).review?.verdict, "verified");
  assert.equal((await activity.list(new URLSearchParams({ days: "90", review: "verified" }))).summary.count, 1);
});

test("검수 의견은 자유 글 90일 회전 뒤에도 남고, 이전 판이 events-text에 남긴 검수 의견도 회전 때 영구 폴더로 옮긴다", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-activity-"));
  await addUser(dir, "owner", "test-password", "admin"); await addUser(dir, "tax_a", "test-password");
  const old = new Date(Date.now() - 150 * 86_400_000);
  const evOld = createEvents({ dir, enabled: true, syncedAt: () => "", now: () => old });
  const actOld = createActivity(dir, evOld, { get: async () => ({ status: "not_available", reason: "not_found", message: "" }) });
  const calc = (ev: typeof evOld) => ev.record({ kind: "calc", actor: ev.actorOf("tax_a"), via: "api", outcome: { status: "found" }, payload: { calc: "gift" } });
  const kept = await calc(evOld);
  await actOld.review("owner", kept, "needs_fix", "다섯 달 전 검수 의견 010-1234-5678", ["공제"]);
  // 이 판 전의 검수 의견: events-text/에 직접(keepText 없이) 적혔다
  const legacy = await calc(evOld);
  await evOld.record({ kind: "review", actor: evOld.actorOf("owner"), role: "admin", via: "api", outcome: { status: "found" }, payload: { verdict: "verified", tags: [], recordId: legacy }, link: { target: legacy, targetKind: "event" }, ttl: "keep" }, "옛 판 검수 의견");
  const search = await evOld.record({ kind: "search", actor: evOld.actorOf("tax_a"), via: "search_ui", outcome: { status: "found" }, payload: {} }, "옛 검색어");
  const events = createEvents({ dir, enabled: true, syncedAt: () => "" });
  const activity = createActivity(dir, events, { get: async () => ({ status: "not_available", reason: "not_found", message: "" }) });
  assert.equal(await events.readText(search), "옛 검색어");
  const month = new Date(old.getTime() + 9 * 3600_000).toISOString().slice(0, 7);
  assert.deepEqual(await events.rotateText(), { removed: [month] });
  assert.equal(await events.readText(search), undefined, "검색어는 90일 뒤 지운다");
  assert.equal((await activity.detail(kept)).review?.text, "다섯 달 전 검수 의견 [가림]", "검수 의견은 가린 채 영구 보존");
  assert.equal((await activity.detail(legacy)).review?.text, "옛 판 검수 의견", "이전 판의 검수 의견도 회전 때 옮긴다");
  assert.ok(existsSync(path.join(dir, "events", "text-keep", `${month}.jsonl`)));
  assert.ok(!existsSync(path.join(dir, "events-text", `${month}.jsonl`)));
  assert.deepEqual(await events.rotateText(), { removed: [] });
});
