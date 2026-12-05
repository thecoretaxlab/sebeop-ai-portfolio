// 답변 속 시행본 표기("조세특례제한법 시행령 제N조 — 2018.4.1. 시행본", "(2026.1.2. 시행본)") 대조.
// 시행본 날짜는 그 법령에 그날 시행된 시행본이 실제로 있어야 한다. 평가 15번 비교(2026-10-05)에서 답 하나가 조회에 넣은
// 기준일을 시행본으로 옮겨 적었다(실제로는 몇 달 앞 시행본 — 같은 기간 글자는 같아도 근거 표기가 틀린다). 인용 대조(citations.ts)는
// 조문이 있는지만 보고 이 표기는 보지 않는다.
//
// 표기와 법령 잇기: 같은 줄에서 날짜 바로 뒤에 법령명이 오면 그 법령("2018.7.16. 시행본 조특령 …"), 아니면 그 앞의 가장 가까운
// 법령명. 법령명을 못 찾거나 수집하지 않은 법령이면 대조하지 않는다(단정하지 않음 — CLAUDE.md 8).
import { LAW_ALIASES } from "../corpus/aliases.ts";
import { compact, loadCorpus, resolveLaw } from "../corpus/corpus.ts";

export interface VersionLabelCheck {
  /** 답변에 쓰인 표기 그대로. 예: "2018.7.16. 시행본" */
  cited: string;
  /** 표기가 가리킨다고 본 법령(현재 이름) */
  law: string;
  /** YYYY-MM-DD */
  date: string;
  /**
   * ok:           그 법령에 그날 시행된 시행본이 있다
   * not_version:  그날 시행된 시행본이 없다 — 기준일을 시행본으로 적었을 수 있다(note에 그날 시행 중이던 시행본)
   * unverifiable: 수집하지 않은 법령 · 수집 범위 밖 날짜
   */
  status: "ok" | "not_version" | "unverifiable";
  note?: string;
}

const LABEL = /(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})\s*\.?\s*시행본/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dash = (ymd: string) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;

let names: { re: RegExp; lawOf: Map<string, string> } | undefined;

/** 법령명(현재 · 옛 명칭 · 약칭 · 약칭 + 시행령/시행규칙) → 현재 법령명. 긴 이름부터 맞춘다. 앞에 한글이 붙은 것("중소법인"의 "소법")은 법령명이 아니다. */
function lawNames(): { re: RegExp; lawOf: Map<string, string> } {
  if (names) return names;
  const lawOf = new Map<string, string>();
  for (const law of loadCorpus().byId.values()) {
    for (const v of law.versions) lawOf.set(compact(v.name), law.currentName);
    lawOf.set(compact(law.currentName), law.currentName);
  }
  const add = (alias: string, target: string) => {
    const r = resolveLaw(target);
    if (r.ok && !lawOf.has(compact(alias))) lawOf.set(compact(alias), r.law.currentName);
  };
  for (const [alias, target] of Object.entries(LAW_ALIASES)) {
    add(alias, target);
    if (!/(시행령|시행규칙)$/.test(target)) for (const sub of ["시행령", "시행규칙"]) add(alias + sub, `${target} ${sub}`);
  }
  const keys = [...lawOf.keys()].sort((a, b) => b.length - a.length);
  // 붙여 쓴 이름의 글자 사이에 공백이 있어도 맞게("상속세 및 증여세법", "조특법 시행령")
  const re = new RegExp(`(?<![가-힣])(?:${keys.map((k) => [...k].map(escape).join("\\s*")).join("|")})`, "g");
  names = { re, lawOf };
  return names;
}

export function checkVersionLabels(text: string): VersionLabelCheck[] {
  const out: VersionLabelCheck[] = [];
  const { re, lawOf } = lawNames();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.includes("시행본")) continue;
    const mentions = [...line.matchAll(re)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, law: lawOf.get(compact(m[0]))! }));
    for (const m of line.matchAll(LABEL)) {
      const start = m.index!;
      const end = start + m[0].length;
      // 날짜 바로 뒤(공백만 사이에)에 법령명이 오면 그 법령, 아니면 앞의 가장 가까운 법령명
      const next = mentions.find((x) => x.start >= end && /^\s*$/.test(line.slice(end, x.start)));
      const prev = mentions.filter((x) => x.end <= start).at(-1);
      const law = next?.law ?? prev?.law;
      if (!law) continue;
      const ymd = `${m[1]}${m[2].padStart(2, "0")}${m[3].padStart(2, "0")}`;
      const check: VersionLabelCheck = { cited: m[0], law, date: dash(ymd), status: "ok" };
      const r = resolveLaw(law);
      if (!r.ok) {
        out.push({ ...check, status: "unverifiable", note: r.message });
        continue;
      }
      const versions = r.law.versions;
      if (versions.some((v) => v.effectiveDate === ymd)) {
        out.push(check);
        continue;
      }
      const inForce = versions.findLast((v) => v.effectiveDate <= ymd);
      out.push(
        inForce
          ? { ...check, status: "not_version", note: `${law}에 ${dash(ymd)} 시행본은 없습니다. 그날 시행 중이던 것은 ${dash(inForce.effectiveDate)} 시행본입니다(조회 기준일을 시행본으로 적었을 수 있음).` }
          : { ...check, status: "unverifiable", note: `${dash(ymd)}은 수집된 첫 시행본(${dash(versions[0]?.effectiveDate ?? "00000000")}) 이전입니다.` },
      );
    }
  }
  return out;
}
