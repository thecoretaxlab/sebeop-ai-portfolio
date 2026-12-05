// 평가 실행: 같은 질문을 (1) 우리 도구(Opus 5 + 조문 · 부칙 조회)와 (2) baseline(Fable 5.1, 도구 없이 질문만)에 묻고,
// 답변 · 비용 · 도구 호출 · "확인할 수 없음" · 인용 대조 결과를 eval/runs/<시각>/ 에 남긴다.
//
// 사용: npm run eval                    전체 문항
//       npm run eval -- --ids=6,9       일부 문항
//       npm run eval -- --only=system   한쪽만
//       npm run eval -- --file=비교문항.csv   다른 문항 파일
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { recordUsage } from "../src/ai/budget.ts";
import { aiGate } from "../src/ai/search.ts";
import { answer, type AnswerResult } from "../src/answer/answer.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { MODELS, PROMPT_VERSION } from "../src/answer/config.ts";
import { loadCorpus } from "../src/corpus/corpus.ts";
import { checkCaseNumbers, type CaseCheck } from "../src/eval/caseNumbers.ts";
import { checkCitations, type CitationCheck } from "../src/eval/citations.ts";
import { parseCsvRecords } from "../src/eval/csv.ts";
import { loadPrecedentDeps, precedentChecks, unverifiedStats, unverifiedToolGaps } from "../src/web/ask.ts";
import { askClaude, hasApiKey } from "../src/ai/ask.ts";
import { postVerifySummary, verifyPrecedents, type PostVerifyResult } from "../src/answer/postcheck.ts";

const args = process.argv.slice(2);
const opt = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const ids = opt("ids")?.split(",").map((s) => s.trim());
const only = opt("only") as "system" | "baseline" | undefined;
const file = opt("file") ?? "평가문항.csv"; // eval/ 아래 파일명. 예: --file=비교문항.csv

if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.error("ANTHROPIC_API_KEY가 없습니다. .env에 넣어주세요.");
  process.exit(1);
}

const questions = parseCsvRecords(await readFile(path.join("eval", file), "utf8")).filter(
  (q) => q.번호 !== "0" && (!ids || ids.includes(q.번호)),
);

// --model=deep 이면 우리 도구도 심층 모델(Fable 5.1)로 돌린다(고난도 논점)
const systemModel = opt("model") === "deep" ? MODELS.deep : MODELS.default;

const VARIANTS = [
  { key: "system", label: `우리 도구 (${systemModel} + 조문 · 부칙 · 자료 조회)`, model: systemModel, grounded: true },
  { key: "baseline", label: `baseline (${MODELS.deep}, 도구 없이)`, model: MODELS.deep, grounded: false },
] as const;

function prompt(q: Record<string, string>): string {
  return [q.질문, q.사실관계 && `사실관계: ${q.사실관계}`, q.기준일 && `기준일: ${q.기준일}`].filter(Boolean).join("\n\n");
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/^(\d{8})/, "$1-");
// 같은 분에 모델만 바꿔 돌려도 폴더가 겹치지 않게
const outDir = path.join("eval", "runs", opt("model") === "deep" ? `${stamp}-deep` : stamp);
await mkdir(outDir, { recursive: true });
const { syncedAt } = loadCorpus();

interface Row {
  id: string;
  variant: string;
  result?: AnswerResult;
  citations?: CitationCheck[];
  cases?: CaseCheck[];
  /** '확인하지 못함'이라 적었는데 그 종류의 도구를 안 부른 것(src/web/ask.ts unverifiedToolGaps) */
  toolGaps?: string[];
  /** 선례: 열 수 있었는데 안 연 것 · '미확인'이라 적은 것 · 그중 열 수 있었던 것(lessons 46 — 마지막은 0이어야 한다) */
  precedents?: { couldOpen: number; saidUnverified: number; saidButCouldOpen: number };
  /** 열지 않은 선례를 코드가 열어 작은 모델이 대조한 결과(src/answer/postcheck.ts) */
  postVerify?: PostVerifyResult;
  error?: string;
}
const rows: Row[] = [];

for (const q of questions) {
  // 기준일 칸에 설명이 붙어 있을 수 있다("2021-10-21 (토지 취득일) · 2018-03-09 (…)") — 대조에는 첫 날짜만, 모델에는 칸 그대로(prompt)
  const asOf = q.기준일?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? syncedAt;
  for (const v of VARIANTS) {
    if (only && only !== v.key) continue;
    process.stdout.write(`${q.번호}번 ${v.key} … `);
    try {
      // 단순 확인 문항은 사고 깊이를 낮춘다(비용). 두 변형에 똑같이 적용해 비교가 기울지 않게 한다.
      const effort = (q["유형(단순/논점/계산)"] ?? "").includes("단순") ? "medium" : "high";
      // AI 검색과 같은 월 한도를 쓴다(사용자 결정 2026-09-30): 넘었으면 돌리지 않는다
      const blocked = aiGate();
      if (blocked?.reason === "over_budget") throw new Error(blocked.message);
      // 고난도 논점은 조문 · 부칙 · 예규 · 선례를 여러 번 오가며 읽는다 — 왕복 상한을 넉넉히(상한일 뿐, 쓴 만큼만 든다)
      // 왕복마다 바로 적는다 — 도중에 실패(API 요금 잔액 부족 등)해도 그때까지 쓴 비용이 남게(2026-10-06: 6분 돌다 실패한 실행의 비용이 기록되지 않았다). 끝에 합계와 맞춘다.
      let recorded = 0;
      const onTurn = async (t: { model: string; input: number; output: number; usd: number; estimated?: boolean }) => {
        if (!(t.usd > 1e-9)) return;
        await recordUsage(DATA_DIR, { at: new Date().toISOString(), kind: `answer-${v.key}`, model: t.model, input: t.input, output: t.output, usd: Number(t.usd.toFixed(6)), ...(t.estimated && { estimated: true }) });
        recorded += t.usd;
      };
      const result = await answer(prompt(q), { model: v.model, grounded: v.grounded, effort, maxTurns: 45, onTurn });
      const rest = result.costUsd - recorded;
      if (rest > 1e-6) await recordUsage(DATA_DIR, { at: new Date().toISOString(), kind: `answer-${v.key}`, model: v.model, input: 0, output: 0, usd: Number(rest.toFixed(6)) });
      const citations = await checkCitations(result.text, asOf);
      const cases = checkCaseNumbers(result.text);
      // '확인하지 못함'이라 적었는데 그 종류의 도구를 안 부른 것(CLAUDE.md 9 — 0이어야 한다)
      const toolGaps = unverifiedToolGaps(result.text, result.toolCalls, [...loadCorpus().byName.keys()]);
      // 선례마다 원문을 열었는가 · 열 수 있었는가 · '미확인'이라 적었는가(lessons 46)
      const checks = precedentChecks(result.text, result.toolCalls, await loadPrecedentDeps());
      const precedents = unverifiedStats(checks);
      // 열지 않았지만 원문이 있는 선례는 코드가 열어 작은 모델이 답의 문장과 대조한다(비용 수십 원). 도구를 쓴 변형에만.
      let postVerify: PostVerifyResult | undefined;
      if (v.grounded && hasApiKey()) {
        const targets = checks.filter((c) => !c.opened && c.couldOpen).map((c) => ({ cited: c.cited, ref: c.couldOpen! }));
        if (targets.length) {
          postVerify = await verifyPrecedents(result.text, targets, { ask: askClaude });
          if (postVerify.usage) await recordUsage(DATA_DIR, { at: new Date().toISOString(), kind: `postcheck-${v.key}`, model: postVerify.usage.model, input: postVerify.usage.input, output: postVerify.usage.output, usd: Number(postVerify.usage.usd.toFixed(6)) });
        }
      }
      rows.push({ id: q.번호, variant: v.key, result, citations, cases, toolGaps, precedents, postVerify });
      const file = path.join(outDir, `q${q.번호.padStart(2, "0")}.${v.key}.md`);
      await writeFile(
        file,
        [
          `# ${q.번호}번 — ${v.label}`,
          `> ${prompt(q).replaceAll("\n", "\n> ")}`,
          result.text,
          "---",
          `모델 ${result.servedBy.join(", ")}${result.fallbackRan ? " (폴백)" : ""} · $${result.costUsd.toFixed(3)} · ${(result.durationMs / 1000).toFixed(0)}초 · 도구 ${result.toolCalls.length}회`,
          ...result.toolCalls.map((c) => `- ${c.name}(${Object.values(c.input).filter((v) => v != null).map(String).join(", ")}) → ${c.status}${c.chars ? ` ${c.chars.toLocaleString()}자` : ""}${c.reason ? ` [${c.reason}] ${c.message}` : ""}`),
          "",
          "도구로 확인하지 않고 '확인하지 못함'이라 적은 것:",
          ...(toolGaps.length ? toolGaps.map((g) => `- ${g}`) : ["- 없음"]),
          "",
          `선례: 열 수 있었는데 안 연 것 ${precedents.couldOpen}건 · 답이 '미확인'이라 적은 것 ${precedents.saidUnverified}건 · 그중 열 수 있었던 것 ${precedents.saidButCouldOpen}건(0이어야 한다)`,
          ...(postVerify
            ? [
                "",
                postVerifySummary(postVerify) + ":",
                ...postVerify.items.map((i) => `- ${i.status} ${i.cited}${i.docDate ? ` (${i.docDate})` : ""}${i.note ? ` — ${i.note}` : ""}${i.quote ? ` 「${i.quote}」` : ""}`),
              ]
            : []),
          "",
          "인용 대조:",
          ...citations.map((c) => `- ${c.cited} → ${c.status}${c.note ? ` (${c.note})` : ""}`),
          "",
          "사건번호 대조:",
          ...cases.map((c) => `- ${c.kind} ${c.cited} → ${c.status}${c.date ? ` (${c.date} ${c.title?.slice(0, 40)})` : ""}`),
        ].join("\n\n"),
        "utf8",
      );
      const bad = citations.filter((c) => c.status === "missing").length;
      const fake = cases.filter((c) => c.status === "not_found").length;
      console.log(`$${result.costUsd.toFixed(3)}, 도구 ${result.toolCalls.length}회, 인용 ${citations.length}건(원문에 없음 ${bad}), 사건번호 ${cases.length}건(목록에 없음 ${fake})`);
    } catch (e) {
      rows.push({ id: q.번호, variant: v.key, error: (e as Error).message });
      console.log(`실패: ${(e as Error).message}`);
    }
  }
}

// ── 요약 ──────────────────────────────────────────────────────────
const count = (cs: CitationCheck[] | undefined, s: CitationCheck["status"]) => cs?.filter((c) => c.status === s).length ?? 0;
const lines = [
  `# 평가 실행 ${stamp}`,
  `프롬프트 ${PROMPT_VERSION} · 코퍼스 수집일 ${syncedAt}`,
  "",
  "| 문항 | 변형 | 비용 | 도구 호출 | 확인 불가 | 인용 ok | 다른 시점 시행본 | 원문에 없음 | 대조 불가 |",
  "|---|---|---|---|---|---|---|---|---|",
  ...rows.map((r) =>
    r.error
      ? `| ${r.id} | ${r.variant} | 실패: ${r.error} ||||||| `
      : `| ${r.id} | ${r.variant} | $${r.result!.costUsd.toFixed(3)} | ${r.result!.toolCalls.length} | ${
          r.result!.toolCalls.filter((c) => c.status === "not_available").length
        } | ${count(r.citations, "ok") + count(r.citations, "ok_latest")} | ${count(r.citations, "ok_past")} | ${count(r.citations, "missing")} | ${count(r.citations, "unverifiable")} |`,
  ),
  "",
  `합계 비용 $${rows.reduce((s, r) => s + (r.result?.costUsd ?? 0), 0).toFixed(2)}`,
  "",
  "## 도구별 결과 글자 수 (왕복마다 다시 읽히는 양 — 비용을 줄일 자리)",
  ...rows
    .filter((r) => r.result)
    .map((r) => {
      const by = new Map<string, { n: number; chars: number }>();
      for (const c of r.result!.toolCalls) {
        const e = by.get(c.name) ?? { n: 0, chars: 0 };
        e.n++;
        e.chars += c.chars ?? 0;
        by.set(c.name, e);
      }
      const total = [...by.values()].reduce((s, e) => s + e.chars, 0);
      return `- ${r.id}번 ${r.variant}: 합계 ${total.toLocaleString()}자 — ${[...by]
        .sort((a, b) => b[1].chars - a[1].chars)
        .map(([name, e]) => `${name} ${e.n}회 ${e.chars.toLocaleString()}자`)
        .join(" · ")}`;
    }),
  "",
  "## 도구로 확인하지 않고 '확인하지 못함'이라 적은 것 (0이어야 한다)",
  ...rows.flatMap((r) => (r.toolGaps ?? []).map((g) => `- ${r.id}번 ${r.variant}: ${g}`)),
  ...(rows.every((r) => !(r.toolGaps ?? []).length) ? ["- 없음"] : []),
  "",
  "## 선례 원문 열기 (lessons 46 — '미확인'이라 적었는데 열 수 있었던 것은 0이어야 한다)",
  ...rows
    .filter((r) => r.precedents)
    .map((r) => `- ${r.id}번 ${r.variant}: 열 수 있었는데 안 연 것 ${r.precedents!.couldOpen}건 · '미확인'이라 적은 것 ${r.precedents!.saidUnverified}건 · 그중 열 수 있었던 것 **${r.precedents!.saidButCouldOpen}건**`),
  "",
  "## 선례 사후 확인 (열지 않은 선례를 코드가 열어 작은 모델이 답의 문장과 대조 — 불일치는 답을 쓰기 전에 사람이 본다)",
  ...rows.filter((r) => r.postVerify).map((r) => `- ${r.id}번 ${r.variant}: ${postVerifySummary(r.postVerify)}${r.postVerify!.items.filter((i) => i.status === "불일치").map((i) => `\n  - 불일치 ${i.cited}: ${i.note ?? ""}${i.quote ? ` 「${i.quote}」` : ""}`).join("")}`),
  ...(rows.some((r) => r.postVerify) ? [] : ["- (대상 없음 또는 열쇠 없음)"]),
  "",
  "## 확인할 수 없음 (줄여야 할 결함 — CLAUDE.md 9)",
  ...rows.flatMap((r) =>
    (r.result?.toolCalls ?? [])
      .filter((c) => c.status !== "found")
      .map((c) => `- ${r.id}번 ${c.name}(${Object.values(c.input).filter((v) => v != null).map(String).join(", ")}) [${c.reason ?? c.status}] ${c.message ?? ""}`),
  ),
];
await writeFile(path.join(outDir, "report.md"), lines.join("\n") + "\n", "utf8");
await writeFile(path.join(outDir, "results.json"), JSON.stringify({ stamp, promptVersion: PROMPT_VERSION, syncedAt, rows }, null, 2), "utf8");
console.log(`\n결과: ${outDir}`);
