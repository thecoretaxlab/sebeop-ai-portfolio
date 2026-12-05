// 받아둔 원문(RAW_DIR)을 읽는 공통 부분: 매니페스트 색인, 법령명 해석, 조문 표기 해석, 원문 JSON 다루기.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { LAW_ALIASES } from "./aliases.ts";
import type { LawVersion } from "./lawApi.ts";
import { CHECKED, MANIFEST, RAW_DIR } from "./paths.ts";
import { ALL_LAWS, withSubordinates } from "./targets.ts";

export interface ManifestEntry extends LawVersion {
  file: string;
  fetchedAt: string;
}

export interface LawIndex {
  lawId: string;
  currentName: string;
  /** 시행일 오름차순 */
  versions: ManifestEntry[];
}

export interface Corpus {
  byId: Map<string, LawIndex>;
  /** 붙여쓴 이름(현재 · 옛 명칭 모두) → 법령ID */
  byName: Map<string, string>;
  /** 마지막으로 개정 여부를 확인한 날 YYYY-MM-DD (새 버전을 받은 날 또는 확인만 한 날 중 늦은 것) */
  syncedAt: string;
}

export const compact = (s: string) => s.replace(/\s+/g, "");

/** JS 정규식 \s와 같은 글자인가(공백 · 탭 · 줄바꿈 · NBSP · 전각 공백 · BOM …) */
function isSpaceCode(c: number): boolean {
  return (
    c === 0x20 ||
    (c >= 0x09 && c <= 0x0d) ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

/**
 * compact(s).indexOf(term)의 원문 위치 — 복사본을 만들지 않고 원문을 훑는다. term에는 공백이 없어야 한다(toTerms · compact를 거친 낱말).
 * 목록 수십만 건의 "띄어쓰기 뺀 복사본"을 메모리에 들고 있던 것(약 250MB)을 없애려고 만들었다(서버 2GB, 2026-10-06).
 * 돌려주는 값은 맞은 첫 글자의 원문 위치, 없으면 -1.
 */
export function indexIgnoringSpace(s: string, term: string): number {
  if (term.length === 0) return 0;
  const first = term[0]!;
  let i = s.indexOf(first);
  while (i >= 0) {
    let j = 1;
    let k = i + 1;
    while (j < term.length) {
      if (k >= s.length) return -1; // 여기서 끝에 닿았으면 더 뒤의 시작점도 닿는다
      const c = s.charCodeAt(k);
      if (isSpaceCode(c)) {
        k++;
        continue;
      }
      if (c !== term.charCodeAt(j)) break;
      j++;
      k++;
    }
    if (j === term.length) return i;
    i = s.indexOf(first, i + 1);
  }
  return -1;
}

/** compact(s).includes(term)과 같다(term에 공백 없음). */
export const hasIgnoringSpace = (s: string, term: string): boolean => indexIgnoringSpace(s, term) >= 0;

let corpus: Corpus | undefined;

export function loadCorpus(): Corpus {
  if (corpus) return corpus;
  const entries: ManifestEntry[] = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : [];

  const grouped = new Map<string, ManifestEntry[]>();
  for (const e of entries) grouped.set(e.lawId, [...(grouped.get(e.lawId) ?? []), e]);

  const byId = new Map<string, LawIndex>();
  const byName = new Map<string, string>();
  for (const [lawId, versions] of grouped) {
    versions.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    const current = versions.find((v) => v.status === "현행") ?? versions.at(-1)!;
    byId.set(lawId, { lawId, currentName: current.name, versions });
    for (const v of versions) byName.set(compact(v.name), lawId);
  }

  const fetchedAt = entries.reduce((max, e) => (e.fetchedAt > max ? e.fetchedAt : max), "");
  const checkedAt: string = existsSync(CHECKED) ? (JSON.parse(readFileSync(CHECKED, "utf8")).checkedAt ?? "") : "";
  const syncedAt = (checkedAt > fetchedAt ? checkedAt : fetchedAt).slice(0, 10);
  corpus = { byId, byName, syncedAt };
  return corpus;
}

/** 수집이 끝난 뒤 새 매니페스트 · 원문을 다시 읽게 한다(검색 서버의 매일 갱신). */
export function resetCorpus(): void {
  corpus = undefined;
  versionCache.clear();
  versionCacheCost = 0;
}

// 최근에 쓴 시행본만 메모리에 둔다. 검색 서버는 오래 떠 있으면서 연혁 조회로 수백 개를 읽으므로 상한이 필요하다.
// 상한은 개수가 아니라 크기다: 시행본 하나가 힙에서 0.3~7MB라(소득세법 시행규칙 7MB) "80개" 상한은 최악 약 200MB였다 —
// 2GB 서버에서 그만큼을 캐시에 둘 여유가 없다(2026-11 용량 점검). 크기는 JSON 원문 글자 수로 재고(힙은 대략 그 2~3배 바이트),
// 상한은 VERSION_CACHE_MB(힙 MB 어림, 기본 64)로 바꿀 수 있다. 방금 읽은 한 개는 상한을 넘어도 둔다.
/** 힙 바이트 ÷ JSON 원문 글자 수 어림(2026-11 가짜 자료 실측으로 맞춤) */
const HEAP_BYTES_PER_JSON_CHAR = 2.5;
/** 상한(바이트). 비었거나 숫자가 아니거나 음수면 기본 64MB — 잘못 적은 값 때문에 캐시가 꺼지지 않게 한다. 0이면 방금 읽은 한 개만 둔다. */
export function versionCacheLimit(raw: string | undefined): number {
  const mb = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return (Number.isFinite(mb) && mb >= 0 ? mb : 64) * 1024 * 1024;
}
const VERSION_CACHE_BYTES = versionCacheLimit(process.env.VERSION_CACHE_MB);
const versionCache = new Map<string, { body: any; cost: number }>();
let versionCacheCost = 0;

function rememberVersion(file: string, body: any, cost: number): void {
  versionCache.set(file, { body, cost });
  versionCacheCost += cost;
  // 가장 오래 안 쓴 것부터 뺀다(Map은 넣은 순서 — 쓸 때마다 맨 뒤로 옮긴다)
  while (versionCacheCost > VERSION_CACHE_BYTES && versionCache.size > 1) {
    const [oldest, e] = versionCache.entries().next().value!;
    versionCache.delete(oldest);
    versionCacheCost -= e.cost;
  }
}

/**
 * 시행본 원문 JSON의 `법령` 객체.
 * opts.cache=false: 법령 전체를 훑는 일(서버 시작 때 조문 색인 · 개정 연혁 · 부칙 찾기)용 — 캐시에 있으면 그것을 쓰되,
 * 없으면 읽기만 하고 캐시에 넣지 않는다(훑는 동안 자주 쓰는 시행본이 밀려나지 않고, 훑은 시행본이 메모리에 남지 않는다).
 */
export function loadVersion(v: ManifestEntry, opts: { cache?: boolean } = {}): any {
  const hit = versionCache.get(v.file);
  if (hit) {
    versionCache.delete(v.file);
    versionCache.set(v.file, hit);
    return hit.body;
  }
  const json = gunzipSync(readFileSync(path.join(RAW_DIR, v.file))).toString("utf8");
  const body = JSON.parse(json).법령;
  if (opts.cache !== false) rememberVersion(v.file, body, Math.round(json.length * HEAP_BYTES_PER_JSON_CHAR));
  return body;
}

/** 시행본 캐시 상태(진단 · 테스트용): 개수와 어림 크기(바이트) */
export function versionCacheInfo(): { entries: number; bytes: number; limit: number } {
  return { entries: versionCache.size, bytes: versionCacheCost, limit: VERSION_CACHE_BYTES };
}

// ── 법령명 ────────────────────────────────────────────────────────

const TARGET_NAMES = new Set(ALL_LAWS.flatMap(withSubordinates).map(compact));
const ALIASES = new Map(Object.entries(LAW_ALIASES).map(([k, v]) => [compact(k), v]));

/** 약칭 → 법령명. "상증법 시행령" · "조특법시행규칙"처럼 약칭 뒤에 시행령 · 시행규칙이 붙은 형태도 푼다. 약칭이 아니면 입력 그대로. */
export function expandAlias(input: string): string {
  const key = compact(input);
  const direct = ALIASES.get(key);
  if (direct) return direct;
  const m = key.match(/^(.+?)(시행령|시행규칙)$/);
  const base = m && ALIASES.get(m[1]);
  // 약칭이 법률을 가리킬 때만 붙인다("소령 시행령" 같은 것은 풀지 않는다)
  if (m && base && !/(시행령|시행규칙)$/.test(base)) return `${base} ${m[2]}`;
  return input;
}

export type LawResolution =
  | { ok: true; law: LawIndex }
  | { ok: false; reason: "unknown_law" | "not_collected"; message: string };

/** 법령명 · 약칭 · 옛 명칭 → 색인. 띄어쓰기는 무시한다. */
export function resolveLaw(input: string): LawResolution {
  const c = loadCorpus();
  // 가운뎃점은 법령명에 ㆍ(U+318D)로 쓰인다. ·(U+00B7) · ・ 로 입력해도 같은 법령으로 본다.
  const wanted = compact(expandAlias(input)).replace(/[·・•‧]/g, "ㆍ");
  const lawId = c.byName.get(wanted);
  if (lawId) return { ok: true, law: c.byId.get(lawId)! };
  return TARGET_NAMES.has(wanted)
    ? { ok: false, reason: "not_collected", message: `"${input}"은 수집 대상이지만 아직 원문을 받지 않아 확인할 수 없습니다.` }
    : { ok: false, reason: "unknown_law", message: `"${input}"은 수집 대상 법령이 아니어서 확인할 수 없습니다.` };
}

// ── 날짜 · 조문 표기 ──────────────────────────────────────────────

/** YYYY-MM-DD · YYYYMMDD · YYYY.M.D. 를 받아 YYYY-MM-DD로. 달력에 없는 날짜는 undefined. */
export function normalizeDate(input: string): string | undefined {
  const m = input.trim().match(/^(\d{4})[-./]?(\d{1,2})[-./]?(\d{1,2})\.?$/);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return undefined;
  return `${m[1]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export const formatDate = (yyyymmdd: string) =>
  `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;

/** "2014.1.1" → "20140101" */
export const dotDateToYmd = (y: string, m: string, d: string) => `${y}${m.padStart(2, "0")}${d.padStart(2, "0")}`;

export interface Ref {
  no: string;
  branch: string;
  paragraph?: number;
  /** "3" 또는 "3의2" */
  item?: string;
}

export function circled(n: number): string {
  if (n <= 20) return String.fromCodePoint(0x2460 + n - 1);
  if (n <= 35) return String.fromCodePoint(0x3251 + n - 21);
  return String.fromCodePoint(0x32b1 + n - 36);
}

export function fromCircled(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c >= 0x2460 && c <= 0x2473) return c - 0x2460 + 1;
  if (c >= 0x3251 && c <= 0x325f) return c - 0x3251 + 21;
  return c - 0x32b1 + 36;
}

/**
 * 원문 JSON의 항번호 → 숫자. 15항까지는 "①"~"⑮", 16항부터는 "<16>"처럼 적혀 있다(⑯ 이상 동그라미는 원문에 없음, 2026-10-05 조사).
 * 둘 다 같은 항으로 읽는다. 번호가 없거나 읽지 못하면 undefined.
 */
export function paragraphNumber(raw: string): number | undefined {
  const s = raw.trim();
  const angle = s.match(/^<\s*(\d+)\s*>$/);
  if (angle) return Number(angle[1]);
  return /^[①-⑳㉑-㉟㊱-㊿]$/u.test(s) ? fromCircled(s) : undefined;
}

/** "97의2" · "제97조의2" · "제45조제3항" · "45조 3항" · "45③" · "제89조제1항제3호의2" */
export function parseRef(input: string): Ref | undefined {
  const m = compact(input).match(
    /^제?(\d+)조?(?:의(\d+))?(?:제?(\d+)항|([①-⑳㉑-㉟㊱-㊿]))?(?:제?(\d+)호(?:의(\d+))?)?$/u,
  );
  if (!m) return undefined;
  const [, no, branch, para, circ, item, itemBranch] = m;
  return {
    no: String(Number(no)),
    branch: branch ? String(Number(branch)) : "",
    paragraph: para ? Number(para) : circ ? fromCircled(circ) : undefined,
    item: item ? (itemBranch ? `${Number(item)}의${Number(itemBranch)}` : String(Number(item))) : undefined,
  };
}

export const formatRef = (r: Ref) => `제${r.no}조${r.branch ? `의${r.branch}` : ""}`;

// ── 원문 JSON ─────────────────────────────────────────────────────

/** 원문 JSON은 항목이 하나면 배열 대신 객체로 온다. */
export const list = <T>(x: T | T[] | null | undefined): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
export const flat = (x: unknown): string => (Array.isArray(x) ? x.map(flat).join("\n") : x == null ? "" : String(x));
export const joinLines = (parts: string[]) => parts.filter((p) => p.trim() !== "").join("\n");

/** 시행본에서 조문 하나(편 · 장 제목 제외)를 찾는다. */
export function findArticle(body: any, ref: Ref): any | undefined {
  return list<any>(body.조문?.조문단위).find(
    (u) => (u.조문여부 ?? "조문") === "조문" && u.조문번호 === ref.no && (u.조문가지번호 || "") === ref.branch,
  );
}
