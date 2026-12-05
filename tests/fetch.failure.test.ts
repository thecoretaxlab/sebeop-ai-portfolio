// 실제 수집 스크립트를 가짜 응답으로 실행한다. 인터넷 요청·API 키·운영 자료를 사용하지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
const root = path.resolve(import.meta.dirname, "..");

test("국세청 목록 한 종류가 실패하고 다음 종류가 성공해도 전체 갱신은 실패", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fetch-exit-"));
  try {
    const preload = path.join(dir, "fake.mjs");
    await writeFile(preload, `let n=0; globalThis.fetch=async()=>{ if(++n===1)return new Response('temporary',{status:503}); return Response.json({status:'SUCCESS',data:{ASIPDI002PR01:{top:[],body:[]}}}); };`);
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, "scripts/fetch-taxlaw-list.ts", "--recent", "01", "02"], { cwd: root, env: { ...process.env, LAW_DATA_DIR: dir, LAW_OC: "fictional", ANTHROPIC_API_KEY: "" }, encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stderr, /503/); assert.match(r.stdout, /질의회신/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("목록은 받았지만 본문 한 건이 실패하면 50건 미만이어도 실패를 보고", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fetch-body-exit-"));
  try {
    const preload = path.join(dir, "fake.mjs");
    await writeFile(preload, `globalThis.fetch=async(input)=>{ const u=new URL(input); if(u.pathname.endsWith('lawSearch.do'))return Response.json({root:{totalCnt:1,items:[{특별행정심판재결례일련번호:'900001',사건명:'가상 검사',의결일자:'20261013'}]}}); return new Response('temporary',{status:503}); };`);
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, "scripts/fetch-rulings.ts", "--recent", "ttSpecialDecc"], { cwd: root, env: { ...process.env, LAW_DATA_DIR: dir, LAW_OC: "fictional", ANTHROPIC_API_KEY: "" }, encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stderr, /503/); assert.match(r.stdout, /실패 1건/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
