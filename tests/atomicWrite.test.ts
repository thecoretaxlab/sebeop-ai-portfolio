// 매니페스트처럼 서버 전체가 기대는 파일은 임시 파일에 다 쓴 뒤 이름을 바꿔 넣는다 — 쓰다 꺼져도 반쪽짜리 파일이 남지 않게(2026-09-30 검토에서 추가).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { writeFileAtomic } from "../src/corpus/atomicWrite.ts";

test("다 쓴 뒤에만 자리에 놓이고 임시 파일은 남지 않는다", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-atomic-"));
  const file = path.join(dir, "manifest.json");
  writeFileSync(file, "old");
  await writeFileAtomic(file, "new content");
  assert.equal(readFileSync(file, "utf8"), "new content");
  assert.deepEqual(readdirSync(dir), ["manifest.json"]);
});
