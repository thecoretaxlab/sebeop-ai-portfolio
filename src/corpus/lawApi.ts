// 국가법령정보센터 Open API 클라이언트. 확인된 동작은 docs/sources.md 참고.
const BASE = "https://www.law.go.kr/DRF";

export type VersionStatus = "현행" | "시행예정" | "연혁";

const NW_CODE: Record<VersionStatus, string> = { 연혁: "1", 시행예정: "2", 현행: "3" };

/** 시행일 기준 법령 버전 하나. 버전 키는 (lawId, effectiveDate). */
export interface LawVersion {
  lawId: string;
  mst: string;
  /** 그 버전 당시의 법령명. 옛 버전은 띄어쓰기 · 명칭이 현재와 다를 수 있다. */
  name: string;
  kind: string;
  status: string;
  effectiveDate: string;
  promulgationDate: string;
  /** 제정 · 일부개정 · 전부개정 · 타법개정 … 가장 이른 버전이 "제정"이 아니면 연혁이 덜 모인 것이다. */
  revisionType: string;
}

interface RawListItem {
  법령ID: string;
  법령일련번호: string;
  법령명한글: string;
  법령구분명: string;
  현행연혁코드: string;
  시행일자: string;
  공포일자: string;
  제개정구분명: string;
}

const PAGE_SIZE = 100;

async function getText(url: URL): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url.pathname}`);
  return res.text();
}

function parseJson(text: string, what: string): any {
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${what}: JSON이 아닌 응답 — ${text.slice(0, 200)}`);
  }
  // 인증 실패는 HTTP 200에 {"result": ..., "msg": ...}로 온다. 흔한 원인: 신청 정보에 이 PC의 IP 미등록.
  if (typeof body?.result === "string" && body.msg) {
    throw new Error(`API 인증 실패 — ${body.result} ${body.msg}`);
  }
  return body;
}

export interface SearchOptions {
  /**
   * 연혁을 어디까지 받을지(YYYYMMDD). 이 날 이후 시행된 버전과, 이 날 당시 시행 중이던 버전을 받는다.
   * 없으면 statuses에 해당하는 버전 전부.
   */
  since?: string;
}

function toVersion(it: RawListItem): LawVersion {
  return {
    lawId: it.법령ID,
    mst: it.법령일련번호,
    name: it.법령명한글,
    kind: it.법령구분명,
    status: it.현행연혁코드,
    effectiveDate: it.시행일자,
    promulgationDate: it.공포일자,
    revisionType: it.제개정구분명,
  };
}

/** 현행 법령명 → 법령ID. 법령ID는 띄어쓰기 변경 · 명칭 변경에도 유지된다(docs/sources.md). */
export async function resolveLawId(oc: string, currentName: string): Promise<string | undefined> {
  const hits = await searchVersions(oc, currentName, ["현행"], { match: (it) => it.법령명한글 === currentName });
  return hits[0]?.lawId;
}

/**
 * 법령ID가 같은 모든 버전. 옛 명칭 · 붙여쓴 명칭까지 queries로 검색해 법령ID로 거른다.
 * 목록 검색은 띄어쓰기를 무시하는 부분일치라, 붙여쓴 이름 하나로 두 표기가 모두 걸린다.
 */
export async function searchVersionsById(
  oc: string,
  lawId: string,
  queries: string[],
  statuses: VersionStatus[],
  opts: Omit<SearchOptions, "match"> = {},
): Promise<LawVersion[]> {
  const all: LawVersion[] = [];
  for (const q of queries) {
    all.push(...(await searchVersions(oc, q, statuses, { ...opts, match: (it) => it.법령ID === lawId })));
  }
  return all;
}

/**
 * 조건에 맞는 버전 목록.
 * 시행일 내림차순(sort=efdes)으로 받아서, since 당시 시행본을 지나면 페이지 넘기기를 멈춘다.
 */
async function searchVersions(
  oc: string,
  query: string,
  statuses: VersionStatus[],
  opts: SearchOptions & { match: (it: RawListItem) => boolean },
): Promise<LawVersion[]> {
  const found: LawVersion[] = [];
  let prevDate = "99999999";
  // since 이전 버전 중 가장 늦은 시행일 = since 당시 시행본의 시행일
  let boundary: string | undefined;
  let done = false;

  for (let page = 1; !done; page++) {
    const url = new URL(`${BASE}/lawSearch.do`);
    url.search = new URLSearchParams({
      OC: oc,
      target: "eflaw",
      type: "JSON",
      query,
      nw: statuses.map((s) => NW_CODE[s]).join(","),
      sort: "efdes",
      display: String(PAGE_SIZE),
      page: String(page),
    }).toString();

    const body = parseJson(await getText(url), `목록 검색(${query})`);
    const result = body.LawSearch;
    if (!result) throw new Error(`목록 검색(${query}): 예상과 다른 응답 — ${JSON.stringify(body).slice(0, 200)}`);

    // 결과가 1건이면 배열이 아니라 객체로 온다.
    const items: RawListItem[] = result.law == null ? [] : [result.law].flat();
    for (const it of items) {
      // 조기 종료가 정렬에 기대므로, 정렬이 깨지면 조용히 누락하지 말고 멈춘다.
      if (it.시행일자 > prevDate) {
        throw new Error(`목록 검색(${query}): 시행일 내림차순이 아님 (${prevDate} 다음 ${it.시행일자})`);
      }
      prevDate = it.시행일자;
      if (!opts.match(it)) continue;

      if (opts.since && it.시행일자 < opts.since) {
        boundary ??= it.시행일자;
        if (it.시행일자 < boundary) {
          done = true;
          break;
        }
      }
      found.push(toVersion(it));
    }

    if (page * PAGE_SIZE >= Number(result.totalCnt ?? 0) || items.length === 0) done = true;
  }
  return found;
}

/** 특정 시행일 기준 본문. 원본 보존을 위해 응답 텍스트를 그대로 돌려준다. */
export async function fetchVersionText(oc: string, v: LawVersion): Promise<string> {
  const url = new URL(`${BASE}/lawService.do`);
  url.search = new URLSearchParams({
    OC: oc,
    target: "eflaw",
    type: "JSON",
    MST: v.mst,
    efYd: v.effectiveDate,
  }).toString();

  const text = await getText(url);
  const body = parseJson(text, `본문(${v.name} ${v.effectiveDate})`);
  const info = body.법령?.기본정보;
  if (!info) throw new Error(`본문(${v.name} ${v.effectiveDate}): 기본정보 없음`);
  if (info.시행일자 !== v.effectiveDate) {
    throw new Error(`본문(${v.name}): 요청 시행일 ${v.effectiveDate}, 응답 시행일 ${info.시행일자}`);
  }
  return text;
}
