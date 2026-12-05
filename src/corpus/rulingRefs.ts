// 재결례 「관련법령」 · 판례 「참조조문」 문자열에서 (법령, 조문) 참조를 뽑는다.
//
// 형태(수집 원문에서 확인, docs/sources.md):
//   재결례: 「소득세법」 제97조의2 【제목】 / 「법인세법」 시행령제80조의4 / 「상속세법」 제29조의2
//   판례:   구 소득세법(1998. 12. 28. 법률 제6051호로 개정되기 전의 것) 제16조 제1항 제12호, 제19조 제1항 / 국세징수법 제81조 제1항 제3호같은법시행령 제79조
//           현행 상속세및증여세법 제45조 / 동법 시행령 제10조
// 법령명은 옛 명칭 · 붙여쓰기가 섞여 있으므로 resolveLaw로 법령ID까지 맞춘다. 못 맞춘 법령은 이름만 남긴다(버리지 않는다).
//
// 왼쪽부터 한 칸씩 읽는 토크나이저다. 현재 위치에서 조문 → 법령명 순으로 시도하고, 둘 다 아니면 한 글자 넘긴다.
// 조문을 먼저 보는 이유: "제3호같은법시행령"처럼 붙은 글에서 법령명 검색이 조문 안("호같은법…")에서 시작하는 것을 막기 위해서다.
//
// 예규 제목 · 요지(줄글)는 parseNtsRefs — 맨 아래.
import { LAW_ALIASES } from "./aliases.ts";
import { compact, loadCorpus, resolveLaw } from "./corpus.ts";

export interface RulingRef {
  /** 정리한 법령명(옛 명칭 그대로일 수 있음). 예: "상속세법", "법인세법 시행령" */
  lawName: string;
  /** 수집된 법령이면 법령ID, 아니면 undefined */
  lawId?: string;
  no: string;
  branch: string;
  paragraph?: number;
  item?: string;
  /** 판례의 "구 …법(… 개정되기 전의 것)" 표기 — 어느 시점 조문인지 */
  oldVersionNote?: string;
}

const SUFFIX = String.raw`(?:시행규칙|시행령|법률|법|령|규칙)`;
// 현재 위치에서만 맞춘다(sticky).
const ARTICLE = new RegExp(
  String.raw`제\s*(\d+)\s*조(?:\s*의\s*(\d+))?(?:\s*제\s*(\d+)\s*항)?(?:\s*제\s*(\d+)\s*호(?:\s*의\s*(\d+))?)?`,
  "y",
);
const LAW_NAME = new RegExp(
  String.raw`「([^」]+)」\s*((?:시행령|시행규칙)?)` + // 1: 따옴표 안, 2: 따옴표 밖 시행령
    String.raw`|((?:같은|동)\s*법(?:\s*시행령|\s*시행규칙)?)` + // 3: 같은 법 · 동법
    String.raw`|(?:(?:구|현행)\s+)?([가-힣ㆍ·]+(?:\s[가-힣ㆍ·]+)*?\s*${SUFFIX})(?=\s*[\(（]|\s*제\s*\d)`, // 4: 따옴표 없는 이름
  "y",
);
const OLD_NOTE = new RegExp(String.raw`^\s*[\(（]([^\)）]*개정되기\s*전의\s*것[^\)）]*)[\)）]`);
// 법령명이 아닌 것: 행정규칙 종류, "(2014.12.31. 법률 제12852호)"에서 잘린 "법률" · "대통령령", 홀로 남은 "시행령"
const NOT_A_LAW = /(기본통칙|집행기준|훈령|예규|고시)$|^(법률|대통령령|시행령|시행규칙|령|법|규칙)$/;

/** 원문에서 흔한 비표준 표기 → 현재 법령명. resolveLaw가 모르는 것만 적는다. */
const NAME_FIXES: Record<string, string> = {
  상속증여세법: "상속세 및 증여세법",
  상속및증여세법: "상속세 및 증여세법",
  상속세증여세법: "상속세 및 증여세법",
  상속세법및증여세법: "상속세 및 증여세법", // 재결례 관련법령 칸의 오기(2026-10-06: 24건)
  국제조세에관한법률: "국제조세조정에 관한 법률",
  부가세법: "부가가치세법",
  조세감면규제법: "조세특례제한법",
  국세기본법시행령: "국세기본법 시행령",
};

function canonicalLawName(raw: string): string {
  const name = raw
    .replace(/[·]/g, "ㆍ")
    .replace(/^(구|현행)\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(법|법률)\s*(시행령|시행규칙)$/, "$1 $2");
  const key = compact(name);
  for (const [bad, good] of Object.entries(NAME_FIXES)) {
    if (key === compact(bad)) return good;
    if (key === compact(bad + "시행령")) return `${good} 시행령`;
    if (key === compact(bad + "시행규칙")) return `${good} 시행규칙`;
  }
  return name;
}

/** 문자열 하나에서 참조 전부. 순서 유지, 중복 제거. */
export function parseRulingRefs(text: string): RulingRef[] {
  const out: RulingRef[] = [];
  const seen = new Set<string>();
  const src = text.replace(/<br\s*\/?>/gi, " / ").replace(/【[^】/「]*】/g, " ") // 제목 제거. 닫는 】가 빠진 제목이 다음 항목까지 삼키지 않도록 "/" · 「 앞에서 멈춘다;
  let current: { name: string; lawId?: string; oldNote?: string } | undefined;

  let pos = 0;
  while (pos < src.length) {
    ARTICLE.lastIndex = pos;
    const a = ARTICLE.exec(src);
    if (a) {
      if (current) {
        const ref: RulingRef = {
          lawName: current.name,
          ...(current.lawId && { lawId: current.lawId }),
          no: String(Number(a[1])),
          branch: a[2] ? String(Number(a[2])) : "",
          ...(a[3] && { paragraph: Number(a[3]) }),
          ...(a[4] && { item: a[5] ? `${Number(a[4])}의${Number(a[5])}` : String(Number(a[4])) }),
          ...(current.oldNote && { oldVersionNote: current.oldNote }),
        };
        const key = `${ref.lawId ?? ref.lawName}|${ref.no}|${ref.branch}|${ref.paragraph ?? ""}|${ref.item ?? ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(ref);
        }
      }
      pos += a[0].length;
      continue;
    }

    LAW_NAME.lastIndex = pos;
    const m = LAW_NAME.exec(src);
    if (!m) {
      pos++;
      continue;
    }
    let name: string;
    if (m[3]) {
      // 같은 법 · 동법 [시행령] — 직전 법령을 잇는다
      const base = current?.name.replace(/\s*(시행령|시행규칙)$/, "") ?? "";
      const sub = m[3].match(/시행령|시행규칙/)?.[0];
      name = base ? (sub ? `${base} ${sub}` : base) : "";
    } else if (m[1] !== undefined) {
      name = canonicalLawName(m[1] + (m[2] ? ` ${m[2]}` : ""));
    } else {
      name = canonicalLawName(m[4]);
    }
    pos += m[0].length;
    let oldNote: string | undefined;
    const note = OLD_NOTE.exec(src.slice(pos));
    if (note) {
      oldNote = note[1].replace(/\s+/g, " ").trim();
      pos += note[0].length;
    }
    if (!name || NOT_A_LAW.test(compact(name))) {
      // "(2014.12.31. 법률 제12852호로 개정된 것)" 같은 괄호 안의 "법률"은 법령명이 아니다 — 직전 법령을 유지한다
      if (!/^(법률|대통령령)$/.test(compact(name))) current = undefined;
    } else {
      const r = resolveLaw(name);
      current = { name, ...(r.ok && { lawId: r.law.lawId }), ...(oldNote && { oldNote }) };
    }
  }
  return out;
}

/**
 * 헌재결정례 「심판대상조문」 · 「참조조문」 → 참조. 형태(2026-09-29 수집 원문에서 확인):
 *   지방세법(2020. 8. 12. 법률 제17473호로 개정된 것) 제13조의2 제1항 제3호 중 ‘…’ 가운데 … 경우에 관한 부분
 *   헌법 제11조 제1항, 제37조 제2항구 지방세법(… 개정되기 전의 것) 제11조 제1항 제8호 나목지방세법(…) 제13조의2
 * 판례 참조조문과 같은 토크나이저를 쓰되, 두 가지를 먼저 떼어 낸다.
 * (1) 심판 범위를 좁히는 설명("중 ‘…’에 관한 부분") — 떼지 않으면 뒤따르는 "헌법"이 설명문까지 삼켜 법령명이 된다.
 * (2) 줄바꿈이 사라져 조문 뒤에 다음 법령명이 붙은 곳("제2항구 지방세법", "나목지방세법", "② 생략구 관세법").
 */
export function parseDecisionRefs(text: string): RulingRef[] {
  const src = text
    .replace(/\s(?:중|가운데)\s[\s\S]*?부분/g, " / ")
    .replace(/(\d\s*[조항호])(?![의제])(?=[가-힣])/g, "$1 / ")
    .replace(/(?<=[\s,호])([가나다라마바사아자차카타파하])목(?=[가-힣])/g, "$1목 / ")
    .replace(/생략(?=\S)/g, "생략 / ");
  return parseRulingRefs(src);
}

// ── 예규 제목 · 요지 · 관련법령(줄글) ─────────────────────────────────
//
// 형태(예규 목록 · 국세법령정보시스템 목록 요지 · 받아 둔 본문 관련법령, 2026-09-30 자료에서 확인):
//   조특법§97의3의 적용 여부 / 소득령§156의2⑤ / 소득법§105①(1) 단서 / 조특법§97의3 및 §97의4
//   ｢부가가치세법｣제8조와 ｢소득세법｣제168조에 따른 … / 같은 법 제9조 제3항 / 동법 시행령 제154조
//   구 조세특례제한법(2020.8.18. 법률 제17482호로 개정되기 전의 것) 제97조의3 / 소득세법 시행령 제155조 제20항(본문 관련법령 칸)
// 줄글은 법령명 앞에 아무 낱말이나 붙어 있어 parseRulingRefs의 "…법 제N조" 규칙으로는 앞 낱말까지 법령명이 된다
// ("양도소득세 산정시 … 소득세법 시행령"). 그래서 조문(제N조 · §N)을 먼저 찾고, 그 바로 앞에서 아는 법령명 · 약칭 ·
// "같은 법 · 동법"만 찾는다. 아무것도 없으면 바로 앞 조문과 쉼표 · '및'으로만 이어진 경우에만 그 법령을 잇고, 아니면 버린다
// ("법 제5조" · "부칙 제38조"처럼 어느 법령인지 글자로 정해지지 않는 조문은 추정하지 않는다 — CLAUDE.md 8).

interface KnownName {
  lawId: string;
  /** 참조에 적을 이름: 약칭이면 현재 법령명, 옛 명칭이면 그 이름 */
  name: string;
}

let known: { map: Map<string, KnownName>; maxLen: number } | undefined;

/** 붙여 쓴 법령명(현재 · 옛 명칭) · 약칭(+ 시행령 · 시행규칙) → 법령. 처음 부를 때 매니페스트로 만든다. */
function knownNames(): { map: Map<string, KnownName>; maxLen: number } {
  if (known) return known;
  const map = new Map<string, KnownName>();
  const c = loadCorpus();
  for (const law of c.byId.values()) for (const v of law.versions) map.set(compact(v.name), { lawId: law.lawId, name: v.name });
  for (const law of c.byId.values()) map.set(compact(law.currentName), { lawId: law.lawId, name: law.currentName });
  const add = (alias: string, target: string) => {
    const key = compact(alias);
    if (map.has(key)) return;
    const r = resolveLaw(target);
    if (r.ok) map.set(key, { lawId: r.law.lawId, name: r.law.currentName });
  };
  for (const [alias, target] of Object.entries(LAW_ALIASES)) {
    add(alias, target);
    if (!/(시행령|시행규칙)$/.test(target)) for (const sub of ["시행령", "시행규칙"]) add(alias + sub, `${target} ${sub}`);
  }
  for (const [bad, good] of Object.entries(NAME_FIXES)) add(bad, good);
  // "구 지방세법 제11조"처럼 괄호(… 개정되기 전의 것) 없이 '구'만 붙은 표기(2026-10-06: 31건) — 이름 앞의 '구'는 같은 법령
  for (const [k, v] of [...map]) if (!map.has(`구${k}`)) map.set(`구${k}`, v);
  const maxLen = Math.max(0, ...[...map.keys()].map((k) => k.length));
  known = { map, maxLen };
  return known;
}

const CIRCLED_RE = "[①-⑳㉑-㉟㊱-㊿]";
function circled(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c >= 0x2460 && c <= 0x2473) return c - 0x2460 + 1;
  if (c >= 0x3251 && c <= 0x325f) return c - 0x3251 + 21;
  return c - 0x32b1 + 36;
}

/** 붙여 쓴 글의 조문: 제N조[의M][제K항 | ⑫][제H호[의I] | (H)] — "(H)"는 원문자 항 뒤에서만 호로 읽는다 */
const NTS_ARTICLE = new RegExp(String.raw`제(\d+)조(?:의(\d+))?(?:제(\d+)항|(${CIRCLED_RE}))?(?:제(\d+)호(?:의(\d+))?|\((\d+)\))?`, "g");
/** 앞 조문의 법령을 이어받는 사이 글(붙여 쓴 것): 쉼표 · 가운뎃점 · 및 · 또는 · 와/과 · 내지 */
const LIST_GAP = /^(?:[,·ㆍ、，~∼]|및|또는|와|과|내지)*$/;
/** 바로 앞 법령을 가리키는 말 */
const SAME_LAW = /(?:같은|동)(법|영|령|규칙)(시행령|시행규칙)?$/;

/** 예규 제목 · 요지 · 관련법령 같은 줄글에서 (법령, 조문) 참조. 법령ID까지 맞춘 것만 돌려준다. 순서 유지, 중복 제거. */
export function parseNtsRefs(text: string): RulingRef[] {
  // 조문 표기가 없는 글(예규 목록의 8할)은 바로 끝낸다
  if (!/제\s*\d+\s*(?:조|의\s*\d)|§|(?:법|령|규칙)[」｣]?\s?\d+\s*조/.test(text ?? "")) return [];
  // 정식 표기로(길이가 바뀌므로 붙여 쓰기 전에): §97의3 · 제97의3 → 제97조의3, "조특법 99조" · "시행령 155조" → 제N조
  // ("제1의2호"처럼 호 · 항이 이어지는 가지번호는 조문이 아니다)
  const norm = String(text ?? "")
    .replace(/｢/g, "「")
    .replace(/｣/g, "」")
    .replace(/§\s*(\d+)\s*(?:조)?\s*(?:의\s*(\d+))?/g, (_m, no, br) => ` 제${no}조${br ? `의${br}` : ""}`)
    .replace(/제\s*(\d+)\s*의\s*(\d+)(?![\d조항호])/g, "제$1조의$2")
    .replace(/(법|령|규칙)(」?)\s?(\d+)\s*조/g, "$1$2 제$3조");
  // 공백 · 꺾쇠를 뺀 글과, 그 글자마다 norm에서의 위치
  let s = "";
  const at: number[] = [];
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (/\s/.test(ch) || ch === "「" || ch === "」") continue;
    s += ch;
    at.push(i);
  }
  const { map, maxLen } = knownNames();
  const out: RulingRef[] = [];
  const seen = new Set<string>();
  let prev: { end: number; law?: KnownName } | undefined;
  let lastLaw: KnownName | undefined;

  for (const m of s.matchAll(NTS_ARTICLE)) {
    const start = m.index!;
    let head = s.slice(Math.max(0, start - maxLen - 120), start);
    // "(… 개정되기 전의 것)" 같은 괄호가 법령명과 조문 사이에 끼어 있으면 떼고, 개정 시점이면 남긴다
    let oldNote: string | undefined;
    if (head.endsWith(")")) {
      const open = head.lastIndexOf("(");
      if (open >= 0) {
        const absOpen = start - head.length + open;
        const note = norm.slice(at[absOpen + 1], at[start - 2] + 1).replace(/\s+/g, " ").trim();
        if (/개정/.test(note)) oldNote = note;
        head = head.slice(0, open);
      }
    }
    let law: KnownName | undefined;
    const same = head.match(SAME_LAW);
    if (same) {
      if (lastLaw) {
        const base = lastLaw.name.replace(/\s*(시행령|시행규칙)$/, "");
        const sub = same[1] === "법" ? same[2] : same[1] === "규칙" ? "시행규칙" : "시행령";
        const r = resolveLaw(sub ? `${base} ${sub}` : base);
        if (r.ok) law = { lawId: r.law.lawId, name: r.law.currentName };
      }
    } else {
      for (let len = Math.min(maxLen, head.length); len >= 2 && !law; len--) law = map.get(head.slice(-len));
    }
    // 법령명이 없으면 앞 조문과 쉼표 · '및'으로만 이어진 나열일 때만 그 법령
    if (!law && !same && prev?.law && LIST_GAP.test(s.slice(prev.end, start))) law = prev.law;
    prev = { end: start + m[0].length, law };
    if (!law) continue;
    lastLaw = law;
    const paragraph = m[3] ? Number(m[3]) : m[4] ? circled(m[4]) : undefined;
    const item = m[5] ? (m[6] ? `${Number(m[5])}의${Number(m[6])}` : String(Number(m[5]))) : m[7] && m[4] ? String(Number(m[7])) : undefined;
    const ref: RulingRef = {
      lawName: law.name,
      lawId: law.lawId,
      no: String(Number(m[1])),
      branch: m[2] ? String(Number(m[2])) : "",
      ...(paragraph !== undefined && { paragraph }),
      ...(item && { item }),
      ...(oldNote && { oldVersionNote: oldNote }),
    };
    const key = `${ref.lawId}|${ref.no}|${ref.branch}|${ref.paragraph ?? ""}|${ref.item ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}
