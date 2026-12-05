// 답변 속 조문 인용을 받아둔 원문과 대조한다. 도구를 쓴 답변과 쓰지 않은 답변을 같은 잣대로 잰다.
//
// 기준일 시행본에 없는 인용을 곧바로 "원문에 없음"으로 단정하지 않는다(평가 15번 — 맞는 인용 3건씩 거짓 경고):
// 답이 "(2023.2.28. 개정되기 전의 것)" · "(2026.7.16. 시행본)" · "구 …"처럼 시점을 밝혔으면 그 시점 시행본으로,
// 밝히지 않았으면 그 조문의 연혁을 거슬러 있던 기간을 찾아 ok_past로 알린다. 어느 시행본에도 없을 때만 missing이다.
import { LAW_ALIASES } from "../corpus/aliases.ts";
import { compact, expandAlias, fromCircled, normalizeDate, resolveLaw, type LawIndex } from "../corpus/corpus.ts";
import { getArticle, type LookupResult } from "../corpus/lookup.ts";
import { ALL_LAWS, FORMER_NAMES } from "../corpus/targets.ts";
import { getHistory } from "../search/browse.ts";

export interface CitationCheck {
  /** 답변에 쓰인 표기(법령명과 조문 사이의 괄호 설명은 뺀다) */
  cited: string;
  law: string;
  article: string;
  /**
   * ok:           기준일 시행본에 있다
   * ok_latest:    기준일 시행본은 아직 수집되지 않았고, 가장 늦은 시행본에는 있다
   * ok_past:      기준일 시행본에는 없고, 답이 밝힌 시점이나 다른 시점(연혁)의 시행본에 있다 — 개정 전 규정을 부칙으로
   *               적용하는 답이면 맞는 인용이다. 그 규정이 기준일에 적용되는지는 부칙으로 확인해야 한다(note에 기간)
   * missing:      수집된 어느 시행본에도 그 조문 · 항 · 호가 없다 — 지어낸 인용이거나 번호가 틀렸다
   * unverifiable: 수집하지 않은 법령이거나, 법령명을 추정했는데 그 법령에 없어 대조할 수 없다
   */
  status: "ok" | "ok_latest" | "ok_past" | "missing" | "unverifiable";
  note?: string;
  /** ok_past: 그 조문이 있는 시행본을 여는 기준일 YYYY-MM-DD(화면의 원문 링크) */
  foundAt?: string;
  /** 법령명 없이 적은 인용: true = §만 써서 직전 법령으로 추정, "relative" = '법 · 영 · 규칙 §'을 직전 법령 계열로 읽음 */
  lawInferred?: true | "relative";
  /** 답이 밝힌 시점 표시 */
  marker?: Marker;
}

/** 인용에 붙은 시점 표시. at = 그날 시행본, before = 그날 개정 전, after = 그날 개정된 것, old = "구 …"(날짜 없음) */
export interface Marker {
  kind: "at" | "before" | "after" | "old";
  /** YYYY-MM-DD (old에는 없다) */
  date?: string;
  /** 답에 적힌 표시 그대로 */
  text: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const spaced = (s: string) => s.split(/\s+/).map(escape).join("\\s*");
const byLength = (a: string, b: string) => b.length - a.length;

// 옛 명칭("임대주택법" · "상속세법")도 잡는다 — 그 명칭이 쓰이던 마지막 시행본으로 대조한다(checkCitations)
const LAW_NAMES = [...new Set([...ALL_LAWS, ...Object.values(FORMER_NAMES).flat()])].sort(byLength).map(spaced);
const ALIAS_NAMES = Object.keys(LAW_ALIASES).sort(byLength).map(escape);

// 두 표기를 잡는다.
//   정식: 소득세법 제97조의2제1항제3호 / 「소득세법」 제45조 / 소령 제163조의2 / 「조특령」(2023.2.28. … 개정되기 전의 것) 제97조의3
//   약식: 소득세법 §101② / §97조의2① / §45③3호  — 법령명이 없으면 앞 문맥으로 정한다(lawInferred 표시)
// 20항이 넘는 동그라미(㉑ ~ ㊿)도 받는다.
const CIRCLED = "[①-⑳㉑-㉟㊱-㊿]";
const ARTICLE_FORMAL =
  `제\\s*\\d+\\s*조(?:\\s*의\\s*\\d+)?(?:\\s*제\\s*\\d+\\s*항|\\s*${CIRCLED})?(?:\\s*제?\\s*\\d+\\s*호(?:\\s*의\\s*\\d+)?)?`;
const ARTICLE_SHORT = `§\\s*\\d+(?:\\s*조)?(?:\\s*의\\s*\\d+)?(?:\\s*제\\s*\\d+\\s*항|\\s*${CIRCLED})?(?:\\s*제?\\s*\\d+\\s*호(?:\\s*의\\s*\\d+)?)?`;
/** 법령명과 조문 사이 · 조문 바로 뒤의 괄호 설명 */
const PAREN = "[(（]([^()（）]{1,80})[)）]";

// 법령명 앞에 한글이 붙어 있으면 다른 낱말의 일부다("임대주택법"의 "주택법"). "구"는 옛 규정 표시.
const CITATION = new RegExp(
  `(?:(?<![가-힣])(구\\s*)?「?(${LAW_NAMES.join("|")}|${ALIAS_NAMES.join("|")})」?(\\s*시행령|\\s*시행규칙)?」?\\s*(?:${PAREN}\\s*)?)?(${ARTICLE_FORMAL}|${ARTICLE_SHORT})`,
  "g",
);
const TRAILING_PAREN = new RegExp(`^\\s*${PAREN}`);
const ARTICLE_PARTS = new RegExp(
  `^(?:제|§)\\s*(\\d+)\\s*(?:조)?\\s*(?:의\\s*(\\d+))?\\s*(?:제\\s*(\\d+)\\s*항|(${CIRCLED}))?\\s*(?:제?\\s*(\\d+)\\s*호(?:\\s*의\\s*(\\d+))?)?$`,
);

/** 부칙 조문("부칙 §38" · "부칙(법률 제19199호) 제2조")은 본칙 조문이 아니다 — 대조하지 않는다 */
const ADDENDA_BEFORE = /부칙\s*(?:[(（][^()（）]*[)）]\s*)?(?:중\s*)?$/;
/** 상대 표기: "법 §" · "영 §" · "같은 법 시행령 제N조" · "동법 §" · "규칙 §" — 앞 문맥 법령의 법률 · 시행령 · 시행규칙 */
const RELATIVE_BEFORE = /(?:^|[^가-힣])(구\s*)?(?:(?:같은|동|이)\s*)?(법\s*시행령|법\s*시행규칙|시행령|시행규칙|법|영|령|규칙)\s*$/;
/** 모르는 법령명(수집 대상 밖 · 오타)이 바로 앞에 있으면 직전 법령으로 잇지 않는다 */
const UNKNOWN_LAW_BEFORE = /(?:[가-힣]+(?:법|령|규칙)|「[^」]{1,40}」)\s*$/;
/** 같은 줄 앞쪽의 법령명 언급(조문 없이 "민특법 개정 — … 자동말소(§6⑤)"처럼) — §만 쓴 인용은 이것을 직전 인용보다 먼저 따른다(2026-10-06) */
// 뒤에 토씨("법인세법은")가 붙어도 잡는다. 긴 이름부터 맞추고 앞에 한글이 붙은 것("임대주택법"의 "주택법")은 안 잡는다
const LAW_MENTION = new RegExp(`(?<![가-힣])(${LAW_NAMES.join("|")}|${ALIAS_NAMES.join("|")})(\\s*시행령|\\s*시행규칙)?`, "g");

function lastLawInLine(text: string, index: number): string | undefined {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  let last: string | undefined;
  for (const m of text.slice(start, index).matchAll(LAW_MENTION)) last = (m[1] + (m[2] ?? "")).replace(/\s+/g, " ").trim();
  return last;
}
const FAMILY_SUFFIX: Record<string, string> = { 법: "", 영: " 시행령", 령: " 시행령", 시행령: " 시행령", 법시행령: " 시행령", 규칙: " 시행규칙", 시행규칙: " 시행규칙", 법시행규칙: " 시행규칙" };

/** "§97조의2①3호" → "제97조의2제1항제3호", "§2 5호" → "제2조제5호"(띄어 쓴 호를 조 번호에 붙이지 않는다) */
function normalizeArticle(raw: string): string {
  const m = raw.trim().match(ARTICLE_PARTS);
  if (!m) return compact(raw).replace(/^§/, "제");
  const [, no, branch, para, circ, item, itemBranch] = m;
  const p = para ? Number(para) : circ ? fromCircled(circ) : undefined;
  return `제${Number(no)}조${branch ? `의${Number(branch)}` : ""}${p ? `제${p}항` : ""}${item ? `제${Number(item)}호${itemBranch ? `의${Number(itemBranch)}` : ""}` : ""}`;
}

const articleBase = (article: string) => article.match(/^제\d+조(?:의\d+)?/)?.[0] ?? article;
/** 약칭을 풀고 시행령 · 시행규칙을 뗀 법률 이름: "조특령" → "조세특례제한법" */
const familyBase = (law: string) => expandAlias(law).replace(/\s*시행(?:령|규칙)$/, "").trim();
const lawKey = (law: string) => compact(expandAlias(law)).replace(/[·・•‧]/g, "ㆍ");

/** 괄호 설명 · "구"에서 시점 표시를 읽는다. 날짜가 있어도 무슨 날인지(시행 · 개정 전 · 개정된 것) 적혀 있지 않으면 읽지 않는다. */
export function readMarker(s: string | undefined): Marker | undefined {
  if (!s) return undefined;
  const d = s.match(/(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})\.?/) ?? s.match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  const date = d ? normalizeDate(`${d[1]}-${d[2]}-${d[3]}`) : undefined;
  if (!date) return undefined;
  const text = s.trim();
  if (/개정\s*(?:되기\s*)?전/.test(s)) return { kind: "before", date, text };
  if (/개정본|개정된\s*것|개정\s*(?:이\s*)?후/.test(s)) return { kind: "after", date, text };
  if (/시행/.test(s)) return { kind: "at", date, text };
  return undefined;
}

export type ExtractedCitation = Pick<CitationCheck, "cited" | "law" | "article" | "lawInferred" | "marker">;

export function extractCitations(text: string): ExtractedCitation[] {
  const seen = new Map<string, ExtractedCitation>();
  const out: ExtractedCitation[] = [];
  let lastLaw: string | undefined;
  /** 조문 번호(제97조의3) → 그 번호를 마지막으로 법령명과 함께 적은 법령. 법령명 없는 인용은 이것을 먼저 따른다. */
  const lawOfArticle = new Map<string, string>();

  for (const m of text.matchAll(CITATION)) {
    const [whole, oldMark, lawName, suffix, between, rawArticle] = m;
    const article = normalizeArticle(rawArticle);
    const base = articleBase(article);
    const explicit = lawName ? (lawName + (suffix ?? "")).replace(/\s+/g, " ").trim() : undefined;
    const after = text.slice(m.index + whole.length).match(TRAILING_PAREN)?.[1];
    let marker = readMarker(between) ?? readMarker(after);

    let law: string;
    let lawInferred: ExtractedCitation["lawInferred"];
    if (explicit) {
      law = explicit;
      if (!marker && oldMark) marker = { kind: "old", text: "구" };
    } else {
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      if (ADDENDA_BEFORE.test(before)) continue;
      const rel = before.match(RELATIVE_BEFORE);
      if (rel) {
        const from = lawOfArticle.get(base) ?? lastLaw;
        if (!from) continue;
        law = `${familyBase(from)}${FAMILY_SUFFIX[compact(rel[2])] ?? ""}`;
        lawInferred = "relative";
        if (!marker && rel[1]) marker = { kind: "old", text: "구" };
      } else {
        // 법령명 없는 정식 표기("제3호"처럼 조문 안 언급)는 인용으로 보지 않는다. § 표기만 앞 문맥 법령을 잇는다.
        if (!rawArticle.startsWith("§") || UNKNOWN_LAW_BEFORE.test(before)) continue;
        // 같은 줄에 법령명이 있으면 그것(표 칸 · 글머리표 안의 "민특법 … (§6⑤)"), 없으면 같은 조문 번호를 적은 법령, 그다음 직전 인용의 법령
        const from = lastLawInLine(text, m.index) ?? lawOfArticle.get(base) ?? lastLaw;
        if (!from) continue;
        law = from;
        lawInferred = true;
      }
    }
    // 법령명을 적었거나 '법 · 영'으로 계열을 밝힌 것만 뒤 인용의 문맥이 된다(§만 쓴 추정은 문맥을 바꾸지 않는다)
    if (lawInferred !== true) {
      lastLaw = law;
      lawOfArticle.set(base, law);
    }

    const key = `${lawKey(law)}|${article}`;
    const prev = seen.get(key);
    if (prev) {
      // 같은 인용이 다시 나오면 더 분명한 쪽(법령명을 적은 것 · 시점을 밝힌 것)을 남긴다
      if (!lawInferred && prev.lawInferred) delete prev.lawInferred;
      if (marker && !prev.marker) prev.marker = marker;
      continue;
    }
    const cited = (between ? whole.replace(new RegExp(PAREN), " ") : whole).replace(/\s+/g, " ").trim();
    const c: ExtractedCitation = { cited, law, article, ...(lawInferred && { lawInferred }), ...(marker && { marker }) };
    seen.set(key, c);
    out.push(c);
  }
  return out;
}

// ── 대조 ─────────────────────────────────────────────────────────

const dash = (ymd: string) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
const ymdOf = (date: string) => date.replaceAll("-", "");
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const span = (r: { from: string; until: string }) => `${dash(r.from)}~${r.until ? dash(r.until) : "현재"}`;
/** 기간 안에서 원문을 열 날: 끝난 기간이면 마지막 날, 이어지는 기간이면 첫날 */
const openAt = (r: { from: string; until: string }) => dash(r.until || r.from);

/** 시점 표시가 가리키는 기준일. after(개정된 것)는 그날 공포된 시행본의 시행일 — 없으면 그날. */
function markerDate(mk: Marker, idx: LawIndex | undefined): string | undefined {
  if (!mk.date) return undefined;
  if (mk.kind === "before") return dayBefore(mk.date);
  if (mk.kind === "after" && idx) {
    const v = idx.versions.find((x) => x.promulgationDate === ymdOf(mk.date!));
    if (v) return dash(v.effectiveDate);
  }
  return mk.date;
}

/**
 * 적힌 법령명이 기준일에는 이미 바뀐 옛 명칭이면, 그 명칭이 쓰인 마지막 시행본의 시행일과 그 명칭이 끝난 날.
 * 옛 명칭의 조문 번호는 새 법의 같은 번호와 다른 조문일 수 있다(임대주택법 → 민간임대주택에 관한 특별법 전부개정).
 */
function formerName(law: string, idx: LawIndex, asOf: string): { last: string; until: string; current: string } | undefined {
  const want = lawKey(law);
  const at = idx.versions.findLast((v) => v.effectiveDate <= ymdOf(asOf));
  if (!at || compact(at.name) === want) return undefined;
  const i = idx.versions.findLastIndex((v) => compact(v.name) === want);
  if (i < 0 || idx.versions[i].effectiveDate > ymdOf(asOf)) return undefined;
  const next = idx.versions[i + 1];
  return { last: idx.versions[i].effectiveDate, until: next ? ymdOf(dayBefore(dash(next.effectiveDate))) : "", current: at.name };
}

type Range = { from: string; until: string };
const rangeCache = new Map<string, Range | undefined>();

/**
 * 연혁(조문 글자가 같은 구간, 최신부터)을 거슬러 이 조문 · 항 · 호가 있던 가장 최근의 이어진 기간. 없으면 undefined.
 * 구간 안에서는 조문 글자가 같으므로 구간마다 첫날 시행본 하나만 본다. until(YYYYMMDD)을 주면 그날까지의 구간만.
 * 옛 시행본 파일을 읽지 못하면 "unreadable" — 그때는 "어디에도 없다"고 단정하지 않는다.
 */
async function presentRange(law: string, idx: LawIndex, article: string, until = ""): Promise<Range | undefined | "unreadable"> {
  const key = `${idx.lawId}|${idx.versions.length}|${article}|${until}`;
  if (rangeCache.has(key)) return rangeCache.get(key);
  let range: Range | undefined;
  try {
    const h = getHistory(law, article);
    if (h.status === "found") {
      for (const p of h.periods) {
        if (until && p.from > until) continue;
        const end = until && (!p.until || p.until > until) ? until : p.until;
        const r = p.absent ? undefined : await getArticle(law, article, dash(p.from));
        if (r?.status === "found") range = range ? { from: p.from, until: range.until } : { from: p.from, until: end };
        else if (range) break;
      }
    }
  } catch {
    return "unreadable";
  }
  if (rangeCache.size > 500) rangeCache.clear();
  rangeCache.set(key, range);
  return range;
}

const UNREADABLE = "수집된 옛 시행본을 읽지 못해 다른 시점은 대조하지 못했습니다.";

async function checkOne(c: ExtractedCitation, asOf: string): Promise<CitationCheck> {
  const resolved = resolveLaw(c.law);
  const idx = resolved.ok ? resolved.law : undefined;

  // 옛 명칭: 그 명칭이 쓰인 시행본(마지막 것부터)으로 대조한다. 거기 없으면 지금 법을 옛 이름으로 부른 것일 수 있으니
  // ("상속세법 §45의2") 아래 일반 대조로 넘기고 그 사실을 밝힌다 — 옛 시행본에 없다는 것만으로 missing이라 하지 않는다.
  const former = idx && normalizeDate(asOf) ? formerName(c.law, idx, asOf) : undefined;
  let lead = "";
  if (former) {
    const nameNote = `옛 명칭 '${c.law}'으로 적혀 있어(기준일 ${asOf}에는 '${former.current}') 그 명칭의 시행본(마지막 ${dash(former.last)} 시행)으로 대조했습니다`;
    const fr = await getArticle(c.law, c.article, dash(former.last));
    if (fr.status === "found") return { ...c, status: "ok_past", note: `${nameNote}.`, foundAt: dash(former.last) };
    const range = c.lawInferred === true ? undefined : await presentRange(c.law, idx!, c.article, former.until);
    if (range && range !== "unreadable") return { ...c, status: "ok_past", note: `${nameNote} — 마지막 시행본에는 없고, ${span(range)} 시행본에 있습니다.`, foundAt: openAt(range) };
    lead = `옛 명칭 '${c.law}'의 시행본에는 없어 같은 법령(${former.current})의 기준일 시행본으로 대조했습니다. `;
  }
  const withLead = (x: CitationCheck): CitationCheck => (lead ? { ...x, note: `${lead}${x.note ?? ""}`.trim() } : x);
  return withLead(await checkAt(c, asOf, idx));
}

/** 기준일 시행본 → (없으면) 답이 밝힌 시점 → 연혁 순서로 대조한다 */
async function checkAt(c: ExtractedCitation, asOf: string, idx: LawIndex | undefined): Promise<CitationCheck> {
  const r = await getArticle(c.law, c.article, asOf);
  if (r.status === "found") return { ...c, status: "ok" };
  if (r.reason === "ambiguous_ref") return { ...c, status: "ok", note: `조문에 그 호가 있으나 여러 항에 있어 항을 특정하지 못했습니다: ${r.message}` };
  if (r.reason === "before_coverage") {
    const latest = idx ? idx.versions.at(-1)!.effectiveDate : undefined;
    const later = latest ? await getArticle(c.law, c.article, latest) : undefined;
    return later?.status === "found"
      ? { ...c, status: "ok_latest", note: `기준일 ${asOf} 시행본 미수집 — ${latest} 시행본에서 확인` }
      : { ...c, status: later ? "missing" : "unverifiable", note: later?.status === "not_available" ? later.message : r.message };
  }
  if (r.reason !== "article_not_in_force" || !idx) return { ...c, status: "unverifiable", note: r.message };

  // 법령명 없이 "§70②"처럼만 쓴 인용은 직전 법령으로 추정한 것이다. 추정이 빗나갔을 수 있으므로 "원문에 없음"으로 단정하지 않고,
  // 다른 시점 시행본에서 찾지도 않는다(다른 법령의 조문일 가능성이 더 크다).
  if (c.lawInferred === true) {
    return { ...c, status: "unverifiable", note: `법령명 없이 표기되어 직전 법령(${c.law})으로 추정했으나 그 법령에는 없습니다. 다른 법령의 조문일 수 있습니다.` };
  }

  const notAt = `기준일(${asOf}) 시행본에는 없습니다`;
  // 답이 밝힌 시점이 있으면 그 시행본부터
  const at = c.marker && markerDate(c.marker, idx);
  let markerMiss = "";
  if (at && normalizeDate(at)) {
    const mr: LookupResult = await getArticle(c.law, c.article, at);
    if (mr.status === "found") {
      return { ...c, status: "ok_past", note: `답이 밝힌 시점(${c.marker!.text} → ${at} 당시 시행본, ${dash(mr.version.effectiveDate)} 시행)에 있습니다. ${notAt}.`, foundAt: at };
    }
    markerMiss = ` 답이 밝힌 시점(${c.marker!.text} → ${at} 당시 시행본)에도 없습니다.`;
  }
  const range = await presentRange(c.law, idx, c.article);
  if (range === "unreadable") return { ...c, status: "unverifiable", note: `${notAt}.${markerMiss} ${UNREADABLE}` };
  if (range) {
    return { ...c, status: "ok_past", note: `${notAt}.${markerMiss} ${span(range)} 시행본에 있습니다 — 그 규정이 기준일에 적용되는지는 부칙으로 확인하세요.`, foundAt: openAt(range) };
  }
  if (c.lawInferred === "relative") {
    return { ...c, status: "unverifiable", note: `법령명 없이 '법 · 영 · 규칙'으로 적어 앞 문맥의 ${c.law}로 읽었으나 수집된 시행본 어디에도 없습니다. 다른 법령의 조문일 수 있습니다.` };
  }
  return { ...c, status: "missing", note: `${r.message} 수집된 다른 시행본에도 없습니다.${markerMiss}` };
}

export async function checkCitations(text: string, asOf: string): Promise<CitationCheck[]> {
  const checks: CitationCheck[] = [];
  for (const c of extractCitations(text)) checks.push(await checkOne(c, asOf));
  return checks;
}
