// 사건(재결례 · 판례 …) 본문을 읽기 좋게 다듬는다. 글자는 바꾸지 않고 줄만 나눈다 — 원본 파일은 그대로다(CLAUDE.md 6).
//
// 재결례 "이유"는 줄바꿈 없이 통으로 붙어 오고("1. 처분개요가. 청구법인은 …"), 글로 된 표는 HTML <table>로 들어 있다.
// 숫자 표(＜표1＞ …)는 법제처 자료에 아예 없는 경우가 많다 — 화면이 그 사실을 알린다.
import { TABLE_ROW } from "./text.ts";

/** 칸 안에서 문단이 바뀌는 자리(화면이 줄바꿈으로 그린다) */
export const CELL_BREAK = " ⏎ ";

const plain = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** <table> → 행마다 한 줄(TABLE_ROW + "칸 │ 칸"). 표 앞뒤는 줄을 바꾼다. 표 밖의 글은 그대로 둔다. */
export function htmlTables(html: string): string {
  return html
    .replace(/<table[\s\S]*?<\/table>/gi, (table) => {
      const rows: string[] = [];
      for (const tr of table.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
        const cells = (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map((td) =>
          td
            .split(/<\/p>|<br\s*\/?>/i)
            .map(plain)
            .filter(Boolean)
            .join(CELL_BREAK),
        );
        if (cells.some(Boolean)) rows.push(TABLE_ROW + cells.join(" │ "));
      }
      return `\n${rows.join("\n")}\n`;
    })
    .replace(/\n{2,}/g, "\n");
}

/** 문장 끝 뒤에 바로 붙은 항목 번호 · 제목 뒤에 붙은 다음 번호 · 표 제목 앞에서 문단을 나눈다 */
export function paragraphs(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.startsWith(TABLE_ROW) ? line : splitLine(line)))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

const HEADING_GLUE =
  /(^|\n)(\d{1,2}\.\s?(?:청구(?:인|법인) 주장 및 (?:처분청|국세청장) 의견|청구(?:인|법인) 주장|처분청 의견|국세청장 의견|원처분 개요|처분 ?개요))(?=[가-힣])/g;

function splitLine(line: string): string {
  let t = line
    // "…하였다.2. 청구인 주장": 문장 끝 뒤의 번호. 앞 글자가 "."뿐이면 날짜(2025.9.11.)일 수 있어 나누지 않는다.
    .replace(/((?:다|음|함|됨|임)\.|[」”)])\s*(?=(?:\d{1,2}\.\s?[가-힣]|[가-하]\.\s?[가-힣“「(]|\(\d{1,2}\)\s?[가-힣]|\([가-하]\)\s?[가-힣]))/g, "$1\n\n")
    // "남아 있다.＜표1＞ 2023사업연도 …": 표 · 그림 제목(뒤에 빈칸이 오는 것). "아래 ＜표1＞과 같이"는 글 속 언급이라 그대로.
    .replace(/([.,)])\s*(?=[＜<](?:표|그림)\s?\d+[＞>]\s)/g, "$1\n\n")
    // 옛 결정문: "1. 청구인 주장청구인은 …"처럼 제목에 본문이 바로 붙는다. 이름이 정해진 제목만 떼어 낸다
    // ("쟁점" · "결론"은 "쟁점이 되는", "결론이"처럼 본문 첫말과 구별할 수 없어 뺐다).
    .replace(HEADING_GLUE, "$1$2\n\n")
    // "4. 결론이 건 심판청구는 …": 결론은 늘 "이 건"으로 시작한다
    .replace(/(^|\n)(\d{1,2}\.\s?결론)(?=이 건 )/g, "$1$2\n\n")
    // "1. 처분개요가. 청구법인은": 마침표 없는 짧은 제목 바로 뒤의 "가."
    .replace(/(^|\n)(\d{1,2}\.\s?[^\n.]{2,30}?)(?=가\.\s)/g, "$1$2\n\n");
  // "가. 청구법인 주장(1) 쟁점…" · "(1) 관련 법리(가) …": 마침표 없는 짧은 제목 바로 뒤의 "(1)" · "(가)"
  for (let i = 0; i < 2; i++) {
    t = t.replace(/(^|\n)((?:[가-하]\.|\(\d{1,2}\))\s?[^\n.()]{2,30}?)(?=\((?:1|가)\)\s)/g, "$1$2\n\n");
  }
  return t;
}

// ── 읽기 보기 ────────────────────────────────────────────────────
// 결정문은 한 문단 · 한 문장이 수백 자씩 이어진다. 글자는 하나도 바꾸지 않고, 제목을 알아보고 긴 문장을 이음 자리에서
// 줄만 나눠 덩어리로 돌려준다. 화면은 이것을 그리고, "원문 그대로"는 나누기 전 글을 보여 준다.

export interface ReadBlock {
  /** h1: "1. 처분개요" 같은 큰 제목 · h2: "가. 청구법인 주장" · p: 문단(lines = 보여 줄 줄들) · table: 표 줄들 */
  t: "h1" | "h2" | "p" | "table";
  lines: string[];
}

/** 이보다 긴 문단 · 문장만 나눈다 */
const LONG = 140;
/** 나눈 줄이 이보다 짧아지면 나누지 않는다 */
const MIN_PIECE = 45;
const MIN_TAIL = 30;

/**
 * 문장 끝(…다. · …음. · …함. · …임. · 괄호로 끝난 …임). ) 뒤에서 나눈다. 날짜(2018.3.5.)의 마침표는 앞이 숫자라 걸리지 않는다.
 * 원문에 빈칸 없이 붙은 문장("…적용대상이다.청구법인은 …")도 다음 글자가 한글 · 여는 괄호 · 따옴표면 나눈다.
 */
function sentences(p: string): string[] {
  return p.split(/(?:(?<=[가-힣](?:다|음|함|됨|임)\.)(?:\s+(?=\S)|(?=[가-힣「“‘(＜]))|(?<=[가-힣]\)\.)\s*(?=[가-힣「“‘]))/);
}

/** 긴 문장을 이음 자리(…는바, …으며 …으므로 …였고 …지만 …는데)에서 나눈다. 빈칸 하나를 줄바꿈으로 바꿀 뿐이다. */
function clauses(s: string): string[] {
  if (s.length <= LONG) return [s];
  const out: string[] = [];
  let last = 0;
  for (const m of s.matchAll(/(?:(?:는바|은바|으며|이며|하며|으므로|이므로|하므로|였고|았고|었고|지만|는데),?|[가-힣] 점,) /g)) {
    const cut = m.index + m[0].length - 1; // 빈칸 자리
    if (cut - last < MIN_PIECE || s.length - cut - 1 < MIN_TAIL) continue;
    out.push(s.slice(last, cut));
    last = cut + 1;
  }
  out.push(s.slice(last));
  return out;
}

// 번호 제목. 판결문의 "2. 제2, 3점에 대하여,"처럼 쉼표로 끝나는 제목도 받는다.
const endsLikeHeading = (l: string) => !/[.,]$/.test(l) || /(?:대하여|관하여),$/.test(l);
const isH1 = (l: string) => l.length <= 45 && /^\d{1,2}\.\s*[가-힣]/.test(l) && endsLikeHeading(l) && !/다\.\s/.test(l);
// ("다. 구체적 판단"의 머리 "다. "를 문장 끝으로 잘못 보지 않게 머리는 빼고 본다)
const isH2 = (l: string) => l.length <= 40 && /^[가-하]\.\s?[가-힣]/.test(l) && endsLikeHeading(l) && !/다\.\s/.test(l.slice(2));
const H2_ORDER = "가나다라마바사아자차카타파하";

/**
 * 판결문의 큰 칸: "주 문" · "청 구 취 지" · "이 유" (한 줄에 이것만), 또는 【주 문】 · 【이 유】 (뒤에 글이 이어질 수 있다).
 * 돌려주는 값: [빈칸을 뺀 이름, 같은 줄에 이어진 글]
 */
function courtMarker(line: string): [string, string] | undefined {
  const NAMES = "주\\s*문|이\\s*유|청\\s*구\\s*취\\s*지(?:\\s*및\\s*항\\s*소\\s*취\\s*지)?|항\\s*소\\s*취\\s*지";
  const bracket = line.match(new RegExp(`^【\\s*(${NAMES})\\s*】\\s*(.*)$`));
  if (bracket) return [bracket[1].replace(/\s/g, ""), bracket[2].trim()];
  const bare = line.match(new RegExp(`^(${NAMES})$`));
  return bare ? [bare[1].replace(/\s/g, ""), ""] : undefined;
}

/** paragraphs()를 거친 글 → 제목 · 문단 · 표 덩어리 */
export function readBlocks(text: string): ReadBlock[] {
  const out: ReadBlock[] = [];
  // 제목은 번호가 이어질 때만 제목으로 본다 — 본문 속 목록("1. 각 사업연도의 …")이 제목으로 잡히지 않게.
  // 첫 큰 제목은 1 · 2 어느 쪽에서 시작해도 받는다(앞부분이 다른 칸에 있는 글).
  let h1 = 0;
  let h2 = -1;
  const para = (line: string): ReadBlock => ({ t: "p", lines: line.length <= LONG ? [line] : sentences(line).flatMap(clauses) });
  for (const raw of text.split("\n")) {
    if (raw.startsWith(TABLE_ROW)) {
      const last = out[out.length - 1];
      if (last?.t === "table") last.lines.push(raw);
      else out.push({ t: "table", lines: [raw] });
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    const mark = courtMarker(line);
    if (mark) {
      // 판결문의 큰 칸이 바뀌면 번호 제목은 1부터 다시 센다
      h1 = 0;
      h2 = -1;
      out.push({ t: "h1", lines: [mark[0]] });
      if (mark[1]) out.push(para(mark[1]));
      continue;
    }
    const n = Number(line.match(/^\d{1,2}/)?.[0]);
    if (isH1(line) && (n === h1 + 1 || (h1 === 0 && n <= 2))) {
      h1 = n;
      h2 = -1;
      out.push({ t: "h1", lines: [line] });
    } else if (isH2(line) && H2_ORDER.indexOf(line[0]) === h2 + 1) {
      h2 += 1;
      out.push({ t: "h2", lines: [line] });
    } else out.push(para(line));
  }
  return out;
}

// ── 누구의 말인가 · 결론 문장 ─────────────────────────────────────
// 제목에서 읽는다. 재결례: "청구인 주장" → 납세자, "처분청(국세청장) 의견" → 과세관청, "심리 및 판단" · "결론" → 심판원.
// 판결문: "원고의 주장" → 납세자, "피고의 주장" → 과세관청, "판단" · "결론" → 법원. 대법원 판결처럼 주장 · 판단 제목이
// 없는 판결문은 "이유" 전체가 법원의 판단이다.
// 결론 문장 표시는 판단 부분에서만 한다 — 주장 · 의견 속의 "부당하다" · "정당하다"는 당사자의 말이다.
// 규칙으로 고르는 것이라 빠뜨리거나 잘못 고를 수 있다. 화면은 "훑어보기용 표시"라고 밝힌다.

export type Role = "taxpayer" | "agency" | "judge";
export type ViewBlock = ReadBlock & { role?: Role; key?: number[] };

/** 제목이 가리키는 쪽. null = 어느 쪽도 아님(처분개요 · 쟁점 · 둘이 섞인 제목), undefined = 제목만으로 알 수 없음(위 제목을 따른다) */
function roleOfHeading(title: string): Role | null | undefined {
  const claim = /주장/.test(title);
  const opinion = /의견/.test(title);
  if ((claim && opinion) || /당사자/.test(title)) return null;
  if (/심리|판단|결론/.test(title)) return "judge";
  if (claim) return /피고|처분청|국세청장|과세관청/.test(title) ? "agency" : "taxpayer";
  if (opinion) return "agency";
  if (/개요|쟁점|경위/.test(title)) return null;
  return undefined;
}

/** 판단을 맺는 문장 끝(판단 부분에서만 쓴다) */
const CONCLUSION =
  /(?:타당하다|타당하지 (?:않다|아니하다)|이유\s?(?:가 )?없다|이유\s?(?:가 )?있다|잘못이 (?:없다|있다)|위법이 (?:없다|있다)|위법하다|적법하다|부당하다|정당하다|받아들이기 어렵다|받아들일 수 없다|인정하기 어렵다|볼 수 없다|보아야 (?:한다|할 것이다)|보는 것이 타당하다|봄이 (?:타당|상당)하다|(?:것으로|라고|다고) (?:판단된다|보인다)|주문과 같이 (?:결정|판결)한다)\.$/;

export function readView(text: string): ViewBlock[] {
  const blocks = readBlocks(text);
  // 판결문인데 주장 · 판단 제목이 하나도 없으면(대법원 판결) "이유" 뒤는 모두 법원의 판단이다
  const reasonAt = blocks.findIndex((b) => b.t === "h1" && b.lines[0] === "이유");
  const allJudge = reasonAt >= 0 && !blocks.some((b, i) => i > reasonAt && b.t !== "p" && b.t !== "table" && /주장|판단/.test(b.lines[0]));
  let h1Role: Role | null = null;
  let role: Role | null = null;
  let appendix = false;
  return blocks.map((b, i): ViewBlock => {
    if (b.t === "p" && /^[＜<]\s?별지/.test(b.lines[0])) appendix = true;
    if (allJudge) role = i >= reasonAt && !appendix ? "judge" : null;
    else if (b.t === "h1") {
      h1Role = roleOfHeading(b.lines[0]) ?? null;
      role = h1Role;
    } else if (b.t === "h2") {
      const r = roleOfHeading(b.lines[0]);
      // 판단 아래의 작은 제목(가. 쟁점 · 나. 관련 법령 …)은 그대로 판단에 든다
      role = h1Role === "judge" ? "judge" : r === undefined ? h1Role : r;
    }
    // "＜별지＞ 관련 법령"부터는 법령을 옮겨 적은 부분이다 — 누구의 말도 아니다
    if (b.t === "p" && /^[＜<]\s?별지/.test(b.lines[0])) {
      h1Role = null;
      role = null;
    }
    if (!role) return b;
    if (b.t !== "p" || role !== "judge") return { ...b, role };
    // 판단 부분: 짧은 문단도 문장마다 줄을 나눠 결론 문장을 따로 짚는다
    const lines = b.lines.length === 1 ? sentences(b.lines[0]).flatMap(clauses) : b.lines;
    const key = lines.map((l, i) => (CONCLUSION.test(l.trim()) ? i : -1)).filter((i) => i >= 0);
    return { ...b, lines, role, ...(key.length && { key }) };
  });
}
