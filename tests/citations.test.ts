import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { describe, test } from "node:test";
import { checkCitations, extractCitations } from "../src/eval/citations.ts";
import { parseCsvRecords } from "../src/eval/csv.ts";

describe("인용 추출", () => {
  test("여러 표기를 잡는다", () => {
    const got = extractCitations(
      "소득세법 제45조제3항에 따라… 「소득세법」 제97조의2 제1항, 소령 제40조의3, 소득세법 시행령 제122조, 상증법 제47조",
    ).map((c) => `${c.law}|${c.article}`);
    assert.deepEqual(got, [
      "소득세법|제45조제3항",
      "소득세법|제97조의2제1항",
      "소령|제40조의3",
      "소득세법 시행령|제122조",
      "상증법|제47조",
    ]);
  });

  test("§ 약식 표기와 동그라미 항 번호도 잡고, 법령명이 없으면 직전 법령을 잇는다", () => {
    const got = extractCitations("소득세법 §101② 본문이 §97조의2①을 제외한다. 소법 §45③, 그리고 §89①3호");
    assert.deepEqual(
      got.map((c) => `${c.law}|${c.article}${c.lawInferred ? "*" : ""}`),
      ["소득세법|제101조제2항", "소득세법|제97조의2제1항*", "소법|제45조제3항", "소법|제89조제1항제3호*"],
    );
  });

  test("법령명 없는 정식 표기(조문 안의 '제3호')는 인용으로 보지 않는다", () => {
    assert.deepEqual(extractCitations("각 호의 어느 하나, 제3호 및 제1항"), []);
  });
});

describe("인용 대조", () => {
  test("있는 조문은 ok, 없는 조문은 missing, 수집 대상 밖 법령은 추출 대상이 아니다", async () => {
    const r = await checkCitations("소득세법 제45조제3항, 소득세법 제999조, 도로교통법 제1조, 법인세법 제55조", "2021-01-01");
    const by = Object.fromEntries(r.map((c) => [c.cited, c.status]));
    assert.equal(by["소득세법 제45조제3항"], "ok");
    assert.equal(by["소득세법 제999조"], "missing");
    assert.equal(by["법인세법 제55조"], "ok");
    assert.equal(by["도로교통법 제1조"], undefined);
  });
});

describe("법령명을 추정한 인용", () => {
  test("추정이 빗나간 § 인용은 '원문에 없음'이 아니라 '대조 불가'로 둔다", async () => {
    // 상증세법 §70②(분납)를 가리키지만, 직전에 나온 법령이 국세기본법이라 그쪽으로 추정되는 경우
    const r = await checkCitations("국세기본법 §5 기한특례 적용 없음. 납부기한 동일, 분납 가능(§70②)", "2026-05-10");
    const c = r.find((x) => x.article === "제70조제2항");
    assert.equal(c?.status, "unverifiable");
  });
});

// 평가 15번 인용 대조(eval/runs/20260930-1147 · 1155-deep)의 거짓 경고. 기대값은 받아 둔 원문에서 확인:
// 조특령 제97조의3제2항제2호(자동말소 8년 간주)는 2020-10-07 ~ 2023-02-27 시행본에만 있다(2023.2.28. 개정으로 삭제).
const SPECIAL_DEL = "조특령 §97의3②2호";

describe("시행본 · 개정 전 표시와 연혁", () => {
  test("16항 이상(원문 항번호 '<20>')도 기준일 시행본에서 찾는다", async () => {
    const r = await checkCitations("소득세법 시행령 제155조제20항, 소령 §155⑳2호", "2026-07-01");
    assert.deepEqual(r.map((c) => `${c.article}:${c.status}`), ["제155조제20항:ok", "제155조제20항제2호:ok"]);
  });

  test("법령명과 조문 사이의 '(… 개정되기 전의 것)'은 개정 전 시행본으로 대조한다", async () => {
    const r = await checkCitations("「조세특례제한법 시행령」(2023.2.28. 대통령령 제33264호로 개정되기 전의 것) 제97조의3제2항제2호", "2026-09-18");
    assert.equal(r.length, 1);
    assert.equal(r[0].law, "조세특례제한법 시행령");
    assert.equal(r[0].article, "제97조의3제2항제2호");
    assert.equal(r[0].status, "ok_past");
    assert.match(r[0].note ?? "", /2023-02-27/);
    assert.match(r[0].note ?? "", /답이 밝힌/);
  });

  test("인용 바로 뒤 '(2023.2.28. 개정 전)' · 앞의 '구'도 읽는다", async () => {
    const after = await checkCitations(`${SPECIAL_DEL}(2023.2.28. 개정 전)에 따라`, "2026-09-18");
    assert.equal(after[0].status, "ok_past");
    assert.match(after[0].note ?? "", /답이 밝힌/);
    const old = await checkCitations(`구 ${SPECIAL_DEL}에 따라`, "2026-09-18");
    assert.equal(old[0].status, "ok_past");
  });

  test("표시가 없어도 기준일에 없는 항 · 호는 연혁에서 찾아 있던 기간을 밝힌다(missing 아님)", async () => {
    const r = await checkCitations(SPECIAL_DEL, "2026-09-18");
    assert.equal(r[0].status, "ok_past");
    assert.match(r[0].note ?? "", /2020-10-07\s*~\s*2023-02-27/);
    assert.equal(r[0].foundAt, "2023-02-27", "화면의 원문 링크는 그 조문이 있는 시행본을 연다");
  });

  test("어느 시행본에도 없던 호는 missing", async () => {
    const r = await checkCitations("조특령 §97의3②9호", "2026-09-18");
    assert.equal(r[0].status, "missing");
  });

  test("항 없이 적은 호가 여러 항에 있으면 missing이 아니다(소득세법 제17조는 제1호가 여러 항에 있다)", async () => {
    const r = await checkCitations("소득세법 §17 1호", "2026-09-18");
    assert.equal(r[0].article, "제17조제1호");
    assert.equal(r[0].status, "ok");
    assert.match(r[0].note ?? "", /항을 특정하지 못했습니다/);
  });

  test("밝힌 시점이 기준일 시행본이면 그대로 ok", async () => {
    const r = await checkCitations("조특법 §97의3①1호(2026.9.18. 시행본)", "2026-09-18");
    assert.equal(r[0].status, "ok");
  });
});

describe("약칭 · 상대 표기", () => {
  test("민특법 · 민특령 약칭", async () => {
    const text = "민특법 §6⑤에 따라 자동말소된다. 종전의 민특법 §2 5호에 따른 주택, 민특령 §34①2호";
    assert.deepEqual(
      extractCitations(text).map((c) => `${c.law}|${c.article}`),
      ["민특법|제6조제5항", "민특법|제2조제5호", "민특령|제34조제1항제2호"],
    );
    const r = await checkCitations(text, "2026-09-18");
    assert.deepEqual(r.map((c) => c.status), ["ok", "ok", "ok"]);
  });

  test("'§2 5호'는 제2조제5호다(띄어 쓴 호를 조 번호에 붙이지 않는다)", () => {
    assert.deepEqual(extractCitations("소득세법 §2 5호").map((c) => c.article), ["제2조제5호"]);
  });

  test("20항 넘는 동그라미(㉓)도 잡는다", () => {
    assert.deepEqual(extractCitations("소령 §155㉓").map((c) => `${c.law}|${c.article}`), ["소령|제155조제23항"]);
  });

  test("'법 §' · '영 §' · '같은 법 시행령 제N조' · '규칙 §'은 직전 법령의 법률 · 시행령 · 시행규칙으로 잇는다", () => {
    const got = extractCitations("조특법 §97의3①에 따라 법 §97의3①1호, 영 §97의3④, 같은 법 시행령 제97조의3제3항, 규칙 §44를 본다");
    assert.deepEqual(
      got.map((c) => `${c.law}|${c.article}|${c.lawInferred ?? ""}`),
      [
        "조특법|제97조의3제1항|",
        "조세특례제한법|제97조의3제1항제1호|relative",
        "조세특례제한법 시행령|제97조의3제4항|relative",
        "조세특례제한법 시행령|제97조의3제3항|relative",
        "조세특례제한법 시행규칙|제44조|relative",
      ],
    );
  });

  test("상대 표기는 같은 조문 번호를 앞서 밝힌 법령 계열을 먼저 따른다(직전 법령이 다른 법이어도)", () => {
    const got = extractCitations("조특법 §97의3①을 적용한다. 거주주택 특례는 소령 §155⑳이다. 자동말소 간주(영 §97의3②2호)");
    assert.equal(got.at(-1)?.law, "조세특례제한법 시행령");
    assert.equal(got.at(-1)?.article, "제97조의3제2항제2호");
  });

  test("상대 표기 인용도 연혁으로 대조한다", async () => {
    const r = await checkCitations("조특령 제97조의3을 본다. 영 §97의3②2호", "2026-09-18");
    assert.equal(r.find((c) => c.article === "제97조의3제2항제2호")?.status, "ok_past");
  });

  test("부칙 조문(부칙 §38)은 본칙 조문으로 대조하지 않는다", () => {
    const got = extractCitations("조특법 §97의3 … 부칙 §38을 통해, 부칙(법률 제19199호) §38, 조특법 부칙 제38조");
    assert.deepEqual(got.map((c) => `${c.law}|${c.article}`), ["조특법|제97조의3"]);
  });

  test("다른 법령명 안에 든 법령명('임대주택법'의 '주택법')을 잘라 읽지 않고, 모르는 법령의 §는 직전 법령으로 잇지 않는다", () => {
    const got = extractCitations("소득세법 §168, 공공임대주택법 §6 및 도로교통법 §5");
    assert.deepEqual(got.map((c) => `${c.law}|${c.article}`), ["소득세법|제168조"]);
  });

  test("옛 명칭(임대주택법)은 그 명칭의 마지막 시행본으로 대조한다", async () => {
    const r = await checkCitations("임대주택법 §6 및 소득세법 §168에 따라", "2026-09-18");
    const old = r.find((c) => c.law === "임대주택법");
    assert.equal(old?.article, "제6조");
    assert.equal(old?.status, "ok_past");
    assert.match(old?.note ?? "", /옛 명칭/);
    assert.match(old?.note ?? "", /2015-09-19/);
    assert.equal(r.find((c) => c.law === "소득세법")?.status, "ok");
  });

  test("옛 명칭의 시행본에 없는 조문은 지금 법을 옛 이름으로 부른 것으로 보고 기준일 시행본으로 대조한다(missing 아님)", async () => {
    // 상속세법은 1997.1.1. 상속세 및 증여세법으로 바뀌었고, 제45조의2는 마지막 상속세법 시행본(1995.1.1.)에 없다
    const r = await checkCitations("상속세법 §45의2", "2026-09-18");
    assert.equal(r[0].status, "ok");
    assert.match(r[0].note ?? "", /옛 명칭/);
  });
});

describe("평가문항.csv", () => {
  test("10문항을 읽고 따옴표 · 쉼표가 든 칸도 온전하다", existsSync("eval/평가문항.csv") ? {} : { skip: "평가셋(eval/)은 공개본에 넣지 않았다 — 공개하면 모델 학습 자료로 흘러 평가가 무의미해진다" }, () => {
    const qs = parseCsvRecords(readFileSync("eval/평가문항.csv", "utf8"));
    assert.equal(qs.length, 10);
    assert.equal(qs[0].번호, "1");
    assert.ok(qs[0].질문.includes("보증금 1,000만원 / 월세 100만원"));
    assert.equal(qs[5].기준일, "");
  });
});
