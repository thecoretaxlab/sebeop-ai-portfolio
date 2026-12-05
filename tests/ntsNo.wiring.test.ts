// 예규 번호 공용 모듈(src/search/ntsNo.ts)을 검색 모드 번호 찾기(documents.ts)와 AI 요약 검증(check.ts)에 이은 것(2026-10-05).
// 임시 자료 폴더로 돈다 — 실제 자료가 필요 없다. 픽스처의 번호 · 날짜 · 일련번호는 받아 둔 예규 목록(ntsCgmExpc/index.jsonl)의 실제 항목이다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { checkAnswer, type AiSource } from "../src/ai/check.ts";
import { canonNtsText, ntsNoKey } from "../src/search/ntsNo.ts";

const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-ntsno-"));
process.env.LAW_DATA_DIR = DIR; // documents.ts가 읽는 DATA_DIR — 그 모듈을 부르기 전에 정해야 한다

const line = (o: unknown) => JSON.stringify(o) + "\n";
const nts = (id: string, date: string, no: string) => line({ id, date, title: `예규 ${id}`, item: { 안건번호: no, 해석기관명: "국세청" } });

before(() => {
  mkdirSync(path.join(DIR, "ntsCgmExpc"), { recursive: true });
  writeFileSync(
    path.join(DIR, "ntsCgmExpc", "index.jsonl"),
    nts("2757779", "2026.06.16", "사전-2026-법규부가-0285[법규과-1502 (2026. 6. 16.)]") +
      nts("2271751", "2024.12.31", "기준-2024-법규재산-0079[법규과-3304(2024.12.31.)]") +
      nts("185088", "2023.06.12", "서면-2022-법규재산-1630[법규과-1502]") +
      nts("248596", "2022.01.25", "서면-2021-법규법인-0020[법규과-296]") +
      nts("224162", "2020.04.27", "사전-2020-법령해석소득-0033[법령해석과-1259]") +
      nts("159302", "2007.05.17", "서면인터넷방문상담3팀-1514"),
  );
});

describe("공용 열쇠: 인터넷방문N팀(서면 빠짐) = 서면인터넷방문상담N팀", () => {
  test("ntsNoKey · canonNtsText", () => {
    assert.equal(ntsNoKey("인터넷방문3팀-1514"), ntsNoKey("서면인터넷방문상담3팀-1514"));
    assert.equal(ntsNoKey("인터넷방문상담4팀-12"), "서면4팀-12");
    assert.ok(canonNtsText("근거: 인터넷방문상담4팀-0012 회신").includes("서면4팀-12"));
  });
});

describe("검색 모드 번호 찾기(documents.ts)가 공용 열쇠를 쓴다", () => {
  test("대괄호 속 옛 번호에 날짜 꼬리가 붙어 있어도 찾는다(법규과-3304(2024.12.31.))", async () => {
    const { findByCaseNo, isNtsNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("법규과-3304", "예규").docs.map((d) => d.id), ["2271751"]);
    assert.equal(isNtsNo("법규과-3304"), true);
  });

  test("같은 옛 번호가 여럿이면 전부, 날짜를 주면 그날 것만(법규과-1502: 띄어 쓴 날짜 꼬리 포함)", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("법규과-1502", "예규").docs.map((d) => d.id), ["2757779", "185088"]);
    assert.deepEqual(findByCaseNo("법규과-1502", "예규", "20260616").docs.map((d) => d.id), ["2757779"]);
  });

  test("0 채움을 뺀 새 번호(본문 인용 '서면-2021-법규법인-20' = 목록 '…-0020')", async () => {
    const { findByCaseNo, isNtsNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("서면-2021-법규법인-20", "예규").docs.map((d) => d.id), ["248596"]);
    assert.deepEqual(findByCaseNo("사전-2020-법령해석소득-33", "예규").docs.map((d) => d.id), ["224162"]);
    assert.equal(isNtsNo("서면-2021-법규법인-20"), true);
  });

  test("목록의 부서 접두(isNtsPrefix)", async () => {
    const { isNtsPrefix } = await import("../src/search/documents.ts");
    assert.equal(isNtsPrefix("법규과"), true);
    assert.equal(isNtsPrefix("법령해석과"), true);
    assert.equal(isNtsPrefix("서면3팀"), true);
    assert.equal(isNtsPrefix("결과"), false);
  });
});

describe("AI 요약 검증(check.ts)이 공용 함수로 예규 번호를 찾고 맞춘다", () => {
  const sources: AiSource[] = [
    { n: 1, kind: "예규", label: "서면-2021-법규법인-0020[법규과-296]", href: "?doc=1", text: "법인전환의 경우 미공제 세액 승계" },
    { n: 2, kind: "예규", label: "사전-2026-법규부가-0285[법규과-1502 (2026. 6. 16.)]", href: "?doc=2", text: "보조금의 과세표준 포함 여부" },
    { n: 3, kind: "예규", label: "서면인터넷방문상담3팀-1514", href: "?doc=3", text: "법인 46220-3687 회신을 인용" },
  ];
  const point = (text: string, n: number, isPrefix?: (p: string) => boolean) =>
    checkAnswer({ points: [{ text, sources: [n] }], caveat: "" }, sources, isPrefix).points[0];

  test("0 채움 · 대괄호 속 옛 번호 · 인터넷방문N팀 · 띄어 쓴 '법인 46220-'도 자료의 번호로 확인된다", () => {
    assert.equal(point("서면-2021-법규법인-20에 따르면 승계된다.", 1).unverified, undefined);
    assert.equal(point("법규과-1502 회신은 포함한다고 봤다.", 2).unverified, undefined);
    assert.equal(point("인터넷방문3팀-1514와 법인46220-3687을 본다.", 3).unverified, undefined);
  });

  test("자료에 없는 번호는 경고한다 — 띄어 쓴 옛 번호도 놓치지 않는다", () => {
    assert.deepEqual(point("법인 46220-9999 회신도 같다.", 3).unverified, ["법인46220-9999"]);
    assert.deepEqual(point("서면-2021-법규법인-21도 같다.", 1).unverified, ["서면-2021-법규법인-21"]);
  });

  test("예규 번호 끝 숫자 + 낱말 + 옛 번호 숫자를 붙여 사건번호('1514와법인46220')로 읽지 않는다", () => {
    assert.equal(point("서면3팀-1514와 법인 46220-3687을 본다.", 3).unverified, undefined);
    // 마디 사이 띄어쓰기는 여전히 사건번호다
    assert.deepEqual(point("조심 2021 서 7000 결정", 3).unverified, ["2021서7000"]);
  });

  test("흔한 낱말 + 과(결과-1)는 번호가 아니다 — 목록 접두로만 잡는다", () => {
    assert.equal(point("검토 결과-1과 같이 승계된다.", 1).unverified, undefined);
    const listed = new Set(["원천세"]);
    assert.deepEqual(point("원천세-330도 같다.", 1, (p) => listed.has(p)).unverified, ["원천세-330"]);
    assert.equal(point("원천세-330도 같다.", 1).unverified, undefined, "목록 접두를 모르면 모양만으로 번호라 하지 않는다");
  });
});
