// 국세청 세법집행기준 조회 · 검색.
//
// 원본: DATA_DIR/taxlaw/exe/ — scripts/fetch-taxlaw-exe.ts가 책별 최신 판의 PDF · 목차 원본을 받고,
// PDF 글자를 항목별로 잘라 {rgtYr}.items.jsonl(파생)을 만든다. 여기서는 그 파생 파일만 읽는다.
//
// 집행기준 번호 "97의2-163의2-1" = 법 조문(제97조의2) - 시행령 조문(제163조의2, 0이면 없음) - 일련번호.
// 그래서 번호 첫 마디로 법 조문에, 둘째 마디로 시행령 조문에 잇는다. 책은 세목별이라 종합소득세 · 양도소득세 집행기준은 둘 다 소득세법이다.
// 집행기준은 판(발간 연도)이 있는 자료다 — 몇 해에 한 번 나오므로, 그 뒤 개정은 반영돼 있지 않을 수 있다(결과에 판을 밝힌다).
//
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고 추정하지 않는다. 받지 않았으면 받지 않았다고, 0건이면 0건이라고 돌려준다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { compact, parseRef, resolveLaw } from "./corpus.ts";
import { DATA_DIR } from "./paths.ts";

export const EXE_ROOT = path.join(DATA_DIR, "taxlaw", "exe");

export interface ExeBook {
  ntstBscId: string;
  ntstPlcnBkId: string;
  /** 책 이름 "양도소득세 집행기준" */
  name: string;
  /** 번호 첫 마디가 가리키는 법률의 공식 이름 */
  law: string;
}

/** 책 목록(사이트 /js/common/common_st.js의 Biz.exeBaseStttList, 2026-09-30) + 책 → 법률 */
export const EXE_BOOKS: ExeBook[] = [
  { ntstBscId: "100000000000001586", ntstPlcnBkId: "511100000000000001", name: "국세기본법 집행기준", law: "국세기본법" },
  { ntstBscId: "100000000000001585", ntstPlcnBkId: "511100000000000002", name: "국세징수법 집행기준", law: "국세징수법" },
  { ntstBscId: "100000000000001563", ntstPlcnBkId: "511100000000000003", name: "법인세 집행기준", law: "법인세법" },
  { ntstBscId: "100000000000000603", ntstPlcnBkId: "511100000000000004", name: "국제조세 집행기준", law: "국제조세조정에 관한 법률" },
  { ntstBscId: "100000000000001565", ntstPlcnBkId: "511100000000000005", name: "종합소득세 집행기준", law: "소득세법" },
  { ntstBscId: "200000000000001565", ntstPlcnBkId: "511100000000000006", name: "양도소득세 집행기준", law: "소득세법" },
  { ntstBscId: "100000000000009873", ntstPlcnBkId: "511100000000000007", name: "종합부동산세 집행기준", law: "종합부동산세법" },
  { ntstBscId: "100000000000001561", ntstPlcnBkId: "511100000000000008", name: "상속증여세 집행기준", law: "상속세 및 증여세법" },
  { ntstBscId: "100000000000001570", ntstPlcnBkId: "511100000000000009", name: "개별소비세 집행기준", law: "개별소비세법" },
  { ntstBscId: "100000000000001568", ntstPlcnBkId: "511100000000000009", name: "인지세 집행기준", law: "인지세법" },
  { ntstBscId: "100000000000001566", ntstPlcnBkId: "511100000000000009", name: "주세 집행기준", law: "주세법" },
  { ntstBscId: "100000000000013931", ntstPlcnBkId: "511100000000000009", name: "주류면허법 집행기준", law: "주류 면허 등에 관한 법률" },
  { ntstBscId: "100000000000000621", ntstPlcnBkId: "511100000000000010", name: "증권거래세 집행기준", law: "증권거래세법" },
  { ntstBscId: "100000000000001571", ntstPlcnBkId: "510000000000000448", name: "부가가치세 집행기준", law: "부가가치세법" },
  { ntstBscId: "100000000000001584", ntstPlcnBkId: "510000000000000823", name: "조세특례제한법 집행기준", law: "조세특례제한법" },
];

export const exeBookDir = (b: Pick<ExeBook, "ntstBscId" | "ntstPlcnBkId">) => path.join(EXE_ROOT, `${b.ntstBscId}_${b.ntstPlcnBkId}`);

/** 집행기준 한 항목 (items.jsonl 한 줄) */
export interface ExeItem {
  /** 국세법령정보시스템 항목 일련번호(ntstExrBaseSn) */
  sn: string;
  /** "97의2-163의2-1" */
  no: string;
  title: string;
  /** PDF에서 뽑은 본문(머리 줄 제외, 표는 칸이 줄로 풀려 있다). 머리를 못 찾은 목차 항목은 items.jsonl에 넣지 않는다(missing.json). */
  text: string;
  /** PDF 쪽(목차의 srtOrdr) */
  page: number;
  /** 법률 공식 이름 */
  law: string;
  bookTitle: string;
  /** 판(발간 연도) */
  rgtYr: string;
}

export interface ExeEdition {
  bookTitle: string;
  rgtYr: string;
  /** 발간일 YYYYMMDD */
  plcnDt: string;
}

/** 목록 · 검색 결과 한 줄 — 본문 대신 앞부분 · 일치 부분 */
export interface ExeHit {
  sn: string;
  no: string;
  title: string;
  law: string;
  /** 번호 첫 마디 → "제97조의2" */
  lawArticle: string;
  /** 번호 둘째 마디 → 시행령 "제163조의2" (0이면 없음) */
  decreeArticle?: string;
  bookTitle: string;
  rgtYr: string;
  page: number;
  snippet: string;
  /** 사이트에서 이 항목을 여는 주소 */
  link: string;
  /** 키워드 검색일 때: 말마다 제목 · 본문 중 어디서 맞았는지 */
  matched?: { term: string; in: "title" | "text" }[];
}

export interface ExeMiss {
  status: "not_available";
  reason: "not_collected" | "unknown_law" | "no_exe_book" | "unparseable_ref" | "invalid_input";
  message: string;
}

export interface ExeListFound {
  status: "found";
  /** 조회한 법령. 시행령 조문을 조회했으면 시행령 이름(항목의 law는 책의 법률) */
  law: string;
  /** 조회한 조문(exeForArticle) — "제89조" */
  article?: string;
  editions: ExeEdition[];
  total: number;
  hits: ExeHit[];
  notes: string[];
}

export interface ExeSearchFound {
  status: "found";
  terms: string[];
  editions: ExeEdition[];
  total: number;
  hits: ExeHit[];
  notes: string[];
}

export interface ExeItemFound {
  status: "found";
  item: ExeItem;
  hit: ExeHit;
  notes: string[];
}

export type ExeListResult = ExeListFound | ExeMiss;
export type ExeSearchResult = ExeSearchFound | ExeMiss;
export type ExeItemResult = ExeItemFound | ExeMiss;

// ── 불러오기 ─────────────────────────────────────────────────────

interface Indexed {
  item: ExeItem;
  titleC: string;
  textC: string;
  lawArticle: string;
  articleKey: string;
  decreeArticle?: string;
  lawC: string;
}

interface Loaded {
  items: Indexed[];
  editions: ExeEdition[];
  /** 책을 받지 못한 이름들 */
  missingBooks: string[];
}

let loaded: Loaded | undefined;

/** 매일 갱신 · 새 판을 받은 뒤 다시 읽게 한다. */
export function resetExe(): void {
  loaded = undefined;
}

/** "97의2" → { key: "97|2", label: "제97조의2" }. "0"은 없음. */
function segment(seg: string): { key: string; label: string } | undefined {
  const m = seg.match(/^(\d+)(?:의(\d+))?$/);
  if (!m || m[1] === "0") return undefined;
  const no = String(Number(m[1]));
  const branch = m[2] ? String(Number(m[2])) : "";
  return { key: `${no}|${branch}`, label: `제${no}조${branch ? `의${branch}` : ""}` };
}

function load(): Loaded | undefined {
  if (loaded) return loaded;
  const booksFile = path.join(EXE_ROOT, "books.json");
  if (!existsSync(booksFile)) return undefined;
  let books: any[];
  try {
    books = JSON.parse(readFileSync(booksFile, "utf8")).books ?? [];
  } catch {
    return undefined;
  }
  const items: Indexed[] = [];
  const editions: ExeEdition[] = [];
  const missingBooks: string[] = [];
  for (const b of books) {
    const latest: string | undefined = b.latest;
    const file = latest ? path.join(exeBookDir(b), `${latest}.items.jsonl`) : "";
    if (!latest || !existsSync(file)) {
      missingBooks.push(b.name);
      continue;
    }
    const ed = (b.editions ?? []).find((e: any) => e.rgtYr === latest);
    editions.push({ bookTitle: b.name, rgtYr: latest, plcnDt: ed?.plcnDt ?? "" });
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      let item: ExeItem;
      try {
        item = JSON.parse(line);
      } catch {
        continue;
      }
      const [first, second] = item.no.split("-");
      const art = segment(first);
      items.push({
        item,
        titleC: compact(item.title),
        textC: compact(item.text),
        lawArticle: art?.label ?? "",
        articleKey: art?.key ?? "",
        decreeArticle: segment(second ?? "")?.label,
        lawC: compact(item.law),
      });
    }
  }
  loaded = { items, editions, missingBooks };
  return loaded;
}

const NOT_COLLECTED: ExeMiss = {
  status: "not_available",
  reason: "not_collected",
  message: "세법집행기준을 아직 받지 않아 확인할 수 없습니다(node --env-file-if-exists=.env scripts/fetch-taxlaw-exe.ts).",
};

export function exeLink(item: Pick<ExeItem, "sn" | "rgtYr" | "bookTitle">): string {
  const book = EXE_BOOKS.find((b) => b.name === item.bookTitle);
  const q = new URLSearchParams({ ...(book && { ntstBscId: book.ntstBscId }), rgtYr: item.rgtYr, ntstExrBaseSn: item.sn });
  return `https://taxlaw.nts.go.kr/st/USESTE001M.do?${q}`;
}

function toHit(ix: Indexed, snippet?: string, matched?: ExeHit["matched"]): ExeHit {
  const { item } = ix;
  return {
    sn: item.sn,
    no: item.no,
    title: item.title,
    law: item.law,
    lawArticle: ix.lawArticle,
    ...(ix.decreeArticle && { decreeArticle: ix.decreeArticle }),
    bookTitle: item.bookTitle,
    rgtYr: item.rgtYr,
    page: item.page,
    snippet: snippet ?? head(item.text),
    link: exeLink(item),
    ...(matched && { matched }),
  };
}

const head = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 150 ? `${t.slice(0, 150)}…` : t;
};

/** 법령명 · 약칭 → 집행기준이 있는 법률의 붙여쓴 공식 이름 */
function lawOf(input: string): { ok: true; name: string; lawC: string } | ExeMiss {
  const wanted = compact(input ?? "");
  if (!wanted) return { status: "not_available", reason: "invalid_input", message: "법령명을 입력해 주세요." };
  const direct = EXE_BOOKS.find((b) => compact(b.law) === wanted);
  let name = direct?.law;
  if (!name) {
    const r = resolveLaw(input);
    if (!r.ok) return { status: "not_available", reason: r.reason, message: r.message };
    name = r.law.currentName;
  }
  const lawC = compact(name);
  if (!EXE_BOOKS.some((b) => compact(b.law) === lawC))
    return { status: "not_available", reason: "no_exe_book", message: `${name}에는 국세청 세법집행기준이 없습니다(집행기준은 세목별 15권).` };
  return { ok: true, name, lawC };
}

function editionNote(eds: ExeEdition[]): string {
  return `집행기준은 판 단위 자료입니다(${eds.map((e) => `${e.bookTitle} ${e.rgtYr}년 판`).join(" · ")}). 판 발간 뒤의 개정은 반영돼 있지 않을 수 있으니 기준일 시행 조문과 대조하세요.`;
}

// ── 조회 ─────────────────────────────────────────────────────────

/** 법률의 집행기준 항목 전부(책 순서). 예: listExeItems("소득세법") → 종합소득세 · 양도소득세 집행기준 */
export function listExeItems(law: string): ExeListResult {
  const data = load();
  if (!data) return NOT_COLLECTED;
  const l = lawOf(law);
  if (!("ok" in l)) return l;
  const mine = data.items.filter((x) => x.lawC === l.lawC);
  const editions = data.editions.filter((e) => mine.some((x) => x.item.bookTitle === e.bookTitle));
  const notes: string[] = [];
  const missing = EXE_BOOKS.filter((b) => compact(b.law) === l.lawC && data.missingBooks.includes(b.name)).map((b) => b.name);
  if (missing.length) notes.push(`${missing.join(" · ")}은 아직 받지 않았습니다.`);
  if (mine.length === 0) return { status: "not_available", reason: "not_collected", message: `${l.name}의 집행기준을 아직 받지 않아 확인할 수 없습니다.` };
  notes.push(editionNote(editions));
  return { status: "found", law: l.name, editions, total: mine.length, hits: mine.map((x) => toHit(x)), notes };
}

/**
 * 조문에 달린 집행기준 항목. 법률 조문은 번호 첫 마디, 시행령 조문은 둘째 마디로 잇는다(기본통칙 bscForArticle과 같은 방식).
 * 시행규칙 조문은 번호에 마디가 없어 이을 수 없다(no_exe_book).
 * @param law 법령명 · 약칭("소득세법", "소법", "상증법", "소득세법 시행령", "소령")
 * @param articleNo "제89조" · "89" · "제97조의2" · "97의2" (항 · 호는 무시 — 집행기준 번호에는 항이 없다)
 */
export function exeForArticle(law: string, articleNo: string): ExeListResult {
  const data = load();
  if (!data) return NOT_COLLECTED;
  // 책은 법률 단위다 — 시행령이면 그 법률의 책에서 찾는다
  const resolved = resolveLaw(String(law ?? ""));
  const decree = resolved.ok && /\s*시행령$/.test(resolved.law.currentName) ? resolved.law.currentName : undefined;
  const l = lawOf(decree ? decree.replace(/\s*시행령$/, "") : law);
  if (!("ok" in l)) return l;
  const ref = parseRef(String(articleNo ?? ""));
  if (!ref) return { status: "not_available", reason: "unparseable_ref", message: `조문 표기 "${articleNo}"을 해석하지 못했습니다. 예: 제89조, 제97조의2` };
  const key = `${ref.no}|${ref.branch}`;
  const article = `제${ref.no}조${ref.branch ? `의${ref.branch}` : ""}`;
  const name = decree ?? l.name;
  const mine = data.items.filter((x) => x.lawC === l.lawC && (decree ? x.decreeArticle === article : x.articleKey === key));
  const editions = data.editions.filter((e) => mine.some((x) => x.item.bookTitle === e.bookTitle));
  const notes: string[] = [];
  if (mine.length === 0) {
    const books = data.editions.filter((e) => EXE_BOOKS.some((b) => b.name === e.bookTitle && compact(b.law) === l.lawC));
    notes.push(
      books.length
        ? `${books.map((e) => `${e.bookTitle} ${e.rgtYr}년 판`).join(" · ")}에 ${name} ${article}에 대한 항목이 없습니다.`
        : `${l.name}의 집행기준을 아직 받지 않았습니다.`,
    );
  } else {
    if (decree) notes.push("시행령 조문은 집행기준 번호의 둘째 마디(법 조문-시행령 조문-일련번호)로 이었습니다.");
    notes.push(editionNote(editions));
  }
  return { status: "found", law: name, article, editions, total: mine.length, hits: mine.map((x) => toHit(x)), notes };
}

export interface ExeSearchOptions {
  limit?: number;
  offset?: number;
  /** 이 법률의 집행기준만 */
  law?: string;
}

function originalIndex(original: string, compactPos: number): number {
  let seen = 0;
  for (let i = 0; i < original.length; i++) {
    if (/\s/.test(original[i])) continue;
    if (seen === compactPos) return i;
    seen++;
  }
  return original.length;
}

function snippetAt(text: string, textC: string, term: string): string {
  const at = originalIndex(text, Math.max(0, textC.indexOf(term)));
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + 110);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}

/**
 * 집행기준 키워드 검색. 말이 모두 제목 · 본문에 있어야 한다(AND). 띄어쓰기는 무시한다.
 * 제목에서 맞은 말이 많을수록 앞, 그다음 책 · 번호 순.
 * @param terms "1세대 1주택 비과세" 또는 ["1세대", "1주택"]
 */
export function searchExe(terms: string | string[], opts: ExeSearchOptions = {}): ExeSearchResult {
  const list = [...new Set((Array.isArray(terms) ? terms : String(terms ?? "").split(/[\s,、·ㆍ]+/)).map(compact).filter(Boolean))];
  if (list.length === 0) return { status: "not_available", reason: "invalid_input", message: "검색어를 입력해 주세요." };
  const data = load();
  if (!data) return NOT_COLLECTED;
  let lawC: string | undefined;
  if (opts.law) {
    const l = lawOf(opts.law);
    if (!("ok" in l)) return l;
    lawC = l.lawC;
  }
  const found: { ix: Indexed; order: number; score: number; matched: NonNullable<ExeHit["matched"]> }[] = [];
  data.items.forEach((ix, order) => {
    if (lawC && ix.lawC !== lawC) return;
    const matched: NonNullable<ExeHit["matched"]> = [];
    for (const term of list) {
      if (ix.titleC.includes(term)) matched.push({ term, in: "title" });
      else if (ix.textC.includes(term)) matched.push({ term, in: "text" });
      else return;
    }
    found.push({ ix, order, score: matched.filter((m) => m.in === "title").length, matched });
  });
  found.sort((a, b) => b.score - a.score || a.order - b.order);
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = opts.limit ?? 10;
  const hits = found.slice(offset, offset + limit).map(({ ix, matched }) => {
    const t = matched.find((m) => m.in === "text");
    return toHit(ix, t ? snippetAt(ix.item.text, ix.textC, t.term) : undefined, matched);
  });
  const editions = data.editions.filter((e) => hits.some((h) => h.bookTitle === e.bookTitle));
  const notes: string[] = [];
  if (found.length === 0) notes.push(`"${list.join(" ")}"가 제목 · 본문에 모두 든 집행기준 항목이 없습니다.`);
  else notes.push(editionNote(editions));
  if (data.missingBooks.length) notes.push(`아직 받지 않은 책: ${data.missingBooks.join(" · ")}`);
  return { status: "found", terms: list, editions, total: found.length, hits, notes };
}

/**
 * 항목 하나(본문 포함). 집행기준 번호는 책마다 겹칠 수 있어(종합소득세 · 양도소득세 모두 소득세법) 법률과 번호로 찾고,
 * 여럿이면 sn(항목 일련번호)으로 고른다.
 * @param key 집행기준 번호 "89-154-1" 또는 항목 일련번호(sn). sn은 책마다 따로 매겨 책끼리 겹친다(2024년 판 847개) — book으로 좁힌다.
 * @param book 책 이름(bookTitle). 예: "양도소득세 집행기준"
 */
export function getExeItem(key: string, law?: string, book?: string): ExeItemResult {
  const data = load();
  if (!data) return NOT_COLLECTED;
  const k = compact(String(key ?? "")).replace(/^집행기준/, "");
  if (!k) return { status: "not_available", reason: "invalid_input", message: "집행기준 번호를 입력해 주세요. 예: 89-154-1" };
  let lawC: string | undefined;
  if (law) {
    const l = lawOf(law);
    if (!("ok" in l)) return l;
    lawC = l.lawC;
  }
  const hits = data.items.filter((x) => (x.item.sn === k || x.item.no === k) && (!lawC || x.lawC === lawC) && (!book || x.item.bookTitle === book));
  if (hits.length === 0) return { status: "not_available", reason: "not_collected", message: `집행기준 ${k}을 받아 둔 판에서 찾지 못했습니다.` };
  const ix = hits[0];
  const notes = [editionNote(data.editions.filter((e) => e.bookTitle === ix.item.bookTitle))];
  if (hits.length > 1) notes.push(`같은 번호가 ${hits.map((h) => h.item.bookTitle).join(" · ")}에 있어 첫 번째를 보였습니다(법령명이나 sn으로 좁히세요).`);
  if (!ix.item.text) notes.push("PDF에서 이 항목의 머리를 찾지 못해 본문이 비었습니다 — 원문 링크로 확인하세요.");
  return { status: "found", item: ix.item, hit: toHit(ix), notes };
}
