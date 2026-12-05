// 부칙 조회: 한 조문을 가리키는 부칙 조항(시행일 · 적용례 · 경과조치)을 찾는다.
//
// 조문 본문은 "기준일에 시행 중인 글자"일 뿐, 어느 규정이 적용되는지는 부칙이 정한다(예: 2023년 시행본은 이월과세 10년이지만,
// 부칙 경과조치로 시행 전 증여분은 5년). 코드는 관련 부칙을 빠짐없이 찾아 원문 그대로 돌려주고, 적용 판단은 답변 단계가 한다.
// 조문을 지칭하지 않는 일반 적용례("이 영 중 양도소득세에 관한 개정규정은 이 영 시행 이후 양도하는 경우부터")도 그 조문을 고친 공포의 것이면
// 싣고, 그 공포에 이 조문 고유 경과조치가 없으면 없다고 밝힌다 — 옛 규정이 남는지는 그 사실에서 출발한다.
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고, 추정하지 않는다.
import {
  compact,
  dotDateToYmd,
  findArticle,
  flat,
  formatDate,
  formatRef,
  list,
  loadVersion,
  parseRef,
  resolveLaw,
  type LawIndex,
  type Ref,
} from "./corpus.ts";

export interface Addendum {
  /** 부칙 공포일 YYYYMMDD */
  promulgationDate: string;
  /** 법률 번호. 예: "19196" */
  lawNumber: string;
  /** 예: "부칙 <제19196호,2022.12.31>" */
  heading: string;
  /** 부칙 안의 조항. 예: "제18조". 조항 구분이 없는 부칙은 "" */
  provision: string;
  title: string;
  /**
   * 시행일 · 적용례 · 경과조치 · 기타: 이 조문을 가리키는 조항(기타는 다른 법령의 개정 등 언급만 한 것).
   * 일반적용례 · 일반경과조치: 조문을 가리키지 않고 그 개정 전체(또는 세목별)에 걸리는 조항 — 이 조문을 고친 공포의 부칙에서만 싣는다.
   */
  kind: "시행일" | "적용례" | "경과조치" | "일반적용례" | "일반경과조치" | "기타";
  /** 조항 전문 */
  text: string;
  /** 이 조항이 해당 조문을 가리킨 표기. 예: "제97조의2제1항", "제12조부터 제14조까지". 일반 조항은 [] */
  refs: string[];
  /**
   * 이 부칙과 같은 날 공포된 수집 시행본의 시행일 YYYYMMDD(오름차순). 부칙의 "이 법(영) 시행"은 공포일이 아니라 이 날이다(12.31 공포 → 1.1 시행).
   * 여럿이면 어느 조문이 언제인지는 enforcementText로 본다. 그 공포일의 시행본이 없으면(같은 시행일에 뒤 공포가 있었던 경우 등) [] — 날짜를 지어내지 않는다.
   */
  effectiveDates: string[];
  /** 이 부칙(공포번호)의 시행일 조항 원문. 조항 구분이 없는 부칙은 "…시행한다"가 든 전문. 찾지 못하면 "" */
  enforcementText: string;
}

export interface AddendaFound {
  status: "found";
  law: string;
  lawId: string;
  /** 요청 조문. 항 · 호를 지정했으면 포함. 예: "제14조제3항제9호" */
  article: string;
  /**
   * 이 날(YYYYMMDD) 이후 공포된 부칙만 봤다. 그 전은 법 전부개정 · 본조 신설 이전이라 같은 번호가 다른 조문을 가리킨다.
   * "" 이면 경계 없이 전부 봤다.
   */
  searchedFrom: string;
  /** 공포일 내림차순(같은 공포 안에서는 이 조문을 가리키는 조항이 일반 조항보다 앞) */
  addenda: Addendum[];
  /** 부칙을 읽은 시행본 */
  source: { effectiveDate: string };
  notes: AddendaNote[];
}

export interface AddendaNote {
  /**
   * boundary_unknown:       번호 체계 경계를 정하지 못해 오래된 부칙이 섞였을 수 있다
   * addenda_coverage:       시행본에 수록된 부칙이 경계보다 늦게 시작한다 — 그 사이 부칙은 확인하지 못했다
   * no_specific_transition: 이 조문을 고친 공포(자기 법령 부칙)에 이 조문 고유 경과조치가 없다. 그 부칙에 있는 것(이 조문 적용례 · 일반 조항)을 함께 적는다
   * amendment_unchecked:    그 공포의 시행본을 받지 않아 이 조문을 고쳤는지 확인하지 못한 공포가 있다(그 부칙의 일반 조항은 싣지 않았다)
   */
  code: "boundary_unknown" | "addenda_coverage" | "no_specific_transition" | "amendment_unchecked";
  message: string;
}

export interface AddendaMiss {
  status: "not_available";
  reason: "unknown_law" | "not_collected" | "article_not_found" | "unparseable_ref" | "invalid_input";
  message: string;
  law: string;
  article: string;
}

export type AddendaResult = AddendaFound | AddendaMiss;

// ── 부칙 원문 쪼개기 ──────────────────────────────────────────────

const flatLines = (x: unknown): string[] => (Array.isArray(x) ? x.flatMap(flatLines) : x == null ? [] : [String(x)]);

const PROVISION_HEAD = /^\s*(제\d+조(?:의\d+)?)\s*\(([^)]*)\)\s*/;

interface RawProvision {
  provision: string;
  title: string;
  /** 조항 머리(제N조(제목))를 뺀 본문 — 부칙 자기 조항 번호를 본법 조문으로 오인하지 않기 위해 */
  body: string;
  text: string;
}

function splitProvisions(lines: string[]): RawProvision[] {
  const out: RawProvision[] = [];
  const loose: string[] = [];
  for (const line of lines) {
    const m = line.match(PROVISION_HEAD);
    if (m) {
      out.push({ provision: m[1], title: m[2].trim(), body: line.slice(m[0].length), text: line.trim() });
    } else if (out.length > 0) {
      const last = out.at(-1)!;
      last.body += `\n${line}`;
      last.text += `\n${line.trim()}`;
    } else {
      loose.push(line);
    }
  }
  // "이 법은 공포한 날부터 시행한다."처럼 조항 구분이 없는 부칙
  if (out.length === 0 && loose.length > 0) {
    const text = loose.join("\n").trim();
    out.push({ provision: "", title: "", body: text, text });
  }
  return out;
}

/** 부칙 단위의 시행일 조항: 제목에 "시행일"이 든 첫 조항, 조항 구분이 없으면 "시행한다"가 든 전문 */
function enforcementOf(provisions: RawProvision[]): string {
  const titled = provisions.find((p) => /시행일|施行日/.test(p.title));
  if (titled) return titled.text;
  const only = provisions.length === 1 && !provisions[0].provision ? provisions[0] : undefined;
  return only && /시행한다|施行한다/.test(only.text) ? only.text : "";
}

function kindOf(title: string, provision: string, text: string): Addendum["kind"] {
  if (title.includes("시행일")) return "시행일";
  if (title.includes("경과조치")) return "경과조치";
  if (title.includes("적용례")) return "적용례";
  if (!provision && text.includes("시행한다")) return "시행일";
  return "기타";
}

/** 종전 규정을 남기는 문장: "…에도 불구하고 종전의 규정에 따른다", "종전의 예에 의한다" */
const KEEPS_OLD_RULE = /종전의\s*(?:규정|예)(?:에|을)\s*(?:따른다|따르고|따르며|의한다|의하고|의하며|적용한다)/;

/** 부칙 자신의 조항("부칙 제1조에 따른 시행일")이 아닌 조문 언급이 있는가 */
const mentionsArticle = (body: string) =>
  [...body.matchAll(/제\d+조/g)].some((m) => !/부칙\s*$/.test(body.slice(Math.max(0, m.index! - 6), m.index!)));

/**
 * 조문을 지칭하지 않는 일반 적용례 · 경과조치인가. 예: 제2조(일반적 적용례) "③ 이 영 중 양도소득세에 관한 개정규정은 이 영 시행 이후 양도하는 경우부터",
 * 제3조(일반적 경과조치) "이 법 시행 당시 종전의 규정에 따라 부과하였거나 부과하여야 할 소득세에 관하여는 종전의 규정에 따른다".
 * 제목이 "일반적 적용례 · 일반 경과조치" 꼴이거나, 조문 · 별표 · 서식을 가리키지 않는 적용례 · 경과조치("이 법의 개정규정은 이 법 시행 후 최초로 …부터").
 * 서식 · 별표 · 다른 법령의 개정에 관한 것은 아니다.
 */
function generalKind(p: RawProvision): "일반적용례" | "일반경과조치" | undefined {
  const transition = p.title.includes("경과조치");
  if (!transition && !p.title.includes("적용례")) return undefined;
  if (/서식|별표|다른\s*법|「/.test(p.title)) return undefined;
  // "일반택시 · 일반과세자에 관한 적용례"는 일반 조항이 아니다 — "일반적 적용례" · "일반 경과조치" 꼴만 제목으로 인정한다
  const titled = /일반적?\s*(?:적용례|경과조치)/.test(p.title);
  if (!titled && (/별표|서식/.test(p.body) || mentionsArticle(p.body))) return undefined;
  return transition ? "일반경과조치" : "일반적용례";
}

// ── 조문을 고친 공포 ──────────────────────────────────────────────

const ANY_DATE = /(\d{4})\s*[.ㆍ]\s*(\d{1,2})\s*[.ㆍ]\s*(\d{1,2})/g;
/** <개정 2015.2.3, 2016.2.5> · <신설 …> · 삭제 <2023.2.28> · 이동 <…> · [본조신설 …] · [전문개정 …] · [제목개정 …] */
const AMEND_MARK = /<\s*(?:개정|신설)?\s*([\d.,\sㆍ]+)>|\[(?:본조신설|전문개정|제목개정|제목신설)\s*([^\]]*)\]/g;

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.flatMap(strings) : x && typeof x === "object" ? Object.values(x).flatMap(strings) : x == null ? [] : [String(x)];

/** 조문(항 · 호 · 목 포함)에 붙은 개정 표시의 공포일 YYYYMMDD. 표시는 공포일로 적힌다. */
function amendmentDates(articleUnit: any): Set<string> {
  const out = new Set<string>();
  for (const m of strings(articleUnit).join("\n").matchAll(AMEND_MARK)) {
    for (const d of (m[1] ?? m[2] ?? "").matchAll(ANY_DATE)) out.add(dotDateToYmd(d[1], d[2], d[3]));
  }
  return out;
}

/** 시행일 조항에 적힌 시행일들. "공포한 날부터"면 공포일. */
function enforcementDates(text: string, promulgationDate: string): string[] {
  const out = [...text.matchAll(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/g)].map((m) => dotDateToYmd(m[1], m[2], m[3]));
  if (/공포한\s*날/.test(text)) out.push(promulgationDate);
  return out;
}

// 공포 하나가 조문을 고쳤는지(그 공포 시행본의 개정 표시) — 시행본을 여러 개 읽으므로 기억해 둔다. 자료가 늘면(시행본 수) 열쇠가 바뀐다.
const touchCache = new Map<string, boolean | undefined>();
const TOUCH_CACHE_MAX = 20000;

/**
 * 현행 조문에는 개정 표시가 남지 않은 공포(뒤 개정으로 그 글자가 다시 고쳐지거나 삭제됨)가 이 조문을 고쳤는지:
 * 그 공포의 마지막 시행본(시행일이 여럿이면 뒤 시행분까지 반영된 것)에서 이 조문에 그 공포일의 개정 표시가 있는지 본다.
 * 그 공포의 시행본이 없으면(같은 시행일에 뒤 공포가 있었던 경우) 부칙 시행일 조항에 적힌 시행일의 시행본을 본다. 그것도 없으면 undefined(확인 못 함).
 */
function touchedBy(idx: LawIndex, ref: Ref, date: string, enforcementText: string): boolean | undefined {
  const k = `${idx.lawId}|${idx.versions.length}|${ref.no}-${ref.branch}|${date}`;
  if (touchCache.has(k)) return touchCache.get(k);
  let v = idx.versions.findLast((x) => x.promulgationDate === date);
  if (!v) {
    const eff = enforcementDates(enforcementText, date);
    v = idx.versions.findLast((x) => eff.includes(x.effectiveDate));
  }
  const j = v && findArticle(loadVersion(v), ref);
  const result = v ? !!j && amendmentDates(j).has(date) : undefined;
  if (touchCache.size >= TOUCH_CACHE_MAX) touchCache.delete(touchCache.keys().next().value!);
  touchCache.set(k, result);
  return result;
}

/** "20230228" → "2023.2.28." */
export const dotDate = (ymd: string) => `${Number(ymd.slice(0, 4))}.${Number(ymd.slice(4, 6))}.${Number(ymd.slice(6, 8))}.`;

// ── 조문 언급 찾기 ────────────────────────────────────────────────

interface Mention {
  ref: string;
  paragraph?: number;
  item?: string;
}

const key = (no: string, branch: string) => Number(no) * 1000 + Number(branch || 0);

/** 다른 법령 · 부칙 자신을 가리키는 언급과 생략 표기는 제외한다. */
function isForeign(before: string, after: string): boolean {
  if (/」\s*$/.test(before)) return true; // 「조세특례제한법」 제97조의2
  if (/(같은|동)\s*법\s*$/.test(before)) return true; // 같은 법 제5조
  if (/부칙\s*$/.test(before)) return true; // 부칙 제3조
  if (/^[^\n,ㆍ]{0,12}?(?:까지)?\s*생략/.test(after)) return true; // 제14조 생략 / 제2조부터 제14조까지 생략
  return false;
}

function findMentions(body: string, target: Ref): Mention[] {
  const out: Mention[] = [];
  const self = target.branch ? `제${target.no}조의${target.branch}(?!\\d)` : `제${target.no}조(?!의\\d)`;
  const direct = new RegExp(`${self}((?:제(\\d+)항)?(?:제(\\d+)호(?:의(\\d+))?)?(?:[가-하]목)?)`, "g");
  for (const m of body.matchAll(direct)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (isForeign(body.slice(Math.max(0, start - 15), start), body.slice(end, end + 20))) continue;
    let paragraph = m[2] ? Number(m[2]) : undefined;
    out.push({ ref: compact(m[0]), paragraph, item: m[3] ? (m[4] ? `${m[3]}의${m[4]}` : m[3]) : undefined });

    // 이어지는 항 · 호 나열: 제45조제2항ㆍ제3항, 제14조제3항제7호ㆍ제8호
    let rest = body.slice(end);
    for (;;) {
      const c = rest.match(/^\s*(?:ㆍ|,|및)\s*(?:제(\d+)항)?(?:제(\d+)호(?:의(\d+))?)?(?:[가-하]목)?/);
      if (!c || (!c[1] && !c[2])) break;
      if (c[1]) paragraph = Number(c[1]);
      const item = c[2] ? (c[3] ? `${c[2]}의${c[3]}` : c[2]) : undefined;
      out.push({ ref: compact(c[0].replace(/^\s*(?:ㆍ|,|및)\s*/, `제${target.no}조${target.branch ? `의${target.branch}` : ""}`)), paragraph, item });
      rest = rest.slice(c[0].length);
    }
  }

  // 범위 언급: 제12조부터 제14조까지 — 끝점은 위에서 이미 잡혔으므로 사이에 든 경우만
  const range = /제(\d+)조(?:의(\d+))?(?:제\d+항)?부터\s*제(\d+)조(?:의(\d+))?(?:제\d+항)?까지/g;
  const t = key(target.no, target.branch);
  for (const m of body.matchAll(range)) {
    const end = m.index! + m[0].length;
    if (isForeign(body.slice(Math.max(0, m.index! - 15), m.index!), body.slice(end, end + 20))) continue;
    const lo = key(m[1], m[2] ?? "");
    const hi = key(m[3], m[4] ?? "");
    if (t > lo && t < hi) out.push({ ref: m[0].replace(/\s+/g, " ") });
  }
  return out;
}

/** 항 · 호를 지정한 조회면, 조문 전체를 가리키거나 그 항 · 호를 가리키는 언급만 남긴다. */
function matchesScope(m: Mention, target: Ref): boolean {
  if (target.paragraph === undefined) return true;
  if (m.paragraph === undefined) return true;
  if (m.paragraph !== target.paragraph) return false;
  if (target.item === undefined || m.item === undefined) return true;
  return m.item === target.item;
}

// ── 번호 체계 경계 ────────────────────────────────────────────────

const DOT_DATE = String.raw`(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})`;

function markerDates(refText: string, marker: string): string[] {
  return [...refText.matchAll(new RegExp(`\\[${marker}\\s*${DOT_DATE}\\]`, "g"))].map((m) => dotDateToYmd(m[1], m[2], m[3]));
}

const maxOf = (xs: string[]) => xs.reduce((a, b) => (b > a ? b : a), "");

// ── 조회 ─────────────────────────────────────────────────────────

/**
 * 조문을 가리키는 부칙 조항 전부.
 * @param law 법령명 · 약칭 · 옛 명칭
 * @param article "97의2" · "제45조" · "제14조제3항제9호" (항 · 호를 주면 그 범위로 좁힌다)
 */
export async function getAddenda(law: string, article: string): Promise<AddendaResult> {
  const miss = (reason: AddendaMiss["reason"], message: string): AddendaMiss => ({
    status: "not_available",
    reason,
    message,
    law,
    article,
  });

  if (!law?.trim() || !article?.trim()) return miss("invalid_input", "법령명과 조문을 모두 입력해야 조회할 수 있습니다.");
  const ref = parseRef(article);
  if (!ref) return miss("unparseable_ref", `조문 표기 "${article}"을 해석하지 못했습니다. 예: 제97조의2, 제14조제3항제9호`);

  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);
  const idx = resolved.law;

  // 부칙은 시행본마다 그때까지의 부칙이 누적 수록된다. 조문이 살아 있는 가장 늦은 시행본을 쓴다.
  // 맨 뒤(가장 늦은) 시행본은 캐시에 넣어 읽는다 — 대개 여기서 찾고, 다음 조회도 이것을 쓴다. 없는 조문이면 그 앞의 시행본 전부를
  // 훑는데, 그때는 캐시에 넣지 않는다(훑은 수백 개가 캐시를 밀어내지 않게, 2026-11 용량 점검). 찾은 본문을 그대로 쓴다(두 번 읽지 않음).
  let source: (typeof idx.versions)[number] | undefined;
  let body: any;
  for (let i = idx.versions.length - 1; i >= 0; i--) {
    const v = idx.versions[i];
    const b = loadVersion(v, { cache: i === idx.versions.length - 1 });
    if (findArticle(b, ref)) {
      source = v;
      body = b;
      break;
    }
  }
  if (!source) {
    return miss("article_not_found", `수집된 ${idx.currentName}의 어느 시행본에도 ${formatRef(ref)}가 없어 부칙을 찾을 수 없습니다.`);
  }
  const refText = flat(findArticle(body, ref).조문참고자료);

  // 경계 = max(법 전부개정 공포일, 본조 신설일). 그 전 부칙의 같은 번호는 다른 조문이다.
  // 전부개정 시점은 조문의 [전문개정 YYYY.M.D] 표시가 가장 정확하다. 매니페스트의 제개정구분은 같은 시행일에
  // 여러 공포가 겹치면 뒤 공포의 구분(일부개정 등)만 남아 전부개정이 가려질 수 있어 보조로만 쓴다.
  const notes: AddendaNote[] = [];
  const created = maxOf(markerDates(refText, "본조신설"));
  const wholeRevisions = idx.versions
    .filter((v) => v.revisionType === "전부개정" && v.promulgationDate <= source.promulgationDate)
    .map((v) => v.promulgationDate);
  const lawBoundary = maxOf([...markerDates(refText, "전문개정"), ...wholeRevisions]);
  if (!lawBoundary && !created) {
    notes.push({
      code: "boundary_unknown",
      message: "조문 번호 체계가 바뀐 시점을 확인하지 못했습니다. 번호가 달랐던 시기의 부칙이 섞였을 수 있습니다.",
    });
  }
  const searchedFrom = maxOf([lawBoundary, created]);

  const units = list<any>(body.부칙?.부칙단위);
  const earliestAddendum = units.reduce((min, u) => (!min || u.부칙공포일자 < min ? u.부칙공포일자 : min), "");
  if (earliestAddendum && searchedFrom && earliestAddendum > searchedFrom) {
    notes.push({
      code: "addenda_coverage",
      message: `이 시행본에 수록된 부칙은 ${formatDate(earliestAddendum)} 공포분부터라, ${formatDate(searchedFrom)}~그 사이 부칙은 확인하지 못했습니다.`,
    });
  }

  interface Unit {
    date: string;
    lawNumber: string;
    heading: string;
    /** 자기 법령의 부칙("부칙 <제N호,…>"). 다른 법령이 고친 공포는 "부칙(그 법령명) <…>" — 그 일반 조항은 그 법령 몫이다 */
    own: boolean;
    provisions: RawProvision[];
    effectiveDates: string[];
    enforcementText: string;
    /** 이 조문을 가리키는 조항(기타 포함) */
    mentioning: Addendum[];
  }
  const parsed: Unit[] = [];
  for (const u of units) {
    const date: string = u.부칙공포일자;
    if (searchedFrom && date < searchedFrom) continue;
    const lines = flatLines(u.부칙내용);
    const heading = lines[0]?.trim().startsWith("부칙") ? lines.shift()!.trim() : `부칙 <제${u.부칙공포번호}호>`;
    const provisions = splitProvisions(lines);
    parsed.push({
      date,
      lawNumber: String(u.부칙공포번호 ?? "").replace(/^0+/, ""),
      heading,
      own: !/^부칙\s*\(/.test(heading),
      provisions,
      // 경과조치 "이 영 시행 전에…"의 기준 날짜. 공포일만 넘기면 모델이 시행일을 추정한다.
      effectiveDates: [...new Set(idx.versions.filter((v) => v.promulgationDate === date).map((v) => v.effectiveDate))].sort(),
      enforcementText: enforcementOf(provisions),
      mentioning: [],
    });
  }
  const item = (x: Unit, p: RawProvision, kind: Addendum["kind"], refs: string[]): Addendum => ({
    promulgationDate: x.date,
    lawNumber: x.lawNumber,
    heading: x.heading,
    provision: p.provision,
    title: p.title,
    kind,
    text: p.text,
    refs,
    effectiveDates: x.effectiveDates,
    enforcementText: x.enforcementText,
  });

  const addenda: Addendum[] = [];
  for (const x of parsed) {
    for (const p of x.provisions) {
      const mentions = findMentions(p.body, ref).filter((m) => matchesScope(m, ref));
      if (mentions.length === 0) continue;
      const a = item(x, p, kindOf(p.title, p.provision, p.text), [...new Set(mentions.map((m) => m.ref))]);
      x.mentioning.push(a);
      addenda.push(a);
    }
  }

  // 이 조문을 고친 자기 법령 공포: 이 조문을 가리키는 시행일 · 적용례 · 경과조치가 있거나, 조문의 개정 표시(<개정 …> 등)에 그 공포일이 있거나,
  // 표시가 뒤 개정으로 지워졌으면 그 공포 시행본의 표시로 확인한다. 같은 날 다른 법령이 이 조문을 고쳤으면(그 부칙이 이 조문을 언급) 그 공포 몫으로 본다.
  // 개정 여부는 조문 단위로 본다(항 번호는 시행본마다 옮겨 다닌다). 항 · 호를 지정한 조회면 노트에 "조문 개정 공포"임을 밝힌다.
  const scope =
    formatRef(ref) + (ref.paragraph !== undefined ? `제${ref.paragraph}항` : "") + (ref.item ? `제${ref.item}호` : "");
  const amendedWhat = scope === formatRef(ref) ? "" : `(${formatRef(ref)} 개정 공포)`;
  const marked = amendmentDates(findArticle(body, ref));
  const byOthers = new Set(parsed.filter((x) => !x.own && x.mentioning.length > 0).map((x) => x.date));
  const unchecked: Unit[] = [];
  const transitionNotes: AddendaNote[] = [];
  for (const x of [...parsed].sort((a, b) => b.date.localeCompare(a.date))) {
    if (!x.own) continue;
    const specific = x.mentioning.filter((a) => a.kind !== "기타");
    let amended = specific.length > 0;
    if (!amended && !byOthers.has(x.date)) {
      const touched = marked.has(x.date) || touchedBy(idx, ref, x.date, x.enforcementText);
      if (touched === undefined) unchecked.push(x);
      amended = touched === true;
    }
    if (!amended) continue;

    const taken = new Set(x.mentioning.map((a) => a.provision));
    const general: Addendum[] = [];
    for (const p of x.provisions) {
      const kind = taken.has(p.provision) ? undefined : generalKind(p);
      if (kind) general.push(item(x, p, kind, []));
    }
    addenda.push(...general);

    // "적용례 등"이라는 제목 아래 "…에도 불구하고 종전의 규정에 따른다"가 든 조항도 경과조치다 — 없다고 하지 않는다
    if (specific.some((a) => a.kind === "경과조치" || KEEPS_OLD_RULE.test(a.text))) continue;
    const listOf = (xs: Addendum[], kind: Addendum["kind"]) => xs.filter((a) => a.kind === kind).map((a) => a.provision).join("ㆍ");
    const has = [
      ["이 조문 적용례", listOf(specific, "적용례")],
      ["이 조문 시행일", listOf(specific, "시행일")],
      ["일반 경과조치", listOf(general, "일반경과조치")],
      ["일반 적용례", listOf(general, "일반적용례")],
    ]
      .filter(([, provisions]) => provisions)
      .map(([label, provisions]) => `${label}(${provisions})`);
    transitionNotes.push({
      code: "no_specific_transition",
      message:
        `제${x.lawNumber}호(${dotDate(x.date)}) 부칙${amendedWhat}에 ${scope} 고유 경과조치 없음 — ` +
        (has.length ? `${has.join(" · ")}만.` : `이 조문에 걸리는 적용례 · 경과조치 없음${x.enforcementText ? "(시행일 조항만 걸림)" : ""}.`),
    });
  }
  notes.push(...transitionNotes);
  if (unchecked.length > 0) {
    notes.push({
      code: "amendment_unchecked",
      message:
        `다음 공포는 그 공포의 시행본을 받지 않아 ${scope} 개정 여부를 확인하지 못했습니다(그 부칙의 일반 적용례 · 경과조치는 싣지 않았습니다): ` +
        unchecked.map((x) => `제${x.lawNumber}호(${dotDate(x.date)})`).join(", "),
    });
  }

  // 공포일 내림차순, 같은 공포 안에서는 이 조문을 가리키는 조항 먼저(원문 순서 유지)
  const isGeneral = (a: Addendum) => a.kind === "일반적용례" || a.kind === "일반경과조치";
  addenda.sort((a, b) => b.promulgationDate.localeCompare(a.promulgationDate) || Number(isGeneral(a)) - Number(isGeneral(b)));

  return {
    status: "found",
    law: idx.currentName,
    lawId: idx.lawId,
    article: scope,
    searchedFrom,
    addenda,
    source: { effectiveDate: source.effectiveDate },
    notes,
  };
}
