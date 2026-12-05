// 조각으로 읽는 줄 읽기(src/corpus/jsonl.ts)가 readFileSync(...).split("\n")과 같은 줄을 주는지 — 여러 바이트 글자가 조각 경계에 걸릴 때 포함.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { eachLineSync } from "../src/corpus/jsonl.ts";

function collect(file: string, chunk?: number): string[] {
  const out: string[] = [];
  eachLineSync(file, (l) => out.push(l), chunk);
  return out;
}

/** split("\n")과 같되, 끝 줄바꿈 뒤의 빈 조각은 뺀다 */
function expected(text: string): string[] {
  const parts = text.split("\n");
  if (text.endsWith("\n")) parts.pop();
  return parts;
}

const dir = mkdtempSync(path.join(tmpdir(), "jsonl-"));
const file = (name: string, text: string) => {
  const p = path.join(dir, name);
  writeFileSync(p, text, "utf8");
  return p;
};

test("조각 경계에 걸린 한글 · 빈 줄 · 끝 줄바꿈 없음 — 조각 크기를 바꿔도 같은 줄", () => {
  const text = ['{"id":"1","title":"소득세법 제45조 결손금 이월"}', "", '{"id":"2","title":"조세특례제한법 제97조의3 · ㆍ"}', "{broken", '{"id":"3"}'].join("\n");
  const p = file("a.jsonl", text);
  const want = expected(text);
  assert.equal(want.length, 5);
  for (const chunk of [1, 2, 3, 5, 7, 16, 64, 1 << 20]) assert.deepEqual(collect(p, chunk), want, `chunk ${chunk}`);
  assert.deepEqual(collect(p), want);
  rmSync(p);
});

test("끝에 줄바꿈이 있으면 빈 줄을 덧붙이지 않고, CRLF는 \\r을 줄에 남긴다(split과 같음)", () => {
  const text = '{"a":1}\r\n{"b":2}\n\n{"c":3}\n';
  const p = file("b.jsonl", text);
  assert.deepEqual(collect(p, 4), expected(text));
  assert.deepEqual(collect(p, 4), ['{"a":1}\r', '{"b":2}', "", '{"c":3}']);
  rmSync(p);
});

test("빈 파일은 한 줄도 부르지 않는다", () => {
  const p = file("c.jsonl", "");
  assert.deepEqual(collect(p), []);
  rmSync(p);
});

test("큰 파일(한글 2만 줄)에서 readFileSync.split과 같다", () => {
  const lines: string[] = [];
  for (let i = 0; i < 20_000; i++) lines.push(JSON.stringify({ id: String(i), t: `조세심판원 재결례 ${i} 국세기본법 제26조의2 · 가산세 감면` }));
  const text = lines.join("\n") + "\n";
  const p = file("d.jsonl", text);
  const got = collect(p, 4096);
  assert.deepEqual(got, expected(readFileSync(p, "utf8")));
  assert.equal(got.length, 20_000);
  rmSync(p);
  rmSync(dir, { recursive: true, force: true });
});

// ── 줄 단위 기록기(openJsonlWriter) — 색인 만들기가 15만 줄을 메모리에 모으지 않게(2026-11 용량 점검) ──
// 위 테스트는 끝에 dir을 지우므로 기록기 테스트는 자기 폴더를 쓴다.
const wdir = mkdtempSync(path.join(tmpdir(), "jsonl-writer-"));

test("기록기: head + 줄들은 [head, ...lines].join(\"\\n\") + \"\\n\"과 바이트까지 같다(버퍼보다 긴 줄 · 한글 포함)", async () => {
  const { openJsonlWriter } = await import("../src/corpus/jsonl.ts");
  const target = path.join(wdir, "w.jsonl");
  const rows = [
    { src: "ttSpecialDecc", id: "1", title: "소득세법 제45조 결손금 이월 · ㆍ" },
    "이미 문자열인 줄",
    { long: "가".repeat(5000) }, // 버퍼(64바이트)보다 긴 줄
    { id: "4", title: "조세특례제한법 제97조의3" },
  ];
  const w = openJsonlWriter(target, 64);
  for (const r of rows) w.write(r);
  assert.equal(w.count, 4);
  const head = { meta: { indexedAt: "2026-11-15T00:00:00.000Z", entries: 4 } };
  w.close(head);
  const want = [JSON.stringify(head), ...rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r)))].join("\n") + "\n";
  assert.equal(readFileSync(target, "utf8"), want);
  // 임시 파일이 남지 않는다
  const { readdirSync } = await import("node:fs");
  assert.deepEqual(readdirSync(wdir).filter((f) => f.startsWith("w.jsonl.")), []);
});

test("기록기: 줄이 없으면 head 한 줄, head 없이 닫으면 줄만", async () => {
  const { openJsonlWriter } = await import("../src/corpus/jsonl.ts");
  const a = path.join(wdir, "w-empty.jsonl");
  const w = openJsonlWriter(a);
  w.close({ meta: { entries: 0 } });
  assert.equal(readFileSync(a, "utf8"), [JSON.stringify({ meta: { entries: 0 } })].join("\n") + "\n");
  const b = path.join(wdir, "w-nohead.jsonl");
  const w2 = openJsonlWriter(b, 16);
  w2.write({ id: "1", laws: ["소득세법 제45조"] });
  w2.write({ id: "2", laws: [] });
  w2.close();
  assert.equal(readFileSync(b, "utf8"), [{ id: "1", laws: ["소득세법 제45조"] }, { id: "2", laws: [] }].map((x) => JSON.stringify(x)).join("\n") + "\n");
});

test("기록기: 쓰다 멈추면(abort) 원래 파일은 그대로, 임시 파일은 없다", async () => {
  const { openJsonlWriter } = await import("../src/corpus/jsonl.ts");
  const { readdirSync } = await import("node:fs");
  const target = path.join(wdir, "keep.jsonl");
  writeFileSync(target, '{"meta":{"entries":1}}\n{"id":"옛 줄"}\n', "utf8");
  const w = openJsonlWriter(target, 32);
  for (let i = 0; i < 100; i++) w.write({ id: String(i), t: "새 줄" });
  w.abort();
  assert.equal(readFileSync(target, "utf8"), '{"meta":{"entries":1}}\n{"id":"옛 줄"}\n');
  assert.deepEqual(readdirSync(wdir).filter((f) => f.startsWith("keep.jsonl.")), []);
  assert.throws(() => w.write({ id: "x" }));
});
