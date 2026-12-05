// 국세 기본통칙 조회(국세법령정보시스템에서 받은 원본: DATA_DIR/taxlaw/bsc, scripts/fetch-taxlaw-bsc.ts).
//
// 통칙 번호 "97의2-163의2…1"은 "법 조문-시행령 조문…순번"이다. 앞 토막이 법 조문 번호라 조문 화면에 붙인다.
// 판(연도)마다 통칙 전체가 따로 있다. 기준일에는 그 날까지 시행된 가장 늦은 판을 쓴다 — 판의 시행일은 통칙 부칙
// "이 통칙은 2024년 3월 15일부터 시행한다"에서 읽고, 없으면 그해 1월 1일로 본다(notes에 밝힘).
// 원칙(CLAUDE.md 8): 예외를 던지지 않고, 추정하지 않는다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { compact, normalizeDate, parseRef, resolveLaw } from "./corpus.ts";
import { DATA_DIR } from "./paths.ts";
import { htmlToText } from "./taxlaw.ts";

const ROOT = path.join(DATA_DIR, "taxlaw", "bsc");

export interface BscItem {
  law: string;
  /** "97의2-163의2…1" */
  no: string;
  title: string;
  text: string;
  /** 이 통칙이 다루는 법 조문. 예: "제97조의2" (번호를 못 읽으면 "") */
  article: string;
  /** 판 연도 */
  edition: string;
  deleted: boolean;
}

interface Edition {
  year: string;
  /** 시행일 YYYYMMDD */
  effective: string;
  effectiveGuessed: boolean;
  items: BscItem[];
  headings: { index: number; title: string }[];
  addenda: string;
}

interface LawBsc {
  name: string;
  ntstBscId: string;
  editions: Map<string, Edition | null>;
  years: string[];
}

let laws: Map<string, LawBsc> | undefined;

function loadLaws(): Map<string, LawBsc> {
  if (laws) return laws;
  laws = new Map();
  const file = path.join(ROOT, "laws.json");
  if (!existsSync(file)) return laws;
  for (const l of JSON.parse(readFileSync(file, "utf8")).laws ?? []) {
    laws.set(compact(l.name), { name: l.name, ntstBscId: l.ntstBscId, years: l.years, editions: new Map() });
  }
  return laws;
}

export function resetBsc(): void {
  laws = undefined;
}

/** "97의2-163의2…1 【 제목 】" → 번호 · 제목 */
function splitName(s: string): { no: string; title: string } {
  const t = s.replace(/\s+/g, " ").trim();
  const m = t.match(/^([0-9의\-…·.]+?)\s*【\s*(.*?)\s*】\s*$/);
  return m ? { no: m[1], title: m[2] } : { no: "", title: t.replace(/[【】]/g, "").trim() };
}

function articleOf(no: string): string {
  const head = no.split("-")[0];
  const m = head.match(/^(\d+)(?:의(\d+))?$/);
  if (!m || m[1] === "0") return "";
  return `제${Number(m[1])}조${m[2] ? `의${Number(m[2])}` : ""}`;
}

function loadEdition(law: LawBsc, year: string): Edition | null {
  if (law.editions.has(year)) return law.editions.get(year)!;
  const file = path.join(ROOT, law.ntstBscId, `${year}.json.gz`);
  if (!existsSync(file)) {
    law.editions.set(year, null);
    return null;
  }
  const d = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")).data.ASISTD001MR02;
  const items: BscItem[] = [];
  const headings: Edition["headings"] = [];
  for (const x of d.bscExrDVOList ?? []) {
    const { no, title } = splitName(String(x.ntstTextNm ?? ""));
    if (String(x.lawClCd) !== "5") {
      headings.push({ index: items.length, title });
      continue;
    }
    const text = htmlToText(x.ntstTextCntn);
    // "<삭제 2019.12.23.>" · "① <삭제 …> ② <삭제 …>" · "<조문번호이동으로 삭제 …>"처럼 삭제 표시만 있으면 삭제된 통칙
    const core = text.replace(/[①-⑳\s]/g, "");
    const deleted = core.length > 0 && /^(<[^<>]*삭제[^<>]*>)+$/.test(core);
    items.push({ law: law.name, no, title, text, article: articleOf(no), edition: year, deleted });
  }
  const addenda = (d.bscExrDVOArList ?? []).map((a: any) => `${a.ntstTextNm}\n${htmlToText(a.ntstTextCntn)}`).join("\n\n");
  const m = addenda.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일부터\s*시행/);
  const effective = m ? `${m[1]}${m[2].padStart(2, "0")}${m[3].padStart(2, "0")}` : `${year}0101`;
  const ed: Edition = { year, effective, effectiveGuessed: !m, items, headings, addenda };
  law.editions.set(year, ed);
  return ed;
}

/** 기준일에 시행 중인 판(없으면 undefined) */
function editionAt(law: LawBsc, ymd: string): Edition | undefined {
  // 연도가 큰 판부터 보며 시행일이 기준일 이전인 첫 판
  for (const y of [...law.years].sort().reverse()) {
    const ed = loadEdition(law, y);
    if (ed && ed.effective <= ymd) return ed;
  }
  return undefined;
}

export type BscResult =
  | { status: "found"; law: string; edition: string; effective: string; notes: string[]; items: BscItem[] }
  | { status: "not_available"; reason: string; message: string };

/** 법령(법률 이름)으로 기본통칙을 찾는다. 시행령 · 시행규칙 이름이 오면 그 법률의 통칙을 쓴다. */
function lawFor(input: string): LawBsc | undefined {
  const r = resolveLaw(input);
  const name = r.ok ? r.law.currentName : input;
  const base = name.replace(/\s*시행(령|규칙)$/, "");
  return loadLaws().get(compact(base));
}

/** 조문에 붙은 기본통칙(기준일 판). 삭제된 통칙은 뺀다. */
export function bscForArticle(law: string, article: string, asOf: string): BscResult {
  const lb = lawFor(law);
  if (!lb) return { status: "not_available", reason: "no_bsc", message: `${law}에는 받아 둔 기본통칙이 없습니다.` };
  const ref = parseRef(article ?? "");
  const date = normalizeDate(asOf ?? "")?.replaceAll("-", "");
  if (!ref || !date) return { status: "not_available", reason: "invalid_input", message: "조문 · 기준일을 해석하지 못했습니다." };
  const ed = editionAt(lb, date);
  if (!ed) return { status: "not_available", reason: "before_coverage", message: `${lb.name} 기본통칙은 ${lb.years.at(-1)}년 판부터 받아 두어 ${asOf} 당시 판은 확인할 수 없습니다.` };
  const want = `제${ref.no}조${ref.branch ? `의${ref.branch}` : ""}`;
  const notes: string[] = [];
  if (ed.effectiveGuessed) notes.push(`${ed.year}년 판의 시행일을 부칙에서 찾지 못해 ${ed.year}.1.1.로 보았습니다.`);
  // 시행령 조문을 보고 있으면 "…-영 조문…" 두 번째 토막으로 찾는다. 시행규칙 조문은 번호에 마디가 없다 — 같은 번호의 법 조문 통칙으로 대신하지 않는다.
  const resolved = resolveLaw(law);
  const resolvedName = resolved.ok ? resolved.law.currentName : law;
  if (/시행규칙$/.test(resolvedName)) {
    return { status: "not_available", reason: "no_bsc", message: `${resolvedName} 조문에는 기본통칙이 달려 있지 않습니다(통칙 번호는 법 조문-시행령 조문으로 잇습니다).` };
  }
  const isDecree = /시행령$/.test(resolvedName);
  const items = ed.items.filter((it) => {
    if (it.deleted) return false;
    if (!isDecree) return it.article === want;
    const second = it.no.split("-")[1]?.split("…")[0] ?? "";
    return articleOf(second) === want;
  });
  return { status: "found", law: lb.name, edition: ed.year, effective: ed.effective, notes, items };
}

export interface BscHit extends BscItem {
  snippet: string;
}

/** 모든 낱말이 번호 · 제목 · 본문에 든 통칙(각 법령의 최신 판). 제목 일치가 먼저. */
export function searchBsc(terms: string[], opts: { limit?: number; offset?: number } = {}): { total: number; hits: BscHit[] } {
  const all: { it: BscItem; inTitle: boolean }[] = [];
  for (const lb of loadLaws().values()) {
    const latest = [...lb.years].sort().at(-1);
    const ed = latest ? loadEdition(lb, latest) : null;
    if (!ed) continue;
    for (const it of ed.items) {
      if (it.deleted) continue;
      const titleC = compact(`${it.law}${it.title}${it.no}`);
      const textC = compact(it.text);
      if (!terms.every((t) => titleC.includes(t) || textC.includes(t))) continue;
      all.push({ it, inTitle: terms.every((t) => titleC.includes(t)) });
    }
  }
  all.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
  const offset = opts.offset ?? 0;
  const hits = all.slice(offset, offset + (opts.limit ?? 20)).map(({ it }) => {
    const t = it.text.replace(/\s+/g, " ");
    return { ...it, snippet: t.length > 180 ? `${t.slice(0, 180)}…` : t };
  });
  return { total: all.length, hits };
}

/** 번호로 한 건(최신 판) — 화면 보기용 */
export function getBsc(law: string, no: string): BscItem | undefined {
  const lb = lawFor(law);
  const latest = lb ? [...lb.years].sort().at(-1) : undefined;
  const ed = lb && latest ? loadEdition(lb, latest) : null;
  return ed?.items.find((it) => it.no === no);
}
