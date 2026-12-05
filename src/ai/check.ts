// AI 요약의 인용 검증(CLAUDE.md 3 · 4): 요약의 문장마다 근거 번호가 붙어야 하고, 그 번호는 우리가 건넨 자료에 있어야 한다.
// 근거가 없거나 없는 번호만 단 문장은 화면에 내보내지 않는다.
import { canonNtsText, extractNtsNos, ntsNoKey } from "../search/ntsNo.ts";

/** AI에 건넨 근거 한 건. n은 요약이 인용하는 번호. */
export interface AiSource {
  n: number;
  /** 조문 · 통칙 · 집행기준 · 재결례 · 판례 · 심사례 · 예규 */
  kind: string;
  /** 화면에 보일 이름: "소득세법 제12조", "조심 2024서5496" */
  label: string;
  /** 눌러서 원문을 여는 주소 */
  href: string;
  /** AI에 건넨 글(조문 본문 일부 · 요지) */
  text: string;
  /** 재결례 · 판례의 결과(인용 · 기각 · 국승 · 국패 …) */
  outcome?: string;
  date?: string;
}

export interface AiPoint {
  text: string;
  sources: number[];
  /** 문장에 적힌 조문 · 사건 · 예규 번호 중 인용한 자료에서 찾지 못한 것 — 화면이 경고를 단다(CLAUDE.md 3) */
  unverified?: string[];
}

const squeeze = (s: string) => s.replace(/\s+/g, "");

/** 조문 표기를 "제N조(의M)"로 맞춘다: "97조의3" · "§97의3" · "§ 97조의3" → "제97조의3". 금액(3조원 · 1조2천억)은 건드리지 않는다. */
const canonArticles = (t: string) =>
  t.replace(/§(\d+)(?:조)?(의\d+)?/g, "제$1조$2").replace(/(?<![\d제])(\d{1,3})조(의\d+)?(?![\d천백억만원])/g, "제$1조$2");

/** 문장 속 번호 하나. 예규 번호는 자료와 맞출 때 공용 열쇠(ntsNoKey · canonNtsText)로 맞춘다. */
interface Ref {
  ref: string;
  nts?: true;
}

/**
 * 문장 속 번호: 조문(제97조의2) · 사건번호(2013두18438, 2024서5496) · 예규 번호(서면-2024-소득-0001, 소득세과-3054, 서면1팀-728, 소득46011-485).
 * 조문은 띄어쓰기를 뺀 뒤, 사건번호는 마디 사이 띄어쓰기만 허용해 찾는다("조심 2021 서 7000"도 사건번호 — 낱말 사이를 다 붙이면
 * "…-1514와 법인 46220"이 "1514와법인46220"으로 읽힌다). 연도 + 낱말 + 숫자(2020 귀속 12월)는 사건번호가 아니다.
 * 예규 번호는 검색 모드 · 질문 모드와 같은 공용 함수(src/search/ntsNo.ts extractNtsNos)로 찾는다 — 모양이 약한 "…과-N"은
 * 목록의 부서 접두(isPrefix)일 때만 번호다("결과-1"은 번호가 아니다).
 */
function refsIn(text: string, isPrefix?: (prefix: string) => boolean): Ref[] {
  const t = canonArticles(squeeze(text));
  const refs = [
    ...(t.match(/제\d+조(?:의\d+)?/g) ?? []),
    // 사건 구분 글자는 1~3자(두 · 구합 · 헌바 · 서 · 중 …). 뒤에 월 · 일 · 원 같은 단위가 오면 날짜 · 금액이다. 줄표 뒤 숫자는 예규 번호의 끝이다.
    ...[...text.matchAll(/(?<![\d-])\d{4}\s*[가-힣]{1,3}\s*\d{2,6}(?![\d년월일만원개명건회차%])/g)].map((m) => squeeze(m[0])).filter((r) => !/[년월일]/.test(r)),
  ];
  return [...[...new Set(refs)].map((ref) => ({ ref })), ...extractNtsNos(text, isPrefix).map((ref) => ({ ref, nts: true as const }))];
}

/** 자료에 그 번호가 있는지. 조문은 "제97조"가 "제97조의3"에 걸리지 않게, 번호는 더 긴 번호의 앞부분에 걸리지 않게 끝을 확인한다. */
function mentions(hay: string, ref: string): boolean {
  const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tail = /조$/.test(ref) ? "(?!의\\d)" : /\d$/.test(ref) ? "(?!\\d)" : "";
  return new RegExp(esc + tail).test(hay);
}

export interface CheckedAnswer {
  points: AiPoint[];
  /** 자료로 답할 수 없는 부분 · 주의할 점(AI가 적은 것) */
  caveat: string;
  /** 근거가 확인되지 않아 뺀 문장 수 */
  dropped: number;
}

/**
 * @param isPrefix 받아 둔 예규 목록의 부서 접두인지(src/search/documents.ts isNtsPrefix). 주지 않으면 모양이 분명한 옛 번호만
 *   (…세과 · N팀 · 다섯 자리 분류) 예규 번호로 본다.
 */
export function checkAnswer(
  raw: { points?: unknown; caveat?: unknown } | undefined,
  sources: AiSource[],
  isPrefix?: (prefix: string) => boolean,
): CheckedAnswer {
  const known = new Set(sources.map((s) => s.n));
  const points: AiPoint[] = [];
  let dropped = 0;
  for (const p of Array.isArray(raw?.points) ? raw.points : []) {
    const text = typeof p?.text === "string" ? p.text.trim() : "";
    const cited = Array.isArray(p?.sources) ? [...new Set<number>(p.sources.filter((n: unknown): n is number => typeof n === "number" && known.has(n)))] : [];
    if (!text || !cited.length) {
      dropped++;
      continue;
    }
    const hay = canonArticles(squeeze(sources.filter((s) => cited.includes(s.n)).map((s) => `${s.label} ${s.text}`).join(" ")));
    const ntsHay = canonNtsText(hay);
    const unverified = refsIn(text, isPrefix)
      .filter((r) => (r.nts ? !mentions(ntsHay, ntsNoKey(r.ref)) : !mentions(hay, r.ref)))
      .map((r) => r.ref);
    points.push({ text, sources: cited, ...(unverified.length && { unverified }) });
  }
  return { points, caveat: typeof raw?.caveat === "string" ? raw.caveat.trim() : "", dropped };
}
