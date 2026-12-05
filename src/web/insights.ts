// 이용 기록 집계(순수 함수 — 파일 I/O 없음): 사건 목록 → 숫자(Insights) → 주간 요약 글(digestMarkdown).
//
// 집계가 가리키는 곳(docs/사업화-방향.md 2절의 다섯 층 · docs/이용기록.md 환류 표):
//  - 많이 본 조문 → 요건표 · 점검표를 먼저 만들 조문      - 확인할 수 없음의 원인 열쇠 → 수집 범위 · 약칭 · 표기 해석 수정(CLAUDE.md 9)
//  - 계산기에 빠진 입력 → 입력 화면 · 판단 도움말          - 비교의 합계 없음 · 섞임 → 비교표가 못 다루는 경우
//  - 질문 모드의 인용 결함 · 피드백 → 프롬프트 · 검사       - 예규 본문 수요 → 밤에 채울 순서
//  - 검수 큐 → 세무사가 볼 것(wrong 먼저)                   - 보존 · 가림 점검 → 운영 점검표
// 사건의 뜻(payload 열쇠)은 docs/이용기록.md의 열 사전을 따른다. 세법 논리는 여기 없다 — 숫자만 센다.
import { kstMonth, type UsageEvent } from "./events.ts";

export interface Insights {
  articles: { label: string; n: number; asOfYears: Record<string, number> }[];
  misses: {
    byReason: Record<string, number>;
    /** 사건 종류(검색의 부분 미스는 "search/부분") */
    byApi: Record<string, number>;
    per100Searches: number | null;
    causeKeys: { key: string; n: number; first: string; last: string }[];
  };
  calc: Record<string, { found: number; distinct: number; invalidFields: Record<string, number>; unsupported: Record<string, number>; byAsOfYear: Record<string, number> }>;
  compare: { byPreset: Record<string, { n: number; nullTotalRate: number; mixedRate: number }> };
  ask: Record<string, { n: number; avgCostUsd: number; citationsBadRate: number; usefulRate: number; wrongRate: number }>;
  docDemand: { src: string; id: string; n: number; lastAt: string }[];
  feedback: { queue: { targetKind: string; target: string; why: string; at: string; verdict: "wrong" | "unsure" }[]; verdicts: Record<string, number>; minutesThisMonth: number };
  retention: { textOldest: string | null; eventsFailed: number; /** 자유 글을 남긴 사건 수(가림 점검의 표본 크기) */ textStored: number };
  counts: Record<string, number>;
}

const inc = (rec: Record<string, number>, key: string, by = 1) => {
  rec[key] = (rec[key] ?? 0) + by;
};
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const year = (asOf: string | undefined) => (asOf && /^\d{4}/.test(asOf) ? asOf.slice(0, 4) : undefined);
const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 1000 : 0);
const TOP = 50;

/** 피드백 · 검수가 가리키는 대상(질문은 askId, 그 밖은 link.target) */
const targetOf = (ev: UsageEvent) => str(ev.link?.target) ?? str(ev.link?.askId);

export function buildInsights(events: UsageEvent[], opts: { month?: string; eventsFailed?: number; textOldest?: string | null } = {}): Insights {
  const month = opts.month ?? kstMonth(new Date());
  const counts: Record<string, number> = {};

  const articles = new Map<string, { n: number; asOfYears: Record<string, number> }>();
  const byReason: Record<string, number> = {};
  const byApi: Record<string, number> = {};
  const causes = new Map<string, { n: number; first: string; last: string }>();
  let missTotal = 0;
  const calc: Insights["calc"] = {};
  const calcInputs = new Map<string, Set<string>>();
  const compare = new Map<string, { n: number; nullTotal: number; mixed: number }>();
  const ask = new Map<string, { n: number; cost: number; bad: number; useful: Set<string>; wrong: Set<string> }>();
  const askModel = new Map<string, string>(); // askId → 모델
  const askFeedback: { askId: string; verdict: string }[] = [];
  const docs = new Map<string, { src: string; id: string; n: number; lastAt: string }>();
  const verdicts: Record<string, number> = {};
  const reviewed = new Map<string, { at: string; closed: boolean }>();
  const queue = new Map<string, Insights["feedback"]["queue"][number]>();
  let minutes = 0;
  let textStored = 0;

  for (const ev of events) {
    inc(counts, ev.kind);
    if (ev.text?.stored) textStored++;
    const p = ev.payload ?? {};
    const o = ev.outcome ?? { status: "error" as const };

    // 확인할 수 없음: 사건 전체가 not_available이거나, 찾았어도 일부(outcome.misses)가 빠진 것
    const misses: { reason: string; part?: string }[] = [];
    if (o.status === "not_available") misses.push({ reason: o.reason ?? "unknown" });
    for (const m of o.misses ?? []) misses.push({ reason: m.reason || "unknown", part: m.part });
    for (const m of misses) {
      missTotal++;
      inc(byReason, m.reason);
      const api = m.part ? `${ev.kind}/${m.part}` : ev.kind;
      inc(byApi, api);
      const key =
        ev.kind === "calc"
          ? `calc|${str(p.calc) ?? "?"}|${m.reason}|${(o.fields ?? []).join(",")}`
          : `${api}|${m.reason}|${ev.ref?.law ?? ""}|${ev.ref?.article ?? ""}|${year(ev.asOf) ?? ""}`;
      const c = causes.get(key);
      if (c) {
        c.n++;
        if (ev.at < c.first) c.first = ev.at;
        if (ev.at > c.last) c.last = ev.at;
      } else causes.set(key, { n: 1, first: ev.at, last: ev.at });
    }

    switch (ev.kind) {
      case "article_view": {
        if (o.status !== "found") break;
        const label = str(ev.ref?.label) ?? [ev.ref?.law, ev.ref?.article].filter(Boolean).join(" ");
        if (!label) break;
        const a = articles.get(label) ?? { n: 0, asOfYears: {} };
        a.n++;
        inc(a.asOfYears, year(ev.asOf) ?? "없음");
        articles.set(label, a);
        break;
      }
      case "calc": {
        const name = str(p.calc) ?? "?";
        const c = (calc[name] ??= { found: 0, distinct: 0, invalidFields: {}, unsupported: {}, byAsOfYear: {} });
        if (o.status === "found") c.found++;
        const h = str(p.inputHash);
        if (h) {
          const set = calcInputs.get(name) ?? new Set<string>();
          set.add(h);
          calcInputs.set(name, set);
        }
        const y = year(ev.asOf);
        if (y) inc(c.byAsOfYear, y);
        if (o.status === "not_available") {
          if (o.reason === "invalid_input") for (const f of o.fields ?? []) inc(c.invalidFields, f);
          else inc(c.unsupported, (o.fields ?? []).join(",") || (o.message ?? "").slice(0, 60) || o.reason || "unknown");
        }
        break;
      }
      case "compare": {
        const preset = str(p.preset) ?? "?";
        const c = compare.get(preset) ?? { n: 0, nullTotal: 0, mixed: 0 };
        c.n++;
        if (p.nullTotal === true || (num(p.nullTotals) ?? 0) > 0) c.nullTotal++;
        if (p.mixed === true) c.mixed++;
        compare.set(preset, c);
        break;
      }
      case "ask": {
        const model = str(ev.meta?.model) ?? str(p.model) ?? "?";
        const a = ask.get(model) ?? { n: 0, cost: 0, bad: 0, useful: new Set<string>(), wrong: new Set<string>() };
        a.n++;
        a.cost += num(p.costUsd) ?? 0;
        if ((num(p.citationsBad) ?? 0) > 0) a.bad++;
        ask.set(model, a);
        const askId = str(ev.link?.askId) ?? str(ev.link?.target);
        if (askId) askModel.set(askId, model);
        break;
      }
      case "doc_view": {
        const src = str(ev.ref?.src);
        const id = str(ev.ref?.id);
        if (!src || !id) break;
        // 본문 수요: 열었는데 본문이 없었거나(hasBody:false), 못 찾았거나, 일부가 빠진 것
        if (!(p.hasBody === false || o.status !== "found" || (o.misses?.length ?? 0) > 0)) break;
        const k = `${src}:${id}`;
        const d = docs.get(k) ?? { src, id, n: 0, lastAt: ev.at };
        d.n++;
        if (ev.at > d.lastAt) d.lastAt = ev.at;
        docs.set(k, d);
        break;
      }
      case "feedback": {
        const verdict = str(p.verdict) ?? "none";
        inc(verdicts, verdict);
        const target = targetOf(ev);
        if (!target) break;
        if (ev.link?.targetKind === "ask" || ev.link?.askId) askFeedback.push({ askId: str(ev.link?.askId) ?? target, verdict });
        if (verdict !== "wrong" && verdict !== "unsure") break;
        const prev = queue.get(target);
        // wrong이 unsure보다 앞, 같은 판정이면 최근 것
        if (!prev || (prev.verdict === "unsure" && verdict === "wrong") || (prev.verdict === verdict && ev.at > prev.at)) {
          queue.set(target, { targetKind: ev.link?.targetKind ?? "event", target, why: str(p.why) ?? str(p.reason) ?? verdict, at: ev.at, verdict });
        }
        break;
      }
      case "review": {
        const target = targetOf(ev);
        if (target && (!reviewed.has(target) || ev.at >= reviewed.get(target)!.at))
          reviewed.set(target, { at: ev.at, closed: !["pending", "needs_fix"].includes(String(p.verdict ?? "")) });
        if (kstMonth(new Date(ev.at)) === month) minutes += num(p.minutes) ?? 0;
        break;
      }
      default:
        break;
    }
  }

  for (const [name, set] of calcInputs) if (calc[name]) calc[name].distinct = set.size;
  for (const f of askFeedback) {
    const a = ask.get(askModel.get(f.askId) ?? "");
    if (!a) continue;
    if (f.verdict === "useful") a.useful.add(f.askId);
    if (f.verdict === "wrong") a.wrong.add(f.askId);
  }

  const searches = counts.search ?? 0;
  return {
    articles: [...articles]
      .map(([label, a]) => ({ label, n: a.n, asOfYears: a.asOfYears }))
      .sort((x, y) => y.n - x.n || x.label.localeCompare(y.label, "ko"))
      .slice(0, TOP),
    misses: {
      byReason,
      byApi,
      per100Searches: searches > 0 ? Math.round((missTotal / searches) * 1000) / 10 : null,
      causeKeys: [...causes]
        .map(([key, c]) => ({ key, ...c }))
        .sort((x, y) => y.n - x.n || y.last.localeCompare(x.last))
        .slice(0, TOP),
    },
    calc,
    compare: { byPreset: Object.fromEntries([...compare].map(([k, c]) => [k, { n: c.n, nullTotalRate: rate(c.nullTotal, c.n), mixedRate: rate(c.mixed, c.n) }])) },
    ask: Object.fromEntries(
      [...ask].map(([k, a]) => [k, { n: a.n, avgCostUsd: a.n ? Math.round((a.cost / a.n) * 1000) / 1000 : 0, citationsBadRate: rate(a.bad, a.n), usefulRate: rate(a.useful.size, a.n), wrongRate: rate(a.wrong.size, a.n) }]),
    ),
    docDemand: [...docs.values()].sort((x, y) => y.n - x.n || y.lastAt.localeCompare(x.lastAt)).slice(0, TOP),
    feedback: {
      queue: [...queue.values()]
        .filter((q) => !reviewed.get(q.target)?.closed)
        .sort((x, y) => (x.verdict === y.verdict ? y.at.localeCompare(x.at) : x.verdict === "wrong" ? -1 : 1)),
      verdicts,
      minutesThisMonth: minutes,
    },
    retention: { textOldest: opts.textOldest ?? null, eventsFailed: opts.eventsFailed ?? 0, textStored },
    counts,
  };
}

// ── 주간 요약 글 ─────────────────────────────────────────────────

const NONE = "- (기록 없음)";
const QUEUE_MAX = 10;
const pct = (r: number) => `${Math.round(r * 100)}%`;
const day = (iso: string) => iso.slice(0, 10);
/** {a:3,b:1} → "a 3 · b 1"(큰 것부터) */
const pairs = (rec: Record<string, number>, max = 8) => {
  const es = Object.entries(rec).sort((x, y) => y[1] - x[1]);
  return es.length ? es.slice(0, max).map(([k, n]) => `${k} ${n}`).join(" · ") + (es.length > max ? ` · (${es.length - max}개 더)` : "") : "없음";
};
const PLACEHOLDER = "- (사람이 채운다: 위의 원인 열쇠 · 빠진 입력 · 본문 수요 · 검수 큐 중 이번 주에 고칠 것 1~3개와 담당)";

export function digestMarkdown(i: Insights, title: string): string {
  const out: string[] = [`# ${title}`, "", `사건 ${Object.values(i.counts).reduce((a, b) => a + b, 0)}건 — ${pairs(i.counts, 12)}`, ""];
  const section = (h: string, body: string[]) => out.push(`## ${h}`, "", ...(body.length ? body : [NONE]), "");

  section(
    "많이 본 조문",
    i.articles.length ? ["| 조문 | 횟수 | 기준일 연도 |", "|---|---|---|", ...i.articles.slice(0, 10).map((a) => `| ${a.label} | ${a.n} | ${pairs(a.asOfYears, 4)} |`)] : [],
  );

  const miss: string[] = [];
  const missTotal = Object.values(i.misses.byReason).reduce((a, b) => a + b, 0);
  if (missTotal || i.misses.per100Searches !== null) {
    miss.push(`- 모두 ${missTotal}건${i.misses.per100Searches === null ? "(검색 기록 없음)" : ` — 검색 100건당 ${i.misses.per100Searches}건`}`);
    miss.push(`- 이유별: ${pairs(i.misses.byReason)}`, `- 종류별: ${pairs(i.misses.byApi)}`);
    if (i.misses.causeKeys.length) {
      miss.push("", "원인 열쇠(종류|이유|법령|조문|기준일 연도, 계산기는 calc|계산기|이유|빠진 입력) 상위 10:", "", "| 열쇠 | 건수 | 처음 | 마지막 |", "|---|---|---|---|");
      for (const c of i.misses.causeKeys.slice(0, 10)) miss.push(`| \`${c.key}\` | ${c.n} | ${day(c.first)} | ${day(c.last)} |`);
    }
  }
  section("확인할 수 없음", miss);

  section(
    "계산기",
    Object.entries(i.calc).map(([name, c]) => `- **${name}**: 계산 ${c.found}건(서로 다른 입력 ${c.distinct}) · 빠진 입력 상위: ${pairs(c.invalidFields, 5)} · 지원 안 함: ${pairs(c.unsupported, 5)} · 기준일 연도: ${pairs(c.byAsOfYear, 5)}`),
  );

  section(
    "비교",
    Object.entries(i.compare.byPreset).map(([preset, c]) => `- **${preset}**: ${c.n}건 · 합계 없음 ${pct(c.nullTotalRate)} · 섞임 ${pct(c.mixedRate)}`),
  );

  section(
    "질문 모드",
    Object.entries(i.ask).map(([model, a]) => `- **${model}**: ${a.n}건 · 평균 $${a.avgCostUsd} · 인용 결함 있는 답 ${pct(a.citationsBadRate)} · 유용 ${pct(a.usefulRate)} · 틀림 ${pct(a.wrongRate)}`),
  );

  section(
    "예규 본문 수요",
    i.docDemand.slice(0, 10).map((d) => `- ${d.src}:${d.id} — ${d.n}회, 마지막 ${day(d.lastAt)}`),
  );

  const q = i.feedback.queue;
  const queue: string[] = q.slice(0, QUEUE_MAX).map((x) => `- [${x.verdict}] ${x.targetKind} ${x.target} — ${x.why} (${day(x.at)})`);
  if (q.length > QUEUE_MAX) queue.push(`- (${q.length - QUEUE_MAX}건 더)`);
  queue.push("", `- 판정: ${pairs(i.feedback.verdicts)} · 이달 검수 시간: ${i.feedback.minutesThisMonth}분`);
  section("검수 큐", queue);

  section("보존", [
    `- 자유 글(events-text) 가장 오래된 달: ${i.retention.textOldest ?? "없음"} — 90일 지난 달은 rotateText가 지운다`,
    `- 기록 실패(failed): ${i.retention.eventsFailed}건 — 0이어야 한다`,
  ]);

  section("가림 점검", [
    `- 이달 자유 글 ${i.retention.textStored}건. 그중 10건(모두면 모두)을 무작위로 열어 \`[가림]\` 밖에 주민 · 전화 · 계좌 · 사업자번호 · 고객 이름이 남았는지 본다 — 남았으면 redact 사건을 적고 src/ai/mask.ts에 규칙을 더한다`,
    "- 결과: (사람이 적는다)",
  ]);

  section("다음에 만들 것", [PLACEHOLDER]);
  return out.join("\n");
}

/** 사람이 채우는 마지막 절의 자리표시 — 다시 만들 때 채운 글을 지키는 데 쓴다(scripts/digest-events.ts) */
export const DIGEST_PLACEHOLDER = PLACEHOLDER;
export const DIGEST_LAST_HEADING = "## 다음에 만들 것";
