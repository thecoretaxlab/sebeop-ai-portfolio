// 이용 기록 요약: DATA_DIR/events의 한 달치를 읽어 집계 파일과 주간 요약 글을 쓴다(docs/이용기록.md 환류 표).
//
// 사용: node --env-file-if-exists=.env scripts/digest-events.ts [--month=YYYY-MM]   (기본: 이번 달, 한국 시간)
// 쓰는 것: DATA_DIR/stats/{articles,misses,calc,compare,ask,doc-demand,feedback}.json(writeFileAtomic — 화면이 읽는 동안 반쪽이 보이지 않게)
//          DATA_DIR/digest/YYYY-Www.md(ISO 주, 한국 시간). 같은 주 파일이 이미 있고 사람이 "## 다음에 만들 것" 절을 채웠으면 그 절은 지킨다.
// 실패하면 종료 코드 1, 예외 스택 대신 한 줄 메시지. 자료 · API를 부르지 않는다(0원).
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../src/corpus/atomicWrite.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { createEvents, kstMonth, type UsageEvent } from "../src/web/events.ts";
import { buildInsights, DIGEST_LAST_HEADING, DIGEST_PLACEHOLDER, digestMarkdown } from "../src/web/insights.ts";

const MONTH = /^\d{4}-\d{2}$/;

/** 한국 달의 처음 · 끝(UTC ISO) — readEvents의 from · to */
function monthRangeUtc(month: string): [string, string] {
  const [y, m] = month.split("-").map(Number);
  const start = Date.UTC(y, m - 1, 1) - 9 * 3600_000;
  const end = Date.UTC(y, m, 1) - 9 * 3600_000 - 1;
  return [new Date(start).toISOString(), new Date(end).toISOString()];
}

/** ISO 주 "YYYY-Www"(d는 한국 시간으로 옮긴 날짜) */
function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `${y}-W${String(week).padStart(2, "0")}`;
}

/** 이미 있는 요약 글에서 사람이 채운 마지막 절(자리표시가 아니면)을 꺼낸다 */
function keptTail(existing: string | undefined): string | undefined {
  if (!existing) return undefined;
  const at = existing.indexOf(`\n${DIGEST_LAST_HEADING}\n`);
  if (at < 0) return undefined;
  const tail = existing.slice(at + 1);
  const body = tail.slice(DIGEST_LAST_HEADING.length).trim();
  return body && body !== DIGEST_PLACEHOLDER ? tail : undefined;
}

async function main(): Promise<void> {
  const arg = process.argv.find((a) => a.startsWith("--month="));
  const month = arg ? arg.slice("--month=".length) : kstMonth(new Date());
  if (!MONTH.test(month)) throw new Error(`--month은 YYYY-MM 모양이어야 합니다: ${month}`);

  const store = createEvents({ dir: DATA_DIR, syncedAt: () => "", onError: (e) => console.error(`[digest] 읽기 오류: ${(e as Error)?.message ?? e}`) });
  const [from, to] = monthRangeUtc(month);
  const events: UsageEvent[] = [];
  for await (const ev of store.readEvents({ from, to })) if (kstMonth(new Date(ev.at)) === month) events.push(ev);

  let textOldest: string | null = null;
  const textDir = path.join(DATA_DIR, "events-text");
  if (existsSync(textDir)) {
    const months = (await readdir(textDir)).map((n) => /^(\d{4}-\d{2})\.jsonl$/.exec(n)?.[1]).filter((m): m is string => !!m).sort();
    textOldest = months[0] ?? null;
  }

  const i = buildInsights(events, { month, eventsFailed: store.failed(), textOldest });
  const generatedAt = new Date().toISOString();
  const statsDir = path.join(DATA_DIR, "stats");
  await mkdir(statsDir, { recursive: true });
  const files: Record<string, unknown> = {
    articles: { month, generatedAt, items: i.articles },
    misses: { month, generatedAt, ...i.misses },
    calc: { month, generatedAt, byCalc: i.calc },
    compare: { month, generatedAt, ...i.compare },
    ask: { month, generatedAt, byModel: i.ask },
    "doc-demand": { month, generatedAt, items: i.docDemand },
    feedback: { month, generatedAt, ...i.feedback, counts: i.counts, retention: i.retention },
  };
  for (const [name, body] of Object.entries(files)) await writeFileAtomic(path.join(statsDir, `${name}.json`), JSON.stringify(body, null, 2) + "\n");

  const digestDir = path.join(DATA_DIR, "digest");
  await mkdir(digestDir, { recursive: true });
  const week = isoWeek(new Date(Date.now() + 9 * 3600_000));
  const file = path.join(digestDir, `${week}.md`);
  let md = digestMarkdown(i, `이용 기록 요약 — ${month} (${week}, 사건 ${events.length}건)`);
  const kept = keptTail(existsSync(file) ? await readFile(file, "utf8") : undefined);
  if (kept) md = md.slice(0, md.indexOf(`\n${DIGEST_LAST_HEADING}\n`) + 1) + kept;
  await writeFileAtomic(file, md.endsWith("\n") ? md : md + "\n");

  console.log(`[digest] ${month}: 사건 ${events.length}건 · 확인할 수 없음 ${Object.values(i.misses.byReason).reduce((a, b) => a + b, 0)}건 · 검수 큐 ${i.feedback.queue.length}건 → ${statsDir} (7개) · ${file}`);
}

main().catch((e) => {
  console.error(`[digest] 실패: ${(e as Error)?.message ?? e}`);
  process.exitCode = 1;
});
