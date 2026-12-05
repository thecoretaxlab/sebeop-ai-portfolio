// 검색 모드의 사건 문서: 재결례 · 판례 본문 열기, 사건번호로 찾기, 국세청 예규 목록 검색.
//
// 예규는 본문이 없다(docs/sources.md) — 제목 · 안건번호 · 해석일자와 국세법령정보시스템 원문 링크만 보여준다.
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고, 추정하지 않는다.
import { existsSync, readFileSync } from "node:fs";
import { eachLineSync } from "../corpus/jsonl.ts";
import { makeIntern, registerShared } from "../corpus/intern.ts";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { compact, hasIgnoringSpace } from "../corpus/corpus.ts";
import { DATA_DIR } from "../corpus/paths.ts";
import { gistIndex, readNtsBody } from "../corpus/ntsBody.ts";
import { TAXLAW_KINDS } from "../corpus/taxlaw.ts";
import { hasTaxlawBody, readTaxlawBody, taxlawDcsByNo, taxlawEntry, taxlawGist, taxlawLink, taxlawPrecByCase, taxlawPrecsByCase, taxlawQaEntries, type TaxlawEntry } from "../corpus/taxlawList.ts";
import { rulingBodyPath, type RulingSourceKind } from "../corpus/rulings.ts";
import { normalizeCourtNo, normalizeDcsNo, normalizeTribunalNo, tribunalKeys } from "../eval/caseNumbers.ts";
import { htmlTables } from "./docText.ts";
import { ntsNoKey, ntsNoKeys, ntsNoPrefix } from "./ntsNo.ts";

/**
 * ntsDcs: 국세청 심사례(심사청구 · 이의신청 · 과세적부) / ntsPrec: 국세법령정보시스템 판례 /
 * ntsQa: 국세법령정보시스템 질의회신 · 사전답변 · 과세기준자문 중 법제처 예규 목록에 없는 것(기획재정부 · 재정경제부 해석 등)
 * — 셋 다 id는 그 시스템의 문서 ID
 */
export type DocSource = RulingSourceKind | "ntsCgmExpc" | "ntsDcs" | "ntsPrec" | "ntsQa";

export const SOURCE_LABEL: Record<DocSource, string> = {
  ttSpecialDecc: "조세심판원 재결례",
  prec: "판례",
  ntsCgmExpc: "국세청 예규",
  expc: "법제처 해석례",
  detc: "헌재 결정례",
  ntsDcs: "국세청 심사례",
  ntsPrec: "판례",
  ntsQa: "질의회신 · 해석(국세법령정보시스템)",
};

/** 법제처 공개 화면 링크(원문 보기) */
const PUBLIC_LINK: Partial<Record<DocSource, (id: string) => string>> = {
  prec: (id) => `https://www.law.go.kr/LSW/precInfoP.do?precSeq=${id}`,
  expc: (id) => `https://www.law.go.kr/LSW/expcInfoP.do?expcSeq=${id}`,
  detc: (id) => `https://www.law.go.kr/LSW/detcInfoP.do?detcSeq=${id}`,
};

/** 목록 한 건(본문 유무와 상관없이) */
export interface DocSummary {
  src: DocSource;
  id: string;
  /** YYYYMMDD */
  date: string;
  caseNo: string;
  title: string;
  /** 재결례: 세목 / 판례: 법원명 / 예규: 해석기관 */
  tag: string;
  /** 바깥 원문 링크(있을 때) */
  link?: string;
}

export interface DocSection {
  label: string;
  text: string;
}

export interface Doc extends DocSummary {
  status: "found";
  /** 본문을 받아 두었으면 true. 예규와 일부 판례는 목록만 있다. */
  hasBody: boolean;
  sections: DocSection[];
  /** 본문이 없고 국세법령정보시스템에서 받을 수 있으면 그 문서 ID(서버가 받아서 다시 읽는다) */
  taxlawId?: string;
  /** 국세청 결과(국승 · 국패 · 인용 · 기각 …) */
  outcome?: string;
  /** 출처 표시가 필요한 자료(국세법령정보시스템) */
  source?: string;
}

export interface DocMiss {
  status: "not_available";
  reason: "not_found" | "invalid_input";
  message: string;
}

// ── 목록 적재 ─────────────────────────────────────────────────────

interface Lists {
  byId: Map<string, DocSummary>; // `${src}|${id}`
  tribunal: Map<string, string>; // 조심2026서879 → id
  court: Map<string, string[]>; // 2020두12345 → ids
  /** dcm: 국세법령정보시스템 문서 ID. 붙여 쓴 제목 · 요지 복사본은 두지 않는다(메모리) — 검색은 hasIgnoringSpace로 원문을 훑는다 */
  nts: { doc: DocSummary; dcm: string }[];
  /**
   * 붙여 쓴 안건번호(여러 표기) → id들. 법제처 목록에 없는 국세법령정보시스템 해석(ntsQa)은 "qa:문서ID"로 넣고
   * byId에 `ntsCgmExpc|qa:문서ID`로도 둔다 — 번호 찾기가 한 표로 두 목록을 본다.
   */
  ntsByNo: Map<string, string[]>;
  /** ntsByNo 열쇠 중 옛 번호의 부서 접두(ntsNoPrefix) */
  ntsPrefixes: Set<string>;
}

let lists: Lists | undefined;

// 조문 참조 색인(rulings.ts)이 같은 문서의 제목 · 예규 요지를 따로 들고 있지 않게, 이미 올린 목록의 글자를 빌려준다(src/corpus/intern.ts).
// 목록을 새로 올리지는 않는다 — 올려 둔 때(서버)만 공유된다.
registerShared("title", (src, id) => lists?.byId.get(`${src}|${id}`)?.title);
registerShared("summary", (src, id) => {
  if (!lists || src !== "ntsCgmExpc") return undefined;
  const d = lists.byId.get(`${src}|${id}`);
  const dcm = id.startsWith("qa:") ? id.slice(3) : d?.link?.match(/ntstDcmId=(\d+)/)?.[1];
  return dcm ? taxlawGist(dcm) : undefined;
});

/** 목록이 늘어난 뒤 새로 읽게 한다(검색 서버의 매일 갱신). */
export function resetDocuments(): void {
  lists = undefined;
}

const dotYmd = (s: string) => (s ?? "").replace(/\D/g, "").slice(0, 8);
/** 다른 목록에 이미 올라온 같은 글자가 있으면 그 문자열(값은 같다 — 메모리만 아낀다) */
const sameTitle = (other: string | undefined, mine: string) => (other !== undefined && other === mine ? other : mine);

/** JSONL 목록 읽기. 수집이 도중에 끊겨 잘린 줄은 건너뛴다(그 건은 다음 수집에서 다시 받는다) — 예외로 서버를 죽이지 않는다. */
function readJsonl(file: string, each: (o: any) => void): void {
  if (!existsSync(file)) return;
  let broken = 0;
  // 목록을 통째로 문자열로 올리지 않는다(서버 메모리 봉우리, src/corpus/jsonl.ts)
  eachLineSync(file, (line) => {
    if (!line) return;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      broken++;
      return;
    }
    each(o);
  });
  if (broken) console.error(`[목록] ${file}: 읽지 못한 줄 ${broken}개를 건너뜀(끊긴 줄 — 다음 수집에서 다시 받음)`);
}

export function precLink(id: string): string {
  return `https://www.law.go.kr/LSW/precInfoP.do?precSeq=${id}`;
}

function loadLists(): Lists {
  if (lists) return lists;
  const byId = new Map<string, DocSummary>();
  const tribunal = new Map<string, string>();
  const court = new Map<string, string[]>();
  const nts: Lists["nts"] = [];
  const ntsByNo = new Map<string, string[]>();
  // 34만 건의 날짜 · 꼬리표(법원명 · 해석기관명)는 한 개씩만 둔다 — 줄마다 새 문자열이었다(2026-11 용량 점검, src/corpus/intern.ts)
  const I = makeIntern();
  const day = (s: string) => I(dotYmd(s));

  readJsonl(path.join(DATA_DIR, "ttSpecialDecc", "index.jsonl"), (o) => {
    const caseNo = String(o.item?.청구번호 ?? "");
    const d: DocSummary = { src: "ttSpecialDecc", id: o.id, date: day(o.date), caseNo, title: o.title ?? "", tag: "" };
    byId.set(`ttSpecialDecc|${o.id}`, d);
    const key = normalizeTribunalNo(caseNo);
    if (key && !tribunal.has(key)) tribunal.set(key, o.id);
  });
  readJsonl(path.join(DATA_DIR, "prec", "index.jsonl"), (o) => {
    const caseNo = String(o.item?.사건번호 ?? "");
    const d: DocSummary = {
      src: "prec",
      id: o.id,
      date: day(o.date),
      caseNo,
      title: sameTitle(taxlawPrecByCase(caseNo)?.title, o.title ?? ""),
      tag: I(String(o.item?.법원명 || o.item?.데이터출처명 || "")),
      link: precLink(o.id),
    };
    byId.set(`prec|${o.id}`, d);
    const key = normalizeCourtNo(caseNo);
    if (key) court.set(key, [...(court.get(key) ?? []), o.id]);
  });
  readJsonl(path.join(DATA_DIR, "detc", "index.jsonl"), (o) => {
    const caseNo = String(o.item?.사건번호 ?? "");
    byId.set(`detc|${o.id}`, { src: "detc", id: o.id, date: day(o.date), caseNo, title: o.title ?? "", tag: "헌법재판소", link: PUBLIC_LINK.detc!(o.id) });
    const key = normalizeCourtNo(caseNo);
    if (key) court.set(key, [...(court.get(key) ?? []), `detc:${o.id}`]);
  });
  readJsonl(path.join(DATA_DIR, "expc", "index.jsonl"), (o) => {
    byId.set(`expc|${o.id}`, { src: "expc", id: o.id, date: day(o.date), caseNo: String(o.item?.안건번호 ?? ""), title: o.title ?? "", tag: "법제처", link: PUBLIC_LINK.expc!(o.id) });
  });
  readJsonl(path.join(DATA_DIR, "ntsCgmExpc", "index.jsonl"), (o) => {
    const no = String(o.item?.안건번호 ?? "");
    // 같은 예규가 국세청 목록(질의회신)에도 있으면 글자가 같은 제목은 그 문자열을 쓴다(13만 건 제목이 두 벌이었다, intern.ts)
    const dcmId = String(o.item?.법령해석상세링크 ?? "").match(/ntstDcmId=(\d+)/)?.[1];
    const tlTitle = dcmId ? taxlawEntry(dcmId)?.title : undefined;
    const d: DocSummary = {
      src: "ntsCgmExpc",
      id: o.id,
      date: day(o.date),
      caseNo: no,
      title: sameTitle(tlTitle, o.title ?? ""),
      tag: I(String(o.item?.해석기관명 ?? "")),
      ...(o.item?.법령해석상세링크 && { link: String(o.item.법령해석상세링크) }),
    };
    byId.set(`ntsCgmExpc|${o.id}`, d);
    nts.push({ doc: d, dcm: d.link?.match(/ntstDcmId=(\d+)/)?.[1] ?? "" });
    for (const k of agencyNoKeys(no)) ntsByNo.set(k, [...(ntsByNo.get(k) ?? []), o.id]);
  });
  nts.sort((a, b) => b.doc.date.localeCompare(a.doc.date));
  // 국세법령정보시스템 질의회신 목록에만 있는 해석(기획재정부 · 재정경제부 해석 등). 법제처 목록과 같은 문서(문서 ID)는 넣지 않는다.
  const inLaw = new Set(nts.map((x) => x.dcm).filter(Boolean));
  for (const e of taxlawQaEntries()) {
    if (inLaw.has(e.id)) continue;
    const d: DocSummary = { src: "ntsQa", id: e.id, date: e.date, caseNo: e.no, title: e.title, tag: I(qaTag(e)), link: taxlawLink(e) };
    byId.set(`ntsQa|${e.id}`, d);
    byId.set(`ntsCgmExpc|qa:${e.id}`, d);
    for (const k of agencyNoKeys(e.no)) ntsByNo.set(k, [...(ntsByNo.get(k) ?? []), `qa:${e.id}`]);
  }
  const ntsPrefixes = new Set<string>();
  for (const k of ntsByNo.keys()) {
    const p = ntsNoPrefix(k);
    if (p) ntsPrefixes.add(p);
  }
  lists = { byId, tribunal, court, nts, ntsByNo, ntsPrefixes };
  return lists;
}

/** 해석 번호 앞의 기관명. 예규 본문은 "재산세제과-1322, 2022.10.21."처럼 기관명 없이 인용한다. */
const AGENCY = /^(기획재정부|재정경제부|재무부)\s*/;

/** 번호 표기들(ntsNoKeys) + 기관명을 뗀 표기들 */
function agencyNoKeys(no: string): string[] {
  return [...new Set([...ntsNoKeys(no), ...(AGENCY.test(no) ? ntsNoKeys(no.replace(AGENCY, "")) : [])])];
}

/** 해석의 꼬리표: 기관(번호에 적혀 있을 때만) · 종류 · 세목 */
function qaTag(e: TaxlawEntry): string {
  return [e.no.match(AGENCY)?.[1], TAXLAW_KINDS[e.cl]?.label, e.tlaw].filter(Boolean).join(" · ");
}

/** 서버 시작 때 미리 읽어 첫 검색이 느리지 않게 한다. */
export function warmDocuments(): void {
  loadLists();
}

// ── 본문 ─────────────────────────────────────────────────────────

/** 원문 필드의 <br/> · 태그를 줄바꿈 · 평문으로 */
function clean(x: unknown): string {
  // 글로 된 표(<table>)는 표 줄로 바꿔 둔다 — 그냥 태그만 지우면 칸이 한 줄로 뭉개진다
  return htmlTables(String(x ?? ""))
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SECTIONS: Record<RulingSourceKind, [string, string][]> = {
  ttSpecialDecc: [
    ["주문", "주문"],
    ["재결요지", "요지"],
    ["청구취지", "청구취지"],
    ["관련법령", "관련법령"],
    ["참조결정", "참조결정"],
    ["따른결정", "따른결정"],
    ["이유", "이유"],
  ],
  prec: [
    ["판시사항", "판시사항"],
    ["판결요지", "판결요지"],
    ["참조조문", "참조조문"],
    ["참조판례", "참조판례"],
    ["판례내용", "전문"],
  ],
  expc: [
    ["질의요지", "질의요지"],
    ["회답", "회답"],
    ["이유", "이유"],
  ],
  detc: [
    ["판시사항", "판시사항"],
    ["결정요지", "결정요지"],
    ["심판대상조문", "심판대상조문"],
    ["참조조문", "참조조문"],
    ["참조판례", "참조판례"],
    ["전문", "전문"],
  ],
};

/** 원문 필드 이름이 종류마다 다르다: [날짜, 번호, 제목, 꼬리표] */
const FIELDS: Record<RulingSourceKind, [string, string, string, string]> = {
  ttSpecialDecc: ["의결일자", "청구번호", "사건명", "세목"],
  prec: ["선고일자", "사건번호", "사건명", "법원명"],
  expc: ["해석일자", "안건번호", "안건명", "해석기관명"],
  detc: ["종국일자", "사건번호", "사건명", "사건종류명"],
};

const TAXLAW_SOURCE = "국세청 국세법령정보시스템(taxlaw.nts.go.kr)";

/** 국세법령정보시스템 문서(심사례 · 판례)를 화면 문서로. 본문이 없으면 taxlawId를 달아 서버가 받게 한다. */
function taxlawDoc(src: DocSource, e: TaxlawEntry, base?: DocSummary): Doc {
  const b = readTaxlawBody(e.id);
  const sections: DocSection[] = b
    ? [
        { label: "요지", text: b.gist || e.gist },
        // "결정 내용은 붙임과 같습니다" 같은 안내뿐이면 뺀다(내용은 전문에 있다)
        ...(b.answer && b.answer !== b.gist && !(b.answer.length < 40 && /붙임/.test(b.answer)) ? [{ label: src === "ntsDcs" ? "결정" : src === "ntsQa" ? "회신" : "결론", text: b.answer }] : []),
        { label: "관련법령", text: b.laws.map((l) => l.replace(/^(.+?)\s*(제\d+조.*)$/, "「$1」 $2")).join("\n") },
        { label: "전문", text: b.full },
      ].filter((x) => x.text)
    : e.gist
      ? [{ label: "요지", text: e.gist }]
      : [];
  return {
    status: "found",
    src: base?.src ?? src,
    id: base?.id ?? e.id,
    date: e.date || base?.date || "",
    caseNo: e.no || base?.caseNo || "",
    title: e.title || base?.title || "",
    // 심사례는 종류(심사청구 · 이의신청 · 과세적부)를, 판례는 법원(법제처 목록에 있으면)을, 해석은 기관 · 종류를 세목 앞에
    tag: src === "ntsQa" ? qaTag(e) : [src === "ntsDcs" ? TAXLAW_KINDS[e.cl]?.label : base?.tag, e.tlaw].filter(Boolean).join(" · "),
    link: taxlawLink(e),
    hasBody: !!b,
    sections,
    ...(!b && { taxlawId: e.id }),
    ...(e.result && { outcome: e.result }),
    source: TAXLAW_SOURCE,
  };
}

// ── 같은 판례 잇기(국세법령정보시스템 ↔ 법제처) ─────────────────────────

/** 법원 이름을 한 모양으로: 공백 · 기호를 빼고(괄호 속 재판부는 남긴다) "서울고법" → "서울고등법원" */
const courtName = (s: string) => s.replace(/[^가-힣()]/g, "").replace(/고법/g, "고등법원").replace(/지법/g, "지방법원").replace(/행법/g, "행정법원");
/** 사건번호 앞의 법원 이름. "서울고등법원(인천)-2025-누-10072" → "서울고등법원(인천)", "2018구합5462" → "" */
const courtOf = (no: string) => courtName(no.match(/^(.*?)-?(?:19|20)?\d{2}-?[가-힣]/)?.[1] ?? "");

/**
 * 국세법령정보시스템 판례와 법제처 판례가 같은 사건인가. 구합 · 누 번호는 법원마다 따로 매겨 번호만 같은 다른 사건이 있다
 * (2018구합5462: 제주지방법원 · 울산지방법원). 번호가 같고 날짜나 법원이 같아야 같은 사건이다.
 */
function sameCase(t: Pick<TaxlawEntry, "no" | "date">, d: Pick<DocSummary, "caseNo" | "date" | "tag">): boolean {
  const k = normalizeCourtNo(t.no);
  if (!k || k !== normalizeCourtNo(d.caseNo)) return false;
  if (t.date && t.date === d.date) return true;
  // 법제처 목록의 꼬리표는 법원명, 없으면 데이터 출처명("국세법령정보시스템")이다 — 그때는 사건번호 앞의 법원 이름을 쓴다
  const court = courtOf(t.no);
  return !!court && court === (/법원|지원|재판부|고법|지법|행법/.test(d.tag) ? courtName(d.tag) : courtOf(d.caseNo));
}

/** 법제처 판례와 같은 사건의 국세법령정보시스템 판례 */
export function taxlawPrecFor(d: Pick<DocSummary, "caseNo" | "date" | "tag">): TaxlawEntry | undefined {
  return taxlawPrecsByCase(d.caseNo).find((e) => sameCase(e, d));
}

/** 국세법령정보시스템 판례와 같은 사건의 법제처 판례 중 본문을 받아 둔 것의 일련번호 */
export function precBodyIdFor(e: Pick<TaxlawEntry, "no" | "date">): string | undefined {
  const k = normalizeCourtNo(e.no);
  if (!k) return undefined;
  const l = loadLists();
  for (const id of l.court.get(k) ?? []) {
    if (id.startsWith("detc:")) continue;
    const d = l.byId.get(`prec|${id}`);
    if (d && sameCase(e, d) && existsSync(rulingBodyPath("prec", id))) return id;
  }
  return undefined;
}

/** 국세법령정보시스템 판례(요지 · 국승/국패)에 같은 사건의 법제처 본문(판시사항 · 판결요지 · 전문)을 붙인다. 문서는 요청받은 ntsPrec 그대로. */
function precWithLawBody(e: TaxlawEntry, law: Doc): Doc {
  return {
    ...law,
    src: "ntsPrec",
    id: e.id,
    // 선고일은 판결 원문(법제처)의 것 — 목록 날짜는 등록일일 수 있다
    date: law.date || e.date,
    caseNo: e.no || law.caseNo,
    title: e.title || law.title,
    tag: [law.tag, e.tlaw].filter(Boolean).join(" · "),
    link: taxlawLink(e),
    sections: [...(e.gist ? [{ label: "요지", text: e.gist }] : []), ...law.sections],
    ...(e.result && { outcome: e.result }),
    source: TAXLAW_SOURCE,
  };
}

export function getDocument(src: string, id: string): Doc | DocMiss {
  // in 연산자는 상속 속성("constructor" · "__proto__")도 참이라 자기 속성만 본다
  if (!Object.hasOwn(SOURCE_LABEL, src ?? "") || !/^\d+$/.test(id ?? "")) {
    return { status: "not_available", reason: "invalid_input", message: "자료 종류나 일련번호가 올바르지 않습니다." };
  }
  const s = src as DocSource;
  if (s === "ntsDcs" || s === "ntsPrec" || s === "ntsQa") {
    const e = taxlawEntry(id);
    // 해석은 질의회신 · 사전답변 · 과세기준자문 · 고시서면질의(01~04)만 — 판례 · 심사례 문서 ID를 해석으로 보이지 않는다
    if (!e || (s === "ntsQa" && !(Number(e.cl) <= 4))) {
      return { status: "not_available", reason: "not_found", message: `${SOURCE_LABEL[s]} 문서 ${id}는 받아 둔 목록에 없습니다.` };
    }
    // 이 판례 본문을 받아 두지 않았어도 같은 사건의 법제처 본문이 있으면 그 전문을 준다(밖에서 받지 않는다)
    if (s === "ntsPrec" && !hasTaxlawBody(e.id)) {
      const pid = precBodyIdFor(e);
      const law = pid ? getDocument("prec", pid) : undefined;
      if (law?.status === "found" && law.hasBody) return precWithLawBody(e, law);
    }
    return taxlawDoc(s, e);
  }
  const summary = loadLists().byId.get(`${s}|${id}`);

  if (s !== "ntsCgmExpc") {
    const file = rulingBodyPath(s, id);
    if (existsSync(file)) {
      const raw = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
      const o = raw[Object.keys(raw)[0]];
      const sections = SECTIONS[s]
        .map(([field, label]) => ({ label, text: clean(o[field]) }))
        .filter((x) => x.text);
      const [fDate, fNo, fTitle, fTag] = FIELDS[s];
      const link = PUBLIC_LINK[s]?.(id);
      return {
        status: "found",
        src: s,
        id,
        date: (o[fDate] && o[fDate] !== "0" ? dotYmd(o[fDate]) : "") || summary?.date || "",
        caseNo: String(o[fNo] || o.사건번호 || "") || summary?.caseNo || "",
        title: clean(o[fTitle]) || summary?.title || "",
        tag: String(o[fTag] ?? "") || summary?.tag || "",
        ...(link && { link }),
        hasBody: true,
        sections,
      };
    }
  }
  if (s === "ntsCgmExpc") {
    const b = readNtsBody(id);
    if (b) {
      const sections: DocSection[] = [
        { label: "요지", text: b.gist },
        { label: "회신", text: b.answer },
        // 「」로 감싸 화면에서 조문 검색 링크가 되게 한다
        { label: "관련법령", text: b.laws.map((l) => l.replace(/^(.+?)\s*(제\d+조.*)$/, "「$1」 $2")).join("\n") },
        { label: "전문", text: b.full },
      ].filter((x) => x.text);
      return {
        status: "found",
        src: s,
        id,
        date: b.date || summary?.date || "",
        caseNo: b.no || summary?.caseNo || "",
        title: b.title || summary?.title || "",
        tag: summary?.tag ?? "",
        ...(summary?.link && { link: summary.link }),
        hasBody: true,
        sections,
      };
    }
  }
  // 법제처가 본문을 안 주는 판례: 국세법령정보시스템에 같은 사건이 있으면 그쪽 요지 · 전문을 쓴다(번호만 같은 다른 법원 사건은 아니다)
  if (s === "prec" && summary) {
    const t = taxlawPrecFor(summary);
    if (t) return taxlawDoc("prec", t, summary);
  }
  if (summary) return { status: "found", ...summary, hasBody: false, sections: [] };
  return { status: "not_available", reason: "not_found", message: `${SOURCE_LABEL[s]} 일련번호 ${id}는 받아 둔 목록에 없습니다.` };
}

// ── 사건번호로 찾기 ────────────────────────────────────────────────

export interface CaseLookup {
  key: string;
  kind: "재결례" | "판례" | "예규" | "심사례";
  docs: DocSummary[];
  /** 못 찾았을 때 이유. 찾았어도 알릴 것(적은 날짜 · 표기가 목록과 다름)이 있으면 여기에 */
  message?: string;
}

/** 국세법령정보시스템 목록 한 건(심사례 · 판례)의 목록 요약 */
function taxlawSummary(src: "ntsDcs" | "ntsPrec", e: TaxlawEntry): DocSummary {
  const kind = src === "ntsDcs" ? TAXLAW_KINDS[e.cl]?.label : "";
  return { src, id: e.id, date: e.date, caseNo: e.no, title: e.title, tag: [kind, e.tlaw].filter(Boolean).join(" · "), link: taxlawLink(e) };
}

const ymdDots = (d: string) => (d.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d);

export function findByCaseNo(key: string, kind: CaseLookup["kind"], date?: string): CaseLookup {
  const l = loadLists();
  if (kind === "재결례") {
    // 2006~2008년 청구는 심판원 개편 때 걸쳐 국심 · 조심 두 표기가 쓰인다(tribunalKeys) — 다른 표기로 찾았으면 알린다
    const k = tribunalKeys(key).find((x) => l.tribunal.has(x));
    if (!k) return { key, kind, docs: [], message: `${key}는 받아 둔 조세심판원 재결례 목록에 없습니다. 번호를 다시 확인해 주세요.` };
    const doc = l.byId.get(`ttSpecialDecc|${l.tribunal.get(k)}`)!;
    return { key, kind, docs: [doc], ...(k !== key && { message: `${key}는 목록에 ${doc.caseNo}(으)로 있습니다(2008년 국세심판원 → 조세심판원 개편 때 걸친 사건).` }) };
  }
  if (kind === "판례") {
    const norm = normalizeCourtNo(key) ?? key;
    const ids = l.court.get(norm) ?? [];
    if (ids.length) return { key, kind, docs: ids.map((id) => (id.startsWith("detc:") ? l.byId.get(`detc|${id.slice(5)}`)! : l.byId.get(`prec|${id}`)!)) };
    // 법제처 목록에 없고 국세법령정보시스템 판례 목록에만 있는 사건 — 검색 탭 · 열기(getDocument)는 이미 이 목록을 본다
    const t = taxlawPrecByCase(norm);
    if (t) return { key, kind, docs: [taxlawSummary("ntsPrec", t)] };
    return {
      key,
      kind,
      docs: [],
      message: `${key}는 받아 둔 조세 판례(법제처 · 국세법령정보시스템) · 헌재 결정례 목록에 없습니다. 세법 밖 사건이거나 목록에 빠진 사건일 수 있습니다.`,
    };
  }
  if (kind === "심사례") {
    const { exact, near } = taxlawDcsByNo(key);
    if (exact.length) {
      // 목록 날짜는 등록일이라 결정일과 다를 수 있다 — 날짜가 맞는 것이 있으면 그것만, 없으면 번호가 같은 것을 주고 알린다
      const onDate = date ? exact.filter((e) => e.date === date) : [];
      const docs = (onDate.length ? onDate : exact).map((e) => taxlawSummary("ntsDcs", e));
      return { key, kind, docs, ...(date && !onDate.length && { message: `${key}의 목록 날짜는 ${exact.map((e) => e.date).join(", ")}입니다(적은 날짜 ${date}와 다름).` }) };
    }
    // 후보는 종류(심사 · 이의 · 적부)가 같은 것을 앞에
    const want = normalizeDcsNo(key)?.split("|")[0];
    const same = (e: TaxlawEntry) => Number(normalizeDcsNo(e.no)?.split("|")[0] === want);
    const cand = [...near].sort((a, b) => same(b) - same(a)).slice(0, 5);
    const hint = cand.length ? ` 연도 · 번호가 같은 심사례: ${cand.map((e) => `${e.no}(${ymdDots(e.date)})`).join(", ")} — 세목 · 종류가 다르니 같은 사건인지 확인해 주세요.` : "";
    return { key, kind, docs: [], message: `${key}는 받아 둔 국세청 심사례(심사청구 · 이의신청 · 과세적부) 목록에 없습니다.${hint}` };
  }
  let all = (l.ntsByNo.get(ntsNoKey(key)) ?? []).map((id) => l.byId.get(`ntsCgmExpc|${id}`)!);
  // 부서를 뺀 새 번호("서면-2016-5479")는 접두 · 연도 · 끝 번호로 찾는다
  const short = ntsShortKey(key);
  if (!all.length && short) all = (ntsShort().get(short) ?? []).map((id) => l.byId.get(`ntsCgmExpc|${id}`)!);
  // 옛 번호는 해마다 다시 매겨 같은 번호가 여럿일 수 있다. 날짜를 같이 적었으면 그날 것만.
  const docs = date ? all.filter((d) => d.date === date) : all;
  if (docs.length) return { key, kind, docs: docs.sort((a, b) => b.date.localeCompare(a.date)) };
  // 새 번호가 목록에 하나뿐이면 날짜가 달라도(회신일 · 등록일 차이, 오기) 그 건이다 — 주고 날짜가 다르다고 알린다.
  // 같은 새 번호에 회신이 여럿인 것도 있어(서면-…-4011 세 건) 그때는 고르지 않는다.
  if (all.length === 1 && date && (RULING_NEW_NO.test(key) || short)) {
    return { key, kind, docs: all, message: `${key}의 목록 날짜는 ${all[0].date}입니다(적은 날짜 ${date}와 다름).` };
  }
  const message = all.length
    ? `${key}는 목록에 있지만 ${date} 날짜의 것은 없습니다(받아 둔 것: ${all.map((d) => d.date).join(", ")}).`
    : `${key}는 받아 둔 국세청 예규 목록에 없습니다.`;
  return { key, kind, docs: [], message };
}

/** 검색어가 받아 둔 예규 번호인지(검색어 해석이 "낱말-숫자"를 번호로 볼지 정할 때). 부서를 뺀 새 번호도. */
export function isNtsNo(key: string): boolean {
  if (loadLists().ntsByNo.has(ntsNoKey(key))) return true;
  const short = ntsShortKey(key);
  return !!short && ntsShort().has(short);
}

/**
 * 받아 둔 예규 목록(법제처 · 국세법령정보시스템)에 있는 옛 번호의 부서 접두인지("원천세" · "법규부가2014" · "서면3팀").
 * 글 속 예규 번호 찾기(ntsNo.ts extractNtsNos)에 넘긴다 — 모양만으로는 번호인지 모르는 "…과-N" · "원천세-N"을 가린다.
 */
export function isNtsPrefix(prefix: string): boolean {
  return loadLists().ntsPrefixes.has(prefix);
}

const RULING_NEW_NO = /^[가-힣]{1,6}-\d{4}-[가-힣A-Za-z0-9]{1,12}-\d{1,6}$/;

/** 부서를 뺀 새 번호의 열쇠 "서면-2016-5479" → "서면-2016-5479"(끝 번호 0 채움 무시). 그 모양이 아니면 undefined */
function ntsShortKey(key: string): string | undefined {
  const m = compact(key).match(/^([가-힣]{1,6})-(\d{4})-(\d{1,6})$/);
  return m ? `${m[1]}-${m[2]}-${Number(m[3])}` : undefined;
}

let shortIdx: { from: Lists; map: Map<string, string[]> } | undefined;

/** 새 번호 목록의 접두 · 연도 · 끝 번호 → 일련번호들(부서를 빼고 인용한 번호용). 목록을 다시 읽으면 다시 만든다. */
function ntsShort(): Map<string, string[]> {
  const l = loadLists();
  if (shortIdx?.from === l) return shortIdx.map;
  const map = new Map<string, string[]>();
  for (const x of l.nts) {
    const m = x.doc.caseNo.replace(/\s*\[.*$/, "").trim().match(/^([가-힣]{1,6})-(\d{4})-(?:[가-힣A-Za-z0-9]{1,12}-)?(\d{1,6})$/);
    if (!m) continue;
    const k = `${m[1]}-${m[2]}-${Number(m[3])}`;
    map.set(k, [...(map.get(k) ?? []), x.doc.id]);
  }
  shortIdx = { from: l, map };
  return map;
}

// ── 예규 제목 검색 ─────────────────────────────────────────────────

export interface NtsSearch {
  total: number;
  hits: (DocSummary & { gist?: string })[];
  /** 이 쪽 결과 중 아직 본문(요지)을 받지 않은 예규 — 서버가 뒤에서 받는다 */
  missingGist: string[];
}

/** 예규 요지: 받아 둔 본문의 요지, 없으면 국세법령정보시스템 목록의 요지 */
function ntsGist(id: string, dcm: string): string | undefined {
  return gistIndex().get(id) ?? (dcm ? taxlawGist(dcm) : undefined);
}

/** 예규 목록 전부(최신순) + 요지. 의미 검색 색인용. */
export function ntsDocs(): (DocSummary & { gist?: string })[] {
  return loadLists().nts.map((x) => {
    const g = ntsGist(x.doc.id, x.dcm);
    return g ? { ...x.doc, gist: g } : x.doc;
  });
}

/** 목록 한 건(본문 유무와 상관없이) */
export function docSummary(src: DocSource, id: string): (DocSummary & { gist?: string }) | undefined {
  const l = loadLists();
  const d = l.byId.get(`${src}|${id}`);
  if (!d) return undefined;
  const g = src === "ntsCgmExpc" ? ntsGist(id, d.link?.match(/ntstDcmId=(\d+)/)?.[1] ?? "") : undefined;
  return g ? { ...d, gist: g } : d;
}

/** 밤에 채울 예규: 본문(요지)이 아직 없는 것, 최신순. [목록 일련번호, 국세법령정보시스템 문서 ID] */
export function ntsFillCandidates(limit = 20_000): { id: string; dcm: string }[] {
  const gists = gistIndex();
  const out: { id: string; dcm: string }[] = [];
  for (const x of loadLists().nts) {
    if (out.length >= limit) break;
    if (gists.has(x.doc.id)) continue;
    const dcm = x.doc.link?.match(/ntstDcmId=(\d+)/)?.[1];
    if (dcm) out.push({ id: x.doc.id, dcm });
  }
  return out;
}

/** 받아 둔 예규 수 / 전체 */
export function ntsFillStatus(): { have: number; total: number } {
  return { have: gistIndex().size, total: loadLists().nts.length };
}

/**
 * 모든 낱말이 제목 · 안건번호 · 요지(본문을 받아 둔 예규만)에 든 예규. 제목 일치가 먼저, 그다음 최신순.
 * 결과에는 받아 둔 요지(gist)를 싣는다. 요지가 없는 건은 missingGist로 알려 서버가 뒤에서 받게 한다.
 */
export function searchNts(
  terms: string[],
  opts: { since?: string; until?: string; limit?: number; offset?: number } = {},
): NtsSearch {
  const since = opts.since?.replaceAll("-", "");
  const until = opts.until?.replaceAll("-", "");
  const matched: { x: Lists["nts"][number]; inTitle: boolean }[] = [];
  for (const x of loadLists().nts) {
    if (since && x.doc.date < since) continue;
    if (until && x.doc.date > until) continue;
    const title = x.doc.title ?? "";
    const no = x.doc.caseNo ?? "";
    const inTitle = terms.every((t) => hasIgnoringSpace(title, t) || hasIgnoringSpace(no, t));
    if (inTitle) {
      matched.push({ x, inTitle });
      continue;
    }
    // 요지는 복사본을 두지 않고 그때그때 원문을 훑는다(13만 건 복사본은 메모리를 수십 MB 먹었다)
    const gist = ntsGist(x.doc.id, x.dcm);
    if (gist && terms.every((t) => hasIgnoringSpace(title, t) || hasIgnoringSpace(no, t) || hasIgnoringSpace(gist, t))) matched.push({ x, inTitle: false });
  }
  // lists.nts는 이미 최신순이라, 제목 일치를 앞으로만 옮긴다(안정 정렬)
  matched.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
  const offset = opts.offset ?? 0;
  const page = matched.slice(offset, offset + (opts.limit ?? 20));
  const hits = page.map(({ x }) => {
    const g = ntsGist(x.doc.id, x.dcm);
    return g ? { ...x.doc, gist: g } : x.doc;
  });
  return { total: matched.length, hits, missingGist: hits.filter((h) => !("gist" in h)).map((h) => h.id) };
}
