// 세무일정: 주요 신고 · 납부 기한을 날짜로 펼치고, 쉬는 날이면 다음 날로 미룬다(국세기본법 제5조).
//
// 기한마다 근거 조문과 "근거 문구"를 둔다. 보여줄 때 그 기한일에 시행 중인 조문에 근거 문구가 그대로 있는지 확인하고,
// 없으면(법이 바뀌었으면) 날짜를 조용히 내보내지 않고 verified=false로 표시한다(CLAUDE.md 3 · 8).
// 12월 결산 법인 · 일반 개인 기준이다. 지급명세서 · 간이지급명세서처럼 소득 종류 · 시기마다 기한이 갈리는 것은 넣지 않았다.
import { compact, normalizeDate } from "../corpus/corpus.ts";
import { getArticle } from "../corpus/lookup.ts";
import { extrasProblem, nextBusinessDay } from "./holidays.ts";

interface Rule {
  name: string;
  /** 기한이 있는 달들 */
  months: number[];
  /** 날짜. "last" = 그달 말일 */
  day: number | "last";
  /** 그 기한이 어느 기간분인지 */
  period?: (year: number, month: number) => string;
  law: string;
  article: string;
  /** 조문에 있어야 하는 문구(띄어쓰기 무시) */
  phrase: string;
}

const RULES: Rule[] = [
  {
    name: "원천세 신고 · 납부",
    months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    day: 10,
    period: (y, m) => `${m === 1 ? 12 : m - 1}월 징수분`,
    law: "소득세법",
    article: "제128조제1항",
    phrase: "징수일이 속하는 달의 다음 달 10일까지",
  },
  {
    name: "원천세 반기납부",
    months: [1, 7],
    day: 10,
    period: (y, m) => (m === 7 ? `${y}년 상반기분` : `${y - 1}년 하반기분`),
    law: "소득세법",
    article: "제128조제2항",
    phrase: "반기의 마지막 달의 다음 달 10일까지",
  },
  {
    name: "부가가치세 확정신고 · 납부",
    months: [1, 7],
    day: 25,
    period: (y, m) => (m === 7 ? `${y}년 제1기` : `${y - 1}년 제2기`),
    law: "부가가치세법",
    article: "제49조제1항",
    phrase: "과세기간이 끝난 후 25일",
  },
  {
    name: "부가가치세 예정신고 · 납부",
    months: [4, 10],
    day: 25,
    period: (y, m) => `${y}년 제${m === 4 ? 1 : 2}기 예정 (개인은 고지 납부)`,
    law: "부가가치세법",
    article: "제48조제1항",
    phrase: "끝난 후 25일 이내에 대통령령으로 정하는 바에 따라 각 예정신고기간",
  },
  {
    name: "사업장현황신고",
    months: [2],
    day: 10,
    period: (y) => `${y - 1}년 귀속 (면세 개인사업자)`,
    law: "소득세법",
    article: "제78조제1항",
    phrase: "다음 연도 2월 10일까지",
  },
  {
    name: "법인세 신고 · 납부",
    months: [3],
    day: "last",
    period: (y) => `${y - 1}년 12월 결산법인`,
    law: "법인세법",
    article: "제60조제1항",
    phrase: "종료일이 속하는 달의 말일부터 3개월",
  },
  {
    name: "법인세 신고 · 납부 (성실신고확인)",
    months: [4],
    day: "last",
    period: (y) => `${y - 1}년 12월 결산법인`,
    law: "법인세법",
    article: "제60조제1항",
    phrase: "성실신고확인서를 제출하는 경우에는 4개월",
  },
  {
    name: "종합소득세 확정신고 · 납부",
    months: [5],
    day: 31,
    period: (y) => `${y - 1}년 귀속`,
    law: "소득세법",
    article: "제70조제1항",
    phrase: "다음 연도 5월 1일부터 5월 31일까지",
  },
  {
    name: "종합소득세 확정신고 (성실신고확인)",
    months: [6],
    day: 30,
    period: (y) => `${y - 1}년 귀속`,
    law: "소득세법",
    article: "제70조의2제2항",
    phrase: "다음 연도 5월 1일부터 6월 30일까지",
  },
  {
    name: "법인세 중간예납",
    months: [8],
    day: "last",
    period: (y) => `${y}년 12월 결산법인`,
    law: "법인세법",
    article: "제63조제3항",
    phrase: "중간예납기간이 지난 날부터 2개월 이내",
  },
  {
    name: "종합소득세 중간예납 납부",
    months: [11],
    day: 30,
    period: (y) => `${y}년 (고지분)`,
    law: "소득세법",
    article: "제65조제2항",
    phrase: "11월 30일까지",
  },
  {
    name: "종합부동산세 납부 (12.1~12.15)",
    months: [12],
    day: 15,
    period: (y) => `${y}년`,
    law: "종합부동산세법",
    article: "제16조제1항",
    phrase: "12월 1일부터 12월 15일",
  },
];

export interface Deadline {
  /** 실제 기한(쉬는 날이면 미룬 날) YYYY-MM-DD */
  date: string;
  /** 법에 적힌 날 */
  statutory: string;
  /** 미룬 이유(건너뛴 날들) */
  shifted: string[];
  name: string;
  period: string;
  law: string;
  article: string;
  /** 기한일에 시행 중인 조문에 근거 문구가 있는가 */
  verified: boolean;
  /** 확인하지 못했을 때 이유 */
  note?: string;
}

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * from ~ to(포함, YYYY-MM-DD) 사이의 기한. 날짜순.
 * 기간이 날짜가 아니거나 거꾸로면 빈 목록(예외 · 무한 루프 없이 — 달 번호가 12를 넘는 입력은 예전에 영원히 돌았다).
 * 임시공휴일 파일(holidays-extra.json)을 읽지 못했으면 순연을 확인할 수 없으므로 모든 기한을 verified=false로 내보낸다.
 */
export async function deadlines(from: string, to: string): Promise<Deadline[]> {
  const out: Deadline[] = [];
  const f = normalizeDate(from ?? "");
  const t = normalizeDate(to ?? "");
  if (!f || !t || t < f) return out;
  const [fy, fm] = [Number(f.slice(0, 4)), Number(f.slice(5, 7))];
  const [ty, tm] = [Number(t.slice(0, 4)), Number(t.slice(5, 7))];
  const verifyCache = new Map<string, { ok: boolean; note?: string }>();
  const holidayProblem = extrasProblem();

  // 법정 기한이 앞달 말일인데 휴일 순연으로 이달 초가 되는 기한(5월 31일(일) → 6월 1일)을 놓치지 않게 한 달 앞에서 시작한다.
  // 기간 밖의 날짜는 아래에서 거른다.
  let y = fy;
  let m = fm - 1;
  if (m === 0) {
    y -= 1;
    m = 12;
  }
  for (; y < ty || (y === ty && m <= tm); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
    for (const r of RULES) {
      if (!r.months.includes(m)) continue;
      const statutory = `${y}-${pad(m)}-${pad(r.day === "last" ? lastDay(y, m) : r.day)}`;
      const { date, skipped } = nextBusinessDay(statutory);
      if (date < f || date > t) continue;

      const key = `${r.law}|${r.article}|${r.phrase}|${statutory}`;
      let v = verifyCache.get(key);
      if (!v) {
        const a = await getArticle(r.law, r.article, statutory);
        v =
          a.status !== "found"
            ? { ok: false, note: a.message }
            : compact(a.focus?.text ?? a.text).includes(compact(r.phrase))
              ? { ok: true }
              : { ok: false, note: `${r.law} ${r.article}(${a.version.effectiveDate} 시행본)에 근거 문구가 없습니다. 기한이 바뀌었을 수 있습니다.` };
        verifyCache.set(key, v);
      }
      out.push({
        date,
        statutory,
        shifted: skipped,
        name: r.name,
        period: r.period?.(y, m) ?? "",
        law: r.law,
        article: r.article,
        verified: v.ok && !holidayProblem,
        ...((holidayProblem || v.note) && {
          note: [holidayProblem && `임시공휴일 목록을 읽지 못해 휴일 순연을 확인할 수 없습니다(${holidayProblem}).`, v.note].filter(Boolean).join(" "),
        }),
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}
