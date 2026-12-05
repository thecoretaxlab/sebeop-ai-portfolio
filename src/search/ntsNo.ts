// 국세청 예규 번호: 글에서 찾기 · 목록 번호와 맞춰 보는 열쇠. 검색 모드(documents.ts) · AI 요약 검증(check.ts) · 질문 모드(ask.ts)가 같이 쓴다.
// 자료(목록)에 기대지 않는 순수 함수만 둔다 — 목록에서 모은 부서 접두는 부르는 쪽이 넘긴다(isPrefix).

const squeeze = (s: string) => s.replace(/\s+/g, "");

/**
 * 찾을 때 쓰는 열쇠: 붙여 쓰고, "서면인터넷방문상담1팀"은 흔히 쓰는 줄임 "서면1팀"으로, 줄표 뒤 0 채움은 뺀다
 * ("서면-2021-법규법인-0020" = "…-20", "징세-0673" = "징세-673" — 목록과 본문 인용이 0 채움만 다르게 적는다).
 * 본문 인용에는 "인터넷방문3팀" · "인터넷방문상담4팀"(서면 빠짐)도 쓰인다.
 */
export const ntsNoKey = (no: string) =>
  squeeze(no)
    .replace(/^(?:서면)?인터넷방문(?:상담)?(\d팀)/, "서면$1")
    .replace(/-0+(?=\d)/g, "-");

/** 글 속 번호를 열쇠와 같은 모양으로(부분 문자열로 대조할 때 양쪽을 같은 규칙으로 맞춘다) */
export const canonNtsText = (text: string) => text.replace(/(?:서면)?인터넷방문(?:상담)?(\d팀)/g, "서면$1").replace(/-0+(?=\d)/g, "-");

/** "(2024.12.31.)" 같은 날짜 꼬리 — 대괄호 속 옛 번호 뒤에 붙어 온다 */
const DATE_TAIL = /\s*[(（][^()（）]*[)）]?\s*$/;

/**
 * 목록의 안건번호 하나가 가질 수 있는 표기들의 열쇠: 전체 · "[…]" 앞 번호 · "[…]" 안 번호(날짜 꼬리를 뗀 것과 붙은 것) ·
 * 쉼표로 이은 번호 하나하나 · 부처 이름을 뺀 번호("재정경제부 소득세제과-116" → "소득세제과-116", 인용은 흔히 부처를 뺀다).
 * 번호가 빈 "[상속증여세과-]"는 열쇠로 쓰지 않는다 — 그 부서의 아무 번호에나 걸린다.
 */
export function ntsNoKeys(no: string): string[] {
  if (!no.trim()) return [];
  const m = no.match(/^(.*?)\[(.*?)\]\s*$/);
  const parts = (m ? [m[1].replace(/[\s(（]+$/, ""), m[2], m[2].replace(DATE_TAIL, "")] : [no]).flatMap((p) => p.split(/[,，]/));
  const more = parts.flatMap((p) => [p, p.replace(DATE_TAIL, "").replace(/^[가-힣]+\s+(?=[가-힣][^\s]*-\s*\d)/, "")]);
  const numbered = more.filter((p) => /\d$/.test(p.replace(DATE_TAIL, "").trim()));
  return [...new Set([no, ...numbered].map(ntsNoKey).filter(Boolean))];
}

/** 새 번호 "서면-2022-부동산-1930" · "사전-2026-법규부가-0965" */
const NEW = /(?<![가-힣A-Za-z0-9-])[가-힣]{1,6}-\d{4}-[가-힣A-Za-z0-9]{1,12}-\d{1,6}(?!\d)/g;
/**
 * 옛 번호: 부서 이름(한글. 뒤에 분류 숫자 "46011" · "1265.3" · 연도 "2014"나 "1팀" · "1담당관"이 붙기도) - 번호(세 마디 "재이46014-3218-21"도 있다).
 * 모양은 넓게 잡고, 번호인지는 부서 접두로 가린다(isOldNo).
 */
const OLD = /(?<![-\d가-힣A-Za-z.])[가-힣]+(?:\d{1,6}(?:\.\d{1,3})?[가-힣]*)?-0*\d{1,6}(?:-\d{1,4})?(?!\d)/g;
/** 국세법령정보시스템 표기의 판례 · 재결례 번호("대법원-2026-두-30895", "조심-2024-서-5496")는 예규 번호가 아니다 */
const COURT_PREFIX = /^(?:대법원|[가-힣]{1,8}(?:법원|고법|지법|행법)|조심|국심|헌재)-/;

/**
 * 목록 없이도 예규 번호라 할 만한 부서 접두: …팀 · 다섯 자리 분류 · 국세청 · 기재부 부서 이름 끝말.
 * "결과-1" · "효과-2"처럼 흔한 낱말 + "과"는 여기 들지 않는다 — 목록 접두(isPrefix)로만 잡힌다.
 */
export const STRONG_PREFIX = /(?:\d팀|\d{5}|[가-힣]{2,}(?:세과|세제과|관리과|해석과|운용과|정책과|심사과|조사과)|법규과|징세과)$/;

/** 옛 번호 열쇠의 부서 접두("원천세-330" → "원천세", "재이46014-3218-21" → "재이46014-3218"). 새 번호 · 번호 아닌 것은 undefined. */
export function ntsNoPrefix(key: string): string | undefined {
  if (!/^[가-힣][가-힣\d.]*(?:-\d+)?-\d+$/.test(key)) return undefined;
  return key.replace(/-\d+$/, "");
}

/**
 * 글 속 예규 번호(적힌 모양 그대로, 줄표 · "법인 46220-" 띄어쓰기만 붙여서).
 * isPrefix: 목록에 있는 부서 접두인지(documents.ts ntsPrefixes). 번호 전체가 목록에 있는지로 거르지 않는다 —
 * 그러면 접두는 맞고 끝 번호만 지어낸 "원천세-999"가 후보에서 빠져 경고할 수 없다.
 */
export function extractNtsNos(text: string, isPrefix: (prefix: string) => boolean = () => false): string[] {
  const t = text.replace(/\s*-\s*/g, "-").replace(/([가-힣])\s+(\d{3,6}(?:\.\d{1,3})?-\d)/g, "$1$2");
  const out: string[] = [];
  const add = (no: string) => {
    if (!out.includes(no)) out.push(no);
  };
  for (const m of t.matchAll(NEW)) if (!COURT_PREFIX.test(m[0])) add(m[0]);
  // 새 번호 자리를 지우고 옛 번호를 찾는다 — "사전-2026" 같은 앞 토막이 옛 번호로 읽히지 않게
  const rest = t.replace(NEW, (s) => " ".repeat(s.length));
  const known = (p: string) => isPrefix(ntsNoKey(p));
  for (const m of rest.matchAll(OLD)) {
    const no = oldNo(m[0], known);
    if (no) add(no);
  }
  return out;
}

/** 옛 번호 후보 하나를 번호로 볼지: 세 마디는 접두가 목록에 있을 때만, 앞에 붙은 낱말("따라서소득세과-")은 목록 접두가 나올 때까지 뗀다 */
function oldNo(cand: string, known: (p: string) => boolean): string | undefined {
  const three = cand.match(/^(.+-\d+)-\d+$/);
  if (three && known(three[1])) return cand;
  const two = three ? cand.replace(/-\d+$/, "") : cand;
  const prefix = two.replace(/-\d+$/, "");
  const num = two.slice(prefix.length);
  if (known(prefix)) return two;
  // 글에 붙어 온 앞 낱말 떼기: 목록 접두로 끝나면 그 부분만(세 글자 이상 — "소득" · "법인" 같은 두 글자는 낱말 끝과 너무 자주 겹친다)
  for (let i = 1; i <= prefix.length - 3; i++) if (/^[가-힣]/.test(prefix.slice(i)) && known(prefix.slice(i))) return prefix.slice(i) + num;
  if (STRONG_PREFIX.test(ntsNoKey(prefix))) return two;
  return undefined;
}
