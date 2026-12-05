// 사람이 손으로 고치는 data/holidays-extra.json이 잘못돼도(쉼표 하나) 세무일정이 500으로 죽지 않고, 확인하지 못했다고 밝히는지(2026-09-30 검토에서 추가).
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { loadExtras } from "../src/search/holidays.ts";

const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-holidays-"));

describe("임시공휴일 파일", () => {
  test("온전한 파일은 날짜 목록으로", () => {
    const f = path.join(DIR, "ok.json");
    writeFileSync(f, JSON.stringify({ days: [{ date: "2026-06-03", name: "선거", kind: "선거일" }, { date: "2027-10-02", name: "임시공휴일" }] }));
    const r = loadExtras(f);
    assert.equal(r.error, undefined);
    assert.deepEqual(r.days.map((d) => [d.date, d.kind]), [["2026-06-03", "선거일"], ["2027-10-02", "임시"]]);
  });

  test("JSON이 깨진 파일은 예외 대신 빈 목록 + 이유", () => {
    const f = path.join(DIR, "broken.json");
    writeFileSync(f, '{ "days": [ { "date": "2026-06-03", "name": "선거", }, ] }'); // 끝 쉼표
    const r = loadExtras(f);
    assert.deepEqual(r.days, []);
    assert.match(r.error ?? "", /JSON 해석 실패/);
  });

  test("날짜 형식이 틀린 항목은 빼고 이유를 남긴다", () => {
    const f = path.join(DIR, "baddate.json");
    writeFileSync(f, JSON.stringify({ days: [{ date: "2026-6-3", name: "선거" }, { date: "2026-06-03", name: "선거" }] }));
    const r = loadExtras(f);
    assert.deepEqual(r.days.map((d) => d.date), ["2026-06-03"]);
    assert.ok(r.error && r.error.includes("2026-6-3"));
  });

  test("파일이 없으면 빈 목록, 오류 아님", () => {
    const r = loadExtras(path.join(DIR, "none.json"));
    assert.deepEqual(r, { days: [] });
  });
});
