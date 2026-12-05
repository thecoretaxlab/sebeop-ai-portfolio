// 화면 · 비교용 조문 글자 다듬기. 원문(getArticle의 text)은 그대로 두고, 검색 모드에서 보여주거나 비교할 때만 쓴다.
//
// 조문 속 표는 원문에 `<img src="…flSeq=…" alt="img…">┌─┬─┐│칸│칸│…└─┴─┘</img>` 로 들어 있다.
// 이미지 번호(flSeq)는 시행본마다 달라 비교를 망치므로 버리고, 선으로 그린 표를 행 단위 줄로 푼다:
//   TABLE_ROW + "칸 │ 칸"  (한 행 = 한 줄 → 줄 단위 비교가 행 단위로 된다. 화면은 이 줄들을 표로 그린다)

/** 표 한 행 줄의 머리표. 화면이 이 줄들을 모아 표로 그린다. */
export const TABLE_ROW = "⟦표⟧ ";

/** 선으로 그린 표 → 행(칸 배열)들. 한 행이 여러 줄로 그려졌으면 칸끼리 이어 붙인다. */
export function parseBoxTable(box: string): string[][] {
  const rows: string[][] = [];
  // 가로 경계선(┌───┬───┐ · ├───┼───┤ · └───┴───┘)으로 행을 나눈다
  for (const group of box.split(/[┌├└][─━┬┼┴┳╋┻\s]*[┐┤┘]/)) {
    const g = group.trim();
    if (!g.includes("│")) continue;
    // 한 행이 여러 줄이면 "│…││…│"처럼 줄 끝과 다음 줄 머리가 붙어 있다(빈 칸 "│   │"과 구분하려고 공백 없는 "││"만 본다)
    const lines = g.split(/││/).map((l) => l.replace(/^│|│$/g, ""));
    let cells: string[] = [];
    for (const line of lines) {
      const parts = line.split("│").map((c) => c.trim());
      // 이어지는 줄의 칸 수가 적어도(오른쪽 칸들이 비어 그려졌거나, 표 2처럼 안쪽 경계선 앞에서 줄이 끊겨도) 앞 줄의 칸을 잃지 않는다
      const n = Math.max(cells.length, parts.length);
      cells = Array.from({ length: n }, (_, i) => [cells[i] ?? "", parts[i] ?? ""].filter(Boolean).join(" "));
    }
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows;
}

/** 글자 그림의 화면 너비: 한글 · 선 · 전각 기호는 2칸, 영문 · 숫자 · 공백은 1칸 */
const widthOf = (s: string) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);

/** 산식 그림을 줄 모양 그대로 둔 줄의 머리표. 화면이 이 줄들을 모아 고정폭 글자로 그린다. */
export const FORMULA_ROW = "⟦식⟧ ";

/**
 * 산식 그림(한 칸짜리 상자에 가로줄 ──── 이 든 것)을 읽는다. 표이면 undefined.
 *  - inline: "앞말 〔분자 ÷ 분모〕 뒷말" — 가로줄만 있는 줄이 하나이고, 그 위아래가 한두 줄씩이며, 범례(A: …)가 없고,
 *    분수 밖의 말이 한 줄에만 있을 때. 가로줄이 걸친 칸 범위에 놓인 글자가 분자(위) · 분모(아래)다.
 *  - art: 그 밖의 산식. 추정해서 한 줄로 만들지 않고 원문 줄 모양을 그대로 돌려준다(CLAUDE.md 8).
 */
export function parseFormula(box: string): { kind: "inline"; text: string } | { kind: "art"; lines: string[] } | undefined {
  const groups = box.split(/[┌├└][─━┬┼┴┳╋┻\s]*[┐┤┘]/).filter((g) => g.includes("│"));
  if (groups.length !== 1) return undefined;
  const lines = groups[0]
    .trim()
    .split(/││/)
    .map((l) => l.replace(/^│|│$/g, ""));
  if (lines.some((l) => l.includes("│"))) return undefined; // 칸이 나뉜 표
  if (!lines.some((l) => /[─━]{3,}/.test(l))) return undefined; // 가로줄이 없으면 산식이 아니다
  const text = inlineFormula(lines);
  if (text) return { kind: "inline", text };
  // 줄 모양 그대로: 빈 줄을 빼고, 모든 줄에 공통인 왼쪽 여백만 걷는다
  const kept = lines.map((l) => l.trimEnd()).filter((l) => l.trim());
  const indent = Math.min(...kept.map((l) => l.length - l.trimStart().length));
  return { kind: "art", lines: kept.map((l) => l.slice(indent)) };
}

function inlineFormula(all: string[]): string | undefined {
  const lines = all.filter((l) => l.trim());
  const bars = lines.map((l, i) => (/^[─━]{3,}$/.test(l.trim()) ? i : -1)).filter((i) => i >= 0);
  if (bars.length !== 1) return undefined;
  const b = bars[0];
  const below = lines.length - 1 - b;
  if (b < 1 || b > 2 || below < 1 || below > 2) return undefined;
  if (lines.some((l) => /[:：※]/.test(l))) return undefined; // 범례 · 주석이 붙은 산식
  const outsideLines = new Set<number>();
  const insideCount = new Map<number, number>();
  const barLine = lines[b];
  const from = widthOf(barLine.slice(0, barLine.length - barLine.trimStart().length));
  const to = from + widthOf(barLine.trim()) - 1;
  const prefix: string[] = [];
  const suffix: string[] = [];
  const numer: string[] = [];
  const denom: string[] = [];
  lines.forEach((line, i) => {
    if (i === b) return;
    // 두 칸 넘게 떨어진 글자 덩어리마다 놓인 자리를 본다
    let col = 0;
    for (const part of line.split(/(\s{2,})/)) {
      const w = widthOf(part);
      if (part.trim()) {
        const lead = widthOf(part.slice(0, part.length - part.trimStart().length));
        const center = col + lead + widthOf(part.trim()) / 2;
        // 가로줄 바로 옆의 "×"가 분자로 들어가지 않게 여유를 두지 않는다
        const inside = center >= from && center <= to + 1;
        if (!inside) outsideLines.add(i);
        else insideCount.set(i, (insideCount.get(i) ?? 0) + 1);
        (inside ? (i < b ? numer : denom) : center < from ? prefix : suffix).push(part.trim().replace(/\s+/g, " "));
      }
      col += w;
    }
  });
  // 분수 밖의 말이 두 줄에 걸쳐 있으면(두 줄짜리 이름표) 어느 말이 어디에 붙는지 확실하지 않다
  if (!numer.length || !denom.length || outsideLines.size > 1) return undefined;
  // 분자나 분모가 두 줄인데 한 줄에 덩어리가 둘 이상이면(칸을 나눠 두 줄로 쓴 식) 읽는 순서가 확실하지 않다
  const crowded = (rows: number[]) => rows.length > 1 && rows.some((i) => (insideCount.get(i) ?? 0) > 1);
  const rowsOf = (above: boolean) => [...insideCount.keys()].filter((i) => (above ? i < b : i > b));
  if (crowded(rowsOf(true)) || crowded(rowsOf(false))) return undefined;
  return [prefix.join(" "), `〔${numer.join(" ")} ÷ ${denom.join(" ")}〕`, suffix.join(" ")].filter(Boolean).join(" ");
}

export const PICTURE = "[그림]";

/** 별표 본문: 여러 줄로 그려진 표 덩어리를 행 줄(TABLE_ROW)로 푼다. 표 밖 글자는 그대로. */
export function readableAnnex(text: string): string {
  const out: string[] = [];
  let box: string[] = [];
  const flush = () => {
    if (!box.length) return;
    const rows = parseBoxTable(box.join(""));
    out.push(...(rows.length ? rows.map((r) => TABLE_ROW + r.join(" │ ")) : box));
    box = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*[┌├└│┏┣┗┃]/.test(line)) box.push(line.trim());
    else {
      flush();
      if (line.trim()) out.push(line.trim());
    }
  }
  flush();
  return out.join("\n");
}

/**
 * 두 시행본을 비교하기 전에: 한쪽이라도 표가 그림으로만 있으면(선 그림 표가 없으면) 표를 비교할 수 없으므로
 * 양쪽에서 표 줄 · 그림 줄을 모두 빼고 tablesSkipped=true로 알린다. 표가 빠졌다 생긴 것처럼 보이는 것을 막는다.
 */
export function forCompare(before: string, after: string): { before: string; after: string; tablesSkipped: boolean } {
  const a = readable(before);
  const b = readable(after);
  const hasPic = (t: string) => t.split("\n").some((l) => l.trim() === PICTURE);
  if (!hasPic(a) && !hasPic(b)) return { before: a, after: b, tablesSkipped: false };
  const strip = (t: string) =>
    t
      .split("\n")
      .filter((l) => !l.startsWith(TABLE_ROW) && !l.startsWith(FORMULA_ROW) && l.trim() !== PICTURE)
      .join("\n");
  return { before: strip(a), after: strip(b), tablesSkipped: true };
}

/** 표 · 그림 태그를 읽을 수 있는 줄로 바꾼다 */
export function readable(text: string): string {
  return text
    .replace(/<img[^>]*>([\s\S]*?)<\/img>/gi, (_, inner: string) => {
      const formula = parseFormula(inner);
      if (formula?.kind === "inline") return `\n${TABLE_ROW}${formula.text}\n`;
      if (formula) return `\n${formula.lines.map((l) => FORMULA_ROW + l).join("\n")}\n`;
      const rows = parseBoxTable(inner);
      if (!rows.length) return inner.trim() ? `\n${inner.trim()}\n` : "\n[그림]\n";
      return `\n${rows.map((r) => TABLE_ROW + r.join(" │ ")).join("\n")}\n`;
    })
    .replace(/<img[^>]*>/gi, "\n[그림]\n")
    .replace(/\n{2,}/g, "\n")
    .replace(/^\n|\n$/g, "");
}
