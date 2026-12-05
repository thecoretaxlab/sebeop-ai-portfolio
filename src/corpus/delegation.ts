// 3단비교: 법률 조문 ↔ 그 조문을 위임받거나 인용하는 시행령 · 시행규칙 조문.
//
// 근거는 둘 중 하나이고, 결과의 source에 밝힌다(docs/sources.md "법령 3단비교").
//   thdCmp  법제처 3단비교(target=thdCmp) 원본. 현행만 제공되므로, 받을 때의 법률 · 시행령 · 시행규칙 시행본이
//           기준일의 시행본과 모두 같을 때만 쓴다. 인용(하위 조문이 "법 제97조의2"처럼 상위 조문을 적은 것)과
//           위임(법률 조문이 대통령령 · 부령으로 넘긴 것) 두 가지 연결을 준다.
//   parsed  기준일 시행령 · 시행규칙 본문에서 "법 제97조의2제1항" · "영 제163조" 같은 상위 조문 표기를 읽어 만든 역색인.
//           인용 연결만 있다(위임 대상 조문은 본문만으로 정할 수 없다). 옛 기준일 · 3단비교를 받기 전 · 받은 뒤 개정된 경우에 쓴다.
//
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고, 추정하지 않는다. 찾지 못하면 not_available과 이유를 돌려준다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  compact,
  findArticle,
  flat,
  formatDate,
  list,
  loadCorpus,
  loadVersion,
  normalizeDate,
  parseRef,
  resolveLaw,
  type LawIndex,
  type ManifestEntry,
} from "./corpus.ts";
import { DATA_DIR } from "./paths.ts";

export const THDCMP_DIR = path.join(DATA_DIR, "thdCmp");
export const THDCMP_INDEX = path.join(THDCMP_DIR, "index.json");

export type Level = "법률" | "시행령" | "시행규칙";
export const LEVELS: Level[] = ["법률", "시행령", "시행규칙"];

export function levelOf(lawName: string): Level {
  const c = compact(lawName);
  return c.endsWith("시행규칙") ? "시행규칙" : c.endsWith("시행령") ? "시행령" : "법률";
}

/** "소득세법 시행령" → "소득세법" */
const baseName = (lawName: string) => lawName.replace(/\s*(시행령|시행규칙)$/, "");

/** 조문 키 "97" · "97의2" ↔ 표기 "제97조의2" */
const keyOf = (no: unknown, branch: unknown): string | undefined => {
  const n = Number(flat(no).trim());
  const b = Number(flat(branch).trim() || "0");
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return b > 0 ? `${n}의${b}` : String(n);
};
const formatKey = (k: string) => {
  const [n, b] = k.split("의");
  return `제${n}조${b ? `의${b}` : ""}`;
};
const sortKey = (k: string) => {
  const [n, b] = k.split("의");
  return Number(n) * 1000 + Number(b ?? 0);
};

/** [하위 법령명, 하위 조문, 상위 법령명, 상위 조문, 연결] — 하위 조문이 상위 조문을 인용하거나, 상위 조문에서 위임받았다. */
export type Edge = [string, string, string, string, "인용" | "위임"];

// ── 3단비교 원본 → 색인 ──────────────────────────────────────────

export interface BasisLevel {
  lawId: string;
  name: string;
  /** 삼단비교일련번호 = 그 법령의 MST */
  mst: string;
  /** 3단비교 목록의 시행일자 YYYYMMDD */
  effectiveDate: string;
  promulgationDate: string;
  promulgationNo: string;
}

/** thdCmp/{법률ID}/{기준}/meta.json */
export interface BasisMeta {
  /** 대상 법률명(targets.ts) */
  law: string;
  fetchedAt: string;
  basis: { 법률: BasisLevel; 시행령?: BasisLevel; 시행규칙?: BasisLevel };
}

export interface ThdCmpBasis extends BasisMeta {
  /** THDCMP_DIR 기준 상대경로 */
  dir: string;
  edges: Edge[];
}

interface ThdCmpIndexFile {
  builtAt: string;
  bases: ThdCmpBasis[];
}

const readGz = (file: string) => JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));

/** 본문에 조문 번호가 적혀 있는가. "97의2" → "제97조의2"(뒤에 숫자가 더 붙지 않게), "97" → "제97조"(뒤에 "의N"이 없게) */
function mentions(text: string, key: string): boolean {
  const [n, b] = key.split("의");
  const re = b
    ? new RegExp(String.raw`제\s*${n}\s*조\s*의\s*${b}(?!\d)`)
    : new RegExp(String.raw`제\s*${n}\s*조(?!\s*의\s*\d)`);
  return re.test(text);
}

/** 3단비교 원본 한 기준(L1 · L2 · O1 · R1)에서 연결을 뽑는다. 원문 구조는 docs/sources.md. */
export function edgesFromRaw(dir: string, meta: BasisMeta, warnings: string[] = []): Edge[] {
  const names = { 법률: meta.basis.법률.name, 시행령: meta.basis.시행령?.name, 시행규칙: meta.basis.시행규칙?.name };
  const seen = new Set<string>();
  const edges: Edge[] = [];
  // 인용 연결은 하위 조문 본문에 상위 조문 번호가 실제로 적혀 있을 때만 둔다. 원본에는 본문에 없는 연결이 섞여 있다
  // (지방세법 시행령 제81조 → 법 제76조, 조세특례제한법 시행령 제93조의6~14 → 법 제91조의2 등 — 절 단위로 묶인 것으로 보임).
  let unmentioned = 0;
  const add = (
    lower: string | undefined,
    lowerKey: string | undefined,
    upper: string | undefined,
    upperKey: string | undefined,
    kind: Edge[4],
    lowerText?: unknown,
  ) => {
    if (!lower || !lowerKey || !upper || !upperKey) return;
    if (kind === "인용" && lowerText !== undefined && !mentions(flat(lowerText), upperKey)) {
      unmentioned++;
      return;
    }
    const e: Edge = [lower, lowerKey, upper, upperKey, kind];
    const k = e.join("|");
    if (seen.has(k)) return;
    seen.add(k);
    edges.push(e);
  };
  const key = (x: any) => keyOf(x?.조번호, x?.조가지번호);

  // 인용조문 3단비교: 기준 법령의 조문 행마다 상대 법령 조문 목록. 편 · 장 제목 행은 조제목이 비어 있다.
  const cite = (file: string, rowKey: string, self: Level) => {
    const p = path.join(dir, file);
    if (!existsSync(p)) return;
    const root = readGz(p).ThdCmpLawXService;
    // 짝 확인: 기본정보의 법률 · 시행령 · 시행규칙 ID가 이 기준과 같은 수준만 쓴다. 다르면 다른 하위 법령과의 3단비교다
    // (건축법 시행령 기준 원본의 시행규칙이 "건축법 시행규칙"이 아닌 경우 등). 기준에 없는 수준은 따지지 않는다(연결도 만들지 않는다).
    const info = root?.기본정보 ?? {};
    const id = (x: unknown) => (x && x !== "0" ? String(x) : "");
    const got: Record<Level, string> = { 법률: id(info.법령ID), 시행령: id(info.시행령ID), 시행규칙: id(info.시행규칙ID) };
    const ok: Record<Level, boolean> = { 법률: false, 시행령: false, 시행규칙: false };
    for (const l of LEVELS) {
      const want = meta.basis[l]?.lawId;
      ok[l] = !!want && want === got[l];
      if (want && !ok[l]) warnings.push(`${path.basename(dir)}/${file}: ${l} 짝이 다름(기준 ${want}, 원본 ${got[l] || "없음"}) — 그 수준 연결은 뺌`);
    }
    if (!ok[self]) return;
    const lawOf = (l: Level) => (ok[l] ? names[l] : undefined);
    const rows = list<any>(root?.인용조문삼단비교?.[rowKey]);
    for (const row of rows) {
      const hasLists = row.법률조문목록 || row.시행령조문목록 || row.시행규칙조문목록;
      if (!flat(row.조제목).trim()) {
        if (hasLists) warnings.push(`${file}: 제목 없는 행에 연결 목록이 있음(조번호 ${row.조번호}) — 건너뜀`);
        continue;
      }
      const me = key(row);
      for (const x of list<any>(row.법률조문목록?.법률조문)) add(lawOf(self), me, lawOf("법률"), key(x), "인용", row.조내용);
      for (const x of list<any>(row.시행령조문목록?.시행령조문)) {
        if (self === "법률") add(lawOf("시행령"), key(x), lawOf("법률"), me, "인용", x.조내용);
        else add(lawOf(self), me, lawOf("시행령"), key(x), "인용", row.조내용); // 시행규칙 행
      }
      for (const x of list<any>(row.시행규칙조문목록?.시행규칙조문)) add(lawOf("시행규칙"), key(x), lawOf(self), me, "인용", x.조내용);
    }
  };
  cite("L1.json.gz", "법률조문", "법률");
  if (names.시행령) cite("O1.json.gz", "시행령조문", "시행령");
  if (names.시행규칙) cite("R1.json.gz", "시행규칙조문", "시행규칙");

  // 위임조문 3단비교: 행 = (법률 조문, 위임받은 시행령 조문?, 그 아래 시행규칙 조문?). 번호만 믿을 수 있다 —
  // 조제목 · 조내용은 비어 있거나 편 · 장 제목이 들어 있다. 법령명이 빈 것은 같은 계열 시행령 · 시행규칙이다.
  // 법령명이 "…특례규정"처럼 시행령 · 시행규칙으로 끝나지 않는 하위 법령은 수집 대상이 아니고 수준도 이름으로 가릴 수 없어 뺀다.
  const nameOk = (n: string) => !n || /(시행령|시행규칙)$/.test(compact(n));
  let skipped = 0;
  const l2 = path.join(dir, "L2.json.gz");
  if (existsSync(l2)) {
    const rows = list<any>(readGz(l2).LspttnThdCmpLawXService?.위임조문삼단비교?.법률조문);
    for (const row of rows) {
      const lawKey = key(row);
      const all = [...list<any>(row.시행령조문), ...list<any>(row.시행규칙조문)];
      if (!all.every((x) => nameOk(flat(x.법령명).trim()))) {
        skipped++;
        continue;
      }
      const decrees = list<any>(row.시행령조문);
      for (const o of decrees) add(flat(o.법령명).trim() || names.시행령, key(o), names.법률, lawKey, "위임");
      for (const r of list<any>(row.시행규칙조문)) {
        const rName = flat(r.법령명).trim() || names.시행규칙;
        if (decrees.length === 0) add(rName, key(r), names.법률, lawKey, "위임");
        for (const o of decrees) add(rName, key(r), flat(o.법령명).trim() || names.시행령, key(o), "위임");
      }
    }
  }
  if (unmentioned) warnings.push(`${path.basename(dir)}: 하위 조문 본문에 상위 조문 번호가 없는 인용 연결 ${unmentioned}건 제외`);
  if (skipped) warnings.push(`${path.basename(dir)}/L2: 수집 대상이 아닌 하위 법령(특례규정 등)으로의 위임 ${skipped}행 제외`);
  return edges;
}

/** 받아 둔 3단비교 원본 전부(옛 기준 포함)로 색인을 만든다. 원본은 고치지 않는다. */
export async function writeThdCmpIndex(): Promise<{ bases: number; laws: number; edges: number; warnings: string[] }> {
  const warnings: string[] = [];
  const bases: ThdCmpBasis[] = [];
  if (existsSync(THDCMP_DIR)) {
    for (const lawId of readdirSync(THDCMP_DIR)) {
      const lawDir = path.join(THDCMP_DIR, lawId);
      if (!/^\d+$/.test(lawId)) continue;
      for (const b of readdirSync(lawDir)) {
        const dir = path.join(lawDir, b);
        const metaFile = path.join(dir, "meta.json");
        if (!existsSync(metaFile)) {
          warnings.push(`${lawId}/${b}: meta.json 없음(받다 만 기준) — 색인에서 뺌`);
          continue;
        }
        const meta: BasisMeta = JSON.parse(readFileSync(metaFile, "utf8"));
        bases.push({ ...meta, dir: `${lawId}/${b}`, edges: edgesFromRaw(dir, meta, warnings) });
      }
    }
  }
  const file: ThdCmpIndexFile = { builtAt: new Date().toISOString(), bases };
  await writeFile(THDCMP_INDEX, JSON.stringify(file), "utf8");
  resetDelegation();
  return {
    bases: bases.length,
    laws: new Set(bases.map((b) => b.basis.법률.lawId)).size,
    edges: bases.reduce((n, b) => n + b.edges.length, 0),
    warnings,
  };
}

let thdIndex: ThdCmpIndexFile | undefined;

function loadThdIndex(): ThdCmpIndexFile {
  if (thdIndex) return thdIndex;
  try {
    thdIndex = existsSync(THDCMP_INDEX) ? JSON.parse(readFileSync(THDCMP_INDEX, "utf8")) : { builtAt: "", bases: [] };
  } catch {
    thdIndex = { builtAt: "", bases: [] }; // 색인을 읽지 못하면 본문 역참조로 답한다(source: "parsed")
  }
  return thdIndex!;
}

/** 새 원문 · 색인을 다시 읽게 한다(검색 서버의 매일 갱신 — resetCorpus와 함께 부른다). */
export function resetDelegation(): void {
  thdIndex = undefined;
  parsedCache.clear();
}

// ── 본문 역참조(parsed) ───────────────────────────────────────────

const ART = String.raw`제\s*(\d+)\s*조(?:\s*의\s*(\d+))?`;
// 조 뒤의 항 · 호 · 목. "제5조제4호(가)"처럼 옛 표기의 괄호 목도 받는다.
const SUB = String.raw`(?:\s*제\s*\d+\s*항)?(?:\s*제\s*\d+\s*호(?:\s*의\s*\d+)?)?(?:\s*(?:[가-하]\s*목|\([가-하]\)))?`;
// "법 제97조" · "영 제163조" · "「소득세법」 제97조". "같은 법" · "동법" · "세법" · "관세법" 의 법은 앞 글자로 거른다.
// 「소득세법」(이하 "법"이라 한다) 제53조 — 법령명 뒤 괄호 풀이는 건너뛴다.
const HEAD = new RegExp(String.raw`(?<![가-힣A-Za-z])(?<!같은\s?)(법|영|「([^」]{1,80})」(?:\s*\([^()]{0,40}\))?)\s*${ART}${SUB}`, "gu");
// 이어 적은 조문: "법 제20조 및 제21조" · "법 제10조부터 제12조까지" · "법 제3조ㆍ제4조"
const CONT = new RegExp(String.raw`\s*(,|ㆍ|·|및|또는|부터|내지|~)\s*${ART}${SUB}`, "uy");

interface FamilyAt {
  /** 수준별 (색인, 기준일 시행본). 수집되지 않은 수준은 없다. */
  levels: Partial<Record<Level, { idx: LawIndex; version: ManifestEntry }>>;
}

/**
 * 한 조문 본문에서 같은 계열 상위 법령 조문 표기를 뽑는다.
 * self가 시행령이면 "법" = 법률, 시행규칙이면 "법" = 법률 · "영" = 시행령. 「…」은 법령ID로 같은 계열인지 가린다.
 */
export function extractUpperRefs(text: string, self: Level, family: { 법률?: string; 시행령?: string }): { level: Level; key: string }[] {
  const out: { level: Level; key: string }[] = [];
  const seen = new Set<string>();
  const push = (level: Level, no: string, branch?: string) => {
    const k = keyOf(no, branch ?? "");
    if (!k || seen.has(`${level}|${k}`)) return;
    seen.add(`${level}|${k}`);
    out.push({ level, key: k });
  };
  const byLawId = (quoted: string): Level | undefined => {
    const r = resolveLaw(quoted);
    if (!r.ok) return undefined;
    if (family.법률 && r.law.lawId === family.법률) return "법률";
    if (self === "시행규칙" && family.시행령 && r.law.lawId === family.시행령) return "시행령";
    return undefined;
  };
  HEAD.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = HEAD.exec(text)); ) {
    const [, prefix, quoted, no, branch] = m;
    const level: Level | undefined =
      prefix === "법" ? "법률" : prefix === "영" ? (self === "시행규칙" ? "시행령" : undefined) : byLawId(quoted);
    // 이어 적은 조문까지 소비한다(다른 법령의 것이어도 — 그래야 뒤의 "제N조"를 잘못 읽지 않는다)
    let prev = Number(no);
    if (level) push(level, no, branch);
    CONT.lastIndex = HEAD.lastIndex;
    for (let c: RegExpExecArray | null; (c = CONT.exec(text)); CONT.lastIndex = c.index + c[0].length) {
      const [, sep, cno, cbranch] = c;
      if (level) {
        // "제10조부터 제12조까지": 사이의 본조(제11조)도 넣는다. 가지조문(제10조의2)은 본문에 적히지 않아 넣지 않는다.
        if ((sep === "부터" || sep === "내지" || sep === "~") && Number(cno) - prev <= 30) {
          for (let n = prev + 1; n < Number(cno); n++) push(level, String(n));
        }
        push(level, cno, cbranch);
      }
      prev = Number(cno);
      HEAD.lastIndex = c.index + c[0].length;
    }
  }
  return out;
}

/**
 * 인용을 읽을 본문: 조문내용과 항내용만(호 · 목 제외). 법제처 3단비교의 인용 연결이 이 범위와 맞는다 —
 * 소득세법 현행본에서 호 · 목까지 읽으면 3단비교에 없는 연결이 약 300건 더 생긴다(2026-09-29 대조, docs/sources.md).
 */
function citingText(u: any): string {
  return [flat(u.조문내용), ...list<any>(u.항).map((h) => flat(h.항내용))].join("\n");
}

const parsedCache = new Map<string, Edge[]>();

/** 기준일 시행령 · 시행규칙 본문의 상위 조문 표기로 만든 인용 연결 */
function parsedEdges(fam: FamilyAt): Edge[] {
  const L = fam.levels;
  const cacheKey = LEVELS.map((l) => L[l]?.version.file ?? "-").join("|");
  const cached = parsedCache.get(cacheKey);
  if (cached) return cached;
  const family = { 법률: L.법률?.idx.lawId, 시행령: L.시행령?.idx.lawId };
  const edges: Edge[] = [];
  for (const self of ["시행령", "시행규칙"] as const) {
    const at = L[self];
    if (!at) continue;
    for (const u of list<any>(loadVersion(at.version).조문?.조문단위)) {
      if ((u.조문여부 ?? "조문") !== "조문") continue;
      const me = keyOf(u.조문번호, u.조문가지번호);
      if (!me) continue;
      for (const ref of extractUpperRefs(citingText(u), self, family)) {
        const upper = L[ref.level];
        if (upper) edges.push([at.idx.currentName, me, upper.idx.currentName, ref.key, "인용"]);
      }
    }
  }
  if (parsedCache.size >= 8) parsedCache.delete(parsedCache.keys().next().value!);
  parsedCache.set(cacheKey, edges);
  return edges;
}

/** 기준일 시행본으로 모은 계열(법률 · 시행령 · 시행규칙). 없는 수준은 빠진다. */
function familyAt(baseLaw: string, ymd: string): FamilyAt {
  const fam: FamilyAt = { levels: {} };
  for (const l of LEVELS) {
    const r = resolveLaw(l === "법률" ? baseLaw : `${baseLaw} ${l}`);
    if (!r.ok || levelOf(r.law.currentName) !== l) continue;
    const v = versionAt(r.law, ymd);
    if (v) fam.levels[l] = { idx: r.law, version: v };
  }
  return fam;
}

/**
 * 한 계열의 연결 전부 — 진단 · 시험용(3단비교와 본문 역참조를 맞대 보는 데 쓴다).
 * source를 주지 않으면 getDelegated와 같은 규칙으로 고른다. 계열이 없으면 undefined.
 */
export function familyEdges(
  baseLaw: string,
  asOf: string,
  source?: "thdCmp" | "parsed",
): { source: "thdCmp" | "parsed"; edges: Edge[] } | undefined {
  const date = normalizeDate(asOf);
  const r = resolveLaw(baseLaw);
  if (!date || !r.ok) return undefined;
  const fam = familyAt(baseName(r.law.currentName), date.replaceAll("-", ""));
  const lawId = fam.levels.법률?.idx.lawId;
  const basis = source === "parsed" || !lawId ? undefined : matchingBasis(lawId, fam);
  if (source === "thdCmp" && !basis) return undefined;
  return basis ? { source: "thdCmp", edges: basis.edges } : { source: "parsed", edges: parsedEdges(fam) };
}

// ── 조회 ─────────────────────────────────────────────────────────

export interface LinkedArticle {
  /** 현재 법령명 */
  law: string;
  lawId?: string;
  /** 예: "제163조의2" */
  article: string;
  /** 기준일 시행본의 조문제목. 그 시행본에 없는 조문이면 "" */
  title: string;
  /** 위임 = 법제처 위임조문 3단비교, 인용 = 하위 조문이 상위 조문을 적은 것 */
  relations: ("위임" | "인용")[];
  /**
   * 바로 연결되지 않고 시행령 조문을 거쳐 이어진 경우 그 시행령 조문(예: 법 제97조 → 영 제163조 → 칙 제79조).
   * 없으면 요청 조문과 바로 연결된 것이다.
   */
  via?: string[];
  /** 기준일 시행본에 이 조문이 있는가. false면 번호만 남은 연결이다(원천 자료와 시행본의 차이). */
  inForce: boolean;
}

export interface DelegationNote {
  /**
   * after_sync:      기준일이 마지막 수집 이후라 그 사이 개정이 있었을 수 있다
   * article_level:   항 · 호를 지정했지만 3단비교는 조 단위로 연결한다
   * parsed_source:   법제처 3단비교가 아니라 본문 역참조로 만들었다(위임 연결 없음)
   */
  code: "after_sync" | "article_level" | "parsed_source";
  message: string;
}

export interface DelegationFound {
  status: "found";
  /** 요청 법령의 현재 명칭 */
  law: string;
  lawId: string;
  level: Level;
  /** 예: "제97조의2" */
  article: string;
  title: string;
  asOf: string;
  source: "thdCmp" | "parsed";
  /** 근거 시행본(기준일에 시행 중이던 법률 · 시행령 · 시행규칙) */
  versions: { level: Level; law: string; effectiveDate: string; mst: string }[];
  /** 3단비교를 쓴 경우 그 원본을 받은 시각 */
  fetchedAt?: string;
  /** 요청 조문과 연결된 조문. 요청한 수준의 목록은 비어 있다. 조문 번호 순. */
  법률: LinkedArticle[];
  시행령: LinkedArticle[];
  시행규칙: LinkedArticle[];
  notes: DelegationNote[];
}

export interface DelegationMiss {
  status: "not_available";
  reason:
    | "unknown_law"
    | "not_collected"
    | "before_coverage"
    | "article_not_in_force"
    | "unparseable_ref"
    | "invalid_input"
    | "no_related_law"; // 같은 계열의 다른 수준(법률 · 시행령 · 시행규칙)이 수집되어 있지 않음
  message: string;
  law: string;
  article: string;
  asOf: string;
}

export type DelegationResult = DelegationFound | DelegationMiss;

const versionAt = (idx: LawIndex, ymd: string) => idx.versions.findLast((v) => v.effectiveDate <= ymd);

/** 기준일 시행본이 3단비교를 받을 때의 시행본과 모두 같은 기준(여럿이면 가장 늦게 받은 것) */
function matchingBasis(lawId: string, fam: FamilyAt): ThdCmpBasis | undefined {
  const candidates = loadThdIndex().bases.filter((b) => b.basis.법률.lawId === lawId);
  const ok = (b: ThdCmpBasis) =>
    LEVELS.every((l) => {
      const want = b.basis[l];
      const have = fam.levels[l]?.version;
      if (!want || !have) return !want && !have;
      return want.mst === have.mst && want.effectiveDate === have.effectiveDate;
    });
  return candidates.filter(ok).sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))[0];
}

/**
 * 법률 조문과 연결된 시행령 · 시행규칙 조문(시행령 · 시행규칙 조문을 주면 그 위아래).
 * 예: getDelegated("소득세법", "97의2", "2026-09-29") → 시행령 제163조의2 (위임 · 인용)
 * @param law 법령명 · 약칭 · 옛 명칭. 법률 · 시행령 · 시행규칙 모두 받는다.
 * @param article "97의2" · "제97조의2" · "제97조의2제1항"(항 · 호는 무시하고 조 단위로 연결)
 * @param asOf 기준일 YYYY-MM-DD
 */
export function getDelegated(law: string, article: string, asOf: string): DelegationResult {
  const miss = (reason: DelegationMiss["reason"], message: string): DelegationMiss => ({
    status: "not_available",
    reason,
    message,
    law,
    article,
    asOf,
  });
  if (!law?.trim() || !article?.trim()) return miss("invalid_input", "법령명과 조문을 모두 입력해야 조회할 수 있습니다.");
  const date = normalizeDate(asOf ?? "");
  if (!date) return miss("invalid_input", `기준일 "${asOf}"을 날짜로 해석하지 못했습니다. 예: 2025-12-31`);
  const ref = parseRef(article);
  if (!ref) return miss("unparseable_ref", `조문 표기 "${article}"을 해석하지 못했습니다. 예: 제97조의2, 97의2`);
  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);

  const idx = resolved.law;
  const level = levelOf(idx.currentName);
  const ymd = date.replaceAll("-", "");
  const version = versionAt(idx, ymd);
  if (!version) {
    return miss(
      "before_coverage",
      `${idx.currentName}은 ${formatDate(idx.versions[0].effectiveDate)} 시행본부터 수집되어 있어, 기준일 ${date} 당시 조문은 확인할 수 없습니다.`,
    );
  }
  const j = findArticle(loadVersion(version), ref);
  const qKey = keyOf(ref.no, ref.branch)!;
  if (!j) {
    return miss(
      "article_not_in_force",
      `${version.name} ${formatDate(version.effectiveDate)} 시행본에 ${formatKey(qKey)}가 없습니다(기준일 ${date}).`,
    );
  }

  // 같은 계열(법률 · 시행령 · 시행규칙)의 기준일 시행본
  const base = baseName(idx.currentName);
  const fam = familyAt(base, ymd);
  if (LEVELS.filter((l) => fam.levels[l]).length < 2) {
    return miss(
      "no_related_law",
      `${base}의 법률 · 시행령 · 시행규칙 중 기준일 ${date}에 시행 중인 것이 ${idx.currentName}뿐이라 연결할 조문을 확인할 수 없습니다.`,
    );
  }

  const lawIdOfBase = fam.levels.법률?.idx.lawId;
  const basis = lawIdOfBase ? matchingBasis(lawIdOfBase, fam) : undefined;
  const edges = basis ? basis.edges : parsedEdges(fam);

  // 이름 비교는 띄어쓰기를 무시한다(3단비교 원본의 법령명과 수집본의 현재 명칭)
  const same = (a: string, b: string) => compact(a) === compact(b);
  const qLaw = idx.currentName;
  type Hit = { law: string; key: string; relations: Set<"위임" | "인용">; via: Set<string> };
  const buckets: Record<Level, Map<string, Hit>> = { 법률: new Map(), 시행령: new Map(), 시행규칙: new Map() };
  const put = (lawName: string, key: string, rel: "위임" | "인용", via?: string) => {
    const l = levelOf(lawName);
    const k = `${compact(lawName)}|${key}`;
    let h = buckets[l].get(k);
    if (!h) buckets[l].set(k, (h = { law: lawName, key, relations: new Set(), via: new Set() }));
    h.relations.add(rel);
    if (via) h.via.add(via);
  };
  const down = (lawName: string, key: string) => edges.filter((e) => same(e[2], lawName) && e[3] === key);
  const up = (lawName: string, key: string) => edges.filter((e) => same(e[0], lawName) && e[1] === key);

  if (level === "법률") {
    for (const e of down(qLaw, qKey)) put(e[0], e[1], e[4]);
    // 시행령 조문을 거쳐 이어지는 시행규칙 조문
    for (const h of [...buckets.시행령.values()]) {
      for (const e of down(h.law, h.key)) if (levelOf(e[0]) === "시행규칙") put(e[0], e[1], e[4], formatKey(h.key));
    }
  } else if (level === "시행령") {
    for (const e of up(qLaw, qKey)) put(e[2], e[3], e[4]);
    for (const e of down(qLaw, qKey)) put(e[0], e[1], e[4]);
  } else {
    for (const e of up(qLaw, qKey)) put(e[2], e[3], e[4]);
    for (const h of [...buckets.시행령.values()]) {
      for (const e of up(h.law, h.key)) if (levelOf(e[2]) === "법률") put(e[2], e[3], e[4], formatKey(h.key));
    }
  }
  // 바로 연결된 것이 있으면 거쳐 온 표시는 덧붙인 정보일 뿐이다 — 바로 연결을 via 없이 둔다
  const directKeys = (l: Level) =>
    new Set(
      (level === "법률" ? down(qLaw, qKey).map((e) => [e[0], e[1]]) : up(qLaw, qKey).map((e) => [e[2], e[3]]))
        .filter(([n]) => levelOf(n) === l)
        .map(([n, k]) => `${compact(n)}|${k}`),
    );

  const lawCache = new Map<string, { name: string; lawId?: string; body?: any }>();
  const lawAt = (name: string) => {
    let t = lawCache.get(name);
    if (!t) {
      const r = resolveLaw(name);
      const v = r.ok ? versionAt(r.law, ymd) : undefined;
      t = r.ok ? { name: r.law.currentName, lawId: r.law.lawId, body: v && loadVersion(v) } : { name };
      lawCache.set(name, t);
    }
    return t;
  };
  const viaOrder = (s: string) => sortKey(s.replace(/^제|조/g, ""));
  const describe = (h: Hit, direct: Set<string>): LinkedArticle => {
    const t = lawAt(h.law);
    const [no, branch] = h.key.split("의");
    const a = t.body ? findArticle(t.body, { no, branch: branch ?? "" }) : undefined;
    const isDirect = direct.has(`${compact(h.law)}|${h.key}`);
    return {
      law: t.name,
      ...(t.lawId && { lawId: t.lawId }),
      article: formatKey(h.key),
      title: a ? flat(a.조문제목).trim() : "",
      relations: [...h.relations].sort(),
      ...(!isDirect && h.via.size > 0 && { via: [...h.via].sort((x, y) => viaOrder(x) - viaOrder(y)) }),
      inForce: !!a,
    };
  };
  const out = (l: Level): LinkedArticle[] => {
    if (l === level) return [];
    const direct = directKeys(l);
    return [...buckets[l].values()]
      .sort((a, b) => a.law.localeCompare(b.law) || sortKey(a.key) - sortKey(b.key))
      .map((h) => describe(h, direct));
  };

  const notes: DelegationNote[] = [];
  const { syncedAt } = loadCorpus();
  if (syncedAt && date > syncedAt) {
    notes.push({
      code: "after_sync",
      message: `기준일(${date})이 마지막 수집일(${syncedAt}) 이후입니다. 그 사이 개정 · 공포된 내용은 반영되지 않았습니다.`,
    });
  }
  if (ref.paragraph !== undefined || ref.item !== undefined) {
    notes.push({ code: "article_level", message: "3단비교는 조 단위로 연결합니다. 항 · 호는 연결된 조문 본문에서 확인하세요." });
  }
  if (!basis) {
    notes.push({
      code: "parsed_source",
      message:
        "법제처 3단비교가 이 기준일 시행본과 맞지 않아, 시행령 · 시행규칙 본문에 적힌 \"법 제○조\" · \"영 제○조\" 표기로 연결했습니다. " +
        "본문에 조문을 적지 않은 위임(\"대통령령으로 정한다\"만 있는 경우)은 나타나지 않을 수 있습니다.",
    });
  }

  return {
    status: "found",
    law: idx.currentName,
    lawId: idx.lawId,
    level,
    article: formatKey(qKey),
    title: flat(j.조문제목).trim(),
    asOf: date,
    source: basis ? "thdCmp" : "parsed",
    versions: LEVELS.filter((l) => fam.levels[l]).map((l) => ({
      level: l,
      law: fam.levels[l]!.idx.currentName,
      effectiveDate: fam.levels[l]!.version.effectiveDate,
      mst: fam.levels[l]!.version.mst,
    })),
    ...(basis && { fetchedAt: basis.fetchedAt }),
    법률: out("법률"),
    시행령: out("시행령"),
    시행규칙: out("시행규칙"),
    notes,
  };
}
