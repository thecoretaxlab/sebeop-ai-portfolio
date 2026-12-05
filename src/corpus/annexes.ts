// 별표 · 서식 조회. 세율표 · 내용연수표 같은 별표와 신고서 서식(HWP · PDF 내려받기)을 기준일 시행본에서 찾는다.
//
// 새로 받는 자료가 없다. 이미 받아 둔 시행본 원문(eflaw JSON)의 `별표.별표단위`에 별표 · 서식이 시행본별로 들어 있다
// (docs/sources.md "별표 · 서식"). 세율표는 개정마다 바뀌므로 조문과 똑같이 기준일 시행본에서 읽는다.
// 파일(HWP · PDF · 이미지)은 내려받지 않고 법제처 원문 내려받기 주소만 돌려준다.
//
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고, 추정하지 않는다. 찾지 못하면 not_available과 이유를 돌려준다.
import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  compact,
  flat,
  formatDate,
  list,
  loadCorpus,
  loadVersion,
  normalizeDate,
  resolveLaw,
  type LawIndex,
  type ManifestEntry,
} from "./corpus.ts";
import { RAW_DIR } from "./paths.ts";

/** 법제처 파일 내려받기 주소의 앞부분. 원문 JSON에는 "/LSW/flDownload.do?flSeq=…" 꼴의 상대주소가 온다. */
export const LAW_GO_KR = "https://www.law.go.kr";

export type AnnexKind = "별표" | "서식";

export interface Annex {
  /** 원문의 별표구분. 현행 185개 법령에서는 "별표" · "서식" 두 가지뿐이다(2026-09-29 확인). */
  kind: AnnexKind | string;
  /** 법령에 적히는 표기. 예: "별표 1의2", "별지 제3호의2서식" */
  label: string;
  /** 예: "1" */
  number: string;
  /** 가지번호. 예: "2"(별표 1의2), 없으면 "" */
  branch: string;
  /** 원문의 별표키. 예: "000100E"(별표) · "000100F"(서식) */
  key: string;
  title: string;
  /** 번호만 남은 것: "삭제 <2009.3.30>" · "[별표 12는 별표 6의2로 이동 <2011.7.29>]" */
  deleted: boolean;
  /**
   * 별표 머리의 개정 표시. 예: "개정 2026. 2. 27." — 이 별표 · 서식이 마지막으로 바뀐 때.
   * effectiveDate는 시행본의 시행일이라 별표 자체의 개정일이 아니다.
   */
  revision?: string;
  /** 원문의 별표시행일자 YYYYMMDD — 이 별표를 담은 시행본의 시행일 */
  effectiveDate: string;
  /** 법제처 원문 파일 주소. hwp · pdf는 내려받기(Content-Disposition: attachment) */
  files: { hwp?: string; pdf?: string; images: string[] };
  /** 원문에 실린 글자(표는 괘선 문자로 그린 평문). 서식의 약 4분의 1은 글자가 없다 — 파일로 봐야 한다. */
  text: string;
}

export interface AnnexNote {
  /**
   * after_sync:       기준일이 마지막 수집 이후라 그 사이 개정이 있었을 수 있다
   * no_annex_section: 이 시행본 원문에 별표 항목 자체가 없다(별표가 없는 법령이거나, 옛 시행본이라 원천에 수록되지 않았을 수 있다)
   */
  code: "after_sync" | "no_annex_section";
  message: string;
}

export interface AnnexesFound {
  status: "found";
  /** 현재 법령명 */
  law: string;
  /** 기준일 당시 법령명 */
  nameAtDate: string;
  lawId: string;
  asOf: string;
  version: { effectiveDate: string; mst: string; status: string };
  /** 원문 순서(별표 → 서식, 번호 순) */
  annexes: Annex[];
  notes: AnnexNote[];
}

export interface AnnexFound extends Omit<AnnexesFound, "annexes"> {
  annex: Annex;
}

export interface AnnexMiss {
  status: "not_available";
  reason:
    | "unknown_law" //         수집 대상이 아닌 법령
    | "not_collected" //       수집 대상이지만 아직 받지 않음
    | "before_coverage" //     기준일이 수집된 가장 이른 시행본보다 앞섬
    | "annex_not_in_force" //  그 시행본에 해당 번호의 별표 · 서식이 없음
    | "unparseable_label" //   "별표 1" · "별지 제3호서식" 꼴로 해석하지 못함
    | "invalid_input"; //      기준일 형식 오류 · 빈 입력
  /** 이용자에게 그대로 보여줄 수 있는 설명. 추정한 내용을 담지 않는다. */
  message: string;
  law: string;
  asOf: string;
  label?: string;
  coverage?: { from: string; to: string };
}

export type AnnexesResult = AnnexesFound | AnnexMiss;
export type AnnexResult = AnnexFound | AnnexMiss;

// ── 원문 → Annex ──────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&#39;": "'", "&apos;": "'" };
const decode = (s: string) => s.replace(/&(?:lt|gt|amp|quot|apos|#39);/g, (m) => ENTITIES[m]);

const absUrl = (x: unknown): string | undefined => {
  const s = flat(x).trim();
  return s ? (s.startsWith("http") ? s : LAW_GO_KR + s) : undefined;
};

/** 별표내용은 문자열이거나 [[줄, 줄, …], …] 배열이다. 줄 끝 공백만 걷고 그대로 잇는다. */
function annexText(x: unknown): string {
  const lines = (Array.isArray(x) ? x.flat(Infinity) : [x]).map((l) => (l == null ? "" : String(l).trimEnd()));
  return lines.join("\n").replace(/^\n+|\n+$/g, "");
}

export function annexLabel(kind: string, number: string, branch: string): string {
  // 번호 없는 별표가 있다(관세법 "관세율표" — 별표번호 0000)
  if (!number) return kind === "서식" ? "별지 서식" : kind;
  const b = branch ? `의${branch}` : "";
  if (kind === "서식") return `별지 제${number}호${b}서식`;
  return `${kind} ${number}${b}`;
}

const num = (s: unknown) => {
  const n = Number(flat(s).trim());
  return Number.isFinite(n) && n > 0 ? String(n) : "";
};

export function toAnnex(u: any): Annex {
  const kind = flat(u.별표구분).trim() || "별표";
  const number = num(u.별표번호);
  const branch = num(u.별표가지번호);
  const title = decode(flat(u.별표제목문자열 || u.별표제목).trim());
  const text = annexText(u.별표내용);
  // 머리 줄: "■ 소득세법 시행령 [별표 1] <개정 2026. 2. 27.>"
  const head = text.split("\n").slice(0, 3).join(" ");
  const rev = head.match(/<((?:개정|신설|전문개정)[^>]*)>/);
  return {
    kind,
    label: annexLabel(kind, number, branch),
    number,
    branch,
    key: flat(u.별표키).trim(),
    title,
    deleted: /^삭제\s*(?:[<(]|$)/.test(title) || /^\[.*이동.*\]$/.test(title),
    ...(rev && { revision: rev[1].replace(/\s+/g, " ").trim() }),
    effectiveDate: flat(u.별표시행일자).trim(),
    files: {
      hwp: absUrl(u.별표서식파일링크),
      pdf: absUrl(u.별표서식PDF파일링크),
      images: list<unknown>(u.별표서식이미지파일링크).map(absUrl).filter((s): s is string => !!s),
    },
    text,
  };
}

// ── 별표 표기 해석 ────────────────────────────────────────────────

/**
 * "별표 1" · "[별표 1의2]" · "별표1" · "별지 제3호서식" · "별지3호의2서식" · "제3호서식" · "서식 3" 을
 * {kind, number, branch}로. 해석하지 못하면 undefined.
 */
export function parseAnnexLabel(input: string): { kind: AnnexKind; number: string; branch: string } | undefined {
  const s = compact(input ?? "").replace(/[[\]【】()]/g, "");
  if (s === "별표") return { kind: "별표", number: "", branch: "" };
  let m = s.match(/^별표제?(\d+)(?:호)?(?:의(\d+))?$/);
  if (m) return { kind: "별표", number: String(Number(m[1])), branch: m[2] ? String(Number(m[2])) : "" };
  m = s.match(/^(?:별지)?제?(\d+)호(?:의(\d+))?서식$/) ?? s.match(/^(?:별지)?서식제?(\d+)(?:호)?(?:의(\d+))?$/);
  if (m) return { kind: "서식", number: String(Number(m[1])), branch: m[2] ? String(Number(m[2])) : "" };
  return undefined;
}

// ── 조회 ─────────────────────────────────────────────────────────

type Resolved =
  | { ok: true; idx: LawIndex; version: ManifestEntry; date: string }
  | { ok: false; miss: AnnexMiss };

function resolveVersion(law: string, asOf: string): Resolved {
  const miss = (reason: AnnexMiss["reason"], message: string, coverage?: AnnexMiss["coverage"]): Resolved => ({
    ok: false,
    miss: { status: "not_available", reason, message, law, asOf, ...(coverage && { coverage }) },
  });
  if (!law?.trim()) return miss("invalid_input", "법령명을 입력해야 별표 · 서식을 조회할 수 있습니다.");
  const date = normalizeDate(asOf ?? "");
  if (!date) return miss("invalid_input", `기준일 "${asOf}"을 날짜로 해석하지 못했습니다. 예: 2025-12-31`);
  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);
  const idx = resolved.law;
  const coverage = { from: idx.versions[0].effectiveDate, to: idx.versions.at(-1)!.effectiveDate };
  const version = idx.versions.findLast((v) => v.effectiveDate <= date.replaceAll("-", ""));
  if (!version) {
    return miss(
      "before_coverage",
      `${idx.currentName}은 ${formatDate(coverage.from)} 시행본부터 수집되어 있어, 기준일 ${date} 당시 별표 · 서식은 확인할 수 없습니다.`,
      coverage,
    );
  }
  return { ok: true, idx, version, date };
}

function notesFor(date: string, body: any): AnnexNote[] {
  const notes: AnnexNote[] = [];
  const { syncedAt } = loadCorpus();
  if (syncedAt && date > syncedAt) {
    notes.push({
      code: "after_sync",
      message: `기준일(${date})이 마지막 수집일(${syncedAt}) 이후입니다. 그 사이 개정 · 공포된 내용은 반영되지 않았습니다.`,
    });
  }
  if (!("별표" in body)) {
    notes.push({
      code: "no_annex_section",
      message: "이 시행본 원문에는 별표 · 서식 항목이 없습니다. 별표가 없는 법령이거나, 원천(법제처)에 수록되지 않은 옛 시행본일 수 있습니다.",
    });
  }
  return notes;
}

/**
 * 기준일에 시행 중이던 시행본의 별표 · 서식 목록.
 * @param law 법령명 · 약칭 · 옛 명칭 (예: "소득세법 시행령", "법인세법 시행규칙", "소칙")
 * @param asOf 기준일 YYYY-MM-DD (YYYYMMDD · YYYY.M.D. 도 받는다)
 * @param opts.kind "별표"나 "서식"만
 * @param opts.withText false면 text를 비운다(목록 화면용 — 서식 글자는 크다)
 */
export function listAnnexes(
  law: string,
  asOf: string,
  opts: { kind?: AnnexKind; withText?: boolean } = {},
): AnnexesResult {
  const r = resolveVersion(law, asOf);
  if (!r.ok) return r.miss;
  const { idx, version, date } = r;
  const body = loadVersion(version);
  let annexes = list<any>(body.별표?.별표단위).map(toAnnex);
  if (opts.kind) annexes = annexes.filter((a) => a.kind === opts.kind);
  if (opts.withText === false) annexes = annexes.map((a) => ({ ...a, text: "" }));
  return {
    status: "found",
    law: idx.currentName,
    nameAtDate: version.name,
    lawId: idx.lawId,
    asOf: date,
    version: { effectiveDate: version.effectiveDate, mst: version.mst, status: version.status },
    annexes,
    notes: notesFor(date, body),
  };
}

/**
 * 별표 · 서식 하나. 예: getAnnex("법인세법 시행규칙", "별표 6", "2025-12-31")
 * @param label "별표 1" · "별표 1의2" · "별지 제3호서식" · "제3호의2서식"
 */
export function getAnnex(law: string, label: string, asOf: string): AnnexResult {
  const parsed = parseAnnexLabel(label);
  if (!parsed) {
    return {
      status: "not_available",
      reason: "unparseable_label",
      message: `"${label}"을 별표 · 서식 번호로 해석하지 못했습니다. 예: 별표 1, 별표 1의2, 별지 제3호서식`,
      law,
      asOf,
      label,
    };
  }
  const r = resolveVersion(law, asOf);
  if (!r.ok) return { ...r.miss, label };
  const { idx, version, date } = r;
  const body = loadVersion(version);
  const all = list<any>(body.별표?.별표단위).map(toAnnex);
  const annex = all.find((a) => a.kind === parsed.kind && a.number === parsed.number && a.branch === parsed.branch);
  const wanted = annexLabel(parsed.kind, parsed.number, parsed.branch);
  if (!annex) {
    return {
      status: "not_available",
      reason: "annex_not_in_force",
      message: `${version.name} ${formatDate(version.effectiveDate)} 시행본에 ${wanted}가 없습니다(기준일 ${date}). 신설 전이거나 번호가 다를 수 있습니다.`,
      law,
      asOf,
      label,
      coverage: { from: idx.versions[0].effectiveDate, to: idx.versions.at(-1)!.effectiveDate },
    };
  }
  return {
    status: "found",
    law: idx.currentName,
    nameAtDate: version.name,
    lawId: idx.lawId,
    asOf: date,
    version: { effectiveDate: version.effectiveDate, mst: version.mst, status: version.status },
    annex,
    notes: notesFor(date, body),
  };
}

// ── 제목 검색 ─────────────────────────────────────────────────────

export interface AnnexHit {
  law: string;
  lawId: string;
  kind: string;
  label: string;
  title: string;
  deleted: boolean;
  revision?: string;
  /** 검색한 시행본의 시행일 YYYYMMDD */
  effectiveDate: string;
  files: Annex["files"];
  /** 맞은 검색어 수(많을수록 앞) */
  score: number;
}

export interface AnnexSearchFound {
  status: "found";
  /** 검색 기준일 YYYY-MM-DD — 각 법령의 이 날 시행본을 봤다 */
  asOf: string;
  terms: string[];
  /** 모든 검색어가 제목(또는 법령명 · 번호)에 들어 있는 것. 빈 배열이면 맞는 것이 없다. */
  hits: AnnexHit[];
  /** 전체 맞은 수(limit으로 자르기 전) */
  total: number;
  /** 본 법령 수 · 별표 · 서식 수 */
  searched: { laws: number; annexes: number };
}

export type AnnexSearchResult = AnnexSearchFound | AnnexMiss;

interface TitleEntry extends Omit<AnnexHit, "score"> {
  /** 띄어쓰기를 지운 "법령명 표기 제목" — 검색 대상 */
  hay: string;
}

// 기준일(YYYYMMDD)별 제목 목록. 185개 시행본을 한 번 읽는 데 1초 안팎이라 파일로 남기지 않는다.
const titleCache = new Map<string, TitleEntry[]>();

/** 수집이 끝난 뒤 새 원문을 다시 읽게 한다(검색 서버의 매일 갱신 — resetCorpus와 함께 부른다). */
export function resetAnnexes(): void {
  titleCache.clear();
}

function titlesAt(ymd: string): TitleEntry[] {
  const cached = titleCache.get(ymd);
  if (cached) return cached;
  const entries: TitleEntry[] = [];
  for (const idx of loadCorpus().byId.values()) {
    const v = idx.versions.findLast((x) => x.effectiveDate <= ymd);
    if (!v) continue;
    // loadVersion의 캐시(최근 80개)를 185개로 밀어내지 않도록 원문을 직접 읽고, 제목 · 주소만 남긴다.
    let body: any;
    try {
      body = JSON.parse(gunzipSync(readFileSync(path.join(RAW_DIR, v.file))).toString("utf8")).법령;
    } catch {
      continue; // 읽지 못한 시행본은 검색 대상에서 빠진다 — searched.laws로 드러난다
    }
    for (const u of list<any>(body.별표?.별표단위)) {
      const a = toAnnex(u);
      entries.push({
        law: idx.currentName,
        lawId: idx.lawId,
        kind: a.kind,
        label: a.label,
        title: a.title,
        deleted: a.deleted,
        ...(a.revision && { revision: a.revision }),
        effectiveDate: v.effectiveDate,
        files: a.files,
        hay: compact(`${idx.currentName} ${a.label} ${a.title}`),
      });
    }
  }
  if (titleCache.size >= 4) titleCache.delete(titleCache.keys().next().value!);
  titleCache.set(ymd, entries);
  return entries;
}

/**
 * 별표 · 서식 제목 검색. 각 법령의 기준일 시행본(기본: 오늘)을 본다. 띄어쓰기는 무시하고, 검색어는 모두 들어 있어야 한다.
 * 예: searchAnnexes("내용연수") · searchAnnexes(["양도소득", "신고서"]) · searchAnnexes("법인세법 시행규칙 별표 6")
 * @param terms 문자열이면 공백으로 나눈다.
 * @param opts.asOf 기준일(기본 오늘) · kind 별표/서식만 · limit 최대 건수(기본 100) · includeDeleted 삭제된 번호도(기본 false)
 */
export function searchAnnexes(
  terms: string | string[],
  opts: { asOf?: string; kind?: AnnexKind; limit?: number; includeDeleted?: boolean } = {},
): AnnexSearchResult {
  const words = (Array.isArray(terms) ? terms : String(terms ?? "").split(/\s+/)).map(compact).filter(Boolean);
  const asOfInput = opts.asOf ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // 한국 날짜
  const date = normalizeDate(asOfInput);
  const miss = (message: string): AnnexMiss => ({ status: "not_available", reason: "invalid_input", message, law: "", asOf: asOfInput });
  if (words.length === 0) return miss("검색어를 입력해야 별표 · 서식을 찾을 수 있습니다.");
  if (!date) return miss(`기준일 "${asOfInput}"을 날짜로 해석하지 못했습니다. 예: 2025-12-31`);

  const all = titlesAt(date.replaceAll("-", ""));
  const hits: AnnexHit[] = [];
  for (const e of all) {
    if (e.deleted && !opts.includeDeleted) continue;
    if (opts.kind && e.kind !== opts.kind) continue;
    if (!words.every((w) => e.hay.includes(w))) continue;
    const { hay, ...rest } = e;
    // 제목에 맞은 검색어가 많을수록 앞(법령명 · 번호로만 맞은 것은 뒤)
    const score = words.filter((w) => compact(e.title).includes(w)).length;
    hits.push({ ...rest, score });
  }
  // 점수 → 별표를 서식보다 앞 → 원문 순서
  const order = (h: AnnexHit) => (h.kind === "별표" ? 0 : 1);
  const ranked = hits
    .map((h, i) => ({ h, i }))
    .sort((a, b) => b.h.score - a.h.score || order(a.h) - order(b.h) || a.i - b.i)
    .map((x) => x.h);
  return {
    status: "found",
    asOf: date,
    terms: words,
    hits: ranked.slice(0, opts.limit ?? 100),
    total: ranked.length,
    searched: { laws: new Set(all.map((e) => e.lawId)).size, annexes: all.length },
  };
}
