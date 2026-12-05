// 개정 한 건 보기: "이번 개정으로 무엇이 바뀌었나" — 공식 개정이유 · 주요내용, 바뀐 조문(신구 비교), 그 개정의 부칙.
//
// 개정 = 법령 + 공포일. 한 번의 공포에 시행일이 여러 개면 시행일마다 시행본이 따로 있으므로 시행일별로 묶는다.
// 바뀐 조문은 그 시행본과 바로 앞 시행본을 조문마다 비교해 찾는다(결정적 코드). 같은 날 시행된 다른 공포(타법개정 등)의
// 개정분이 섞일 수 있다 — 화면이 그렇게 밝힌다. 개정이유 · 주요내용은 원문(제개정이유) 그대로다.
import { flat, formatDate, list, loadVersion, resolveLaw, type ManifestEntry } from "../corpus/corpus.ts";
import { articleText } from "../corpus/lookup.ts";
import { diffArticle, type DiffLine } from "./diff.ts";
import type { Miss } from "./browse.ts";
import { forCompare } from "./text.ts";

export interface ArticleChange {
  article: string;
  title: string;
  kind: "신설" | "삭제" | "개정";
  diff: DiffLine[];
  tablesSkipped: boolean;
}

export interface AmendmentGroup {
  effectiveDate: string;
  /** 비교한 앞 시행본 */
  previous: string;
  changes: ArticleChange[];
}

export interface Amendment {
  status: "found";
  law: string;
  promulgationDate: string;
  revisionType: string;
  /** 법률 제21212호 */
  number: string;
  /** 제개정이유(개정이유 · 주요내용) 줄들 */
  reason: string[];
  groups: AmendmentGroup[];
  /** 이 공포의 부칙 전문 */
  addenda: string;
}

const label = (u: any) => `제${u.조문번호}조${u.조문가지번호 ? `의${u.조문가지번호}` : ""}`;
const isArticle = (u: any) => (u.조문여부 ?? "조문") === "조문";
const isDeleted = (text: string) => /^제\d+조(의\d+)?\s*(\([^)]*\))?\s*삭제/.test(text.trim());

function articlesOf(v: ManifestEntry): Map<string, { title: string; text: string }> {
  const m = new Map<string, { title: string; text: string }>();
  for (const u of list<any>(loadVersion(v).조문?.조문단위)) {
    if (isArticle(u)) m.set(label(u), { title: flat(u.조문제목), text: articleText(u) });
  }
  return m;
}

const lines = (x: unknown): string[] => (Array.isArray(x) ? x.flatMap(lines) : x == null ? [] : [String(x)]);

export function getAmendment(law: string, promulgationDate: string): Amendment | Miss {
  const r = resolveLaw(law);
  if (!r.ok) return { status: "not_available", reason: r.reason, message: r.message };
  const P = (promulgationDate ?? "").replace(/\D/g, "");
  const vs = r.law.versions;
  const own = vs.filter((v) => v.promulgationDate === P);
  if (!own.length) {
    return {
      status: "not_available",
      reason: "not_collected",
      message: `${r.law.currentName}에서 ${formatDate(P || "00000000")} 공포 개정의 시행본을 찾지 못했습니다(아직 받지 않았거나 공포일이 다릅니다).`,
    };
  }

  const groups: AmendmentGroup[] = [];
  for (const v of own) {
    const i = vs.indexOf(v);
    const prev = vs[i - 1];
    const after = articlesOf(v);
    const before = prev ? articlesOf(prev) : new Map<string, { title: string; text: string }>();
    const changes: ArticleChange[] = [];
    for (const [art, a] of after) {
      const b = before.get(art);
      if (!b) {
        changes.push({ article: art, title: a.title, kind: "신설", diff: a.text.split("\n").map((s) => ({ t: "add" as const, s })), tablesSkipped: false });
        continue;
      }
      const cmp = forCompare(b.text, a.text);
      const diff = diffArticle(cmp.before, cmp.after);
      if (!diff.some((l) => l.t !== "same")) continue;
      changes.push({ article: art, title: a.title || b.title, kind: isDeleted(a.text) && !isDeleted(b.text) ? "삭제" : "개정", diff, tablesSkipped: cmp.tablesSkipped });
    }
    const order = (s: string) => {
      const m = s.match(/제(\d+)조(?:의(\d+))?/)!;
      return Number(m[1]) * 1000 + Number(m[2] ?? 0);
    };
    changes.sort((x, y) => order(x.article) - order(y.article));
    groups.push({ effectiveDate: v.effectiveDate, previous: prev?.effectiveDate ?? "", changes });
  }

  const latest = own.at(-1)!;
  const body = loadVersion(latest);
  const reason = lines(body.제개정이유?.제개정이유내용).map((s) => s.replace(/\s+$/, ""));
  const addenda = list<any>(body.부칙?.부칙단위)
    .filter((u) => u.부칙공포일자 === P)
    .map((u) => lines(u.부칙내용).join("\n"))
    .join("\n\n");

  return {
    status: "found",
    law: r.law.currentName,
    promulgationDate: P,
    revisionType: latest.revisionType || String(body.기본정보?.제개정구분 ?? ""),
    number: String(body.기본정보?.공포번호 ?? ""),
    reason,
    groups,
    addenda,
  };
}
