// 신구조문 비교: 두 시행본의 조문 글자를 줄 → 낱말 단위로 맞춰 달라진 곳을 표시한다.
// 결정적 코드(LLM 없음). 조문 본문은 getArticle이 준 원문 그대로다.

export type Seg = { t: "same" | "add" | "del"; s: string };
/** 한 줄: same(그대로) · add(새로 생김) · del(없어짐) · mod(고쳐짐 — segs에 낱말 단위 차이) */
export type DiffLine =
  | { t: "same"; s: string }
  | { t: "add"; s: string }
  | { t: "del"; s: string }
  | { t: "mod"; segs: Seg[] };

/** 최장 공통 부분열로 a · b를 맞춘다. 같으면 eq(a, b)가 true. */
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

const norm = (s: string) => s.replace(/\s+/g, "");

/** 낱말(공백 포함 토큰) 단위 차이 */
export function diffWords(before: string, after: string): Seg[] {
  const a = before.match(/\s+|[^\s]+/g) ?? [];
  const b = after.match(/\s+|[^\s]+/g) ?? [];
  const pairs = lcs(a, b, (x, y) => x === y);
  const out: Seg[] = [];
  const push = (t: Seg["t"], s: string) => {
    const last = out.at(-1);
    if (last && last.t === t) last.s += s;
    else out.push({ t, s });
  };
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length] as [number, number]]) {
    while (i < pi) push("del", a[i++]);
    while (j < pj) push("add", b[j++]);
    if (pi < a.length) push("same", a[pi]);
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}

/**
 * 읽기 좋게 묶기: 바뀐 곳 사이에 낀 짧은 같은 글자(두 글자 이하 · 공백)는 바뀐 덩어리에 넣고,
 * 이어진 바뀐 조각들은 "지운 것 하나 → 새 것 하나"로 합친다. "해당다음 과세기간각 개시일호의…"처럼 섞여 보이는 것을 막는다.
 */
function groupChanges(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  let del = "";
  let add = "";
  const flush = () => {
    if (del) out.push({ t: "del", s: del });
    if (add) out.push({ t: "add", s: add });
    del = add = "";
  };
  segs.forEach((seg, k) => {
    const between = seg.t === "same" && (del || add) && segs.slice(k + 1).some((x) => x.t !== "same");
    const tiny = norm(seg.s).length <= 2;
    if (seg.t === "del") del += seg.s;
    else if (seg.t === "add") add += seg.s;
    else if (between && tiny) {
      del += seg.s;
      add += seg.s;
    } else {
      flush();
      const last = out.at(-1);
      if (last?.t === "same") last.s += seg.s;
      else out.push({ ...seg });
    }
  });
  flush();
  return out;
}

const sameLen = (segs: Seg[]) => segs.filter((s) => s.t === "same").reduce((n, s) => n + norm(s.s).length, 0);

/** 두 줄이 "고쳐진 같은 줄"로 볼 만큼 비슷한가: 긴 쪽 글자의 30% 이상이 같다(앞뒤가 같고 가운데 구절만 바뀐 문장도 한 줄로 본다) */
function similar(x: string, y: string): boolean {
  return sameLen(diffWords(x, y)) * 10 >= 3 * Math.max(norm(x).length, norm(y).length);
}

/** 줄 끝 연혁 표시(<개정 2014.12.23, 2016.12.20>)를 떼어낸다. 연혁 날짜가 늘어난 것은 바뀐 내용이 아니다. */
const MARKER = /\s*((?:<(?:개정|신설|전문개정|본조신설|제목개정|타법개정)[^>]*>\s*|\[(?:본조신설|전문개정|제목개정|종전\s[^\]]*)[^\]]*\]\s*)+)$/;
function splitMarker(line: string): { body: string; marker: string } {
  const m = line.match(MARKER);
  return m ? { body: line.slice(0, m.index).trimEnd(), marker: m[1].trim() } : { body: line, marker: "" };
}

/** 고친 줄 하나를 낱말 단위로. 너무 잘게 갈리면(바뀐 덩어리가 많으면) 지운 줄 · 새 줄로 나눠 보여준다. */
function modLine(before: string, after: string): DiffLine[] {
  const a = splitMarker(before);
  const b = splitMarker(after);
  const segs = groupChanges(diffWords(a.body, b.body));
  // 바뀐 덩어리가 너무 많거나 같은 글자가 너무 적으면 한 줄에 섞어 보여주지 않는다
  const groups = segs.filter((s, k) => s.t !== "same" && (k === 0 || segs[k - 1].t === "same")).length;
  const fragmented = groups > 3 || sameLen(segs) * 10 < 3 * Math.max(norm(a.body).length, norm(b.body).length);
  if (fragmented) return [{ t: "del", s: before }, { t: "add", s: after }];
  if (b.marker) segs.push({ t: "same", s: ` ${b.marker}` });
  return [{ t: "mod", segs }];
}

/** 줄 단위로 맞추고, 같은 자리에서 빠지고 생긴 비슷한 줄은 낱말 단위로 비교한다. 공백 · 연혁 표시 차이는 무시한다. */
export function diffArticle(before: string, after: string): DiffLine[] {
  const a = before.split("\n").map((s) => s.trim()).filter(Boolean);
  const b = after.split("\n").map((s) => s.trim()).filter(Boolean);
  const key = (s: string) => norm(splitMarker(s).body);
  const pairs = lcs(a, b, (x, y) => key(x) === key(y));
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length] as [number, number]]) {
    const dels = a.slice(i, pi);
    const adds = b.slice(j, pj);
    // 빠진 줄마다 뒤따르는 생긴 줄 중 비슷한 것을 찾아 고쳐진 줄로 짝짓는다(순서는 지킨다).
    // 앞에 표 줄 같은 것이 끼어 있어도 뒤의 항끼리 짝이 맞게 한다.
    let k = 0;
    for (const d of dels) {
      const at = adds.findIndex((x, n) => n >= k && similar(splitMarker(d).body, splitMarker(x).body));
      if (at < 0) {
        out.push({ t: "del", s: d });
        continue;
      }
      for (; k < at; k++) out.push({ t: "add", s: adds[k] });
      out.push(...modLine(d, adds[at]));
      k = at + 1;
    }
    for (; k < adds.length; k++) out.push({ t: "add", s: adds[k] });
    if (pi < a.length) out.push({ t: "same", s: b[pj] });
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}
