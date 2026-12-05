// 판례 · 국세청 예규 · 조세심판원 재결례 · 법제처 해석례 · 행정규칙 · 헌재결정례 API. 확인된 동작은 docs/sources.md.
const BASE = "https://www.law.go.kr/DRF";

export type RulingTarget = "prec" | "ntsCgmExpc" | "ttSpecialDecc" | "expc" | "admrul" | "detc";

/**
 * 제목(안건명 · 사건명 · 행정규칙명) 검색으로 세법 관련 건을 고르는 낱말. 검색은 부분일치라
 * "세법"이 소득세법 · 법인세법 · 상속세 및 증여세법 · 관세법 등을, "조세"가 조세특례제한법 · 국제조세조정에 관한 법률을,
 * "지방세"가 지방세법 · 지방세기본법 · 지방세특례제한법을 함께 잡는다. 겹치는 건은 일련번호로 합친다.
 * 근거와 건수는 docs/sources.md(2026-09-29 확인).
 */
const TAX_TITLE_WORDS = [
  "세법", "지방세", "조세", "국세", "과세", "소득세", "법인세", "부가가치세", "상속세", "증여세",
  "취득세", "재산세", "등록면허세", "종합부동산세", "개별소비세", "세무", "세액", "세율", "납세",
];
/** 해석례 · 헌재결정례용. 옛 결정은 사건명이 한자라("國稅基本法 …") "稅"를 넣는다. */
const CASE_WORDS = [...TAX_TITLE_WORDS, "체납", "관세", "稅"];
/**
 * 행정규칙용. "체납"은 부담금 · 수입금 체납까지 잡아 뺀다.
 * 조정대상지역 · 투기과열지구: 국토교통부 공고(주택법 제63조 · 제63조의2) — 양도세 중과 · 1세대1주택 거주요건 · 증여 취득세 중과 · 장기보유특별공제 · 토지거래허가의
 * "기준일에 그 지역이 지정돼 있었는가"를 원문으로 판정하기 위해 받는다(2026-10-10). 법제처에는 2023.1.5. 해제 공고부터 버전이 있다(그 전 지정 이력은 자료 밖).
 * 공고는 조문내용이 비어 있고 지정 · 해제 지역이 제개정이유에 적혀 있다(admrul.ts reason).
 */
const ADMRUL_WORDS = [...TAX_TITLE_WORDS, "기준시가", "시가표준액", "세제", "조정대상지역", "투기과열지구"];

/**
 * 목록 검색은 띄어쓰기를 무시한다 — "과세"로 찾으면 "과징금 부과 세부기준"도 걸린다(2026-09-29 확인).
 * 그래서 받은 제목을 띄어쓰기 그대로 다시 대 본다.
 */
function titleHas(words: string[], title: string | undefined): boolean {
  return words.some((w) => (title ?? "").includes(w));
}

export interface RulingSource {
  target: RulingTarget;
  label: string;
  /** 목록 항목에서 일련번호 필드 */
  idField: string;
  /** 목록 항목에서 날짜 필드(정렬 · 표시용) */
  dateField: string;
  /** 목록 검색 파라미터 묶음. 여러 개면 각각 전체 페이지를 받고 일련번호로 합친다. */
  listVariants: Record<string, string>[];
  /**
   * 목록 항목을 받을지. 없으면 전부 받는다. 거른 건은 색인에 넣지 않고 excluded.txt에 일련번호만 남긴다
   * (--recent가 같은 건을 매번 새 건으로 보지 않게, 그리고 무엇을 걸렀는지 확인할 수 있게).
   */
  keep?: (item: Record<string, string>) => boolean;
}

export const RULING_SOURCES: Record<RulingTarget, RulingSource> = {
  prec: {
    target: "prec",
    label: "조세 판례",
    idField: "판례일련번호",
    dateField: "선고일자",
    // (1) 국세법령정보시스템 출처 = 조세 사건 5만 건. (2) 법원 출처 중 참조법령이 세법인 것 — 본문이 확실히 열리는 쪽.
    listVariants: [
      { datSrcNm: "국세법령정보시스템" },
      ...["국세기본법", "국세징수법", "소득세법", "법인세법", "부가가치세법", "상속세및증여세법", "종합부동산세법", "조세특례제한법",
        "국제조세조정에관한법률", "개별소비세법", "지방세법", "지방세기본법", "지방세특례제한법", "관세법", "조세범처벌법"].map((JO) => ({ JO })),
    ],
  },
  ntsCgmExpc: { target: "ntsCgmExpc", label: "국세청 예규", idField: "법령해석일련번호", dateField: "해석일자", listVariants: [{}] },
  ttSpecialDecc: {
    target: "ttSpecialDecc",
    label: "조세심판원 재결례",
    idField: "특별행정심판재결례일련번호",
    dateField: "의결일자",
    listVariants: [{}],
  },
  // 법제처 법령해석례 전체 8,863건 중 안건명에 세법 낱말이 있는 것. 본문검색(search=2)은 "국세징수법의 예에 따라" 같은
  // 부수적 언급까지 잡아 크게 늘어나므로 쓰지 않는다.
  expc: {
    target: "expc",
    label: "법제처 법령해석례",
    idField: "법령해석례일련번호",
    dateField: "회신일자",
    listVariants: CASE_WORDS.map((query) => ({ query })),
    keep: (it) => titleHas(CASE_WORDS, it.안건명),
  },
  // 행정규칙 — 국세청 소관은 전부, 그 밖의 부처(재정경제부 · 행정안전부 지방세 · 대법원 등기예규 등)는 이름에 세법 낱말이 있는 것.
  // 기준일 판정을 위해 옛 버전까지 받는다. nw=2(연혁) 목록은 현행 버전도 함께 준다(국세청 2,127 = 현행 201 포함).
  // nw=1(현행)도 따로 훑는 것은 현행본이 빠지지 않았는지 맞춰 보기 위해서다 — 겹치는 건은 일련번호로 합쳐진다.
  // 버전마다 행정규칙일련번호가 다르고 행정규칙ID는 버전을 가로질러 같다.
  // 관세청 소관 규칙(통관 절차 수백 건)과 "관세율" · "관세법"으로만 걸린 규칙은 거른다.
  admrul: {
    target: "admrul",
    label: "행정규칙",
    idField: "행정규칙일련번호",
    dateField: "시행일자",
    listVariants: ["1", "2"].flatMap((nw) => [
      { org: "1210000", nw }, // 국세청
      ...ADMRUL_WORDS.map((query) => ({ query, nw })),
    ]),
    keep: (it) =>
      it.소관부처명 === "국세청" ||
      (it.소관부처명 !== "관세청" && titleHas(ADMRUL_WORDS, it.행정규칙명?.replaceAll("관세", ""))),
  },
  // 헌재결정례 전체 약 3.9만 건 중 사건명에 세법 낱말이 있는 것. 사건명은 대개 "구 소득세법 제104조 … 위헌소원" 꼴이다.
  detc: {
    target: "detc",
    label: "헌재결정례",
    idField: "헌재결정례일련번호",
    dateField: "종국일자",
    listVariants: CASE_WORDS.map((query) => ({ query })),
    keep: (it) => titleHas(CASE_WORDS, it.사건명),
  },
};

const PAGE_SIZE = 100;

export class NotSubscribedError extends Error {
  constructor(target: string, what: string) {
    super(`${target} ${what}: OPEN API 신청에서 이 종류의 "${what}"이 체크되지 않았습니다(미신청 접근).`);
  }
}

async function getText(url: URL): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url.pathname}`);
  return res.text();
}

function parse(text: string, target: string, what: string): any {
  if (text.includes("미신청된 목록/본문")) throw new NotSubscribedError(target, what);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${target} ${what}: JSON이 아닌 응답 — ${text.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  if (typeof body?.result === "string" && body.msg) throw new Error(`API 인증 실패 — ${body.result} ${body.msg}`);
  return body;
}

/** 목록 한 페이지. 최신순(sort=ddes). 반환: { items, totalCnt } */
export async function listPage(
  oc: string,
  src: RulingSource,
  page: number,
  variant: Record<string, string> = {},
): Promise<{ items: Record<string, string>[]; totalCnt: number }> {
  const url = new URL(`${BASE}/lawSearch.do`);
  url.search = new URLSearchParams({
    OC: oc,
    target: src.target,
    type: "JSON",
    sort: "ddes",
    display: String(PAGE_SIZE),
    page: String(page),
    ...variant,
  }).toString();
  const body = parse(await getText(url), src.label, "목록");
  const root = body[Object.keys(body)[0]];
  const listKey = Object.keys(root).find((k) => typeof root[k] === "object");
  const items = listKey ? [root[listKey]].flat().filter((x: any) => x && typeof x === "object") : [];
  return { items, totalCnt: Number(root.totalCnt ?? 0) };
}

/** 본문. 원본 텍스트를 그대로 돌려준다(저장용). */
export async function fetchBody(oc: string, src: RulingSource, id: string): Promise<string> {
  const url = new URL(`${BASE}/lawService.do`);
  url.search = new URLSearchParams({ OC: oc, target: src.target, type: "JSON", ID: id }).toString();
  const text = await getText(url);
  const body = parse(text, src.label, "본문");
  const root = body[Object.keys(body)[0]];
  // 본문이 비어 오는 경우(키가 "0" 하나 등)는 실패로 본다.
  if (!root || typeof root !== "object" || Object.keys(root).every((k) => /^\d+$/.test(k))) {
    throw new Error(`${src.label} 본문(${id}): 내용 없음 — ${text.slice(0, 120)}`);
  }
  return text;
}

export { PAGE_SIZE as RULING_PAGE_SIZE };
