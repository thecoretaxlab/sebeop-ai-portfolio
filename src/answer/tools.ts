// 답변 모델이 호출하는 도구. 결과는 조회 함수의 반환값을 그대로 JSON으로 넘긴다(found / not_available).
import type Anthropic from "@anthropic-ai/sdk";
import { getAddenda, type AddendaResult } from "../corpus/addenda.ts";
import { getArticle, type LookupResult } from "../corpus/lookup.ts";
import { findRulings, type RulingKind } from "../corpus/rulings.ts";
import { annotateArticle, historyView } from "./articleHistory.ts";
import { admrulArticles, admrulSearch, amendment, interpretations, KINDS, openDocuments, searchMaterials } from "./materials.ts";
import { precedentMap } from "./precedentMap.ts";
import { requirementsSkeleton } from "./requirements.ts";
import { calcCapitalGains, cgtInputFromTool } from "../calc/capitalGains.ts";
import { calcGiftTax, giftInputFromTool } from "../calc/giftTax.ts";
import { acqInputFromTool, calcAcquisitionTax } from "../calc/acquisitionTax.ts";
import { compareMarkdown, compareScenarios, type CompareFound, type CompareInput, type NoCalcTax, type Part } from "../calc/compare.ts";
import { trimAddenda, trimArticle } from "./trim.ts";

/** search_rulings가 고를 수 있는 종류. null이면 전부 섞는다 */
const RULING_SOURCES: readonly RulingKind[] = ["ttSpecialDecc", "prec", "detc", "expc", "ntsCgmExpc"];
/** 다섯 종류를 섞을 때 싣는 건수(판례 5 · 헌재 1 · 해석례 1 · 예규 3 · 재결례 2 몫 — rulings.ts MIX_SHARE) */
const RULINGS_LIMIT = 12;

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "get_article",
    description:
      "기준일에 시행 중이던 법령 조문 원문을 조회한다. 조문을 인용하기 전에 반드시 호출한다. " +
      "결과는 status가 found(조문 원문 · 근거 시행본) 또는 not_available(확인할 수 없는 이유 · 확인 가능 범위)이다. " +
      "found의 version.textFrom ~ textUntil(\"\"이면 현재까지)은 이 글자가 그대로 시행된 기간이라, 그 안의 다른 기준일로 다시 조회할 필요가 없다. " +
      "답변에 시행본을 적을 때는 version.cite(그 시행본의 시행일, 예: \"2019.2.12. 시행본\")를 그대로 옮기고, 조회에 넣은 as_of(결과의 asOf)를 시행본 날짜로 적지 않는다. " +
      "not_available이면 추정으로 메우지 말고 확인하지 못했다고 답한다. 기준일에 없는 조문이면 hint에 그 번호가 있던 기간과 당시 시행본에서 제목의 말이 든 조문이 온다(같은 내용인지는 그 조문을 조회해 확인한다). " +
      "받아 둔 법령: 국세 · 지방세 · 관세 세법 전부(제정본부터), 민법 · 상법 · 신탁법 · 민사집행법 · 채무자회생법 · 자본시장법 · 공정거래법 · 외부감사법 · 외국환거래법 · 금융실명법 · 중소기업 · 벤처 · 공익법인, 근로기준법 · 퇴직급여 · 최저임금 · 4대보험, " +
      "주택법 · 건축법 · 농지법 · 도시정비법 · 국토계획법 · 토지보상법 · 공공주택 · 민간임대주택법 · 주택 및 상가 임대차보호법 · 부동산등기법 · 부동산실명법 · 부동산거래신고법 · 가격공시법 · 재건축초과이익환수법, 행정기본법 · 행정절차법 · 행정심판법 · 행정소송법, 세무사법 · 공인회계사법, " +
      "헌법 · 민사소송법 · 형법 · 형사소송법 · 특정범죄가중처벌법 · 헌법재판소법 · 지방자치법 · 국유재산법. 사법 · 행정법 요건(상속 순위 · 유류분 · 소유권 이전 시기 · 법인 합병 · 주주 · 임대차 · 신탁 · 회생 등)이 결론을 좌우하면 그 조문도 조회한다 — 기억으로 쓰지 않는다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: {
          type: "string",
          description: '법령명 또는 실무 약칭. 예: "소득세법", "소득세법 시행령", "소법", "소령", "상증법"',
        },
        article: {
          type: "string",
          description: '조문. 항 · 호까지 지정 가능. 예: "제20조의2", "제116조제2항", "제59조제1항제4호"',
        },
        as_of: {
          type: "string",
          description: "기준일 YYYY-MM-DD. 판단 대상 사건의 날짜(양도일 · 증여일 · 과세기간 종료일 · 지급일 등)",
        },
      },
      required: ["law", "article", "as_of"],
      additionalProperties: false,
    },
  },
  {
    name: "calc_capital_gains",
    description:
      "양도소득세를 코드가 계산한다(AI 아님): 양도일 시행본의 소득세법 세율표 · 장기보유특별공제표(표 1 · 표 2) · 기본공제 · 고가주택 기준 · 환산취득가액 · 개산공제 · 조합원입주권 양도차익 산식을 원문에서 읽어, " +
      "단계마다 금액 · 식 · 근거 시행본(steps · cites)과 계산에 쓴 가정(notes)을 돌려준다. 세액이 필요한 답은 손으로 계산하지 말고 이 도구를 부르고 그 단계 · 근거를 옮긴다. " +
      "판단이 필요한 입력(1세대1주택 여부 · 조정대상지역 중과 대상 · 비사업용 토지 · 미등기 · 거주기간)은 조문 · 선례로 정한 뒤 넣는다. " +
      "지원 범위: 2010년 이후 양도, 분양권은 2021.6.1. 이후, 다주택 중과는 2018.4.1. 이후, 입주권은 원조합원이 청산금을 납부한 경우. 감면 · 농어촌특별세 · 가산세 · 상속 · 증여 기산일 특례는 계산하지 않는다 — 지원하지 않으면 not_available로 그 이유를 준다.",
    // strict가 아니다: API는 strict 도구 전체의 nullable(type 배열 · anyOf) 칸을 한 묶음으로 세어 16개를 넘으면 400을 낸다(계산 도구 셋만 21개). 입력 검사는 각 계산기의 validate가 invalid_input으로 돌려준다(교훈 69 · tests/tools.schema.test.ts).
    strict: false,
    input_schema: {
      type: "object",
      properties: {
        asset: { type: "string", enum: ["house", "membership", "presale", "land"], description: "house 주택(딸린 토지 포함) · membership 조합원입주권 · presale 분양권 · land 토지 · 건물" },
        transfer_date: { type: "string", description: "양도일 YYYY-MM-DD(기준일)" },
        acquisition_date: { type: "string", description: "취득일 YYYY-MM-DD(입주권은 종전 주택 · 토지의 취득일)" },
        transfer_price: { type: "number", description: "양도가액(원)" },
        acquisition_price: { type: ["number", "null"], description: "실지 취득가액(원). 없으면 null — 그때는 기준시가 둘로 환산한다" },
        standard_at_acquisition: { type: ["number", "null"], description: "환산용 취득 당시 기준시가(원). 실지 취득가액이 있으면 null" },
        standard_at_transfer: { type: ["number", "null"], description: "환산용 양도 당시 기준시가(원). 입주권은 관리처분계획인가일 당시" },
        expenses: { type: ["number", "null"], description: "자본적지출 + 양도비(원). 환산취득가액이면 무시되고 개산공제를 쓴다" },
        residence_years: { type: ["number", "null"], description: "보유기간 중 거주기간(년). 1세대1주택 표 2용" },
        one_house: { type: "boolean", description: "1세대1주택 비과세 대상인가(판단 결과)" },
        heavy: { type: "string", enum: ["none", "two", "three"], description: "조정대상지역 다주택 중과 대상: none · two(1세대 2주택) · three(3주택 이상). 유예 · 제외 판단을 거친 결과" },
        non_business_land: { type: "boolean", description: "비사업용 토지인가(land만)" },
        unregistered: { type: "boolean", description: "미등기양도자산인가" },
        basic_deduction_used: { type: "boolean", description: "같은 해에 양도소득 기본공제를 이미 썼는가" },
        approval_date: { type: ["string", "null"], description: "입주권: 관리처분계획인가일 YYYY-MM-DD. 아니면 null" },
        valuation: { type: ["number", "null"], description: "입주권: 종전자산 평가액(권리가액, 원)" },
        paid_in: { type: ["number", "null"], description: "입주권: 납부한 청산금(분담금, 원)" },
        post_expenses: { type: ["number", "null"], description: "입주권: 인가 후 양도비(원)" },
      },
      required: ["asset", "transfer_date", "acquisition_date", "transfer_price", "acquisition_price", "standard_at_acquisition", "standard_at_transfer", "expenses", "residence_years", "one_house", "heavy", "non_business_land", "unregistered", "basic_deduction_used", "approval_date", "valuation", "paid_in", "post_expenses"],
      additionalProperties: false,
    },
  },
  {
    name: "calc_gift_tax",
    description:
      "증여세를 코드가 계산한다(AI 아님): 증여일 시행본의 상속세 및 증여세법에서 증여재산공제(관계별 · 미성년 · 10년 합산 한도) · 혼인 · 출산 공제 · 세율표 · 과세최저한 · 세대생략 할증 · 신고세액공제(부칙 특례 포함) · 10년 내 동일인 합산과 기납부세액 공제 · 신고기한 · 연부연납 요건과 가산율을 원문에서 읽어, " +
      "단계마다 금액 · 식 · 근거 시행본(steps · cites), 신고기한(deadline), 연부연납 회차표(installments), 가정(notes)을 돌려준다. 세액이 필요한 답은 손으로 계산하지 말고 이 도구를 부르고 옮긴다. " +
      "판단이 필요한 입력(증여재산 평가액 · 인정되는 인수 채무 · 관계 · 세대생략 · 10년 내 종전 증여와 그 산출세액 · 이미 받은 공제)은 조문 · 선례로 정한 뒤 넣는다. " +
      "지원 범위: 2010년 이후 증여, 거주자 증여자. 계산하지 않는 것: 재산 평가 · 비과세 · 불산입 · 재해손실공제 · 합산배제증여재산 · 증여의제 · 가업승계 특례 · 가산세 · 물납 — 지원하지 않으면 not_available로 이유를 준다.",
    strict: false, // 계산 도구 셋은 strict 아님(위 calc_capital_gains 주석)
    input_schema: {
      type: "object",
      properties: {
        gift_date: { type: "string", description: "증여일 YYYY-MM-DD(기준일)" },
        value: { type: "number", description: "증여재산가액(원, 평가가 끝난 값)" },
        debt: { type: ["number", "null"], description: "수증자가 인수한 채무 중 객관적으로 인정되는 금액(부담부증여). 없으면 null" },
        relation: { type: "string", enum: ["spouse", "ascendant", "descendant", "other", "none"], description: "증여자가 수증자에게 누구인가: spouse 배우자 · ascendant 직계존속(부모 · 조부모) · descendant 직계비속 · other 그 밖의 친족(증여일 시행본의 촌수 범위를 확인) · none 타인" },
        recipient_minor: { type: "boolean", description: "수증자가 미성년자인가" },
        recipient_resident: { type: "boolean", description: "수증자가 거주자인가(비거주자는 증여재산공제 없음)" },
        generation_skip: { type: "boolean", description: "수증자가 증여자의 자녀가 아닌 직계비속(손자녀 등)인가 — 세대생략 할증" },
        prior_gifts_value: { type: ["number", "null"], description: "증여일 전 10년 이내 같은 사람(직계존속이면 그 배우자 포함)에게서 받은 증여재산가액 합계. 없으면 null" },
        prior_gifts_tax: { type: ["number", "null"], description: "종전 증여의 공제 대상 산출세액(신고세액공제 전, 재차증여 중복 제외). 합산 대상이면 0도 입력" },
        prior_gifts_deduction: { type: ["number", "null"], description: "deduction_used 중 이번에 합산하는 종전 증여에 적용된 일반 증여재산공제. 합산 대상이면 0도 입력" },
        prior_gifts_tax_base: { type: ["number", "null"], description: "납부세액공제 한도 산식의 종전 증여 과세표준. 합산 대상이면 0도 입력. 확인되지 않으면 추정 금지" },
        deduction_used: { type: ["number", "null"], description: "10년 이내 이미 받은 증여재산공제(같은 호). 없으면 null" },
        marriage_birth_deduction: { type: ["number", "null"], description: "혼인 · 출산 증여재산공제로 적용할 금액(2024년 이후 · 직계존속). 없으면 null" },
        appraisal_fee: { type: ["number", "null"], description: "감정평가 수수료. 없으면 null" },
        filed_on_time: { type: "boolean", description: "신고기한 안에 신고하는가(신고세액공제)" },
        installment_years: { type: ["number", "null"], description: "연부연납 희망 기간(년, 최장 5). 회차표가 필요 없으면 null" },
      },
      required: ["gift_date", "value", "debt", "relation", "recipient_minor", "recipient_resident", "generation_skip", "prior_gifts_value", "prior_gifts_tax", "prior_gifts_deduction", "prior_gifts_tax_base", "deduction_used", "marriage_birth_deduction", "appraisal_fee", "filed_on_time", "installment_years"],
      additionalProperties: false,
    },
  },
  {
    name: "calc_acquisition_tax",
    description:
      "취득세 · 지방교육세 · 농어촌특별세를 코드가 계산한다(AI 아님): 취득일 시행본의 지방세법 · 농어촌특별세법 · 지방세특례제한법에서 표준세율(상속 · 무상 · 원시 · 공유물 분할 · 유상 · 주택 유상 구간과 6~9억 계산식) · 중과기준세율 · 주택 중과(법인 · 1세대 2주택 조정대상지역 · 3주택 · 4주택, 조정대상지역 시가표준액 3억 이상 주택의 증여) · 중과 예외(일시적 2주택 · 시가표준액 1억 이하 · 1세대 1주택자의 배우자 · 직계존비속 증여) · " +
      "특례(1가구 1주택 상속 · 공유물 분할) · 지방교육세 · 농어촌특별세(85㎡ 이하 서민주택 비과세) · 생애최초 감면 · 신고기한을 원문에서 읽어, 단계마다 금액 · 식 · 근거 시행본(steps · cites), 합계(total), 기한(deadline), 가정(notes)을 돌려준다. " +
      "부담부증여는 채무액(유상)과 잔액(무상)을 따로 계산해 parts로 준다. 세액이 필요한 답은 손으로 계산하지 말고 이 도구를 부르고 옮긴다. " +
      "판단이 필요한 입력(취득당시가액 · 시가표준액 · 1세대 주택 수 · 조정대상지역 여부 · 일시적 2주택 · 인정되는 채무 · 1세대 1주택자 여부)은 조문 · 선례 · 지정 공고로 정한 뒤 넣는다 — 결과를 가르는 값이 빠지면 기본값으로 계산하지 않고 invalid_input으로 무엇이 왜 필요한지 돌려준다. " +
      "지원 범위: 2011년 이후 취득, 주택 유상은 2014년 이후. 계산하지 않는 것: 과밀억제권역 · 고급주택 중과, 조례 세율 조정, 간주취득, 생애최초 외 감면, 가산세, 등록면허세 — 지원하지 않으면 not_available로 이유를 준다.",
    strict: false, // 계산 도구 셋은 strict 아님(위 calc_capital_gains 주석)
    input_schema: {
      type: "object",
      properties: {
        acquisition_date: { type: "string", description: "취득일 YYYY-MM-DD(기준일)" },
        cause: { type: "string", enum: ["purchase", "gift", "inheritance", "original", "partition"], description: "취득 원인: purchase 유상(매매 · 교환) · gift 증여 등 무상(부담부증여 포함) · inheritance 상속 · original 원시취득(신축 · 정비사업 준공 건물분) · partition 공유물 분할" },
        property: { type: "string", enum: ["house", "land", "building", "farmland"], description: "과세물건: house 주택(건물 + 부속토지) · land 토지(주택 외 — 관리처분 뒤 입주권 상태의 토지 지분 포함) · building 건축물(주택 외) · farmland 농지" },
        value: { type: "number", description: "취득당시가액 = 과세표준(원). 유상은 사실상취득가격, 무상은 시가인정액, 상속은 시가표준액" },
        whole_house_value: { type: ["number", "null"], description: "지분 취득일 때 세율 구간 판정용 전체 주택의 취득당시가액(원). 아니면 null" },
        standard_value: { type: ["number", "null"], description: "시가표준액(원, 주택). 조정대상지역 주택 증여(3억 이상 중과)와 유상 다주택 중과 예외(1억 · 2억 이하)를 가른다. 지분 · 부속토지만이면 전체 주택의 것. 모르면 null" },
        exclusive_area: { type: ["number", "null"], description: "전용면적 ㎡(주택이면 필수 — 85㎡ 이하 서민주택은 농어촌특별세 비과세). 주택이 아니면 null" },
        debt: { type: ["number", "null"], description: "부담부증여: 수증자가 인수한 채무 중 유상으로 인정되는 금액(원). 배우자 · 직계존비속은 대가 지급 입증이 있어야 한다. 없으면 null" },
        onerous_bracket_basis: { type: "string", enum: ["debt", "whole"], description: "부담부증여 유상 부분의 주택 세율 구간 기준: debt 채무액(기본, 선례가 채무 부분에 주택 유상 세율을 적용) · whole 전체 주택 가액" },
        house_count: { type: ["number", "null"], description: "유상 주택(부담부증여 채무 부분 포함): 이번 취득을 포함한 1세대 주택 수(조합원입주권 · 분양권 · 주택 과세 오피스텔 포함, 시가표준액 1억 이하 등 제외 주택은 뺀 수). 법인이거나 주택 유상이 아니면 null" },
        adjusted_area: { type: ["boolean", "null"], description: "취득일의 조정대상지역 해당 여부. 지정 공고와 계약 경과규정 확인. 미확인은 null(임의로 false 금지)" },
        redevelopment_area: { type: ["boolean", "null"], description: "중과 제외 저가주택 요건의 정비구역·사업시행구역 소재 여부. 확인 불가 null" },
        rural_small_house_area: { type: ["boolean", "null"], description: "수도권 밖 도시지역이 아닌 읍·면 소재 여부(국민주택규모 특례). 85㎡ 초과 100㎡ 이하 주택의 농특세 판단에 필요" },
        temporary_two: { type: "boolean", description: "취득일 시행본에 따른 일시적 2주택 요건과 종전 주택 처분기한을 확인했는가" },
        corporate: { type: "boolean", description: "취득자가 법인(법인으로 보는 단체 포함)인가" },
        donor_one_house: { type: "boolean", description: "증여: 1세대 1주택자의 주택을 배우자 · 직계존비속이 증여받는가(조정대상지역 중과 제외)" },
        inherit_one_house: { type: "boolean", description: "상속: 1가구 1주택 상속인가(세율 특례)" },
        first_home: { type: "boolean", description: "생애최초 주택 구입 감면 요건을 기준일 시행본으로 확인했는가. 국적·거주 목적·본인과 배우자의 무주택 이력·성년·추징 조건 확인. 일반·소형·인구감소지역 한도 구분. 감면 대상이면 다주택 중과 세율을 적용하지 않으므로 house_count가 2 이상(오피스텔·분양권 포함)이어도 그대로 넣는다" },
        first_home_type: { type: ["string", "null"], enum: ["apartment", "nonapartment", "urban", "multifamily", "other", null], description: "일반 아파트/비아파트 공동주택/도시형생활주택/다가구/기타. 소형 감면 해당 여부가 불명확하면 null" },
        unit_registered: { type: ["boolean", "null"], description: "다가구 건축물대장의 호수별 전용면적 구분 기재 여부" },
        depopulation_area: { type: ["boolean", "null"], description: "취득일 인구감소지역 공식 지정 확인. 미확인은 null" },
        first_home_education_tax: { type: ["number", "null"], description: "선택: 관할 지자체 등에서 확인한 감면 후 지방교육세(원). 보통 null — 정액 공제 사례는 계산기가 본문 산식으로 계산한다. 취득세가 전액 면제되는 사례(산출세액 ≤ 공제 한도)만 확인값이 필요하며, 사용자가 확인한 금액이 없으면 반드시 null. 임의 추정 금지" },
        metropolitan: { type: ["boolean", "null"], description: "수도권인가(유상 다주택 중과 예외의 시가표준액 기준이 수도권 1억 · 그 밖 2억으로 갈릴 때). 모르면 null" },
      },
      required: ["acquisition_date", "cause", "property", "value", "whole_house_value", "standard_value", "exclusive_area", "debt", "onerous_bracket_basis", "house_count", "adjusted_area", "redevelopment_area", "rural_small_house_area", "temporary_two", "corporate", "donor_one_house", "inherit_one_house", "first_home", "first_home_type", "unit_registered", "depopulation_area", "first_home_education_tax", "metropolitan"],
      additionalProperties: false,
    },
  },
  {
    name: "get_requirements",
    description:
      "조문 원문을 항 · 호 단위로 쪼갠 요건표 뼈대를 코드가 만든다(AI 아님): 단위마다 문언(바꾸지 않음) · 그 항 · 호를 다툰 선례 수(많은 곳이 실무에서 다투는 요건) · 선례 제목에 자주 나오는 낱말 · 그 단위를 가리키는 통칙 · 집행기준 번호. " +
      "적용하려는 규정의 요건을 하나씩 사실에 대입할 때(논점 검토 2단계) 먼저 호출해 표의 뼈대로 쓴다. 선례 수가 많은 단위는 search_rulings(keywords)로 선례를 찾아 get_document로 연다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        article: { type: "string", description: '조문. 예: "제116조", "제59조의2"' },
        as_of: { type: "string", description: "기준일 YYYY-MM-DD(그날 시행본의 문언으로 쪼갠다)" },
      },
      required: ["law", "article", "as_of"],
      additionalProperties: false,
    },
  },
  {
    name: "get_precedent_map",
    description:
      "조문 하나를 다룬 선례 전체의 그림을 코드가 엮어 준다(AI 아님): 연도별 결과(인용 = 납세자 승 · 기각 = 과세관청 승 · 각하, 예규 수), 다른 문서가 많이 인용한 기둥 선례(pillars, 인용한 문서 예), " +
      "재결례 이유에서 글자 그대로 뽑은 처분청 의견 첫 문장과 심판원 판단의 결론 문장(voices). 선례가 10건을 넘는 조문에서 search_rulings로 낱낱이 보기 전에 한 번 호출해 " +
      "어느 쪽이 주로 이기는지 · 처분청이 어떤 논리를 쓰는지 · 어느 선례가 기둥인지를 잡는다. 근거로 쓰려면 get_document로 원문을 연다(voices는 훑어보기용).",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        article: { type: "string", description: '조문. 항 · 호까지 지정 가능. 예: "제116조", "제59조제1항제4호"' },
        until: { type: ["string", "null"], description: "이 날짜(YYYY-MM-DD) 이전 결정만. 없으면 null" },
      },
      required: ["law", "article", "until"],
      additionalProperties: false,
    },
  },
  {
    name: "get_addenda",
    description:
      "조문을 가리키는 부칙 조항(시행일 · 적용례 · 경과조치)을 원문으로 모두 찾는다. " +
      "개정된 조문이 어느 사건부터 적용되는지 판단할 때 호출한다. 조문 본문과 부칙이 다르게 가리키면 부칙을 따른다. " +
      "부칙의 '이 법(영) 시행'은 공포일(promulgationDate)이 아니라 그 부칙의 시행일이다(12.31 공포 → 다음 해 1.1 시행처럼 다를 수 있다): 각 항목의 effectiveDates(수집된 시행본 기준)와 enforcement[lawNumber](그 부칙의 시행일 조항 원문)로 확인한다. " +
      "시행일이 여럿이면 원문으로 해당 조문의 날짜를 고르고, effectiveDates가 비었으면 원문의 날짜를 쓴다. " +
      "조문을 지칭하지 않는 일반 적용례 · 일반 경과조치(kind 일반적용례 · 일반경과조치, '이 영 중 ○○세에 관한 개정규정은 …부터 적용')는 이 조문을 고친 공포의 것만 싣는다. " +
      "그 공포에 이 조문 고유 경과조치가 없으면 notes(no_specific_transition)에 공포마다 밝힌다 — 그때 옛 규정이 남는지는 일반 적용례와 위임한 법률의 부칙을 함께 보고 판단하며, 없는 경과조치를 있다고 쓰지 않는다. " +
      "한도를 넘어 뺀 조항은 note에 공포일 · 번호 · 조항으로 적혀 있다(적히지 않은 것을 빠졌다고 짐작하지 않는다).",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        article: { type: "string", description: '조문. 예: "제20조의2", "제137조제3항제9호"' },
      },
      required: ["law", "article"],
      additionalProperties: false,
    },
  },
  {
    name: "get_history",
    description:
      "조문 글자가 바뀐 시점(개정 연혁)을 한 번에 본다. 결과의 구간(from ~ until, YYYYMMDD) 안에서는 조문 글자가 같고, absent 구간은 그 번호의 조문이 없던 기간(신설 전 · 삭제 뒤)이다. " +
      "개정이 잦은 조문을 여러 기준일로 볼 때 get_article을 날짜마다 부르기 전에 먼저 호출해, 필요한 구간마다 한 번씩만 get_article로 조회한다. " +
      "구간은 조문 전체 글자 기준이라 어느 항이 바뀌었는지는 get_article로 두 구간을 비교해 본다. 개정의 적용 시기(적용례 · 경과조치)는 get_addenda로 본다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        article: { type: "string", description: '조문(항 · 호는 무시하고 조 단위로 본다). 예: "제20조의2"' },
        from: { type: ["string", "null"], description: "이 날짜(YYYY-MM-DD) 이후와 겹치는 구간만. 없으면 null" },
        until: { type: ["string", "null"], description: "이 날짜(YYYY-MM-DD) 이전과 겹치는 구간만. 없으면 null(범위가 없으면 최근 구간 12개)" },
      },
      required: ["law", "article", "from", "until"],
      additionalProperties: false,
    },
  },
  {
    name: "search_rulings",
    description:
      "조문을 적은 선례(재결례 · 판례 · 예규)를 조문으로 찾는다: 조세심판원 재결례 · 판례 · 헌재 결정례 · 법제처 해석례(관련법령 · 참조조문 기준)와 국세청 예규(질의회신 · 사전답변 — 제목 · 요지 · 관련법령에 그 조문을 적은 것). " +
      "결론에 해석이 갈리는 논점이 있을 때, 근거 조문을 확인한 뒤 호출한다. 쟁점어가 있으면 keywords로 좁힌다(조문 + 쟁점어로 찾는 가장 빠른 길). " +
      "sources가 null이면 종류마다 최신 몇 건씩 섞어 싣고(판례 → 헌재 → 해석례 → 재결례 → 예규 묶음), bySource에 종류별 전체 건수가 온다. 한 종류를 더 보려면 sources로 그 종류만 고른다. " +
      "싣지 못한 건이 있으면 topics(실은 것 밖의 건까지 제목에 자주 나오는 낱말과 건수)가 온다 — 질문의 사실관계에 맞는 낱말을 keywords에 넣어 다시 찾는다(최신 몇 건만 보고 '선례 없음'으로 결론짓지 않는다). " +
      "keywords로 좁혔을 때는 notes에 좁히기 전 전체의 제목 낱말도 온다 — 사안에 다른 사정(기간의 공백 · 등록의 변경 등)이 있으면 그 낱말로도 한 번 더 찾는다. " +
      "결과의 summary는 주문 · 요지이고 전체 이유는 실려 있지 않다 — 근거로 쓰려면 결과의 ref를 get_document에 넘겨 원문을 연다. 0건이면 그 조문을 적은 선례가 색인에 없다는 뜻이지, 없다고 단정하는 근거는 아니다(조문을 적지 않은 예규는 search_materials로).",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        article: { type: "string", description: '조문. 항 · 호를 주면 그 범위로 좁힌다. 예: "제20조의2", "제116조제2항"' },
        until: { type: ["string", "null"], description: "이 날짜(YYYY-MM-DD) 이전 결정만. 기준일 당시 알려진 해석을 볼 때. 없으면 null" },
        keywords: {
          type: ["string", "null"],
          description: "제목 · 요지에 이 말이 든 건으로 좁힌다(공백 구분, 모두 포함). 조문 건수가 많을 때 쟁점어로 좁힐 때. 없으면 null",
        },
        sources: {
          type: ["array", "null"],
          items: { type: "string", enum: [...RULING_SOURCES] },
          description:
            "ttSpecialDecc=조세심판원 재결례, prec=판례(대법원 · 하급심), detc=헌재 결정례, expc=법제처 해석례, ntsCgmExpc=국세청 예규(질의회신 · 사전답변). null이면 다섯 종류 모두(종류별로 섞어서). 한 종류만 고르면 그 종류 전체의 최신순",
        },
      },
      required: ["law", "article", "until", "keywords", "sources"],
      additionalProperties: false,
    },
  },
  {
    name: "search_materials",
    description:
      "키워드로 사무실이 받아 둔 자료를 찾는다: 국세청 예규(질의회신 · 사전답변), 조세심판원 재결례, 판례, 국세청 심사례, 기본통칙, 집행기준, 조문. " +
      "조문 번호를 모를 때, 쟁점을 다룬 예규 · 선례를 찾을 때, 반대 방향의 선례가 있는지 확인할 때 쓴다. " +
      "적은 낱말이 모두 들어 있는 자료를 먼저 찾고, 없으면 흔한 낱말부터 빼 가며 다시 찾아 어느 낱말로 찾았는지(matched) 알려준다. 그래도 검색어는 법령 · 예규가 쓰는 용어 두세 낱말이 가장 잘 맞는다. 쟁점을 다른 말로도 바꿔 여러 번 찾는다. " +
      "조문으로 찾을 때는 search_rulings(law, article, keywords)를 쓴다 — 그 조문을 적은 재결례 · 판례 · 예규가 바로 나온다(이 도구는 검색어 속 조문 이름을 빼고 낱말로만 찾는다). " +
      "종류(예규 · 재결례 · 판례 …)는 검색어에 쓰지 말고 kinds로, 시점은 until로 준다 — 검색어 속 종류 낱말은 빼고 찾고, 연도 · 날짜는 그해 · 그날까지 나온 자료로 좁히는 조건이 된다. " +
      "결과는 요지뿐이다. 근거로 인용하려면 get_document로 원문을 열어 확인한다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: '검색어. 공백으로 나눈 낱말이 모두 든 자료를 찾는다. 종류 · 연도는 넣지 않는다(조문으로 찾으려면 search_rulings). 예: "주식매수선택권 행사이익"' },
        kinds: { type: ["array", "null"], items: { type: "string", enum: [...KINDS] }, description: "찾을 종류. null이면 전부(종류마다 몇 건씩)" },
        until: { type: ["string", "null"], description: "이 날짜(YYYY-MM-DD) 이전 것만(예규 · 사건). 없으면 null" },
      },
      required: ["query", "kinds", "until"],
      additionalProperties: false,
    },
  },
  {
    name: "get_document",
    description:
      "예규 · 재결례 · 판례 · 심사례 한 건의 원문(요지 · 주문 · 이유 · 회신)을 연다. 선례를 근거로 쓰거나 사실관계를 비교하기 전에 반드시 호출한다 — 요지만으로는 사실관계가 같은지, 판단 이유가 무엇인지 알 수 없다. " +
      "질문에 적힌 번호, 다른 문서가 인용한 번호도 이 도구로 확인한다. 찾지 못하면 not_available이고, 그 번호는 확인하지 못한 것으로 답변에 밝힌다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          description:
            '사건번호 · 예규 번호 · 심사례 번호, 또는 search_materials 결과의 ref. 예: "조심 2024서5496", "대법원 2019두1234", "사전-2026-법규부가-0965", "법인세과-123, 2009.5.1."(옛 예규 번호는 같은 번호가 여럿이라 날짜를 같이 적는다). ' +
            "search_materials 결과의 number나 문서 속 인용 표기를 그대로 넘겨도 된다(줄표로 이은 사건번호, 법원명 · 선고일 · 뒤에 붙은 날짜 포함).",
        },
      },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "get_interpretations",
    description:
      "조문에 달린 국세청 기본통칙과 세법집행기준의 본문을 가져온다. 조문의 요건을 과세관청이 어떻게 풀이하는지 확인할 때, 근거 조문을 확인한 뒤 호출한다. " +
      "통칙 · 집행기준에는 요건 풀이 말고도 등록 방법 · 신고 절차 같은 실무 항목이 많아 예규만으로 놓치는 기준이 있다 — 요건으로 쓰는 조문마다 한 번은 호출한다. " +
      "법률 조문은 통칙 · 집행기준 번호의 첫 마디, 시행령 조문은 둘째 마디(법 조문-시행령 조문-일련번호)로 잇는다. 시행규칙 조문에는 달려 있지 않다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        article: { type: "string", description: '조문. 예: "제27조의2"' },
        as_of: { type: "string", description: "기준일 YYYY-MM-DD(통칙은 그 당시 판)" },
      },
      required: ["law", "article", "as_of"],
      additionalProperties: false,
    },
  },
  {
    name: "search_admrul",
    description:
      "행정규칙(국세청 훈령 · 고시, 세법 관련 타 부처 규칙, 국토교통부의 조정대상지역 · 투기과열지구 지정 공고 — 2023.1.5. 이후 판)을 이름 · 현행 조문의 낱말로 찾는다. 과세관청의 절차(해석 신청 · 각종 신청의 요건 · 기한 · 처리 · 효력)는 법령이 아니라 훈령 · 고시에 있으니, " +
      "그런 절차를 권하거나 설명하기 전에 호출해 근거 규정을 찾고 get_admrul로 원문을 연다. 어느 지역이 기준일에 조정대상지역 · 투기과열지구였는지도 기억이 아니라 이 공고(as_of = 그 기준일)로 확인하고, 2023.1.5. 전 기준일은 자료 밖이라고 밝힌다. as_of를 주면 그날 시행 중이던 버전으로 찾는다. " +
      "행정규칙은 과세관청 내부 기준이라 원칙적으로 법원 · 납세자를 구속하지 않는다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: '낱말(공백으로 나눈 낱말이 모두 든 규칙). 예: "경비율", "과세전적부심사"' },
        as_of: { type: ["string", "null"], description: "기준일 YYYY-MM-DD. 없으면 null(지금 현행인 규칙)" },
      },
      required: ["query", "as_of"],
      additionalProperties: false,
    },
  },
  {
    name: "get_admrul",
    description:
      "행정규칙 한 건을 기준일 시행본 원문으로 연다. 조문을 주면 그 조문들만(여럿이면 쉼표로), 주지 않으면 목차(toc)와 앞부분을 준다. 부칙은 앞부분만. " +
      "규칙을 근거로 쓸 때는 규칙 이름 · 조문 · 시행일(effective)을 적고, 내부 기준이라는 성격(구속력의 한계)을 함께 밝힌다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        rule: { type: "string", description: "search_admrul 결과의 id, 또는 규칙 이름 그대로" },
        article: { type: ["string", "null"], description: '조문. 예: "제59조" · "제59조, 제59조의2". 없으면 null(목차 + 앞부분)' },
        as_of: { type: ["string", "null"], description: "기준일 YYYY-MM-DD. 없으면 null(현행본)" },
      },
      required: ["rule", "article", "as_of"],
      additionalProperties: false,
    },
  },
  {
    name: "get_amendment",
    description:
      "법령 개정 한 건(공포일 기준)의 공식 개정이유 · 주요내용 원문, 시행일별로 바뀐 조문 목록, 그 개정의 부칙(앞부분)을 본다. 개정의 취지 · 배경을 근거로 해석할 때 호출한다 — 취지를 기억으로 적지 않는다. " +
      "date에는 공포일을 준다(get_addenda 결과의 promulgationDate). 시행일(get_history 구간의 from)을 주면 그 시행본을 연 공포로 찾는다. article을 주면 그 조문의 바뀐 글자(신구)를 함께 싣는다. " +
      "조문별 적용례 · 경과조치는 get_addenda로 본다.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        law: { type: "string", description: "법령명 또는 실무 약칭" },
        date: { type: "string", description: "공포일(또는 시행일) YYYY-MM-DD" },
        article: { type: ["string", "null"], description: '바뀐 글자를 볼 조문. 예: "제59조의2". 없으면 null' },
      },
      required: ["law", "date", "article"],
      additionalProperties: false,
    },
  },
];

// ── compare_cases: 세 계산기를 경우(열)마다 묶어 나란히(src/calc/compare.ts). 부분 입력의 스키마는 세 계산 도구의 것을 그대로 재사용한다 ──
const calcSchema = (name: string) => (TOOLS.find((t) => t.name === name) as unknown as { input_schema: { properties: Record<string, unknown>; required: string[] } }).input_schema;
const nullableCalc = (name: string, what: string) => {
  const s = calcSchema(name);
  return { type: ["object", "null"], description: `${what}의 입력(calc가 그 종류일 때만, 아니면 null)`, properties: s.properties, required: s.required, additionalProperties: false };
};
TOOLS.push({
  name: "compare_cases",
  description:
    "경우별 비교표를 코드가 만든다(AI 아님): 경우(열)마다 양도소득세 · 증여세 · 취득세 계산기를 부분(part)으로 묶어 부르고, 열마다 세목별 세액 · 납세자별 소계 · 가족 합계 · 적용 세율 · 기한 · 적용 시행본 · 가정 · 확인할 수 없음을 표(rows · markdown)와 구조(columns · versionsMatrix · diffs · limits)로 돌려준다. " +
    "증여 대 매매, 팔고 현금 증여 대 주택 증여, 상속 대 생전 증여처럼 경우를 견주는 질문은 경우마다 따로 계산하지 말고 이 도구 한 번으로 나란히 놓는다. 같은 기준일 비교가 원칙이다(기준일이 다르면 asOfSpan.mixed). " +
    "한 부분이라도 확인할 수 없으면 그 열의 합계는 null이고 partial(확인된 부분 합 · 빠진 것)만 있다 — 그 열의 합계로 결론을 내지 않는다. 계산기가 없는 세목(상속세 · 보유세)은 calc none으로 자리를 두어 빠진 사실을 표에 남긴다. " +
    "앞 부분의 결과를 뒤 부분의 입력으로 이을 수 있다(from_part는 같은 경우 안의 앞 부분 번호를 0부터 센다 — 표 · 메시지의 'N번째 세목'은 1부터 — · from_take netProceeds(양도가액 − 양도세 합계) · payable · total → from_into value · transferPrice). calc none이면 none_tax · none_note가 필요하다. 유리 · 불리는 적지 않고 숫자와 차이(diffs)만 준다 — 판단은 답이 조문 · 선례로 한다. 경우 2~6개, 열마다 부분 1~4개.",
  // strict가 아니다: 중첩이 깊고 nullable 칸이 많아 strict 스키마 한도에 걸릴 수 있고, 입력 검사는 compare.ts validate()가 invalid_input으로 돌려준다
  strict: false,
  input_schema: {
    type: "object",
    properties: {
      title: { type: ["string", "null"], description: "비교 제목(없으면 null)" },
      baseline: { type: ["string", "null"], description: "차이(diffs)의 기준이 되는 경우 id. 없으면 첫 경우" },
      scenarios: {
        type: "array",
        description: "경우(열) 2~6개",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "경우 id(영문 · 숫자, 열마다 다르게)" },
            label: { type: "string", description: "열 제목(예: 증여 · 매매 · 부담부증여)" },
            assumptions: { type: ["array", "null"], items: { type: "string" }, description: "이 경우에 둔 가정(사실만). 없으면 null" },
            parts: {
              type: "array",
              description: "이 경우의 세목 부분 1~4개(계산기 호출 하나 = 부분 하나)",
              items: {
                type: "object",
                properties: {
                  calc: { type: "string", enum: ["cgt", "gift", "acq", "none"], description: "cgt 양도소득세 · gift 증여세 · acq 취득세 · none 계산기 없는 세목(자리만)" },
                  payer: { type: "string", enum: ["transferor", "donee", "acquirer", "heir", "donor"], description: "납세자: transferor 양도자 · donee 수증자 · acquirer 취득자 · heir 상속인 · donor 증여자" },
                  cgt: nullableCalc("calc_capital_gains", "양도소득세"),
                  gift: nullableCalc("calc_gift_tax", "증여세"),
                  acq: nullableCalc("calc_acquisition_tax", "취득세"),
                  none_tax: { type: ["string", "null"], enum: ["inheritance", "property_holding", "cgt_onerous_gift", null], description: "calc none일 때 세목: inheritance 상속세 · property_holding 보유세 · cgt_onerous_gift 부담부증여의 양도 부분(안분 미지원)" },
                  none_note: { type: ["string", "null"], description: "calc none일 때 왜 계산하지 못하는지 한 문장" },
                  from_part: { type: ["number", "null"], description: "앞 부분의 결과를 이어받을 때 그 부분 번호(0부터, 같은 경우 안의 앞 번호만). 아니면 null" },
                  from_take: { type: ["string", "null"], enum: ["netProceeds", "payable", "total", null], description: "이어받을 값" },
                  from_into: { type: ["string", "null"], enum: ["value", "transferPrice", null], description: "이 부분의 어느 입력에 넣는가" },
                },
                required: ["calc", "payer", "cgt", "gift", "acq", "none_tax", "none_note", "from_part", "from_take", "from_into"],
                additionalProperties: false,
              },
            },
          },
          required: ["id", "label", "assumptions", "parts"],
          additionalProperties: false,
        },
      },
    },
    required: ["title", "baseline", "scenarios"],
    additionalProperties: false,
  },
} as unknown as Anthropic.Beta.BetaTool);

/** 질문 모드 도구 입력(snake_case · null 허용) → CompareInput. 부분 입력은 세 계산 도구의 변환기를 그대로 쓴다 */
export function compareInputFromTool(t: Record<string, any>): CompareInput {
  const scenarios = (Array.isArray(t.scenarios) ? t.scenarios : []).map((s: any) => ({
    id: String(s?.id ?? ""),
    label: String(s?.label ?? ""),
    ...(Array.isArray(s?.assumptions) && s.assumptions.length && { assumptions: s.assumptions.map(String) }),
    parts: (Array.isArray(s?.parts) ? s.parts : []).map((p: any): Part => {
      const from = p?.from_part !== null && p?.from_part !== undefined ? { part: Number(p.from_part), take: p.from_take, into: p.from_into } : undefined;
      const payer = p?.payer;
      if (p?.calc === "cgt") return { calc: "cgt", payer, input: cgtInputFromTool(p.cgt ?? {}), ...(from && { from }) };
      if (p?.calc === "gift") return { calc: "gift", payer, input: giftInputFromTool(p.gift ?? {}), ...(from && { from }) };
      if (p?.calc === "acq") return { calc: "acq", payer, input: acqInputFromTool(p.acq ?? {}), ...(from && { from }) };
      // 기본값을 넣지 않는다 — none_tax가 없으면 compare.ts validate()가 어느 부분의 무엇이 빠졌는지 invalid_input으로 돌려준다
      return { calc: "none", payer, tax: p?.none_tax as NoCalcTax, note: String(p?.none_note ?? "") };
    }),
  }));
  return { ...(t.title && { title: String(t.title) }), ...(t.baseline && { baseline: String(t.baseline) }), scenarios };
}

/** 모델에 넘길 비교 결과: 단계(steps) · 입력 되울림 · 행(rows — 마크다운 표가 대신한다) · 부분별 시행본(열 수준 versions · versionsMatrix가 대신한다)은 빼고 마크다운 표를 붙인다 */
function trimCompare(r: CompareFound) {
  const { input: _input, rows: _rows, ...rest } = r;
  return {
    ...rest,
    columns: r.columns.map((c) => ({ ...c, parts: c.parts.map((p) => ("steps" in p ? (({ steps: _s, versions: _v, ...q }) => q)(p) : p)) })),
    markdown: compareMarkdown(r),
  };
}

export interface ToolCallRecord {
  name: string;
  input: Record<string, unknown>;
  status: "found" | "not_available" | "error";
  /** not_available의 이유 — CLAUDE.md 9: 줄여야 할 결함으로 집계한다 */
  reason?: string;
  message?: string;
  /** get_document가 본문까지 연 문서 번호(질문 모드가 "원문을 열었는가"를 대조한다) */
  opened?: string[];
  /** get_document가 찾았지만 본문을 받아 두지 못해 목록 정보(제목 · 요지)만 넘긴 문서 번호 */
  openedGist?: string[];
  /** 모델에 넘긴 결과 글자 수 — 왕복마다 다시 읽히는 양(비용)을 도구별로 보려고(2026-10-06) */
  chars?: number;
  /** compare_cases: 확인할 수 없는 부분이 있어 합계가 없는 열("열 이름: 빠진 것") — 그 열의 합계로 결론을 내면 안 된다 */
  partial?: string[];
}

/** 도구 실행. 조회 함수는 예외를 던지지 않지만, 예상 밖 오류도 대화를 끊지 않고 오류 결과로 돌려준다. */
export async function runTool(name: string, input: Record<string, any>): Promise<{ content: string; record: ToolCallRecord }> {
  try {
    const result =
      name === "get_article"
        ? await getArticle(input.law, input.article, input.as_of)
        : name === "get_addenda"
          ? await getAddenda(input.law, input.article)
          : name === "get_history"
            ? historyView(input.law, input.article, input.from, input.until)
            : name === "search_rulings"
              ? await findRulings(input.law, input.article, {
                  until: input.until ?? undefined,
                  keywords: input.keywords ?? undefined,
                  // null이면 예규까지 다섯 종류(findRulings 기본값은 검색 화면용 네 종류다)
                  sources: input.sources?.length ? input.sources : [...RULING_SOURCES],
                  // 최신순만이면 재결례가 판례 · 헌재를 밀어낸다(재결례가 수십 배 많다)
                  mix: "bySource",
                  limit: RULINGS_LIMIT,
                })
              : name === "search_materials"
                ? await searchMaterials(input.query, input.kinds, input.until)
                : name === "get_document"
                  ? await openDocuments(input.ref)
                  : name === "get_interpretations"
                    ? interpretations(input.law, input.article, input.as_of)
                    : name === "search_admrul"
                      ? admrulSearch(input.query, input.as_of)
                      : name === "get_admrul"
                        ? admrulArticles(input.rule, input.article, input.as_of)
                        : name === "get_amendment"
                          ? amendment(input.law, input.date, input.article)
                          : name === "get_precedent_map"
                            ? precedentMap(input.law, input.article, { until: input.until ?? undefined })
                            : name === "get_requirements"
                              ? await requirementsSkeleton(input.law, input.article, input.as_of)
                              : name === "calc_capital_gains"
                                ? await calcCapitalGains(cgtInputFromTool(input))
                                : name === "calc_gift_tax"
                                  ? await calcGiftTax(giftInputFromTool(input))
                                  : name === "calc_acquisition_tax"
                                    ? await calcAcquisitionTax(acqInputFromTool(input))
                                    : name === "compare_cases"
                                      ? await compareScenarios(compareInputFromTool(input))
                                      : undefined;
    if (!result) {
      return { content: `알 수 없는 도구: ${name}`, record: { name, input, status: "error", message: "unknown tool" } };
    }
    const record: ToolCallRecord = { name, input, status: result.status };
    if (result.status === "not_available") {
      record.reason = result.reason;
      record.message = result.message;
    }
    if (name === "get_document" && result.status === "found") {
      const docs = (result as { docs: { number: string; hasBody: boolean }[] }).docs;
      record.opened = docs.filter((d) => d.hasBody).map((d) => d.number);
      const gist = docs.filter((d) => !d.hasBody).map((d) => d.number);
      if (gist.length) record.openedGist = gist;
    }
    if (name === "compare_cases" && result.status === "found") {
      // 열 하나라도 확인할 수 없는 부분이 있으면 그 열을 partial에 적는다(reason은 not_available의 이유로만 쓴다) — 평가 보고가 "합계 없는 열로 결론을 냈는가"를 볼 수 있게
      const partial = (result as CompareFound).columns.filter((c) => c.misses.length);
      if (partial.length) record.partial = partial.map((c) => `${c.label}: ${c.partial.missing.join(" · ")}`);
    }
    // get_article에는 연혁에서 얻은 사실(글자가 같은 기간 · 없는 조문의 단서)을 붙인다 — 조회 함수(lookup.ts)와 검색 모드는 그대로 둔다
    const trimmed =
      name === "get_article"
        ? annotateArticle(result as LookupResult, trimArticle(result as LookupResult))
        : name === "get_addenda"
          ? trimAddenda(result as AddendaResult)
          : name === "compare_cases" && result.status === "found"
            ? trimCompare(result as CompareFound)
            : result;
    const content = JSON.stringify(trimmed);
    record.chars = content.length;
    return { content, record };
  } catch (e) {
    const message = (e as Error).message;
    return { content: `도구 실행 중 오류: ${message}`, record: { name, input, status: "error", message } };
  }
}
