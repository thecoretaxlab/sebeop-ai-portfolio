// 번호 찾기 점검(docs/lessons.md 25 · 26): 받아 둔 목록의 번호 표기 · 예규 본문 속 인용 표기를 검색어로 넣었을 때
// 번호로 읽히고(키워드로 빠지지 않고) 그 문서가 찾아지는지 센다. 자료만 읽는다(외부 요청 · 돈 없음).
//
// 사용: node --env-file=.env scripts/check-case-numbers.ts
//   목록마다 "찾음" 비율이 99% 아래이거나, 본문 인용 중 키워드로 빠진 것이 하나라도 있으면 종료 코드 1.
//   남는 것은 목록 자체의 깨진 번호(가린 "OOOO" · 오타)다 — 예를 보고 새 표기면 parseQuery · 정규화를 고친다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gistIndex, readNtsBody } from "../src/corpus/ntsBody.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { findByCaseNo, isNtsNo } from "../src/search/documents.ts";
import { parseQuery } from "../src/search/query.ts";

const parse = (q: string) => parseQuery(q, { today: new Date().toISOString().slice(0, 10), isLaw: () => false, isRuling: isNtsNo });

function rows(rel: string): any[] {
  const file = path.join(DATA_DIR, rel);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        return l ? [JSON.parse(l)] : [];
      } catch {
        return [];
      }
    });
}

let failed = false;

/** 목록 번호 그대로 → 번호로 읽고 → 그 문서(또는 같은 사건의 다른 목록 문서)를 찾는가 */
function listCheck(name: string, items: { no: string; id: string; src: string }[], sameCase = false) {
  let total = 0;
  let found = 0;
  const keyword: string[] = [];
  const missed: string[] = [];
  for (const it of items) {
    if (!it.no.trim()) continue;
    total++;
    const q = parse(it.no);
    if (q.kind !== "case") {
      keyword.push(it.no);
      continue;
    }
    const docs = q.cases.flatMap((c) => findByCaseNo(c.key, c.kind, c.date).docs);
    // 국세법령정보시스템 판례는 법제처 목록에 같은 사건이 있으면 그쪽이 나온다(법제처 우선) — 찾았으면 맞다
    if (docs.some((d) => d.src === it.src && d.id === it.id) || (sameCase && docs.length)) found++;
    else missed.push(it.no);
  }
  if (!total) return console.log(`${name}: 목록 없음`);
  const rate = (found / total) * 100;
  if (rate < 99) failed = true;
  console.log(`${name}: ${found}/${total} 찾음(${rate.toFixed(2)}%) · 키워드로 빠짐 ${keyword.length} · 못 찾음 ${missed.length}`);
  if (keyword.length) console.log(`  키워드 예: ${keyword.slice(0, 6).join(" | ")}`);
  if (missed.length) console.log(`  못 찾음 예: ${missed.slice(0, 6).join(" | ")}`);
}

listCheck("예규", rows("ntsCgmExpc/index.jsonl").map((o) => ({ no: String(o.item?.안건번호 ?? ""), id: String(o.id), src: "ntsCgmExpc" })));
listCheck(
  "재결례",
  rows("ttSpecialDecc/index.jsonl")
    .filter((o) => /^(조심|국심)\s*\d{4}/.test(String(o.item?.청구번호 ?? ""))) // 접두 없는 번호 · 가린 번호는 목록 자료의 문제
    .map((o) => ({ no: String(o.item?.청구번호 ?? ""), id: String(o.id), src: "ttSpecialDecc" })),
  true,
);
listCheck("판례(법제처)", rows("prec/index.jsonl").map((o) => ({ no: String(o.item?.사건번호 ?? ""), id: String(o.id), src: "prec" })), true);
listCheck("판례(국세법령정보시스템)", rows("taxlaw/list/09.jsonl").map((o) => ({ no: String(o.no ?? ""), id: String(o.id), src: "ntsPrec" })), true);
listCheck("헌재", rows("detc/index.jsonl").map((o) => ({ no: String(o.item?.사건번호 ?? ""), id: String(o.id), src: "detc" })));
listCheck(
  "심사례",
  ["05", "06", "07"].flatMap((cl) => rows(`taxlaw/list/${cl}.jsonl`)).map((o) => ({ no: String(o.no ?? ""), id: String(o.id), src: "ntsDcs" })),
);

// 받아 둔 예규 본문 속 인용 표기("서면-2022-부동산-5663, 2023.3.8." · "대법원 2010.1.14. 선고 2007두23200 판결" …)
const DATE = String.raw`(?:[\s,(]+\d{4}\s?[.\-/년]\s?\d{1,2}\s?[.\-/월]\s?\d{1,2}\s?[.일]?\)?)?`;
const CITES: [string, RegExp][] = [
  ["예규 새 번호", new RegExp(String.raw`(?<![가-힣\w-])(?:서면|사전|기준)-\d{4}-[가-힣A-Za-z0-9]{1,12}-\d{1,6}(?:\[[^\]]*\])?${DATE}`, "g")],
  ["판례", new RegExp(String.raw`(?:(?:대법원|헌법재판소|[가-힣]{1,8}(?:법원|고법|지법))\s*)?(?:\d{4}\s?\.\s?\d{1,2}\s?\.\s?\d{1,2}\.?\s*)?(?:선고\s*)?(?<![\d가-힣])\d{2,4}\s?(?:두|누|구합|구단|다|헌바|헌마|헌가)\s?\d{1,7}(?:\s*(?:판결|결정))?${DATE}`, "g")],
  ["재결례", new RegExp(String.raw`(?:조심|국심|조세심판원|국세심판원)\s?-?\d{4}-?[가-힣]{1,2}-?\d{1,5}${DATE}`, "g")],
  ["줄표 사건번호", new RegExp(String.raw`(?:대법원|[가-힣]{2,8}법원|조심|국심)-\d{2,4}-[가-힣]{1,3}-\d{1,7}${DATE}`, "g")],
  ["심사례", new RegExp(String.raw`(?:심사|이의|적부)-?[가-힣]{1,4}-?\s?\d{4}-\d{1,5}${DATE}`, "g")],
];
const cite = new Map<string, { n: number; keyword: string[] }>();
let bodies = 0;
for (const id of gistIndex().keys()) {
  const b = readNtsBody(id);
  if (!b) continue;
  bodies++;
  const text = `${b.answer}\n${b.full}`.replace(/\s+/g, " ");
  for (const [name, re] of CITES) {
    const c = cite.get(name) ?? { n: 0, keyword: [] };
    cite.set(name, c);
    for (const m of text.matchAll(re)) {
      const s = m[0].trim().replace(/^[,(]+|,+$/g, "");
      c.n++;
      if (parse(s).kind !== "case") c.keyword.push(s);
    }
  }
}
console.log(`예규 본문 ${bodies}건 속 인용:`);
for (const [name, c] of cite) {
  if (c.keyword.length) failed = true;
  console.log(`  ${name}: ${c.n}건 · 키워드로 빠짐 ${c.keyword.length}${c.keyword.length ? ` (예: ${c.keyword.slice(0, 6).join(" | ")})` : ""}`);
}
process.exit(failed ? 1 : 0);
