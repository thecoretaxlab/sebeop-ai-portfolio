// 요건표 뼈대(2026-10-06, docs/실무흡수-계획.md ③의 첫 판): 조문 원문을 항 · 호 단위로 쪼개고, 단위마다 그것을 다툰 선례 수 · 제목 낱말 · 통칙 · 집행기준 번호를 붙인다.
// 코드만으로 만든다(AI 0원). 요건 문언은 바꾸지 않는다 — 모델은 이 뼈대에 사실을 대입한다.
import { getArticle, type Found, type LookupResult } from "../corpus/lookup.ts";
import { articleScopeCounts, titleTopics, type RulingsMiss } from "../corpus/rulings.ts";
import { interpretations } from "./materials.ts";

export interface ReqUnit {
  /** "본문" · "①" · "① 2호" · "조 전체"(항 · 호를 적지 않은 선례) */
  scope: string;
  paragraph?: number;
  item?: number;
  /** 그 단위의 문언(호는 호만, 항은 호를 뺀 앞글) */
  text: string;
  /** 이 단위(항은 그 항의 호까지)를 적은 선례 수 */
  precedents: number;
  /** 그 선례 제목에 자주 나오는 낱말 */
  topics: { word: string; n: number }[];
  /** 이 단위를 가리키는 통칙 · 집행기준 */
  interpretations: string[];
}

export type RequirementsResult =
  | {
      status: "found";
      law: string;
      article: string;
      title: string;
      version: Found["version"];
      units: ReqUnit[];
      notes: string[];
    }
  | RulingsMiss
  | Extract<LookupResult, { status: "not_available" }>;

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚";
const circledNo = (ch: string) => {
  const i = CIRCLED.indexOf(ch);
  return i >= 0 ? i + 1 : undefined;
};
const TEXT_MAX = 400;
const clip = (s: string, n = TEXT_MAX) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 조문 평문(줄마다 항 · 호 · 목)을 단위로 쪼갠다. 첫 줄(제N조(제목))은 뺀다. 목(가. 나.)은 그 호에 붙인다. */
export function splitUnits(text: string): { scope: string; paragraph?: number; item?: number; text: string }[] {
  const units: { scope: string; paragraph?: number; item?: number; text: string }[] = [];
  let para: number | undefined;
  let cur: { scope: string; paragraph?: number; item?: number; text: string } | undefined;
  const push = (u: { scope: string; paragraph?: number; item?: number; text: string }) => {
    cur = u;
    units.push(u);
  };
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    if (i === 0 && /^제\d+조/.test(line)) continue;
    const c = circledNo(line[0]!);
    if (c !== undefined) {
      para = c;
      push({ scope: CIRCLED[c - 1]!, paragraph: c, text: line.slice(1).trim() });
      continue;
    }
    const item = line.match(/^(\d{1,2})\.\s*(.*)$/);
    if (item) {
      push({ scope: `${para ? CIRCLED[para - 1] : ""} ${item[1]}호`.trim(), ...(para && { paragraph: para }), item: Number(item[1]), text: item[2]!.trim() });
      continue;
    }
    if (cur) cur.text = `${cur.text}\n${line}`;
    else push({ scope: "본문", text: line });
  }
  return units;
}

export async function requirementsSkeleton(law: string, article: string, asOf: string): Promise<RequirementsResult> {
  const a = await getArticle(law, article, asOf);
  if (a.status !== "found") return a;
  const counts = articleScopeCounts(law, article);
  const scopes = counts.status === "found" ? counts.scopes : new Map<string, { docs: number; titles: string[] }>();
  const interp = interpretations(law, article, asOf);
  const items = interp.status === "found" ? [...interp.bsc.items, ...interp.exe.items] : [];
  const exclude = new Set(law.replace(/\s/g, "").split(/시행령|시행규칙/));
  const notes: string[] = [];

  const unitsRaw = splitUnits(a.text);
  const forScope = (p: number | undefined, it: number | undefined) => {
    const titles: string[] = [];
    let docs = 0;
    for (const [k, v] of scopes) {
      const [kp, ki] = k.split("|");
      if (p === undefined) continue;
      if (Number(kp) !== p) continue;
      if (it !== undefined && Number(ki) !== it) continue;
      docs += v.docs;
      titles.push(...v.titles);
    }
    return { docs, titles };
  };
  const mentions = (p: number | undefined, it: number | undefined) =>
    items
      .filter((x) => {
        const t = `${x.title} ${x.text}`;
        if (p === undefined) return false;
        const pm = new RegExp(`제\\s*${p}\\s*항|${CIRCLED[p - 1]}`).test(t);
        return it === undefined ? pm : pm && new RegExp(`제?\\s*${it}\\s*호`).test(t);
      })
      .map((x) => x.number);

  const units: ReqUnit[] = unitsRaw.map((u) => {
    const { docs, titles } = forScope(u.paragraph, u.item);
    return {
      scope: u.scope,
      ...(u.paragraph && { paragraph: u.paragraph }),
      ...(u.item && { item: u.item }),
      text: clip(u.text),
      precedents: docs,
      topics: docs ? titleTopics(titles, exclude, 5) : [],
      interpretations: mentions(u.paragraph, u.item),
    };
  });
  const whole = scopes.get("|");
  if (whole) {
    units.push({ scope: "조 전체(항 · 호를 적지 않은 선례)", text: "", precedents: whole.docs, topics: titleTopics(whole.titles, exclude, 5), interpretations: items.filter((x) => !units.some((u) => u.interpretations.includes(x.number))).map((x) => x.number) });
  }
  if (counts.status !== "found") notes.push(`선례 수를 세지 못했습니다: ${counts.message}`);
  notes.push("precedents는 그 항 · 호를 관련법령 · 참조조문에 적은 선례 수(항은 그 항의 호까지 포함)이고, 많은 곳이 실무에서 다투는 요건이다. 문언은 바꾸지 않았다 — 요건마다 사실을 대입하고, 선례는 search_rulings(keywords)로 찾아 get_document로 연다.");
  return { status: "found", law: a.law, article: a.article, title: a.title, version: a.version, units, notes };
}
