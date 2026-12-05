// 끊긴 자료 파일에 강한지(2026-09-30 검토에서 추가). 수집이 도중에 끊기거나 정전으로 마지막 줄이 잘린 JSONL이 있어도
// 조회 함수는 예외를 던지지 않고(CLAUDE.md 8), 온전한 줄은 그대로 쓴다. 임시 자료 폴더로 돈다 — 실제 자료가 필요 없다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { before, describe, test } from "node:test";

const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-corrupt-"));
process.env.LAW_DATA_DIR = DIR; // 아래 모듈들이 읽는 DATA_DIR — import보다 먼저 정해야 한다

const line = (o: unknown) => JSON.stringify(o) + "\n";

before(() => {
  mkdirSync(path.join(DIR, "ttSpecialDecc"), { recursive: true });
  writeFileSync(
    path.join(DIR, "ttSpecialDecc", "index.jsonl"),
    line({ id: "1001", date: "2026.01.15", title: "온전한 재결례", item: { 청구번호: "조심 2026서0001", 사건명: "온전한 재결례" } }) +
      '{"id":"1002","date":"2026.01.16","title":"잘린 줄', // 정전 · 강제 종료로 끝이 잘린 줄
  );
  mkdirSync(path.join(DIR, "prec"), { recursive: true });
  writeFileSync(path.join(DIR, "prec", "index.jsonl"), line({ id: "2001", date: "2025.03.01", title: "판례", item: { 사건번호: "2024두12345", 법원명: "대법원" } }) + "{\"id\":\"2002\"");
  mkdirSync(path.join(DIR, "index"), { recursive: true });
  writeFileSync(
    path.join(DIR, "index", "rulings.jsonl"),
    line({ meta: { indexedAt: "2026-09-30T00:00:00.000Z", entries: 1 } }) +
      line({ src: "ttSpecialDecc", id: "1001", date: "20260115", title: "이월결손금 공제 당부(기각)", caseNo: "조심 2026서0001", tag: "종합소득", summary: "심판청구를 기각한다.", refs: [] }) +
      '{"src":"ttSpecialDecc","id":"1002","date":"2026',
  );
  // 예규 조문 색인(rulings-nts.jsonl, 2026-10-05): 마지막 줄이 잘린 경우
  writeFileSync(
    path.join(DIR, "index", "rulings-nts.jsonl"),
    line({ meta: { indexedAt: "2026-10-05T00:00:00.000Z", entries: 1 } }) +
      line({ src: "ntsCgmExpc", id: "3001", date: "20260618", title: "온전한 예규", caseNo: "사전-2026-법규재산-0001", tag: "양도소득세", summary: "요지", ref: "ntsCgmExpc:3001", refs: [{ lawName: "소득세법", lawId: "001565", no: "1", branch: "" }] }) +
      '{"src":"ntsCgmExpc","id":"3002","da',
  );
  // 예규 본문은 있는데 요지 색인(gist.jsonl)에 빠진 경우 — 본문 저장 뒤 요지 기록 전에 꺼졌을 때
  mkdirSync(path.join(DIR, "ntsCgmExpc", "body", "77"), { recursive: true });
  const body = { status: "SUCCESS", data: { ASIQTB002PR01: { dcmDVO: { ntstDcmDscmCntn: "서면-2026-법규소득-0001", ntstDcmTtl: "제목", ntstDcmRgtDt: "20260101", ntstDcmGistCntn: "요지입니다", ntstDcmCntn: "회신입니다" } } } };
  writeFileSync(path.join(DIR, "ntsCgmExpc", "body", "77", "30077.json.gz"), gzipSync(JSON.stringify(body)));
  writeFileSync(path.join(DIR, "ntsCgmExpc", "gist.jsonl"), line({ id: "99999", gist: "다른 예규" }));
});

describe("끊긴 JSONL", () => {
  test("사건 목록(index.jsonl)의 잘린 줄은 건너뛰고 온전한 건은 찾는다", async () => {
    const { findByCaseNo, getDocument } = await import("../src/search/documents.ts");
    const r = findByCaseNo("조심2026서1", "재결례");
    assert.equal(r.docs.length, 1);
    assert.equal(r.docs[0].id, "1001");
    const d = getDocument("ttSpecialDecc", "1001");
    assert.equal(d.status, "found");
    const missing = getDocument("ttSpecialDecc", "1002");
    assert.equal(missing.status, "not_available");
  });

  test("조문 참조 색인(rulings.jsonl)의 잘린 줄은 건너뛴다", async () => {
    const { searchRulings } = await import("../src/corpus/rulings.ts");
    const r = await searchRulings("이월결손금");
    assert.equal(r.status, "found");
    assert.equal(r.status === "found" && r.total, 1);
  });

  test("예규 조문 색인(rulings-nts.jsonl)의 잘린 줄은 건너뛰고, 예규는 키워드 검색(재결례 · 판례)에 섞이지 않는다", async () => {
    const { rulingIndexInfo, searchRulings } = await import("../src/corpus/rulings.ts");
    const info = rulingIndexInfo();
    assert.equal(info.ntsEntries, 1);
    assert.equal(info.ntsIndexedAt, "2026-10-05T00:00:00.000Z");
    const r = await searchRulings("온전한");
    assert.equal(r.status === "found" && r.total, 0);
  });

  test("사건번호 대조 목록의 잘린 줄은 건너뛴다", async () => {
    const { checkCaseNumbers } = await import("../src/eval/caseNumbers.ts");
    const c = checkCaseNumbers("조심 2026서0001, 대법원 2024두12345");
    assert.deepEqual(c.map((x) => x.status), ["found", "found"]);
  });
});

describe("문서 조회 입력", () => {
  test("자료 종류가 객체의 상속 속성 이름이어도 그 종류로 보지 않는다", async () => {
    const { getDocument } = await import("../src/search/documents.ts");
    for (const src of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const r = getDocument(src, "1");
      assert.equal(r.status, "not_available");
      assert.equal(r.status === "not_available" && r.reason, "invalid_input", src);
      assert.ok(!/function|\[object/.test(r.status === "not_available" ? r.message : ""), r.status === "not_available" ? r.message : "");
    }
  });
});

describe("예규 본문 · 요지 색인", () => {
  test("본문 파일은 있는데 요지 색인에 없으면 받지 않고 요지만 채운다", async () => {
    const { fetchNtsBody, gistIndex } = await import("../src/corpus/ntsBody.ts");
    assert.ok(!gistIndex().has("30077"));
    const r = await fetchNtsBody("30077", "123456789"); // 파일이 있으므로 국세법령정보시스템을 부르지 않는다
    assert.deepEqual(r, { ok: true });
    assert.equal(gistIndex().get("30077"), "요지입니다");
    const saved = readFileSync(path.join(DIR, "ntsCgmExpc", "gist.jsonl"), "utf8");
    assert.ok(saved.includes('"id":"30077"'), "gist.jsonl에 적혀야 다음에 켤 때도 남는다");
  });
});
