// 모델 ID와 프롬프트 버전은 여기서만 정의한다(CLAUDE.md 모델 · 재현 가능성).

export const MODELS = {
  /** 기본 답변 */
  default: "claude-opus-5",
  /** 심층 논점 · 평가 baseline */
  deep: "claude-fable-5-1",
  /** AI 검색(검색어 풀이 · 결과 요약 · 사건 요약). Haiku 4.5는 요약 품질이 부족해 Sonnet 5.5로 올림(사용자 결정 2026-09-30, 비용 약 2배) */
  search: "claude-sonnet-5-5",
  /** 가장 싼 모델(지금은 안 씀 — 비용 비교 · 되돌릴 때) */
  light: "claude-haiku-4-5",
} as const;

export type ModelId = (typeof MODELS)[keyof typeof MODELS];

/** 계산기(양도 · 증여 · 취득 · 의제배당)의 계산 방식이 바뀌면 올린다 — 계산 · 비교 결과와 이용 기록에 함께 저장돼 "그때 어떤 계산기였나"를 가른다. */
export const CALC_VERSION = "2026-10-24.1"; // 2026-10-24.1 생애최초: 제13조의2 미적용 복원(지특법 §36조의3① 괄호) · 주택 수 1 강제 해제 · 지방교육세는 §151①1호 본문 산식(정액 공제, 면제 사례만 확인값 필수) · 증여 adjustedArea · 기사용 공제는 결과를 가를 때만 · 의제배당 이력 표시값 합계 보존 · 숫자 입력 십진만 · 일괄 귀속일 정규화
/** 비교표 엔진(src/calc/compare.ts) 판 */
export const COMPARE_VERSION = "2026-10-12.2";
/** 이용 기록(src/web/events.ts) 한 줄의 모양 판 — 칸을 더하거나 뜻을 바꾸면 올린다 */
export const EVENTS_VERSION = 1 as const;

/** 시스템 프롬프트나 도구 설명을 바꾸면 올린다. 평가 결과는 이 값과 함께 저장된다. */
// 변경 이력(최신이 앞 — 평가 기록의 promptVersion을 해석하는 한 줄 색인이라 지우지 않는다):
// 2026-10-24.1 calc_acquisition_tax 설명: 생애최초는 제13조의2 미적용 · 주택 수 1 강제 없음 · first_home_education_tax는 선택 덮어쓰기(전액 면제 사례만 필수) /
// 2026-10-12.2 생애최초 특례와 확인한 지방교육세 입력 / 2026-10-12.1 계산 도구의 합산공제·미확인 조건 입력 확장 /
// 2026-10-11.2 계산 도구 셋 strict 끔(strict 도구의 nullable 칸 합계 34 > 한도 16 → API 400, 실사용에서 발견) / 2026-10-11.1 compare_cases(경우별 비교표) 도구 · 확인할 수 없는 열의 합계로 결론 금지 · 유리 · 불리는 숫자로 /
// 2026-10-10.4 calc_acquisition_tax(취득세 계산기) 도구 · invalid_input이면 입력을 정해 다시 · 경우 비교는 경우마다 호출 / 2026-10-10.3 calc_gift_tax(증여세 계산기) 도구 / 2026-10-10.2 calc_capital_gains(양도소득세 계산기) 도구 · 세액은 도구로 /
// 2026-10-10.1 search_admrul 설명에 지역 지정 공고(조정대상지역 · 투기과열지구, 2023.1.5. 이후) · get_admrul이 제개정이유를 실음 / 2026-10-06.2 get_precedent_map(선례 지도) · get_requirements(요건표 뼈대) 도구 · keywords로 좁혔을 때 전체 낱말 안내 /
// 2026-10-06.1 search_rulings topics(제목 낱말 안내) · 사실관계 낱말로 다시 찾기 · '확인하지 못한 사항' 전 도구 호출 · 인접 법령(민법 · 상법 등) 조문 확인 · get_article 설명에 받아 둔 법령 범위 /
// 2026-10-05.2 get_addenda 일반 적용례 · 고유 경과조치 없음 노트 · 생략 조항 밝히기 / 예규 조문 색인 · 행정규칙 · 개정이유 도구 · 시행본 표기 · 세목 파급 /
// 2026-10-05.1 get_document가 인용 표기 그대로(줄표 사건번호 · 심사례 번호 · 뒤에 붙은 날짜) 받음 / search_materials 종류 낱말 · 날짜 조건 · 흔한 낱말부터 빼기 / 긴 이유 구조로 줄이기 · get_history · search_rulings 종류 섞기 / 시행령 집행기준 · 부칙 시행일 · 기재부 해석 · 판례 합치기 /
// 2026-10-04.1 search_materials 낱말 빼기 재검색 · 조문 이름 제거 / 2026-09-30.2 평가 누출 예시(조문 번호 · 사건 번호 · 검색어) 교체 / 2026-09-30.1 자료 검색 · 문서 열기 · 통칙/집행기준 도구 추가, 검토보고 방식
export const PROMPT_VERSION = "2026-10-24.1";

/** 100만 토큰당 USD, Anthropic 표준·전역 요금 2026-10-13 확인. docs/선불요금-설계.md */
export const PRICING: Record<ModelId, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
};

const num = (v: string | undefined, fallback: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);

/** AI 검색: 프롬프트 버전과 한 달 한도(원). 한도를 넘으면 AI 기능만 꺼지고 일반 검색은 그대로다. */
export const AI_SEARCH = {
  /** 검색어 풀이 · 결과 요약. .4: 평가 문항과 겹치던 검색어 풀이 예시 교체 */
  promptVersion: "ai-2026-09-30.4",
  /** 사건 요약 — 저장해 둔 요약은 이 값이 같을 때만 다시 쓴다(검색 프롬프트를 고쳐도 저장본이 버려지지 않게 따로 둔다) */
  casePromptVersion: "ai-2026-09-30.3",
  budgetKrw: num(process.env.AI_BUDGET_KRW, 30_000),
  /** 달러 → 원 어림 환율(비용 표시 · 한도 계산용) */
  krwPerUsd: num(process.env.KRW_PER_USD, 1400),
} as const;
