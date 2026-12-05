// 예규 번호 찾기 · 열쇠(src/search/ntsNo.ts). 기대값은 받아 둔 예규 목록(ntsCgmExpc/index.jsonl)의 안건번호에서 확인한 것.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { extractNtsNos, ntsNoKey, ntsNoKeys, ntsNoPrefix } from "../src/search/ntsNo.ts";

describe("목록 안건번호의 열쇠", () => {
  test("대괄호 속 번호의 날짜 꼬리를 뗀 것도 열쇠다(목록: 기준-2024-법규재산-0079[법규과-3304(2024.12.31.)])", () => {
    const keys = ntsNoKeys("기준-2024-법규재산-0079[법규과-3304(2024.12.31.)]");
    assert.ok(keys.includes("법규과-3304"), keys.join(" | "));
    assert.ok(keys.includes(ntsNoKey("기준-2024-법규재산-0079")));
    // 띄어 쓴 날짜(목록: 사전-2026-법규부가-0285[법규과-1502 (2026. 6. 16.)])
    assert.ok(ntsNoKeys("사전-2026-법규부가-0285[법규과-1502 (2026. 6. 16.)]").includes("법규과-1502"));
  });

  test("번호가 빈 '[상속증여세과-]'는 열쇠가 아니다", () => {
    const keys = ntsNoKeys("서면-2022-상속증여-3997[상속증여세과-]");
    assert.ok(!keys.includes("상속증여세과-"), keys.join(" | "));
    assert.ok(keys.includes(ntsNoKey("서면-2022-상속증여-3997")));
  });

  test("0 채움만 다른 표기는 같은 열쇠(본문 인용 '서면-2021-법규법인-20' ↔ 목록 '…-0020')", () => {
    assert.equal(ntsNoKey("서면-2021-법규법인-20"), ntsNoKey("서면-2021-법규법인-0020"));
    assert.equal(ntsNoKey("사전-2020-법령해석소득-33"), ntsNoKey("사전-2020-법령해석소득-0033"));
    assert.equal(ntsNoKey("징세-673"), ntsNoKey("징세-0673"));
    // 연도 마디는 그대로
    assert.notEqual(ntsNoKey("서면-2021-법규법인-20"), ntsNoKey("서면-2022-법규법인-20"));
  });

  test("띄어쓰기 · 줄임 표기", () => {
    assert.ok(ntsNoKeys("법인 46220-3687").includes("법인46220-3687"));
    assert.ok(!ntsNoKeys("법인 46220-3687").includes("46220-3687"), "숫자만 남은 열쇠는 만들지 않는다");
    assert.equal(ntsNoKey("서면인터넷방문상담1팀-374"), "서면1팀-374");
  });

  test("부처 이름을 뺀 번호 · 쉼표로 이은 번호 · 일곱 자리 0 채움", () => {
    // 목록: "재정경제부 소득세제과-116", "서면-2016-소득-3254[소득세과-364,소득세과-399]", "서면-2015-상속증여-0613[상속증여세과-0000730]"
    assert.ok(ntsNoKeys("재정경제부 소득세제과-116").includes("소득세제과-116"));
    const two = ntsNoKeys("서면-2016-소득-3254[소득세과-364,소득세과-399]");
    assert.ok(two.includes("소득세과-364") && two.includes("소득세과-399"), two.join(" | "));
    assert.ok(ntsNoKeys("서면-2015-상속증여-0613[상속증여세과-0000730]").includes("상속증여세과-730"));
  });

  test("옛 번호의 부서 접두", () => {
    assert.equal(ntsNoPrefix("원천세-330"), "원천세");
    assert.equal(ntsNoPrefix("재소비1265.3-1416"), "재소비1265.3");
    assert.equal(ntsNoPrefix("재이46014-3218-21"), "재이46014-3218");
    assert.equal(ntsNoPrefix(ntsNoKey("서면-2026-원천-0356")), undefined);
    assert.equal(ntsNoPrefix("상속증여세과-"), undefined);
  });
});

describe("글 속 예규 번호 찾기", () => {
  // 목록에 실제로 있는 부서 접두(목록 안건번호의 "-번호" 앞부분)
  const listed = new Set(["원천세", "법규부가2014", "국제세원관리담당관실", "서면법규", "법령해석부가2015", "국제세원담당관", "법인46220", "재소비1265.3", "징세", "재이46014-3218", "소득세과"]);
  const isPrefix = (p: string) => listed.has(p);

  test("과 · 팀 · 다섯 자리로 끝나지 않는 부서도 목록 접두면 번호다", () => {
    for (const no of ["원천세-330", "법규부가2014-527", "국제세원관리담당관실-438", "서면법규-1302", "법령해석부가2015-31", "국제세원담당관-627", "재소비1265.3-1416", "징세-0673"]) {
      assert.deepEqual(extractNtsNos(`${no}에 따르면 그렇습니다.`, isPrefix), [no], no);
    }
  });

  test("접두는 맞고 끝 번호만 지어낸 번호도 뽑는다(목록에 그 번호가 있는지로 거르지 않는다)", () => {
    assert.deepEqual(extractNtsNos("원천세-999에 따르면", isPrefix), ["원천세-999"]);
    assert.deepEqual(extractNtsNos("법규부가2014-999 참조", isPrefix), ["법규부가2014-999"]);
  });

  test("띄어 쓴 '법인 46220-3687' · 줄표 앞뒤 공백", () => {
    assert.deepEqual(extractNtsNos("법인 46220-3687 회신", isPrefix), ["법인46220-3687"]);
    assert.deepEqual(extractNtsNos("법규과 - 3304 해석", isPrefix), ["법규과-3304"]);
  });

  test("번호 뒤 날짜 · 대괄호 표기", () => {
    assert.deepEqual(extractNtsNos("법규과-3304(2024.12.31.)에서", isPrefix), ["법규과-3304"]);
    assert.deepEqual(extractNtsNos("사전-2026-법규부가-0965[법규과-1502] 참조", isPrefix), ["사전-2026-법규부가-0965", "법규과-1502"]);
  });

  test("새 번호(0 채움을 뺀 것 포함)는 접두 없이도 번호, 판례 · 재결례의 줄표 표기는 아니다", () => {
    assert.deepEqual(extractNtsNos("서면-2021-법규법인-20은"), ["서면-2021-법규법인-20"]);
    assert.deepEqual(extractNtsNos("대법원-2026-두-30895 · 조심-2024-서-5496"), []);
  });

  test("부처 이름이 앞에 붙은 번호 · 일곱 자리 0 채움", () => {
    assert.deepEqual(extractNtsNos("재정경제부 소득세제과-116에 의하면"), ["소득세제과-116"]);
    assert.deepEqual(extractNtsNos("상속증여세과-0000730 참조").map(ntsNoKey), ["상속증여세과-730"]);
  });

  test("세 마디 번호는 접두가 목록에 있을 때만 통째로", () => {
    assert.deepEqual(extractNtsNos("재이46014-3218-21 회신", isPrefix), ["재이46014-3218-21"]);
  });

  test("붙어 온 앞 낱말은 목록 접두까지 뗀다", () => {
    assert.deepEqual(extractNtsNos("따라서소득세과-3054에 의하면", isPrefix), ["소득세과-3054"]);
  });

  test("목록 없이도 모양이 분명한 옛 번호(…세과 · N팀 · 다섯 자리)", () => {
    assert.deepEqual(extractNtsNos("소득세과-3054, 서면1팀-728과 소득46011-485도"), ["소득세과-3054", "서면1팀-728", "소득46011-485"]);
    assert.deepEqual(extractNtsNos("서면인터넷방문상담1팀-374 회신"), ["서면인터넷방문상담1팀-374"]);
  });

  test("번호가 아닌 것: 코로나-19 · 2024-12 · 제1호-2 · 결과-1", () => {
    assert.deepEqual(extractNtsNos("코로나-19 지원금, 2024-12 귀속, 제1호-2 각목, 검토 결과-1", isPrefix), []);
    assert.deepEqual(extractNtsNos("원천세-330", () => false), [], "목록 접두가 없으면 원천세는 모양만으로 번호가 아니다");
  });
});

// CLAUDE.md 9: 확인할 수 없음은 재서 줄인다 — 목록 번호 조각 중 글에서 다시 뽑아내지 못하는 비율
const INDEX = path.join(DATA_DIR, "ntsCgmExpc", "index.jsonl");
describe("목록 번호를 글에서 다시 읽어 내는 비율", { skip: existsSync(INDEX) ? false : "예규 목록이 아직 없음" }, () => {
  test("목록 번호 조각의 99.5% 이상을 문장 속에서 뽑아 같은 열쇠로 맞춘다", () => {
    const nos: string[] = [];
    for (const line of readFileSync(INDEX, "utf8").split("\n")) {
      try {
        const no = String(JSON.parse(line).item?.안건번호 ?? "");
        if (no) nos.push(no);
      } catch {
        // 잘린 줄은 건너뛴다
      }
    }
    const prefixes = new Set<string>();
    for (const no of nos) for (const k of ntsNoKeys(no)) {
      const p = ntsNoPrefix(k);
      if (p) prefixes.add(p);
    }
    let frags = 0;
    const missed: string[] = [];
    for (const no of nos) {
      const m = no.match(/^(.*?)\[(.*?)\]\s*$/);
      for (const f of (m ? [m[1], m[2]] : [no]).map((s) => s.replace(/\s*[(（].*$/, "").trim())) {
        frags++;
        const want = ntsNoKeys(f);
        const got = extractNtsNos(`질의회신(${f})에 따르면`, (p) => prefixes.has(p)).map(ntsNoKey);
        if (!got.some((k) => want.includes(k))) missed.push(f);
      }
    }
    const rate = missed.length / frags;
    assert.ok(rate < 0.005, `못 읽은 조각 ${missed.length}/${frags} (${(rate * 100).toFixed(2)}%): ${missed.slice(0, 20).join(" | ")}`);
  });
});
