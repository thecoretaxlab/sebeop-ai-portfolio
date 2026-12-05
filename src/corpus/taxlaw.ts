// 국세법령정보시스템(taxlaw.nts.go.kr) 조회 공통: 사이트 화면이 쓰는 /action.do 조회를 부른다.
//
// 지키는 것(2026-09-29 확인 · 사용자 결정):
//   - robots.txt가 막은 것은 통합검색 화면(/is/USEISA001M.do · /is/USEISA003M.do)뿐 — 그 주소는 부르지 않는다.
//   - 국세청 저작권정책: 공공저작물 자유이용 · 출처 표시. 화면에 "출처: 국세청 국세법령정보시스템"을 적는다.
//   - 요청 간격 MIN_INTERVAL_MS 이상, 한 번에 하나(같은 프로세스 안에서 줄 세움). 누구인지 밝히는 user-agent.
// 원칙(CLAUDE.md 8): 실패는 예외 대신 { ok: false, message }로 돌려준다.

const ENDPOINT = "https://taxlaw.nts.go.kr/action.do";
export const TAXLAW_UA = "sebeop-search/1.0 (tax office internal; low-rate)";

/** 요청 간격(ms). 2초 이상이 규칙이라 환경변수(TAXLAW_INTERVAL_MS)가 비었거나 숫자가 아니거나 더 작아도 2000 아래로 내려가지 않는다. */
export function taxlawIntervalMs(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 2000 ? n : 2000;
}

const MIN_INTERVAL_MS = taxlawIntervalMs(process.env.TAXLAW_INTERVAL_MS);

/** 목록 종류(ntstDcmClCd). 08 조세심판원 심판청구와 10 헌재는 법제처에서 받으므로 여기서 받지 않는다. */
export const TAXLAW_KINDS: Record<string, { label: string; collection: string }> = {
  "01": { label: "사전답변", collection: "question,question_gr" },
  "02": { label: "질의회신", collection: "question,question_gr" },
  "03": { label: "과세기준자문", collection: "question,question_gr" },
  "04": { label: "고시서면질의", collection: "question,question_gr" },
  "05": { label: "과세적부", collection: "precedent,precedent_gr" },
  "06": { label: "이의신청", collection: "precedent,precedent_gr" },
  "07": { label: "심사청구", collection: "precedent,precedent_gr" },
  "09": { label: "판례", collection: "precedent,precedent_gr" },
};

let queue: Promise<unknown> = Promise.resolve();
let lastAt = 0;

export type TaxlawResult = { ok: true; data: any; raw: string } | { ok: false; message: string };

/** actionId 조회 한 번. 응답의 data[actionId]를 돌려준다(원본 글자 raw도 — 저장용). */
export function taxlawAction(actionId: string, paramData: object, extraWaitMs = 0): Promise<TaxlawResult> {
  const job = queue.then(async (): Promise<TaxlawResult> => {
    const wait = lastAt + MIN_INTERVAL_MS + extraWaitMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastAt = Date.now();
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        body: new URLSearchParams({ actionId, paramData: JSON.stringify(paramData) }),
        headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "user-agent": TAXLAW_UA },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return { ok: false, message: `국세법령정보시스템 응답 HTTP ${res.status}` };
      const raw = await res.text();
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { ok: false, message: "국세법령정보시스템 응답 형식이 바뀌었습니다(JSON 아님)." };
      }
      if (parsed?.status !== "SUCCESS" || !parsed?.data?.[actionId]) {
        return { ok: false, message: `국세법령정보시스템이 ${actionId} 조회에 실패했습니다(${parsed?.status ?? "응답 없음"}).` };
      }
      return { ok: true, data: parsed.data[actionId], raw };
    } catch (e) {
      return { ok: false, message: `국세법령정보시스템에 연결하지 못했습니다: ${(e as Error).message}` };
    }
  });
  queue = job;
  return job;
}

/**
 * HTML 조각 → 평문(줄바꿈 유지). 진짜 태그(영문 이름)만 지운다 —
 * "<삭제 2019.12.23.>", "<개정 2014.12.23>" 같은 한글 연혁 표시는 본문이므로 남긴다.
 */
export function htmlToText(html: string): string {
  return String(html ?? "")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
