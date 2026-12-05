// 국세법령정보시스템 목록(scripts/fetch-taxlaw-list.ts가 만든 DATA_DIR/taxlaw/list/{종류}.jsonl) 조회와 문서 본문.
//
// 쓰임: (1) 예규 — 법제처 목록에 없는 요지를 채운다, (2) 판례 — 법제처가 본문을 안 주는 국세법령정보시스템 출처 판례의
// 요지 · 국승/국패 · 전문, (3) 국세청 심사례(심사청구 · 이의신청 · 과세적부) — 법제처에 없는 새 자료.
// 본문은 열 때 한 건씩 받아 DATA_DIR/taxlaw/body/{끝 2자리}/{문서ID}.json.gz 에 원본 그대로 둔다(예규 본문과 같은 조회).
// 원칙(CLAUDE.md 8): 예외를 던지지 않고, 추정하지 않는다.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { eachLineSync } from "./jsonl.ts";
import { makeIntern } from "./intern.ts";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { normalizeCourtNo, normalizeDcsNo } from "../eval/caseNumbers.ts";
import { hasIgnoringSpace } from "./corpus.ts";
import { DATA_DIR } from "./paths.ts";
import { htmlToText, TAXLAW_KINDS, taxlawAction } from "./taxlaw.ts";

const LIST_DIR = path.join(DATA_DIR, "taxlaw", "list");
const BODY_DIR = path.join(DATA_DIR, "taxlaw", "body");

export interface TaxlawEntry {
  /** 국세법령정보시스템 문서 ID(= 상세 화면 ntstDcmId) */
  id: string;
  /** 종류 코드: 01~04 예규 · 05 과세적부 · 06 이의신청 · 07 심사청구 · 09 판례 */
  cl: string;
  /** 안건 · 사건 번호. 예: "사전-2026-법규부가-0965", "대법원-2026-두-30895", "심사-양도-2025-0012" */
  no: string;
  title: string;
  gist: string;
  /** YYYYMMDD(등록일) */
  date: string;
  /** 세목 */
  tlaw: string;
  /** 결과: 국승 · 국패 · 기각 · 인용 … */
  result: string;
}

interface Loaded {
  entries: TaxlawEntry[];
  byId: Map<string, TaxlawEntry>;
  /** 판례 사건번호(붙여 쓴 "2026두30895") → 항목 */
  precByCase: Map<string, TaxlawEntry>;
  /** 심사례 번호 열쇠(normalizeDcsNo, "심사|양도|2014|164") → 항목. 같은 사건이 두 표기로 실린 것이 있어 여럿(최신순) */
  dcsByNo: Map<string, TaxlawEntry[]>;
  /** 같은 열쇠의 판례 전부 — 구합 · 누 번호는 법원마다 따로 매겨 다른 법원 사건이 번호를 같이 쓴다 */
  precsByCase: Map<string, TaxlawEntry[]>;
  // 붙여 쓴 제목 · 요지 복사본(hay)은 두지 않는다 — 22만 건 요지 복사본이 약 120MB였다. 검색은 hasIgnoringSpace로 원문을 훑는다(2026-10-06).
}

let loaded: Loaded | undefined;

function load(): Loaded {
  if (loaded) return loaded;
  const entries: TaxlawEntry[] = [];
  // 22만 건의 짧은 값(종류 · 날짜 · 세목 · 결과)은 한 개씩만 두고, 쓰지 않는 필드(yr 등)는 들고 있지 않는다(2026-11 용량 점검)
  const I = makeIntern();
  for (const cl of Object.keys(TAXLAW_KINDS)) {
    const file = path.join(LIST_DIR, `${cl}.jsonl`);
    if (!existsSync(file)) continue;
    // 250MB 목록을 통째로 문자열로 올리지 않는다(서버 메모리 봉우리, src/corpus/jsonl.ts)
    eachLineSync(file, (line) => {
      if (!line) return;
      let o: any;
      try {
        o = JSON.parse(line);
      } catch {
        return; // 끊긴 줄
      }
      if (!o || typeof o !== "object") return;
      entries.push({ id: o.id, cl: I(o.cl), no: o.no, title: o.title, gist: o.gist, date: I(o.date), tlaw: I(o.tlaw), result: I(o.result) });
    });
  }
  entries.sort((a, b) => b.date.localeCompare(a.date));
  const byId = new Map(entries.map((e) => [e.id, e]));
  const precByCase = new Map<string, TaxlawEntry>();
  const dcsByNo = new Map<string, TaxlawEntry[]>();
  const precsByCase = new Map<string, TaxlawEntry[]>();
  for (const e of entries) {
    if (e.cl === "09") {
      const k = normalizeCourtNo(e.no);
      if (k && !precByCase.has(k)) precByCase.set(k, e);
      if (k) precsByCase.get(k)?.push(e) ?? precsByCase.set(k, [e]);
    }
    if (e.cl === "05" || e.cl === "06" || e.cl === "07") for (const k of dcsKeys(e.no)) dcsByNo.set(k, [...(dcsByNo.get(k) ?? []), e]);
  }
  loaded = { entries, byId, precByCase, precsByCase, dcsByNo };
  return loaded;
}

/** 심사례 목록 번호의 열쇠들. "중부청이의2007-0067,0068"처럼 번호 둘을 한 건에 적은 것은 둘 다로 찾는다. */
function dcsKeys(no: string): string[] {
  const m = String(no ?? "").match(/^(.*?)(\d+)\s*,\s*(\d+)$/);
  return [...new Set((m ? [`${m[1]}${m[2]}`, `${m[1]}${m[3]}`] : [String(no ?? "")]).map(normalizeDcsNo).filter((k): k is string => !!k))];
}

export function resetTaxlawList(): void {
  loaded = undefined;
}

/** 목록이 있나(수집 전이면 false — 화면은 이 자료를 빼고 그린다) */
export const taxlawListReady = () => load().entries.length > 0;

export const taxlawEntry = (id: string) => load().byId.get(id);

/** 판례 사건번호로 찾기("대법원 2026. 9. 1. 선고 2026두30895", "대법원-2026-두-30895" 모두 됨) */
export function taxlawPrecByCase(caseNo: string): TaxlawEntry | undefined {
  const k = normalizeCourtNo(caseNo);
  return k ? load().precByCase.get(k) : undefined;
}

/**
 * 국세청 심사례(과세적부 · 이의신청 · 심사청구) 번호로 찾기 — 줄표 · 띄어쓰기 · 순서 · 0 채움이 달라도 같은 번호.
 * 없으면 near: 연도 · 끝 번호만 같은 것(세목 · 종류를 다르게 적은 인용 후보). 후보는 알리기만 한다 — 같은 사건이라고 단정하지 않는다.
 */
export function taxlawDcsByNo(no: string): { exact: TaxlawEntry[]; near: TaxlawEntry[] } {
  const k = normalizeDcsNo(no);
  if (!k) return { exact: [], near: [] };
  const L = load();
  const exact = L.dcsByNo.get(k) ?? [];
  if (exact.length) return { exact, near: [] };
  const [, , year, n] = k.split("|");
  const near = [...L.dcsByNo].filter(([kk]) => kk.split("|")[2] === year && kk.split("|")[3] === n).flatMap(([, es]) => es);
  return { exact, near };
}
/** 사건번호가 같은 판례 전부(최신순). 다른 법원 사건이 섞일 수 있다 — 같은 사건인지는 부르는 쪽이 선고일 · 법원으로 가린다. */
export function taxlawPrecsByCase(caseNo: string): TaxlawEntry[] {
  const k = normalizeCourtNo(caseNo);
  return k ? (load().precsByCase.get(k) ?? []) : [];
}

/** 질의회신 · 사전답변 · 과세기준자문 · 고시서면질의(01~04) 항목 전부(최신순) */
export const taxlawQaEntries = (): TaxlawEntry[] => load().entries.filter((e) => Number(e.cl) <= 4);

/** 본문을 받아 두었나(파일만 본다 — 압축을 풀지 않음) */
export const hasTaxlawBody = (id: string): boolean => existsSync(bodyPath(id));

/** 예규 요지(국세법령정보시스템 문서 ID로) */
export function taxlawGist(id: string): string | undefined {
  return load().byId.get(id)?.gist || undefined;
}

export interface TaxlawSearch {
  total: number;
  hits: (TaxlawEntry & { snippet: string })[];
  /** 결과 · 세목 건수(필터 칩) */
  facets: { result: { value: string; n: number }[]; tlaw: { value: string; n: number }[] };
}

/** 모든 낱말이 번호 · 제목 · 요지에 든 항목. 제목 일치가 먼저, 그다음 최신순. */
export function searchTaxlaw(
  terms: string[],
  opts: { cls: string[]; since?: string; until?: string; result?: string; tlaw?: string; limit?: number; offset?: number },
): TaxlawSearch {
  const L = load();
  const since = opts.since?.replaceAll("-", "");
  const until = opts.until?.replaceAll("-", "");
  const matched: { e: TaxlawEntry; inTitle: boolean }[] = [];
  for (const e of L.entries) {
    if (!opts.cls.includes(e.cl)) continue;
    if (since && e.date < since) continue;
    if (until && e.date > until) continue;
    const title = e.title ?? "";
    const no = e.no ?? "";
    const gist = e.gist ?? "";
    if (!terms.every((t) => hasIgnoringSpace(title, t) || hasIgnoringSpace(gist, t) || hasIgnoringSpace(no, t))) continue;
    matched.push({ e, inTitle: terms.every((t) => hasIgnoringSpace(title, t) || hasIgnoringSpace(no, t)) });
  }
  const count = (xs: string[]) =>
    [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())]
      .filter(([v]) => v)
      .map(([value, n]) => ({ value, n }))
      .sort((a, b) => b.n - a.n);
  const facets = { result: count(matched.map((m) => m.e.result)), tlaw: count(matched.map((m) => m.e.tlaw)).slice(0, 10) };
  const filtered = matched.filter((m) => (!opts.result || m.e.result === opts.result) && (!opts.tlaw || m.e.tlaw === opts.tlaw));
  filtered.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
  const offset = opts.offset ?? 0;
  const hits = filtered.slice(offset, offset + (opts.limit ?? 20)).map(({ e }) => {
    const g = e.gist.replace(/\s+/g, " ");
    return { ...e, snippet: g.length > 180 ? `${g.slice(0, 180)}…` : g };
  });
  return { total: filtered.length, hits, facets };
}

// ── 본문 ─────────────────────────────────────────────────────────

const ACTION = "ASIQTB002PR01";
const bodyPath = (id: string) => path.join(BODY_DIR, id.slice(-2), `${id}.json.gz`);
const inFlight = new Map<string, Promise<{ ok: true } | { ok: false; message: string }>>();

/** 한 건 본문을 받아 저장(이미 있으면 그대로). 요청 간격은 taxlaw.ts가 지킨다. */
export function fetchTaxlawBody(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (existsSync(bodyPath(id))) return Promise.resolve({ ok: true });
  const pending = inFlight.get(id);
  if (pending) return pending;
  const job = (async () => {
    try {
      const r = await taxlawAction(ACTION, { dcmDVO: { ntstDcmId: id } });
      if (!r.ok) return r;
      if (!r.data.dcmDVO) return { ok: false as const, message: "국세법령정보시스템에서 이 문서 본문을 찾지 못했습니다." };
      await mkdir(path.dirname(bodyPath(id)), { recursive: true });
      await writeFile(bodyPath(id), gzipSync(r.raw)); // 원본 보존(CLAUDE.md 6)
      return { ok: true as const };
    } catch (e) {
      // 디스크 가득 참 등. 거부된 프로미스가 아무 데도 잡히지 않으면 서버가 꺼지므로 결과로 바꾼다.
      return { ok: false as const, message: `문서 본문을 저장하지 못했습니다: ${(e as Error).message}` };
    } finally {
      inFlight.delete(id);
    }
  })();
  inFlight.set(id, job);
  return job;
}

export interface TaxlawBody {
  gist: string;
  /** 회신 · 결정 · 판결 결론(있을 때) */
  answer: string;
  /** 전문 */
  full: string;
  /** 관련 법령 표기 */
  laws: string[];
}

export function readTaxlawBody(id: string): TaxlawBody | undefined {
  if (!existsSync(bodyPath(id))) return undefined;
  const d = JSON.parse(gunzipSync(readFileSync(bodyPath(id))).toString("utf8")).data[ACTION];
  const v = d.dcmDVO ?? {};
  const html = (d.dcmHwpEditorDVOList ?? []).find((h: any) => h?.dcmFleTy === "html")?.dcmFleByte;
  return {
    gist: htmlToText(v.ntstDcmGistCntn ?? ""),
    answer: htmlToText(v.ntstDcmCntn ?? ""),
    full: html ? htmlToText(String(html)) : "",
    laws: [...new Set<string>((d.dcmRltnStttList ?? []).map((x: any) => String(x?.ntstTextNm ?? "")).filter(Boolean))],
  };
}

/** 국세법령정보시스템 상세 화면(원문 링크) */
export function taxlawLink(e: Pick<TaxlawEntry, "id" | "cl">): string {
  return Number(e.cl) <= 4
    ? `https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=${e.id}`
    : `https://taxlaw.nts.go.kr/pd/USEPDI002P.do?ntstDcmId=${e.id}`;
}
