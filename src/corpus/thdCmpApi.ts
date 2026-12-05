// 법령 3단비교(target=thdCmp) API. 확인된 동작은 docs/sources.md "법령 3단비교".
//
// - 목록: lawSearch.do?target=thdCmp&query=… → 법령마다 삼단비교일련번호(= 그 법령의 현행 MST) · 시행일자.
// - 인용조문 3단비교: lawService.do?target=thdCmp&MST=…&knd=1 — 기준 법령(법률 · 시행령 · 시행규칙) 조문마다
//   그 조문을 인용하는 하위 조문 · 그 조문이 인용하는 상위 조문 목록.
// - 위임조문 3단비교: lawService.do?target=thdCmp&MST={법률 MST}&knd=2 — 법률 조문 → 위임받은 시행령 · 시행규칙 조문(번호만).
// - 현행만 준다. MST · efYd에 옛 버전을 넣어도 현행 3단비교가 온다(2026-09-29 확인).
const BASE = "https://www.law.go.kr/DRF";

export interface ThdCmpListItem {
  법령ID: string;
  법령명한글: string;
  법령구분명: string;
  삼단비교일련번호: string;
  시행일자: string;
  공포일자: string;
  공포번호: string;
  [k: string]: string;
}

async function getText(url: URL): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url.pathname}`);
  return res.text();
}

function parse(text: string, what: string): any {
  if (text.includes("미신청된 목록/본문")) throw new Error(`3단비교 ${what}: OPEN API 신청에서 체크되지 않은 종류입니다(미신청 접근).`);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`3단비교 ${what}: JSON이 아닌 응답 — ${text.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  // 인증 실패는 HTTP 200에 {"result": ..., "msg": ...}로 온다(docs/sources.md).
  if (typeof body?.result === "string" && body.msg) throw new Error(`API 인증 실패 — ${body.result} ${body.msg}`);
  return body;
}

/** 목록 검색. 원본 텍스트(저장용)와 항목을 함께 돌려준다. 검색은 띄어쓰기를 무시하는 부분일치다. */
export async function searchThdCmp(oc: string, query: string): Promise<{ text: string; items: ThdCmpListItem[] }> {
  const url = new URL(`${BASE}/lawSearch.do`);
  url.search = new URLSearchParams({ OC: oc, target: "thdCmp", type: "JSON", query, display: "100" }).toString();
  const text = await getText(url);
  const root = parse(text, `목록(${query})`).thdCmpLawSearch;
  if (!root) throw new Error(`3단비교 목록(${query}): 예상과 다른 응답 — ${text.slice(0, 160)}`);
  const items: ThdCmpListItem[] = root.thdCmp == null ? [] : [root.thdCmp].flat();
  return { text, items };
}

/**
 * 3단비교 본문 원문. knd "1" = 인용조문, "2" = 위임조문(법률 MST에만 쓴다 — 시행령 MST를 넣으면
 * 그 시행령에 위임한 다른 법률의 것이 온다).
 * @param target { MST } 또는 { ID, prslId, prmlId } — 법률 기준 인용조문은 반드시 뒤의 것으로 부른다.
 *   법률 MST만 주면 시행령이 여럿인 법률(조세특례제한법 → 특례규정 4개)에서 엉뚱한 짝이 온다(2026-09-29 확인).
 */
export async function fetchThdCmp(oc: string, target: Record<string, string>, knd: "1" | "2"): Promise<string> {
  const what = `본문(${JSON.stringify(target)}, knd=${knd})`;
  const url = new URL(`${BASE}/lawService.do`);
  url.search = new URLSearchParams({ OC: oc, target: "thdCmp", type: "JSON", ...target, knd }).toString();
  const text = await getText(url);
  const body = parse(text, what);
  const root = knd === "1" ? body.ThdCmpLawXService : body.LspttnThdCmpLawXService;
  if (!root || typeof root !== "object") throw new Error(`3단비교 ${what}: 예상과 다른 응답 — ${text.slice(0, 160)}`);
  return text;
}

/** 인용조문 3단비교 원문의 짝(법률 · 시행령 · 시행규칙 ID). 없는 수준은 "" */
export function thdCmpPair(text: string): { 법률: string; 시행령: string; 시행규칙: string } | undefined {
  try {
    const info = JSON.parse(text).ThdCmpLawXService?.기본정보;
    if (!info) return undefined;
    const id = (x: unknown) => (x && x !== "0" ? String(x) : "");
    return { 법률: id(info.법령ID), 시행령: id(info.시행령ID), 시행규칙: id(info.시행규칙ID) };
  } catch {
    return undefined;
  }
}
