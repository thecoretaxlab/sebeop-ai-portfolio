// 국세청 세법집행기준 조회 · 검색 골든 테스트.
// 기대값은 받아 둔 2024년 판(2026-09-30 scripts/fetch-taxlaw-exe.ts로 받아 PDF에서 추출, 직접 확인)의 실제 항목이다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { exeForArticle, getExeItem, listExeItems, searchExe, type ExeListFound, type ExeListResult, type ExeSearchFound, type ExeSearchResult } from "../src/corpus/exeBase.ts";

function found(r: ExeListResult): ExeListFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as ExeListFound;
}

function foundSearch(r: ExeSearchResult): ExeSearchFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as ExeSearchFound;
}

describe("조문 → 집행기준", () => {
  test("소득세법 제89조 → 양도소득세 집행기준 89-154-1 교회 소유 1주택 양도시 비과세 여부 등", () => {
    const r = found(exeForArticle("소득세법", "제89조"));
    assert.equal(r.article, "제89조");
    assert.ok(r.total >= 50, `${r.total}건`);
    assert.ok(r.hits.every((h) => h.bookTitle === "양도소득세 집행기준" && h.lawArticle === "제89조"));
    const h = r.hits.find((x) => x.no === "89-154-1");
    assert.ok(h, "89-154-1이 있어야 한다");
    assert.equal(h.title, "교회 소유 1주택 양도시 비과세 여부");
    assert.equal(h.decreeArticle, "제154조");
    assert.equal(h.rgtYr, "2024");
    assert.match(h.link, /ntstBscId=200000000000001565.*ntstExrBaseSn=2024024/);
  });

  test("약칭 · 조문 표기가 달라도 같은 결과: 소법 89 = 소득세법 제89조", () => {
    assert.equal(found(exeForArticle("소법", "89")).total, found(exeForArticle("소득세법", "제89조")).total);
  });

  test("가지 조문: 소득세법 제97조의2 → 97의2-163의2-1 (제97조와 섞이지 않는다)", () => {
    const r = found(exeForArticle("소득세법", "제97조의2"));
    assert.ok(r.hits.some((h) => h.no === "97의2-163의2-1"));
    assert.ok(r.hits.every((h) => h.no.startsWith("97의2-")));
    assert.ok(found(exeForArticle("소득세법", "제97조")).hits.every((h) => h.no.startsWith("97-")));
  });

  test("국제조세 집행기준은 편마다 법이 다르다: 법인세법 제57조 · 소득세법 제156조의5는 국제조세 집행기준에서", () => {
    const corp = found(exeForArticle("법인세법", "제57조"));
    assert.ok(corp.hits.some((h) => h.bookTitle === "국제조세 집행기준" && h.no === "57-0-1" && h.title === "외국납부세액공제"));
    const inc = found(exeForArticle("소득세법", "제156조의5"));
    assert.deepEqual(
      inc.hits.map((h) => h.no),
      ["156의5-0-1", "156의5-207의7-1"],
    );
    // 국조법 제2조는 국조법 편 항목만
    const intl = found(exeForArticle("국제조세조정에 관한 법률", "제2조"));
    assert.ok(intl.hits.some((h) => h.title === "국제거래의 정의 및 거래형태"));
    assert.ok(intl.hits.every((h) => h.law === "국제조세조정에 관한 법률"));
    // 편 구분: 국조법 121 · 법인세법 99 · 소득세법 20 (책 일러두기와 같다)
    assert.equal(found(listExeItems("국제조세조정에 관한 법률")).total, 121);
  });

  test("사이트 목차에 섞여 든 다른 책 항목은 붙이지 않는다: 국세기본법 제3조에 주류면허 항목 없음", () => {
    const r = found(exeForArticle("국세기본법", "제3조"));
    assert.ok(r.hits.every((h) => !h.title.includes("면허")), r.hits.map((h) => h.title).join(", "));
    // 주류면허 항목은 주류면허법 집행기준에 있다
    assert.ok(found(exeForArticle("주류 면허 등에 관한 법률", "제3조")).hits.some((h) => h.title === "면허자의 범위"));
  });

  test("집행기준에 없는 조문은 0건 + 이유", () => {
    const r = found(exeForArticle("소득세법", "제999조"));
    assert.equal(r.total, 0);
    assert.match(r.notes[0], /항목이 없습니다/);
  });

  test("못 찾으면 예외 대신 이유: 집행기준 없는 법 · 모르는 법 · 조문 표기 오류", () => {
    const a = exeForArticle("지방세법", "제1조");
    assert.equal(a.status, "not_available");
    assert.equal(a.status === "not_available" && a.reason, "no_exe_book");
    const b = exeForArticle("없는법", "제1조");
    assert.equal(b.status === "not_available" && b.reason, "unknown_law");
    const c = exeForArticle("소득세법", "제x조");
    assert.equal(c.status === "not_available" && c.reason, "unparseable_ref");
  });
});

// 2026-10-05: 시행령 조문으로 물으면 "시행령에는 집행기준이 없습니다"라고 했다(화면은 같은 조문에 8~26건을 보여줌).
// 집행기준 번호 "52-89-1"의 둘째 마디가 시행령 조문이다 — 기본통칙(bscForArticle)과 같은 방식으로 잇는다.
describe("시행령 조문 → 집행기준(번호 둘째 마디)", () => {
  test("소득세법 시행령 제155조 → 양도소득세 집행기준 89-155-* 26건", () => {
    const r = found(exeForArticle("소득세법 시행령", "제155조"));
    assert.equal(r.total, 26);
    assert.equal(r.law, "소득세법 시행령");
    assert.equal(r.article, "제155조");
    assert.ok(r.hits.every((h) => h.decreeArticle === "제155조"));
    const h = r.hits.find((x) => x.no === "89-155-1");
    assert.equal(h?.title, "일시적 2주택 중복보유 허용기간의 변천");
    assert.ok(r.notes.some((n) => n.includes("둘째 마디")), r.notes.join(" / "));
    // 약칭도 같은 결과
    assert.equal(found(exeForArticle("소령", "155")).total, 26);
  });

  test("법인세법 시행령 제89조 → 52-89-1 시가의 범위 등 8건", () => {
    const r = found(exeForArticle("법인세법 시행령", "제89조"));
    assert.equal(r.total, 8);
    assert.ok(r.hits.some((h) => h.no === "52-89-1" && h.title === "시가의 범위"));
    assert.ok(r.hits.some((h) => h.no === "52-89-3"));
  });

  test("시행령 조문에 항목이 없으면 0건 + '항목이 없습니다'(집행기준 자체가 없다고 하지 않는다)", () => {
    const r = found(exeForArticle("법인세법 시행령", "제1조"));
    assert.equal(r.total, 0);
    assert.match(r.notes[0], /법인세법 시행령 제1조에 대한 항목이 없습니다/);
  });

  test("회귀: 법률 조문은 첫 마디 그대로(법인세법 제52조에 52-0-1과 52-89-1이 함께), 시행규칙은 여전히 없음", () => {
    const r = found(exeForArticle("법인세법", "제52조"));
    assert.equal(r.total, 16);
    assert.ok(r.hits.some((h) => h.no === "52-0-1") && r.hits.some((h) => h.no === "52-89-1"));
    const rule = exeForArticle("소득세법 시행규칙", "제72조");
    assert.equal(rule.status === "not_available" && rule.reason, "no_exe_book");
  });
});

describe("집행기준 키워드 검색", () => {
  test("1세대 1주택 비과세 → 양도소득세 집행기준 항목이 먼저", () => {
    const r = foundSearch(searchExe("1세대 1주택 비과세", { limit: 10 }));
    assert.ok(r.total >= 40, `${r.total}건`);
    // 상위 10건 중 9건이 양도소득세 집행기준(1건은 조세특례제한법 집행기준 98-98-2 미분양주택 보유기간 계산)
    assert.equal(r.hits[0].bookTitle, "양도소득세 집행기준");
    assert.ok(r.hits.filter((h) => h.bookTitle === "양도소득세 집행기준").length >= 8, r.hits.map((h) => h.bookTitle).join(", "));
    assert.ok(r.hits.some((h) => h.no === "89-155-23" && h.title === "농어촌주택의 1세대 1주택 비과세 요건"));
    // 제목에 세 말이 다 든 항목이 1위
    assert.ok(r.hits[0].matched!.every((m) => m.in === "title"));
  });

  test("AND: 말을 더하면 결과가 줄거나 같다", () => {
    const a = foundSearch(searchExe("1세대", { limit: 1 })).total;
    const b = foundSearch(searchExe("1세대 1주택", { limit: 1 })).total;
    const c = foundSearch(searchExe("1세대 1주택 비과세", { limit: 1 })).total;
    assert.ok(a > b && b >= c, `${a} > ${b} ≥ ${c}`);
  });

  test("띄어쓰기 무시 · 배열 입력: '상여처분 대표자' = ['상여 처분', '대표자']", () => {
    const a = foundSearch(searchExe("상여처분 대표자"));
    const b = foundSearch(searchExe(["상여 처분", "대표자"]));
    assert.equal(a.total, b.total);
    assert.ok(a.hits.some((h) => h.no === "67-106-3" && h.bookTitle === "법인세 집행기준"));
  });

  test("법률로 좁히기 · offset", () => {
    const r = foundSearch(searchExe("1세대 1주택", { law: "종합부동산세법", limit: 100 }));
    assert.ok(r.total > 0);
    assert.ok(r.hits.every((h) => h.law === "종합부동산세법"));
    const all = foundSearch(searchExe("1세대 1주택 비과세", { limit: 4 }));
    const page2 = foundSearch(searchExe("1세대 1주택 비과세", { limit: 2, offset: 2 }));
    assert.deepEqual(page2.hits.map((h) => h.sn), all.hits.slice(2, 4).map((h) => h.sn));
  });

  test("빈 검색어는 invalid_input", () => {
    const r = searchExe("  ");
    assert.equal(r.status === "not_available" && r.reason, "invalid_input");
  });
});

describe("항목 본문", () => {
  test("89-154-1 본문은 PDF에서 읽을 수 있는 한글로", () => {
    const r = getExeItem("89-154-1", "소득세법");
    assert.equal(r.status, "found");
    if (r.status !== "found") return;
    assert.match(r.item.text, /1거주자로 보는 교회가 주택을 양도하는 경우에는 1세대 1주택 비과세 규정이/);
    assert.equal(r.item.bookTitle, "양도소득세 집행기준");
  });

  test("번호가 여러 책에 겹치면 알려 준다(1-0-1)", () => {
    const r = getExeItem("1-0-1");
    assert.equal(r.status, "found");
    assert.ok(r.status === "found" && r.notes.some((n) => n.includes("같은 번호가")));
  });
});

test("sn은 책마다 겹친다: book을 주면 그 책의 항목", () => {
  // 2024076은 국제조세 13-0-3과 양도소득세 89-155-17이 같이 쓴다
  const r = getExeItem("2024076", undefined, "양도소득세 집행기준");
  assert.ok(r.status === "found" && r.item.no === "89-155-17", r.status === "found" ? r.item.no : r.message);
});
