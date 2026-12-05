// 평가 실행 결과(results.json) → 나란히 비교 페이지(HTML). 조문 · 사건번호 대조는 현재 대조기로 다시 돌린다(무료).
//
// 사용: node --env-file=.env scripts/build-compare.ts <실행ID[,실행ID…]> <출력.html> [문항파일]
//   여러 실행을 합친다. 같은 문항 · 변형은 뒤에 적은 실행에서 성공한 것이 이긴다.
//   예: node --env-file=.env scripts/build-compare.ts 20260920-0351,20260928-0412 eval/compare.html
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkCaseNumbers } from "../src/eval/caseNumbers.ts";
import { checkCitations } from "../src/eval/citations.ts";
import { parseCsvRecords } from "../src/eval/csv.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const [runArg, outArg, fileArg] = process.argv.slice(2);
if (!runArg || !outArg) {
  console.error("사용: build-compare.ts <실행ID[,실행ID…]> <출력.html> [문항파일=비교문항.csv]");
  process.exit(1);
}
const RUNS = runArg.split(",");
const TAIL = "근거 조문은 법령명·조·항·호와 그 조문의 시행일을 적고, 관련 재결례·판례가 있으면 사건번호와 결정일을 적어 주세요.";

const runs = RUNS.map((id) => ({ id, ...JSON.parse(readFileSync(path.join(ROOT, "eval", "runs", id, "results.json"), "utf8")) }));
const pick = new Map<string, any>();
for (const r of runs) {
  for (const row of r.rows) {
    const k = `${row.id}|${row.variant}`;
    if (row.result || !pick.has(k)) pick.set(k, { ...row, runId: r.id });
  }
}
const last = runs.at(-1)!;
const qs = parseCsvRecords(readFileSync(path.join(ROOT, "eval", fileArg ?? "비교문항.csv"), "utf8"));

const questions: any[] = [];
for (const q of qs) {
  const answers: any = {};
  for (const variant of ["system", "baseline"]) {
    const row = pick.get(`${q.번호}|${variant}`);
    if (!row) continue;
    if (!row.result) {
      answers[variant] = { failed: true, error: /credit balance/.test(row.error ?? "") ? "API 크레딧 부족으로 실행되지 않음" : String(row.error ?? "").slice(0, 160) };
      continue;
    }
    const r = row.result;
    const cites = await checkCitations(r.text, q.기준일 || last.syncedAt);
    const cases = checkCaseNumbers(r.text);
    answers[variant] = {
      text: r.text,
      model: r.servedBy.join(", "),
      cost: r.costUsd,
      seconds: Math.round(r.durationMs / 1000),
      chars: r.text.length,
      runId: row.runId,
      tools: r.toolCalls.map((c: any) => ({
        name: c.name,
        args: Object.values(c.input).filter((v) => v != null).map(String).join(", "),
        status: c.status,
        message: c.message,
      })),
      cites: cites.map((c) => ({ cited: c.cited, status: c.status, note: c.note })),
      cases: cases.map((c) => ({ cited: c.cited, kind: c.kind, status: c.status, date: c.date, title: c.title })),
    };
  }
  questions.push({
    id: q.번호,
    tier: q.단계,
    tax: q.세목,
    asOf: q.기준일,
    question: q.질문.replace(TAIL, "").trim(),
    expects: q.핵심쟁점,
    probes: q.진단포인트,
    answers,
  });
}

// 세무사 검수 요청(있으면 페이지 맨 위에 싣는다)
const reviewFile = path.join(ROOT, "eval", "검수요청.json");
let review: any = null;
try {
  review = JSON.parse(readFileSync(reviewFile, "utf8"));
} catch {}

const data = JSON.stringify({ run: RUNS.join(" + "), promptVersion: last.promptVersion, syncedAt: last.syncedAt, questions, review }).replace(/</g, "\\u003c");
const template = readFileSync(path.join(HERE, "compare.template.html"), "utf8");
// 치환 문자열의 $& · $' 같은 특수 패턴이 답변 본문에 들어 있어도 깨지지 않도록 함수로 넘긴다.
writeFileSync(outArg, template.replace("/*__DATA__*/null", () => data), "utf8");
console.log(`wrote ${outArg} (${Math.round(data.length / 1024)}KB, ${questions.length}문항)`);
