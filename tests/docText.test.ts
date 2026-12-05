// 사건 본문 다듬기 테스트(자료 없이 돈다). 재결례 "이유"는 줄바꿈 없이 붙어 오고, 글로 된 표는 HTML 표로 들어 있다.
// 예문은 조심 2024서5496 원문에서 따 왔다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { htmlTables, paragraphs, readBlocks, readView } from "../src/search/docText.ts";
import { TABLE_ROW } from "../src/search/text.ts";

describe("문단 나누기", () => {
  test("문장 끝 뒤의 항목 번호에서 나눈다(기존 규칙)", () => {
    assert.equal(paragraphs("경정청구를 하였다.2. 청구인 주장"), "경정청구를 하였다.\n\n2. 청구인 주장");
    assert.equal(paragraphs("우선하여야 한다.(가) 쟁점과세제도 취지는"), "우선하여야 한다.\n\n(가) 쟁점과세제도 취지는");
  });

  test("날짜의 마침표에서는 나누지 않는다", () => {
    const t = "청구법인은 2018.3.5. b 주식회사를 흡수합병하였다.";
    assert.equal(paragraphs(t), t);
  });

  test("제목 바로 뒤에 붙은 '가.'를 떼어 낸다", () => {
    assert.equal(paragraphs("1. 처분개요가. 청구법인은 1994.11.29. 설립 후"), "1. 처분개요\n\n가. 청구법인은 1994.11.29. 설립 후");
  });

  test("제목 뒤에 붙은 '(1)' · '(가)'를 떼어 낸다", () => {
    assert.equal(
      paragraphs("2. 청구법인 주장 및 처분청 의견가. 청구법인 주장(1) 쟁점과세제도의 취지에 비추어 보면"),
      "2. 청구법인 주장 및 처분청 의견\n\n가. 청구법인 주장\n\n(1) 쟁점과세제도의 취지에 비추어 보면",
    );
    assert.equal(paragraphs("처분하였다.나. 처분청 의견(1) 미환류소득 관련 법령"), "처분하였다.\n\n나. 처분청 의견\n\n(1) 미환류소득 관련 법령");
  });

  test("표 제목(＜표1＞ …)은 새 줄에서 시작한다. 글 속의 '아래 ＜표1＞과 같이'는 그대로", () => {
    assert.equal(
      paragraphs("이월결손금이 아래 ＜표1＞과 같이 남아 있다.＜표1＞ 2023사업연도 이월결손금 기말잔액"),
      "이월결손금이 아래 ＜표1＞과 같이 남아 있다.\n\n＜표1＞ 2023사업연도 이월결손금 기말잔액",
    );
    assert.equal(paragraphs("신고하였다가,＜표2＞ 당초 미환류소득 산정 내역"), "신고하였다가,\n\n＜표2＞ 당초 미환류소득 산정 내역");
  });

  test("표 줄은 건드리지 않는다", () => {
    const t = `${TABLE_ROW}1. 가. 나 │ (1) 다`;
    assert.equal(paragraphs(t), t);
  });
});

describe("HTML 표 → 표 줄", () => {
  test("행마다 한 줄, 칸은 │, 칸 안의 문단은 ⏎", () => {
    const html = `비교<table cellpadding="0"><tbody><tr><td valign="middle"> <p>개정 전 </p> </td><td> <p>개정 후 </p> </td></tr><tr><td> <p>제100조의32 </p> <p>⑦ 다음 사업연도 </p> </td><td>그 다음 2개 사업연도</td></tr></tbody></table>(라) 다음`;
    assert.equal(htmlTables(html), `비교\n${TABLE_ROW}개정 전 │ 개정 후\n${TABLE_ROW}제100조의32 ⏎ ⑦ 다음 사업연도 │ 그 다음 2개 사업연도\n(라) 다음`);
  });

  test("빈 표 · 표가 없는 글은 그대로", () => {
    assert.equal(htmlTables("글만 있다"), "글만 있다");
    assert.equal(htmlTables("앞<table><tr><td> </td></tr></table>뒤"), "앞\n뒤");
  });
});

// 읽기 보기: 글자는 그대로 두고 줄만 나눈다. 예문은 조심 2024서5496 · 1989년 결정문(한 문장이 600자 넘게 이어지는 옛 글)에서.
describe("읽기 보기(readBlocks)", () => {
  const OLD =
    "1. 청구인 주장청구인은 부산시에서 제조업을 영위하는 사업자로서 처분청이 청구인의 소득세를 실지조사 결정함에 있어 청구인의 사업용 자산중 금융기관에 예입한 정기예금, 부금등의 금융자산을 업무와 관련없이 출자금에서 인출하여 이자 소득을 목적으로 하여 예입한 것으로 보고 이를 사업용 자산에서 제외하여 월별로 출자금액을 계산함으로서 부수로 되는 부분은 출자금을 초과한 인출금으로 보아 인출금 적수를 계산하고 그에 상당한 차입금 적수에 대한 지급이자를 필요경비에 불산입하였는바, 청구인의 정기예금등은 당기업이 필요한 자금을 차입하고 있는 금융기관에 대하여 자금대출시 금융관행에 따라 내면적으로 일정액의 예금 보유가 강제되어 보유하게 되었으며 은행의 제예금은 금융기관 대출금에 대한 담보 물건으로 설정되어 기업의 신용도를 제고하는 역할을 하고 있으므로 예금, 적금등을 사업과 관련없는 자산으로 보아 출자금 계산시 자산에서 제외함은 부당하다는 주장이다.";

  test("제목에 본문이 바로 붙은 옛 글: 제목을 떼어 낸다", () => {
    const b = readBlocks(paragraphs(OLD));
    assert.deepEqual(b[0], { t: "h1", lines: ["1. 청구인 주장"] });
    assert.equal(b[1].t, "p");
    assert.ok(b[1].lines[0].startsWith("청구인은 부산시에서"));
  });

  test("긴 문장은 이음 자리(…는바, …으며, …으므로)에서 줄을 나눈다 — 글자는 그대로", () => {
    const b = readBlocks(paragraphs(OLD));
    const p = b[1];
    assert.ok(p.lines.length >= 3, `줄 수 ${p.lines.length}`);
    assert.ok(p.lines.some((l) => l.endsWith("불산입하였는바,")));
    assert.ok(p.lines.some((l) => l.endsWith("되었으며")));
    assert.ok(p.lines.some((l) => l.endsWith("있으므로")));
    // 줄을 다시 이으면 원문과 글자가 같다
    assert.equal("1. 청구인 주장" + p.lines.join(" "), OLD);
    // 너무 잘게 자르지 않는다
    assert.ok(p.lines.every((l) => l.length >= 25), p.lines.map((l) => l.length).join(","));
  });

  test("짧은 문단은 나누지 않는다", () => {
    const t = "청구법인은 이에 불복하여 2024.9.27. 심판청구를 제기하였다.";
    assert.deepEqual(readBlocks(t), [{ t: "p", lines: [t] }]);
  });

  test("여러 문장이 든 긴 문단은 문장마다 줄을 바꾼다(날짜의 마침표는 문장 끝이 아니다)", () => {
    const s1 = "청구법인은 2018.3.5. b 주식회사를 흡수합병하면서 피합병법인으로부터 2016∼2018사업연도에 발생한 이월결손금을 승계받았다.";
    const s2 = "처분청은 2022.2.10. 청구법인의 청구를 받아들여 2020사업연도 법인세를 경정하였고 이후 기획재정부 유권해석에 따라 수정신고를 안내하였다.";
    assert.deepEqual(readBlocks(`${s1} ${s2}`), [{ t: "p", lines: [s1, s2] }]);
  });

  test("제목 · 표 · 문단을 덩어리로", () => {
    const t = paragraphs(`1. 처분개요가. 청구법인은 내국법인이다.＜표9＞ 개정 전후 비교\n${TABLE_ROW}개정 전 │ 개정 후\n${TABLE_ROW}가 │ 나\n2. 청구법인 주장 및 처분청 의견가. 청구법인 주장(1) 쟁점과세제도의 취지에 비추어 보면 우선하여야 한다.`);
    assert.deepEqual(
      readBlocks(t).map((b) => [b.t, b.lines[0]]),
      [
        ["h1", "1. 처분개요"],
        ["p", "가. 청구법인은 내국법인이다."],
        ["p", "＜표9＞ 개정 전후 비교"],
        ["table", `${TABLE_ROW}개정 전 │ 개정 후`],
        ["h1", "2. 청구법인 주장 및 처분청 의견"],
        ["h2", "가. 청구법인 주장"],
        ["p", "(1) 쟁점과세제도의 취지에 비추어 보면 우선하여야 한다."],
      ],
    );
  });
});

describe("읽기 보기 — 제목은 번호가 이어질 때만", () => {
  test("본문 속 목록의 '1. …'은 큰 제목이 아니다(앞 제목이 3이면 다음은 4여야 한다)", () => {
    const t = "1. 처분개요\n\n가. 청구법인은 내국법인이다.\n\n2. 청구법인 주장\n\n3. 심리 및 판단\n\n1. 각 사업연도의 소득에 대한 세액 감면(면제를 포함한다)\n\n4. 결론";
    assert.deepEqual(
      readBlocks(t).filter((b) => b.t === "h1").map((b) => b.lines[0]),
      ["1. 처분개요", "2. 청구법인 주장", "3. 심리 및 판단", "4. 결론"],
    );
  });

  test("작은 제목(가. 나. …)도 큰 제목 아래에서 차례대로일 때만", () => {
    const t = "2. 청구법인 주장 및 처분청 의견\n\n가. 청구법인 주장\n\n다. 엉뚱한 줄\n\n나. 처분청 의견";
    assert.deepEqual(
      readBlocks(t).map((b) => [b.t, b.lines[0]]),
      [["h1", "2. 청구법인 주장 및 처분청 의견"], ["h2", "가. 청구법인 주장"], ["p", "다. 엉뚱한 줄"], ["h2", "나. 처분청 의견"]],
    );
  });

  test("빈칸 없이 붙은 문장도 나눈다(긴 문단에서 — 짧은 문단은 나누지 않는다는 규칙은 그대로)", () => {
    const s1 = "청구법인은 정보통신사업 관련 컨설팅 및 정보통신기기 생산을 주요 사업으로 영위하는 내국법인으로 「조세특례제한법」 제100조의32에 따른 미환류소득에 대한 법인세 과세제도 적용대상이다.";
    const s2 = "청구법인은 2018.3.5. b 주식회사를 흡수합병하면서 피합병법인으로부터 2016∼2018사업연도에 발생한 이월결손금을 승계받았다.";
    assert.deepEqual(readBlocks(s1 + s2)[0].lines, [s1, s2]);
  });
});

// 누구의 말인가(청구인 주장 · 처분청 의견 · 심판원 판단)를 제목에서 읽어 덩어리에 붙이고, 판단 부분의 결론 문장을 표시한다.
describe("읽기 보기 — 주장 · 의견 · 판단 구분과 결론 문장(readView)", () => {
  const DOC = [
    "1. 처분개요",
    "가. 청구법인은 내국법인이다.",
    "2. 청구법인 주장 및 처분청 의견",
    "가. 청구법인 주장",
    "(1) 이월된 초과환류액의 공제가 우선하여야 하므로 이 건 처분은 부당하다.",
    "나. 처분청 의견",
    "(1) 이월결손금 공제가 우선하므로 이 건 처분은 정당하다.",
    "3. 심리 및 판단",
    "가. 쟁점",
    "이월된 초과환류액을 이월결손금보다 우선 공제할 수 있는지 여부",
    "나. 판단",
    "청구법인은 초과환류액을 우선 공제하여야 한다고 주장한다. 그러나 관련 규정에 비추어 공제 순서를 선택할 수 없으므로 청구주장은 받아들이기 어렵다. 따라서 처분청이 경정청구를 거부한 이 건 처분은 달리 잘못이 없는 것으로 판단된다.",
    "4. 결론",
    "이 건 심판청구는 심리결과 청구주장이 이유 없으므로 「국세기본법」 제80조의2에 의하여 주문과 같이 결정한다.",
  ].join("\n\n");
  const v = readView(DOC);
  const at = (start: string) => v.find((b) => b.lines[0].startsWith(start))!;

  test("제목에 따라 누구의 말인지 붙는다", () => {
    assert.equal(at("가. 청구법인은").role, undefined);
    assert.equal(at("가. 청구법인 주장").role, "taxpayer");
    assert.equal(at("(1) 이월된").role, "taxpayer");
    assert.equal(at("나. 처분청 의견").role, "agency");
    assert.equal(at("(1) 이월결손금").role, "agency");
    assert.equal(at("3. 심리 및 판단").role, "judge");
    assert.equal(at("이월된 초과환류액을 이월결손금보다").role, "judge");
    assert.equal(at("이 건 심판청구는").role, "judge");
  });

  test("'주장 및 의견'처럼 둘이 섞인 큰 제목은 어느 쪽도 아니다", () => {
    assert.equal(at("2. 청구법인 주장 및 처분청 의견").role, undefined);
  });

  test("판단 부분은 문장마다 줄을 나누고, 결론 문장만 표시한다", () => {
    const p = at("청구법인은 초과환류액을");
    assert.deepEqual(p.lines, [
      "청구법인은 초과환류액을 우선 공제하여야 한다고 주장한다.",
      "그러나 관련 규정에 비추어 공제 순서를 선택할 수 없으므로 청구주장은 받아들이기 어렵다.",
      "따라서 처분청이 경정청구를 거부한 이 건 처분은 달리 잘못이 없는 것으로 판단된다.",
    ]);
    assert.deepEqual(p.key, [1, 2]);
    assert.deepEqual(at("이 건 심판청구는").key, [0]);
  });

  test("주장 · 의견 부분의 '부당하다' · '정당하다'는 결론으로 표시하지 않는다(당사자의 말이다)", () => {
    assert.equal(at("(1) 이월된").key, undefined);
    assert.equal(at("(1) 이월결손금").key, undefined);
  });

  test("옛 결정문의 큰 제목(1. 청구인 주장 · 2. 국세청장 의견 · 4. 심리 및 판단)", () => {
    const old = readView(["1. 청구인 주장", "청구인은 부당하다는 주장이다.", "2. 국세청장 의견", "당초 처분은 정당하다는 의견이다.", "3. 쟁점", "쟁점은 필요경비 산입 여부이다.", "4. 심리 및 판단", "당초 처분은 잘못이 없다."].join("\n\n"));
    assert.deepEqual(old.map((b) => b.role), ["taxpayer", "taxpayer", "agency", "agency", undefined, undefined, "judge", "judge"]);
    assert.deepEqual(old[7].key, [0]);
  });
});

describe("읽기 보기 — 실제 화면에서 본 보강(조심 2024서5496)", () => {
  test("괄호로 끝난 문장(…할 것이다(같은 뜻임).) 뒤에서도 문장을 나눈다", () => {
    const a = "이는 합병법인의 법인세 과세표준 계산 시 적용되는 이월결손금 공제한도를 기업소득 계산 시에는 적용하지 아니하는 것으로서 청구주장은 받아들이기 어렵다 할 것이다(조심 2023서7720, 2024.6.4. 같은 뜻임).";
    const b = "따라서, 처분청이 청구법인의 경정청구를 거부한 이 건 처분은 달리 잘못이 없다고 판단된다.";
    // 제목은 번호가 1부터 이어져야 제목으로 본다(앞의 규칙) — 실제 글처럼 1 · 2 뒤에 3을 둔다
    const v = readView(`1. 처분개요\n\n2. 청구법인 주장 및 처분청 의견\n\n3. 심리 및 판단\n\n${a} ${b}`);
    assert.deepEqual(v[3].lines, [a, b]);
    assert.deepEqual(v[3].key, [1]);
  });

  test("'…한 점, …한 점 등에 비추어'는 점마다 줄을 나눈다", () => {
    const s = "청구법인의 미환류소득에 대한 법인세 계산 시에 이미 공제한 이월결손금을 다음 사업연도에 재차 차감하도록 명시적으로 규정하고 있지 아니한 점, 미환류소득에 대한 법인세와 관련한 기업소득 산정 시에 당초 승계된 이월결손금이 공제된 이상 다음 사업연도에는 재차 공제하지 아니하는 것이 쟁점과세제도의 취지에 부합하는 점 등에 비추어 청구주장은 받아들이기 어렵다.";
    const lines = readBlocks(s)[0].lines;
    assert.equal(lines.length, 2);
    assert.ok(lines[0].endsWith("아니한 점,"));
    assert.equal(lines.join(" "), s);
  });

  test("'4. 결론이 건 심판청구는 …'은 제목 '4. 결론'을 떼어 낸다", () => {
    assert.equal(paragraphs("판단된다.4. 결론이 건 심판청구는 심리결과 청구주장이 이유 없으므로 주문과 같이 결정한다."), "판단된다.\n\n4. 결론\n\n이 건 심판청구는 심리결과 청구주장이 이유 없으므로 주문과 같이 결정한다.");
  });
});

describe("읽기 보기 — 보강 2", () => {
  test("빈칸 없이 붙은 '…같은 뜻임).따라서, …'도 문장을 나눈다", () => {
    const a = "이는 합병법인의 법인세 과세표준 계산 시 적용되는 이월결손금 공제한도를 기업소득 계산 시에는 적용하지 아니하는 것으로서 청구주장은 받아들이기 어렵다 할 것이다(조심 2023서7720, 2024.6.4. 같은 뜻임).";
    const b = "따라서, 처분청이 청구법인의 경정청구를 거부한 이 건 처분은 달리 잘못이 없다고 판단된다.";
    assert.deepEqual(readBlocks(a + b)[0].lines, [a, b]);
  });

  test("＜별지＞ 뒤는 판단이 아니다(관련 법령을 옮겨 적은 부분)", () => {
    const v = readView("1. 처분개요\n\n2. 청구인 주장\n\n3. 심리 및 판단\n\n이 건 처분은 잘못이 없다.\n\n＜별지＞ 관련 법령\n\n(1) 조세특례제한법 제100조의32는 정당하다.");
    assert.deepEqual(v.map((b) => b.role), [undefined, "taxpayer", "judge", "judge", undefined, undefined]);
    assert.equal(v[5].key, undefined);
  });
});

// 판결문. 하급심(국세법령정보시스템): "주 문 / 청 구 취 지 / 이 유" 줄 + 번호 제목. 대법원(법제처): 【주 문】【이 유】 + "제1점에 대하여".
describe("읽기 보기 — 판결문", () => {
  const LOWER = [
    "사 건", "2024구합92906 법인세경정거부처분취소", "원 고", "A", "피 고", "00세무서장",
    "주 문", "1. 피고가 원고에 대하여 한 법인세 경정청구 거부처분을 모두 취소한다.", "2. 소송비용은 피고가 부담한다.",
    "청 구 취 지", "주문과 같다.",
    "이 유",
    "1. 처분의 경위", "가. 원고는 상호출자제한기업집단에 속하는 내국법인이다.",
    "2. 관계 법령", "별지 기재와 같다.",
    "3. 이 사건 각 처분의 적법 여부",
    "가. 미환류소득에 대한 법인세 과세제도", "이 제도는 기업소득을 가계로 환류시키기 위한 것이다.",
    "나. 원고의 주장 요지", "이 사건 이월결손금은 매년 차감되어야 하므로 이 사건 각 처분은 위법하다.",
    "다. 구체적 판단", "관련 규정의 문언과 취지에 비추어 보면 이 사건 이월결손금은 매 사업연도 차감할 수 있다고 보아야 한다. 따라서 이 사건 각 처분은 위법하다.",
    "4. 결론", "원고의 청구는 이유 있으므로 이를 인용하기로 하여 주문과 같이 판결한다.",
  ].join("\n\n");
  const v = readView(LOWER);
  const at = (start: string) => v.find((b) => b.lines[0].startsWith(start))!;

  test("'주 문' · '청 구 취 지' · '이 유' 줄은 큰 제목이고, 그 뒤 번호 제목은 1부터 다시 센다", () => {
    assert.deepEqual(
      v.filter((b) => b.t === "h1").map((b) => b.lines[0]),
      ["주문", "청구취지", "이유", "1. 처분의 경위", "2. 관계 법령", "3. 이 사건 각 처분의 적법 여부", "4. 결론"],
    );
    // 주문의 "1. 피고가 … 취소한다."는 제목이 아니다
    assert.equal(at("1. 피고가").t, "p");
  });

  test("원고의 주장 → 원고 쪽, 판단 · 결론 → 법원, 처분의 경위 · 관계 법령 · 제도 설명은 어느 쪽도 아니다", () => {
    assert.equal(at("가. 원고는").role, undefined);
    assert.equal(at("별지 기재와").role, undefined);
    assert.equal(at("이 제도는").role, undefined);
    assert.equal(at("이 사건 이월결손금은 매년").role, "taxpayer");
    assert.equal(at("관련 규정의").role, "judge");
    assert.equal(at("원고의 청구는").role, "judge");
  });

  test("법원 판단의 결론 문장만 표시한다(원고 주장의 '위법하다'는 아니다)", () => {
    assert.equal(at("이 사건 이월결손금은 매년").key, undefined);
    assert.deepEqual(at("관련 규정의").key, [0, 1]);
    assert.deepEqual(at("원고의 청구는").key, [0]);
  });

  test("피고의 주장은 과세관청 쪽", () => {
    const w = readView("이 유\n\n1. 처분의 경위\n\n2. 당사자의 주장\n\n가. 원고의 주장\n\n처분은 위법하다.\n\n나. 피고의 주장\n\n처분은 적법하다.\n\n3. 판단\n\n처분은 적법하다.");
    assert.deepEqual(w.map((b) => b.role), [undefined, undefined, undefined, "taxpayer", "taxpayer", "agency", "agency", "judge", "judge"]);
  });

  test("대법원 판결: 【주 문】【이 유】, 주장 · 판단 제목이 없으면 이유 전체가 법원 판단", () => {
    const sup = paragraphs("【원고, 상고인】 천호기업주식회사\n【피고, 피상고인】 광화문세무서장\n【주    문】\n  상고를 기각한다.\n  상고비용은 원고의 부담으로 한다.\n\n【이    유】  상고이유를 판단한다.\n  제1점에 대하여,\n  원심의 사실인정 및 판단은 수긍이 가고 거기에 채증법칙의 위배가 있다고 할 수 없으므로 이 점에 대한 논지는 이유없다.\n  2.  제2, 3점에 대하여,\n원심판결은 정당하고 거기에 법리오해의 위법이 없다.");
    const s = readView(sup);
    assert.deepEqual(s.filter((b) => b.t === "h1").map((b) => b.lines[0]), ["주문", "이유", "2.  제2, 3점에 대하여,"]);
    const i = s.findIndex((b) => b.lines[0] === "이유");
    assert.ok(s.slice(0, i).every((b) => !b.role), "이유 앞(당사자 · 주문)은 띠 없음");
    assert.ok(s.slice(i).every((b) => b.role === "judge"));
    assert.equal(s[i + 1].lines[0], "상고이유를 판단한다.");
    assert.deepEqual(s.find((b) => b.lines[0].startsWith("원심의 사실인정"))!.key, [0]);
    assert.deepEqual(s.find((b) => b.lines[0].startsWith("원심판결은 정당하고"))!.key, [0]);
  });
});
