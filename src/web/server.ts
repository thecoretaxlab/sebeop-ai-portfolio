// 검색 모드 웹 서버 (사무실 내부용). 사무실 PC 한 대에서 켜 두면 같은 네트워크의 PC들이 브라우저로 접속한다.
//
// 사용: npm run web            → http://localhost:8080 (다른 PC는 http://<이 PC의 내부 IP>:8080)
//       PORT=9000 npm run web
//       npm run web -- --no-update   매일 자동 갱신을 끈다(개발용 PC)
//
// 매일 갱신: 한국 시간 UPDATE_AT(기본 05:30)이 지나고 그날 갱신이 없었으면 scripts/update.ts를 돌리고, 끝나면 새 자료를 다시 읽는다.
//
// 접근: 사설 네트워크 주소(사무실 내부)에서 온 요청만 받는다(CLAUDE.md: 사무소 구성원만).
// 기록: 검색어와 "확인할 수 없음"을 DATA_DIR/logs/ 에 남긴다(CLAUDE.md 9). 이 PC 밖으로 보내지 않는다.
import { spawn } from "node:child_process";
import { numberInput } from "../calc/input.ts";
import { closeSync, existsSync, openSync, readFileSync, readSync, mkdirSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from "node:zlib";
import { reclaimStaleLocks } from "../util/lock.ts";
import { billingStatus, billedAmount, requireMembership } from '../billing/wallet.ts';
import { billingContext } from '../billing/meter.ts';
import { networkInterfaces } from "node:os";
import path from "node:path";
import { getArticle } from "../corpus/lookup.ts";
import { calcCapitalGains, type CgtInput } from "../calc/capitalGains.ts";
import { calcGiftTax, type GiftInput } from "../calc/giftTax.ts";
import { calcAcquisitionTax, type AcqInput } from "../calc/acquisitionTax.ts";
import { calcDeemedDividend, dividendInput } from "../calc/deemedDividend.ts";
import {calcDividendBatch,parseDividendBatch} from '../calc/dividendBatch.ts';
import {dividendCsv,dividendPrint} from '../calc/dividendStatement.ts';
import { booleanInput, invertedBoolean } from "../calc/input.ts";
import { loadCorpus, normalizeDate, resetCorpus } from "../corpus/corpus.ts";
import { askClaude, hasApiKey } from "../ai/ask.ts";
import { maskPersonal } from "../ai/mask.ts";
import { verifyPrecedents } from "../answer/postcheck.ts";
import { DATA_DIR } from "../corpus/paths.ts";
import { resetRulingsIndex, searchRulings } from "../corpus/rulings.ts";
import { resetCaseLists } from "../eval/caseNumbers.ts";
import { buildArticleIndex, getHistory, getToc, liveStatus, recentPromulgations, resetBrowse } from "../search/browse.ts";
import { fetchNtsBody, ntstDcmIdOf } from "../corpus/ntsBody.ts";
import { fetchTaxlawBody, resetTaxlawList } from "../corpus/taxlawList.ts";
import { diffArticle } from "../search/diff.ts";
import { forCompare, readableAnnex } from "../search/text.ts";
import { getAnnex, listAnnexes, resetAnnexes } from "../corpus/annexes.ts";
import { getAdmrul, resetAdmrul } from "../corpus/admrul.ts";
import { resetBsc } from "../corpus/bsc.ts";
import { getExeItem, resetExe } from "../corpus/exeBase.ts";
import { meaningSearch } from "../search/meaning.ts";
import { aiCase } from "../ai/case.ts";
import { aiGate, aiMinimumKrw, aiSearch, monthKrw, quotaMiss, type AiMiss } from "../ai/search.ts";
import { firstTurnReserveKrw } from "../answer/answer.ts";
import { AI_SEARCH, CALC_VERSION, COMPARE_VERSION, MODELS } from "../answer/config.ts";
import { createAskJobs } from "./ask.ts";
import { consumeQuota } from "./quota.ts";
import { createEvents, inputHash, type EventDraft } from "./events.ts";
import { compareMarkdown, compareScenarios, type CompareInput } from "../calc/compare.ts";
import { buildPreset, PRESETS } from "../calc/presets.ts";
import { createActivity } from "./activity.ts";
import { createAccountRoutes } from "./admin.ts";
import { loadModel, loadSemantic, resetSemantic } from "../search/semantic.ts";
import { getDelegated, resetDelegation } from "../corpus/delegation.ts";
import { deadlines } from "../search/schedule.ts";
import { getAmendment } from "../search/amendment.ts";
import { getTimeline } from "../search/timeline.ts";
import { paragraphs, readView } from "../search/docText.ts";
import { AccountError, authenticate, listUsers, makeLimiter, needsSetup, readSession, roleOf, sessionKey, sessionName, sessionSecret, signSession, type Role, type User } from "./auth.ts";
import { getDocument, ntsFillCandidates, ntsFillStatus, resetDocuments, warmDocuments } from "../search/documents.ts";
import { missesOf, runSearch, type KeywordSection } from "../search/search.ts";
import { lastCompletedUpdate, readUpdateHealth } from "../ops/updateHealth.ts";

const PORT = Number(process.env.PORT ?? 8080);
const PUBLIC_DIR = path.join(import.meta.dirname, "public");
const LOG_DIR = path.join(DATA_DIR, "logs");
/** 올린 코드 판(서버의 /srv/sebeop/REVISION — 없으면 비움). 이용 기록의 meta.revision */
const REVISION = (() => {
  try {
    return readFileSync(path.join(import.meta.dirname, "..", "..", "REVISION"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
})();
/** 코퍼스 동기화 시각(계산 · 비교 응답과 이용 기록에 붙는다) */
const syncedAt = (): string => {
  try {
    return loadCorpus().syncedAt ?? "";
  } catch {
    return "";
  }
};
/**
 * 이용 기록(src/web/events.ts): 검색 · 조문 · 문서 열람 · 계산 · 비교 · 질문 · 피드백을 DATA_DIR/events/에 구조화 값으로 남긴다(이름 대신 가명, 자유 글은 events-text/에 가린 뒤 90일).
 * 쌓인 기록은 npm run digest가 집계해 자료 보강 · 검수 · 평가의 순서를 정한다(docs/이용기록.md). EVENTS=off면 아무것도 쓰지 않는다.
 */
const events = createEvents({
  dir: DATA_DIR,
  site: process.env.SITE_ID,
  revision: REVISION,
  syncedAt,
  onError: (e) => void log("errors.jsonl", { where: "events", error: String((e as Error)?.stack ?? e) }),
});
/** 권한 변경은 다음 요청부터 반영한다. 계정 목록은 작고, 권한 캐시는 두지 않는다. */
function roleCached(user: string | undefined): Role | undefined {
  return user ? roleOf(DATA_DIR, user) : undefined;
}
/** 한 요청의 기록 주체(가명 · 역할 · 탭 번호) — 라우트가 사건을 적을 때 함께 넣는다 */
interface RecCtx {
  actor: string;
  role?: Role;
  session?: string;
}
function recorder(ctx: RecCtx) {
  return (ev: Omit<EventDraft, "actor" | "role" | "session">, text?: string): Promise<string> =>
    events.record({ ...ev, actor: ctx.actor, ...(ctx.role && { role: ctx.role }), ...(ctx.session && { session: ctx.session }) }, text);
}
type Rec = ReturnType<typeof recorder>;

function calcSummary(calc: "cgt" | "gift" | "acq" | "dividend", s: any): Record<string, unknown> {
  if(calc==='dividend'&&s.participantCount!==undefined)return {...s};
  if (calc === "dividend") return { proceeds: s.proceeds, taxBasis: s.taxBasis, difference: s.difference, deemedDividend: s.deemedDividend };
  if (calc === "cgt") return { tax: s.tax, localTax: s.localTax, total: s.total, exempt: s.exempt, rateLabel: s.rateLabel };
  if (calc === "gift") return { payable: s.payable, tax: s.tax, deadline: s.deadline, belowMinimum: s.belowMinimum };
  return { acquisitionTax: s.acquisitionTax, educationTax: s.educationTax, ruralTax: s.ruralTax, total: s.total, rate: s.rate, heavy: s.heavy, deadline: s.deadline, partsCount: s.parts?.length ?? 1 };
}

/**
 * 계산 응답을 감싼다: 이용 기록(kind calc)을 적고 resultId(= 그 기록의 id) · meta(자료 동기화 시각 · 계산기 판 · 입력 해시)를 붙인다.
 * 계산기 함수 · 골든 테스트는 그대로다(CLAUDE.md 7 재현성 — "그때 어떤 계산기 · 자료였나"를 결과가 스스로 말한다).
 */
async function calcDone<T extends { status: string }>(rec: Rec, calc: "cgt" | "gift" | "acq" | "dividend", input: unknown, result: T, asOf: string | undefined) {
  const hash = inputHash(calc, input);
  const r = result as any;
  const found = r.status === "found";
  const resultId = await rec({
    kind: "calc",
    via: "calc_ui",
    ...(found ? { asOf: String(r.asOf) } : asOf ? { asOf } : {}),
    outcome: found ? r.batch&&r.summary.heldCount>0?{status:'not_available',reason:'partial',message:'일부 주주의 세액이 미확정입니다.'}:{ status: "found" } : { status: "not_available", reason: r.reason, message: r.message, ...(r.fields && { fields: r.fields }) },
    payload: {
      calc,
      input: r.batch?{batch:true,...r.input.shared}:input as Record<string, unknown>,
      inputHash: hash,
      ...(found && {
        summary: calcSummary(calc, r.summary),
        cites: (r.cites ?? []).map((c: any) => ({ law: c.law, article: c.article, effectiveDate: c.effectiveDate })),
        notesCount: (r.notes ?? []).length,
      }),
    },
    link: { targetKind: "calc" },
    meta: { calcVersion: CALC_VERSION },
  });
  const out = { ...result, resultId, meta: { syncedAt: syncedAt(), calcVersion: CALC_VERSION, inputHash: hash, revision: REVISION } };
  const historySaved = await activity.capture(resultId, "calc", input, out);
  return { ...out, historySaved };
}

// ── 피드백(도움 됨 · 틀린 것 같음 · 모르겠음) — 기록 한 줄 + 자유 글(가린 뒤 90일). 검수(review)는 다음 판 ──
const FB_LIMIT = makeLimiter(8, 60_000);
const FB_KINDS = ["calc", "compare", "ask", "article", "doc"] as const;
const FB_VOTES = ["useful", "wrong", "unsure"] as const;
const FB_ISSUES = ["세율", "공제", "기한", "시행본", "인용", "쟁점누락", "입력안내", "기타"] as const;

/** 대상 하나에 쌓인 의견 수와 마지막 검수(있으면) */
async function feedbackSummary(target: string) {
  const list = (await events.recent(["feedback", "review"])).get(target) ?? [];
  const counts = { useful: 0, wrong: 0, unsure: 0 };
  let review: { verdict: string; at: string; unverified?: boolean } | undefined;
  for (const ev of list) {
    if (ev.kind === "feedback") {
      const v = String(ev.payload.verdict ?? "");
      if (v in counts) counts[v as keyof typeof counts]++;
    } else if (ev.kind === "review" && (!review || ev.at > review.at)) review = { verdict: String(ev.payload.verdict ?? ""), at: ev.at, ...(ev.payload.unverified === true && { unverified: true }) };
  }
  return { counts, ...(review && { review }) };
}

async function feedbackRoute(req: IncomingMessage, res: ServerResponse, url: URL, rec: Rec, limitKey: string): Promise<void> {
  const bad = (status: number, message: string) => send(res, status, { status: "not_available", reason: "invalid_input", message });
  const canUseTarget = async (target: string, kind?: string) => {
    if (!AUTH || (!/^\d{8}-\d{6}-[0-9a-f]{6}$/.test(target) && !["ask", "calc", "compare"].includes(kind ?? ""))) return true;
    const ev = await activity.find(target);
    if (ev) return ev.actor === events.actorOf(limitKey) && (!kind || ev.kind === kind);
    const answer = await askJobs.get(limitKey, target);
    return answer.status !== "not_available" && (!kind || kind === "ask");
  };
  if (req.method === "GET" || req.method === "HEAD") {
    const target = (url.searchParams.get("target") ?? "").trim();
    if (!target || target.length > 120) return bad(400, "대상(target)이 없거나 깁니다.");
    if (!(await canUseTarget(target))) return bad(404, "기록이 없거나 본인의 기록이 아닙니다.");
    return send(res, 200, { status: "found", target, ...(await feedbackSummary(target)) });
  }
  if (req.method !== "POST") return send(res, 405, "쓸 수 없는 요청입니다.", "text/plain; charset=utf-8");
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) return bad(415, "JSON으로 보내야 합니다.");
  if (req.headers["x-sebeop-ui"] !== "1") return send(res, 403, { status: "not_available", reason: "forbidden", message: "피드백은 화면의 단추로만 보낼 수 있습니다." });
  // 한도 열쇠는 로그인 이름, 없으면(AUTH=off) IP — 가명 "local" 하나에 사무실 전체가 걸리지 않게. 센 것은 실제로 기록할 때만
  const now = Date.now();
  if (FB_LIMIT.blocked(limitKey, now)) return send(res, 429, { status: "not_available", reason: "rate_limited", message: "잠시 뒤 다시 눌러 주세요(1분에 8번까지)." });
  const text = await readLimited(req, 2048);
  if (text === undefined) return bad(413, "피드백이 너무 깁니다(2KB).");
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not object");
  } catch {
    return bad(400, "요청을 읽지 못했습니다(JSON 객체가 아님).");
  }
  const targetKind = String(body.targetKind ?? "");
  const target = String(body.target ?? "").trim();
  const vote = String(body.vote ?? "");
  if (!(FB_KINDS as readonly string[]).includes(targetKind)) return bad(400, `targetKind는 ${FB_KINDS.join(" · ")} 중 하나여야 합니다.`);
  if (!target || target.length > 120) return bad(400, "대상(target)이 없거나 깁니다.");
  if (!(await canUseTarget(target, targetKind))) return bad(404, "기록이 없거나 본인의 기록이 아닙니다.");
  if (!(FB_VOTES as readonly string[]).includes(vote)) return bad(400, `vote는 ${FB_VOTES.join(" · ")} 중 하나여야 합니다.`);
  const issue = body.issue === undefined || body.issue === null ? undefined : String(body.issue);
  if (issue !== undefined && !(FB_ISSUES as readonly string[]).includes(issue)) return bad(400, `issue는 ${FB_ISSUES.join(" · ")} 중 하나여야 합니다.`);
  const scope = typeof body.scope === "string" && body.scope.trim() ? body.scope.trim().slice(0, 60) : undefined;
  const expected = typeof body.expected === "number" && Number.isFinite(body.expected) ? body.expected : undefined;
  const note = typeof body.text === "string" && body.text.trim() ? body.text.trim().slice(0, 300) : undefined;
  const hash = typeof body.inputHash === "string" && /^[0-9a-f]{1,32}$/.test(body.inputHash) ? body.inputHash : undefined;
  const via = targetKind === "calc" ? "calc_ui" : targetKind === "compare" ? "compare_ui" : targetKind === "ask" ? "ask" : "search_ui";
  FB_LIMIT.fail(limitKey, now);
  // '어디가(scope)'는 사람이 쓴 글이라 장기 장부(payload)가 아니라 설명 글과 함께 events-text(가림 · 90일)로 보낸다. 장부에는 적었다는 사실만
  const freeText = [scope && `[어디가] ${scope}`, note].filter(Boolean).join("\n");
  const id = await rec(
    {
      kind: "feedback",
      via,
      outcome: { status: "found" },
      payload: { verdict: vote, targetKind, ...(issue && { why: issue }), ...(scope && { hasScope: true }), ...(expected !== undefined && { expected }), ...(hash && { inputHash: hash }) },
      link: { target, targetKind: targetKind as (typeof FB_KINDS)[number], ...(targetKind === "ask" && { askId: target }) },
      ttl: "keep",
    },
    freeText || undefined,
  );
  return send(res, 200, { status: "recorded", id, ...(await feedbackSummary(target)) });
}
const AUTO_UPDATE = !process.argv.includes("--no-update");
const UPDATE_AT = process.env.UPDATE_AT ?? "05:30";
/** 자료가 이만큼(일) 갱신되지 않으면 화면에 알린다 */
const STALE_DAYS = 3;

/** JSON 값의 중첩 깊이(배열 · 객체) — 깊은 입력이 해시 · 검사에서 스택을 넘기지 않게 미리 거른다 */
function jsonDepth(v: unknown, depth = 0): number {
  if (!v || typeof v !== "object" || depth > 32) return depth;
  let max = depth;
  for (const x of Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)) max = Math.max(max, jsonDepth(x, depth + 1));
  return max;
}

/** 주소의 %인코딩을 풀어 가리기 규칙이 숫자 모양을 알아보게(깨진 인코딩이면 그대로) */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

/** 오늘(한국 시간) YYYY-MM-DD */
function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
}

/** 사무실 내부(사설 IP) · 이 PC 자신만 */
function isPrivate(addr: string | undefined): boolean {
  const a = (addr ?? "").replace(/^::ffff:/, "");
  return (
    a === "::1" ||
    /^127\./.test(a) ||
    /^10\./.test(a) ||
    /^192\.168\./.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) ||
    /^f[cd][0-9a-f]{2}:/i.test(a) ||
    /^fe80:/i.test(a)
  );
}

/** 기록에 넣는 객체의 모든 문자열을 가린다(검색어 · 해석한 조건 · 주소 · 메시지 — 어느 칸에든 고객 번호가 남지 않게). 깊이 상한을 넘으면 그대로 둔다 */
function maskDeep(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return maskPersonal(v);
  if (!v || typeof v !== "object" || depth > 8) return v;
  if (Array.isArray(v)) return v.map((x) => maskDeep(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = maskDeep(x, depth + 1);
  return out;
}

async function log(file: string, entry: object): Promise<void> {
  try {
    await mkdir(LOG_DIR, { recursive: true });
    await appendFile(path.join(LOG_DIR, file), JSON.stringify(maskDeep({ at: new Date().toISOString(), ...entry })) + "\n");
  } catch {
    // 기록 실패로 검색을 막지 않는다.
  }
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8"): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

/**
 * 정적 자산(화면 HTML · JS · CSS)은 API와 달리 ETag로 재검증한다(cache-control: private, no-cache) — 바뀌지 않았으면 304 한 줄,
 * 바뀌었으면 즉시 새 파일(짧은 max-age도 배포 직후 옛 JS와 새 HTML이 섞일 수 있어 쓰지 않는다). gzip은 파일마다 한 번 눌러 기억한다.
 * API 응답은 그대로 no-store다. 로그인 · 내부망 검사는 호출하는 쪽이 먼저 한다.
 */
const STATIC_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const staticCache = new Map<string, { size: number; mtimeMs: number; etag: string; raw: Buffer; gz: Buffer }>();
async function sendStatic(req: IncomingMessage, res: ServerResponse, file: string): Promise<void> {
  const full = path.join(PUBLIC_DIR, file);
  const st = await stat(full);
  let hit = staticCache.get(file);
  if (!hit || hit.size !== st.size || hit.mtimeMs !== st.mtimeMs) {
    const raw = await readFile(full);
    hit = { size: st.size, mtimeMs: st.mtimeMs, etag: `"${createHash("sha1").update(raw).digest("base64url")}"`, raw, gz: gzipSync(raw) };
    staticCache.set(file, hit);
  }
  const headers: Record<string, string> = { "content-type": STATIC_TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "private, no-cache", etag: hit.etag, vary: "accept-encoding" };
  const tags = String(req.headers["if-none-match"] ?? "").split(",").map((s) => s.trim());
  if (tags.includes(hit.etag) || tags.includes("*")) { res.writeHead(304, headers); res.end(); return; }
  const gzip = /(^|,)\s*gzip\s*(;|,|$)/.test(String(req.headers["accept-encoding"] ?? ""));
  const body = gzip ? hit.gz : hit.raw;
  res.writeHead(200, { ...headers, ...(gzip && { "content-encoding": "gzip" }), "content-length": String(body.length) });
  res.end(req.method === "HEAD" ? undefined : body);
}

// 계산이 무거운 응답(개정 전후 · 연혁 · 개정 한 건)을 잠시 기억한다. 자료가 갱신되면(reloadData) 비운다.
const memoStore = new Map<string, unknown>();
const MEMO_MAX = 400;
async function memo<T>(key: string, make: () => T | Promise<T>): Promise<T> {
  if (memoStore.has(key)) {
    const v = memoStore.get(key) as T;
    memoStore.delete(key);
    memoStore.set(key, v); // 최근에 쓴 것을 뒤로
    return v;
  }
  const v = await make();
  memoStore.set(key, v);
  if (memoStore.size > MEMO_MAX) memoStore.delete(memoStore.keys().next().value!);
  return v;
}

const SECTIONS: KeywordSection[] = ["articles", "annexes", "bsc", "exe", "ttSpecialDecc", "prec", "ntsDcs", "ntsCgmExpc", "expc", "detc", "admrul"];

// ── 로그인(AUTH=on: 인터넷에 올린 서버) ───────────────────────────
// 꺼져 있으면(사무실 PC 방식) 사설 IP만 받고, 켜져 있으면 어디서든 받되 로그인한 사람만 쓴다.

const AUTH = process.env.AUTH === "on";
const SESSION_DAYS = 30;
const COOKIE = "sebeop_sid";
// 로그인 시도 제한은 열쇠 둘 — 계정 이름(5회/10분: 한 계정을 겨눈 시도)과 IP(30회/10분: 한 곳에서 여러 이름을 돌리는 시도).
// IP 하나만 보면 사무실처럼 공인 IP를 같이 쓰는 곳에서 한 사람이 5번 틀리면 모두가 10분간 못 들어온다(점검 2026-10-17 확정 14).
const nameLimiter = makeLimiter(5, 10 * 60_000);
const ipLimiter = makeLimiter(30, 10 * 60_000);
const loginKey = (name: string) => name.trim().toLowerCase();

/** 요청한 곳. 같은 PC의 리버스 프록시(https 처리) 뒤에 있을 때만 프록시가 적은 주소를 믿는다. */
function clientOf(req: IncomingMessage): string {
  const direct = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean).at(-1);
  return (direct === "127.0.0.1" || direct === "::1") && fwd ? fwd : direct;
}

/** 쿠키의 세션이 유효하면 그 사람 이름. 계정이 지워졌거나 비밀번호가 바뀌었으면(소금이 달라짐) undefined. */
function sessionUser(req: IncomingMessage): string | undefined {
  const token = (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  const name = token && sessionName(token);
  if (!token || !name) return undefined;
  const user = listUsers(DATA_DIR).find((u) => u.name === name);
  return user && !user.disabledAt ? readSession(sessionKey(sessionSecret(DATA_DIR), user), token, Date.now()) : undefined;
}

const cookieAttrs = (req: IncomingMessage) => `Path=/; HttpOnly; SameSite=Lax${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`;
function renewSession(req: IncomingMessage, res: ServerResponse, user: User): void {
  const token = signSession(sessionKey(sessionSecret(DATA_DIR), user), user.name, Date.now() + SESSION_DAYS * 86_400_000);
  res.setHeader("set-cookie", `${COOKIE}=${token}; Max-Age=${SESSION_DAYS * 86400}; ${cookieAttrs(req)}`);
}

function readBody(req: IncomingMessage, limit = 4096): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (d) => {
      body += d;
      if (body.length > limit) {
        body = "";
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", () => resolve(""));
    req.on("close", () => resolve(body));
  });
}

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function loginPage(message = "", name = ""): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>로그인 - 세법 검색</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<style>
:root { --bg: #fbfbfa; --card: #fff; --ink: #1f1f1d; --sub: #55534e; --line: #e8e6e1; --accent: #4353c9; --accent-ink: #fff; --red: #a33327; --gloss: linear-gradient(180deg, #5b6be0 0%, #3d4dc2 100%); }
@media (prefers-color-scheme: dark) { :root { --bg: #191a1c; --card: #232528; --ink: #eceae6; --sub: #b0ada6; --line: #34363a; --accent: #8e9bf0; --accent-ink: #14161f; --red: #eea08c; --gloss: linear-gradient(180deg, #a3aef6 0%, #8794ec 100%); } }
* { box-sizing: border-box; } body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--ink); font-family: "Pretendard Variable", Pretendard, "Malgun Gothic", system-ui, sans-serif; }
form { background: var(--card); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 1px 2px rgba(31,31,29,.05), 0 4px 12px rgba(31,31,29,.03); padding: 32px 28px; width: min(360px, calc(100vw - 32px)); display: grid; gap: 12px; }
h1 { font-size: 20px; margin: 0 0 8px; } label { font-size: 13px; color: var(--sub); display: grid; gap: 6px; }
input { font: inherit; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--ink); outline: none; }
input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent); }
button { font: inherit; font-weight: 600; padding: 11px; border: 0; border-radius: 8px; background: var(--gloss); box-shadow: inset 0 1px 0 rgba(255,255,255,.28), 0 1px 2px rgba(31,31,29,.25); color: var(--accent-ink); cursor: pointer; margin-top: 6px; }
.msg { color: var(--red); font-size: 14px; } .hint { color: var(--sub); font-size: 12.5px; margin: 4px 0 0; }
</style></head><body><form method="post" action="/login"><h1>세법 검색</h1>
${message ? `<div class="msg">${escHtml(message)}</div>` : ""}
<label>아이디<input name="name" value="${escHtml(name)}" autocomplete="username" required autofocus></label>
<label>비밀번호<input name="password" type="password" autocomplete="current-password" required></label>
<button>로그인</button><p class="hint">초대받은 이용자만 사용할 수 있습니다. 계정은 관리자에게 받으세요.</p></form></body></html>`;
}

/** 로그인 관련 주소를 처리했으면 true. 로그인하지 않은 요청도 여기서 돌려보낸다. */
async function gate(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<{ done: true } | { done: false; user: string }> {
  const html = "text/html; charset=utf-8";
  if (pathname === "/login" && req.method === "POST") {
    const who = clientOf(req);
    if (ipLimiter.blocked(who, Date.now())) {
      send(res, 429, loginPage("여러 번 틀려 잠시 막혔습니다. 10분 뒤에 다시 해 주세요."), html);
      return { done: true };
    }
    const form = new URLSearchParams(await readBody(req));
    const name = (form.get("name") ?? "").trim();
    if (name && nameLimiter.blocked(loginKey(name), Date.now())) {
      send(res, 429, loginPage("이 계정으로 여러 번 틀려 잠시 막혔습니다. 10분 뒤에 다시 해 주세요.", name), html);
      return { done: true };
    }
    const user = await authenticate(DATA_DIR, name, form.get("password") ?? "");
    if (!user) {
      ipLimiter.fail(who, Date.now());
      if (name) nameLimiter.fail(loginKey(name), Date.now());
      void log("auth.jsonl", { event: "fail", from: who });
      send(res, 401, loginPage("이름이나 비밀번호가 맞지 않습니다.", name), html);
      return { done: true };
    }
    ipLimiter.reset(who);
    nameLimiter.reset(loginKey(name));
    renewSession(req, res, user);
    void log("auth.jsonl", { event: "login", name, from: who });
    res.writeHead(302, { location: needsSetup(user) ? "/account" : "/", "cache-control": "no-store" });
    res.end();
    return { done: true };
  }
  if (pathname === "/logout") {
    res.writeHead(302, { location: "/login", "set-cookie": `${COOKIE}=; Max-Age=0; ${cookieAttrs(req)}`, "cache-control": "no-store" });
    res.end();
    return { done: true };
  }
  const user = sessionUser(req);
  if (pathname === "/login") {
    if (user) res.writeHead(302, { location: "/" }).end();
    else send(res, 200, loginPage(), html);
    return { done: true };
  }
  if (!user) {
    if (pathname.startsWith("/api/")) send(res, 401, { status: "not_available", reason: "login_required", message: "로그인이 필요합니다." });
    else res.writeHead(302, { location: "/login", "cache-control": "no-store" }).end();
    return { done: true };
  }
  const account = listUsers(DATA_DIR).find((u) => u.name === user);
  if (!account || account.disabledAt) {
    send(res, 401, { message: "다시 로그인해 주세요." }); return { done: true };
  }
  if (needsSetup(account) && !["/account", "/api/account", "/assets/activity.css", "/assets/billing-ui.js"].includes(pathname)) {
    if (pathname.startsWith("/api/")) send(res, 403, { reason: "account_setup_required", message: "계정 설정에서 비밀번호와 이용 기록 안내를 확인해 주세요." });
    else res.writeHead(302, { location: "/account", "cache-control": "no-store" }).end();
    return { done: true };
  }
  return { done: false, user };
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://local");
  const p = url.searchParams;
  let user: string | undefined;
  if (AUTH) {
    const g = await gate(req, res, url.pathname);
    if (g.done) return;
    user = g.user;
  } else if (!isPrivate(req.socket.remoteAddress)) {
    return send(res, 403, "사무소 내부에서만 쓸 수 있습니다.", "text/plain; charset=utf-8");
  }
  // 정적 자산은 모두 여기 한 곳에서(허용 목록 · ETag). 위의 로그인/내부망 검사는 그대로 적용하고, 계정·이력 API의 접근 범위는 바꾸지 않는다.
  // 계산기와 이력이 함께 쓰는 표시 코드(activity-ui.js 등)는 AUTH=off에서도 필요하므로 계정 경로보다 먼저 제공한다.
  if (["/assets/activity-ui.js", "/assets/dividend-batch.js", "/assets/dividend-history.js", "/assets/activity.css", "/assets/billing-ui.js"].includes(url.pathname)) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "쓸 수 없는 요청입니다.", "text/plain; charset=utf-8");
    return sendStatic(req, res, url.pathname.slice("/assets/".length));
  }
  // 이용 기록의 주체: 이름 대신 가명(AUTH=off는 "local"), 역할, 탭 번호(화면이 보내는 x-sebeop-sid — 흐름 잇기용)
  const sidRaw = String(req.headers["x-sebeop-sid"] ?? "");
  const ctx: RecCtx = { actor: events.actorOf(user), role: roleCached(user), ...(/^[a-z0-9]{4,16}$/i.test(sidRaw) && { session: sidRaw }) };
  const rec = recorder(ctx);
  if (await accountRoutes(req, res, url, user)) return;
  if(url.pathname.startsWith('/api/calc/dividend/batch')&&!hostAllowed(req))return send(res,403,{status:'not_available',message:'이 PC의 IP 주소나 허용된 이름으로 접속해 주세요.'});
  // 당시 저장본만 출력한다. 새 계산이 아니므로 이용기간이 끝나도 본인 원본 열람과 같은 권한을 적용한다.
  if(url.pathname==='/api/calc/dividend/batch/export'){
    if(!['GET','HEAD'].includes(req.method??''))return send(res,405,{message:'조회 요청만 가능합니다.'});
    try{
      const saved=await activity.detail(p.get('id')??'',roleCached(user)==='admin'?undefined:user??'local');
      const r=(saved.original as any)?.result;
      if(!r?.batch||r.status!=='found')return send(res,404,{message:'저장된 주주별 계산명세서를 찾을 수 없습니다.'});
      if(p.get('format')==='html')return send(res,200,dividendPrint(r),'text/html; charset=utf-8');
      if(p.get('format')!=='csv')return send(res,400,{message:'명세서 형식을 선택해 주세요.'});
      res.setHeader('Content-Disposition','attachment; filename="deemed-dividend-statement.csv"');
      return send(res,200,dividendCsv(r),'text/csv; charset=utf-8');
    }catch(e){return send(res,e instanceof AccountError?e.status:503,{message:e instanceof AccountError?e.message:'명세서를 읽지 못했습니다.'});}
  }
  // 만료되어도 계정·이용 내역·저장 질문은 열람 가능하다. 새 검색·계산·AI만 제한한다.
  if (AUTH && user && url.pathname.startsWith('/api/') && !['/api/status','/api/feedback','/api/ask/list'].includes(url.pathname) && !(url.pathname==='/api/ask' && ['GET','HEAD'].includes(req.method??''))) {
    try { await requireMembership(DATA_DIR,user); }
    catch(e){return send(res,e instanceof AccountError?e.status:503,{status:'not_available',reason:'payment_required',message:e instanceof AccountError?e.message:'충전 장부를 확인하지 못했습니다. 관리자에게 확인을 요청해 주세요.'});}
  }
  // 피드백: GET은 대상의 의견 수, POST는 화면 단추(JSON + x-sebeop-ui)만
  if(url.pathname==='/api/calc/dividend/batch'){
    if(req.method!=='POST')return send(res,405,{status:'not_available',message:'주주별 계산 화면에서 요청해 주세요.'});
    if(req.headers['x-sebeop-ui']!=='1')return send(res,403,{status:'not_available',message:'계산 화면의 단추로 요청해 주세요.'});
    if(!/^application\/json\b/i.test(String(req.headers['content-type']??'')))return send(res,415,{status:'not_available',message:'JSON으로 보내야 합니다.'});
    const body=await readLimited(req,50_000);if(body===undefined)return send(res,413,{status:'not_available',message:'주주별 입력이 너무 큽니다.'});
    let raw;try{raw=JSON.parse(body);}catch{return send(res,400,{status:'not_available',message:'입력 형식을 확인해 주세요.'});}
    const input=parseDividendBatch(raw);if(typeof input==='string')return send(res,400,{status:'not_available',message:input});
    return send(res,200,await calcDone(rec,'dividend',input,await calcDividendBatch(input),input.shared.incomeDate));
  }
  if (url.pathname === "/api/feedback") return feedbackRoute(req, res, url, rec, user ?? clientOf(req));
  // 질문 모드: 답변 시작은 POST만(GET 프리페치로 돈이 나가지 않게)
  if (url.pathname === "/api/ask" || url.pathname === "/api/ask/list") return askRoute(req, res, url, user ?? "local");
  // AI 검색 · 사건 요약: POST + x-sebeop-ai 머리글만(주소만으로 AI가 불리지 않게)
  if (url.pathname.startsWith("/api/ai/")) return handleAi(req, res, url.pathname, user);
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "쓸 수 없는 요청입니다.", "text/plain; charset=utf-8");

  switch (url.pathname) {
    case "/":
    case "/index.html":
      return sendStatic(req, res, "index.html");

    case "/api/search": {
      const q = p.get("q") ?? "";
      const section = p.get("section") as KeywordSection | null;
      const r = await runSearch(q, {
        today: today(),
        ...(section && SECTIONS.includes(section) && { section }),
        offset: Math.max(0, Number(p.get("offset") ?? 0) || 0),
        ...(p.get("tag") && { tag: p.get("tag")! }),
        // 결과 칩: 재결례는 인용 · 기각 · 각하, 국세청 판례 · 심사례는 국승 · 국패 · 일부국패 · 기각 … (짧은 한글 낱말만)
        ...(/^[가-힣]{1,8}$/.test(p.get("outcome") ?? "") && { outcome: p.get("outcome")! }),
      });
      if (!section) {
        const misses = missesOf(r);
        // label: 찾은 조문 · 법령의 정식 이름 — "자주 찾는 조문"에 쓴다(자유 키워드는 고객 이름이 섞일 수 있어 쓰지 않는다)
        const label =
          r.type === "article" && r.article.status === "found"
            ? `${r.article.law} ${r.article.article}`
            : r.type === "law" && r.toc.status === "found"
              ? r.toc.law
              : undefined;
        // 검색어는 가린 뒤 적는다(주민번호 · 전화 · 계좌 모양 — 고객 번호가 로그에 남지 않게). 이름은 못 가린다(화면이 넣지 말라고 안내)
        const qMasked = maskPersonal(q);
        void log("search.jsonl", { q: qMasked, type: r.type, misses: misses.length, ...(label && { label }) });
        if (misses.length) void log("misses.jsonl", { q: qMasked, query: r.query, misses });
        // 이용 기록: 구조화 값(종류 · 낱말 수 · 찾은 조문 이름)만 사건에, 검색어 원문은 가린 채 events-text에 90일
        void rec(
          {
            kind: "search",
            via: "search_ui",
            ...(label && { ref: { label } }),
            outcome: misses.length ? { status: "not_available", reason: misses[0].reason, misses: misses.map((m) => ({ part: m.part, reason: m.reason })) } : { status: "found" },
            payload: { qType: r.type, terms: q.trim().split(/\s+/).filter(Boolean).length, ...(label && { label }) },
          },
          q,
        );
      }
      // 검색 결과에 뜬 예규 중 본문을 아직 안 받은 것은 뒤에서 받는다(화면이 잠시 뒤 요지를 다시 가져간다)
      if (r.type === "keyword" && r.ntsCgmExpc?.missingGist.length) {
        for (const h of r.ntsCgmExpc.hits) {
          const dcm = !h.gist ? ntstDcmIdOf(h.link) : undefined;
          if (dcm) void fetchNtsBody(h.id, dcm);
        }
      }
      return send(res, 200, r);
    }

    case "/api/article": {
      const [law, article, asOf] = [p.get("law") ?? "", p.get("article") ?? "", p.get("asOf") ?? ""];
      const r = await getArticle(law, article, asOf);
      if (r.status === "not_available") void log("misses.jsonl", { api: "article", params: Object.fromEntries(p), misses: [r] });
      void rec({
        kind: "article_view",
        via: "search_ui",
        ...(asOf && { asOf }),
        ref: { law: r.status === "found" ? r.law : law, article },
        outcome: r.status === "found" ? { status: "found" } : { status: "not_available", reason: r.reason, message: r.message },
        payload: { law, article, asOf, ...(r.status === "found" && { versionEffective: r.version.effectiveDate }) },
      });
      return send(res, 200, r);
    }

    case "/api/history": {
      const h = await memo(`history|${p.get("law")}|${p.get("article")}`, () => getHistory(p.get("law") ?? "", p.get("article") ?? ""));
      if (h.status !== "found") return send(res, 200, h);
      const t = today();
      return send(res, 200, { ...h, periods: h.periods.map((x) => ({ ...x, status: liveStatus(h.law, x.from, t) })) });
    }

    case "/api/schedule": {
      // 기본: 오늘부터 1년. 기간이 날짜가 아니면 400 + 확인할 수 없음(예전엔 Invalid Date로 500, 달 번호가 12를 넘으면 서버 전체가 멈췄다).
      const invalid = (what: string, value: string) =>
        send(res, 400, { status: "not_available", reason: "invalid_input", message: `${what} "${value}"을 날짜로 해석하지 못했습니다. 예: 2026-10-01` });
      const fromRaw = p.get("from") ?? today();
      const from = normalizeDate(fromRaw);
      if (!from) return invalid("시작일", fromRaw);
      const d = new Date(`${from}T00:00:00Z`);
      d.setUTCFullYear(d.getUTCFullYear() + 1);
      const toRaw = p.get("to") ?? d.toISOString().slice(0, 10);
      const to = normalizeDate(toRaw);
      if (!to) return invalid("종료일", toRaw);
      // 기한마다 그날 시행 조문을 읽으므로 기간을 몇 년 단위로 묶는다(수천 년짜리 요청 하나로 서버가 오래 멈추지 않게)
      if (to < from || daysBetween(from, to) > 3 * 366) {
        return send(res, 400, { status: "not_available", reason: "invalid_input", message: "기간은 시작일부터 3년 안쪽이어야 합니다." });
      }
      return send(res, 200, { from, to, deadlines: await deadlines(from, to) });
    }

    case "/api/timeline": {
      // 개정 전후는 시행본 여러 개를 읽어 비교하느라 느리다(서버 1코어에서 3초쯤) — 같은 조문은 다음부터 바로 준다
      const asOf = p.get("asOf") ?? today();
      const t = await memo(`timeline|${p.get("law")}|${p.get("article")}|${asOf}`, () => getTimeline(p.get("law") ?? "", p.get("article") ?? "", asOf));
      return send(res, 200, { ...t, today: today().replaceAll("-", "") });
    }

    case "/api/compare": {
      // 신구조문 비교: before · after 두 기준일의 시행본 조문
      const law = p.get("law") ?? "";
      const article = p.get("article") ?? "";
      const [before, after] = await Promise.all([getArticle(law, article, p.get("before") ?? ""), getArticle(law, article, p.get("after") ?? "")]);
      const cmp = before.status === "found" && after.status === "found" ? forCompare(before.text, after.text) : undefined;
      const diff = cmp && diffArticle(cmp.before, cmp.after);
      return send(res, 200, { before, after, diff, tablesSkipped: cmp?.tablesSkipped ?? false });
    }

    case "/api/amendment":
      // 개정 한 건(법령 + 공포일): 개정이유 · 바뀐 조문 · 부칙
      return send(res, 200, await memo(`amendment|${p.get("law")}|${p.get("p")}`, () => getAmendment(p.get("law") ?? "", p.get("p") ?? "")));

    case "/api/annexes": {
      // 법령의 별표 · 서식 목록(기준일 시행본). 본문은 /api/annex 에서
      const r = listAnnexes(p.get("law") ?? "", p.get("asOf") ?? today(), { withText: false });
      return send(res, 200, r);
    }

    case "/api/annex": {
      const r: any = getAnnex(p.get("law") ?? "", p.get("label") ?? "", p.get("asOf") ?? today());
      if (r.status === "found" && r.annex?.text) r.annex.text = readableAnnex(r.annex.text);
      else if (r.status !== "found") void log("misses.jsonl", { api: "annex", params: Object.fromEntries(p), misses: [r] });
      return send(res, 200, r);
    }

    case "/api/meaning":
      // 뜻으로 찾은 결과(의미 검색). 키워드 결과와 따로 불러 화면이 기다리지 않게 한다.
      return send(res, 200, await meaningSearch(p.get("q") ?? "", today(), Math.min(20, Math.max(1, Number(p.get("limit") ?? 8) || 8))));

    case "/api/rule":
      // 행정규칙 한 건(기준일 시행본, 없으면 현행)
      return send(res, 200, getAdmrul(p.get("id") ?? "", p.get("asOf") || undefined));

    case "/api/exe":
      // 세법집행기준 한 항목(본문 포함). sn = 항목 일련번호
      return send(res, 200, getExeItem(p.get("sn") ?? "", undefined, p.get("book") || undefined));

    case "/api/delegated":
      // 3단: 법률 ↔ 시행령 ↔ 시행규칙
      return send(res, 200, getDelegated(p.get("law") ?? "", p.get("article") ?? "", p.get("asOf") ?? today()));

    case "/api/toc":
      return send(res, 200, getToc(p.get("law") ?? "", p.get("asOf") ?? today()));

    case "/api/doc": {
      const src = p.get("src") ?? "";
      const id = p.get("id") ?? "";
      let d = getDocument(src, id);
      // 판례 · 심사례: 국세법령정보시스템 문서면 이 한 건을 받아 저장한 뒤 다시 읽는다.
      if (d.status === "found" && !d.hasBody && d.taxlawId) {
        const r = await fetchTaxlawBody(d.taxlawId);
        if (r.ok) d = getDocument(src, id);
        else {
          void log("misses.jsonl", { api: "doc", src, id, misses: [{ part: "taxlawBody", reason: "fetch_failed", message: r.message }] });
          if (d.status === "found") d = { ...d, fetchError: r.message } as typeof d;
        }
      }
      // 예규는 본문이 없으면 이 한 건만 국세법령정보시스템에서 받아 저장한 뒤 다시 읽는다.
      const dcmId = d.status === "found" && d.src === "ntsCgmExpc" && !d.hasBody ? ntstDcmIdOf(d.link) : undefined;
      if (dcmId) {
        const r = await fetchNtsBody(id, dcmId);
        if (r.ok) d = getDocument(src, id);
        else {
          void log("misses.jsonl", { api: "doc", src, id, misses: [{ part: "ntsBody", reason: "fetch_failed", message: r.message }] });
          if (d.status === "found") d = { ...d, fetchError: r.message } as typeof d;
        }
      }
      // 긴 본문(이유 · 전문)은 읽기 좋게 문단을 나눠 보낸다(글자는 그대로, 줄만)
      if (d.status === "found") {
        // text: 문단만 나눈 글(복사 · "원문 그대로") / blocks: 읽기 보기(제목 · 문단 · 표, 긴 문장 줄 나눔, 누구의 말인지 · 결론 문장 표시)
        d = {
          ...d,
          sections: d.sections.map((s) => {
            if (s.label !== "이유" && s.label !== "전문") return s;
            const text = paragraphs(s.text);
            return { ...s, text, blocks: readView(text) };
          }),
        } as typeof d;
      }
      // 이용 기록: 어느 문서를 열었고 본문이 있었는지(hasBody=false는 예규 본문 채우기 순서의 원료)
      void rec({
        kind: "doc_view",
        via: "search_ui",
        ref: { src, id },
        outcome: d.status === "found" ? { status: "found" } : { status: "not_available", reason: (d as any).reason ?? "not_found", message: (d as any).message ?? "" },
        payload: { src, id, hasBody: d.status === "found" ? !!d.hasBody : false, ...(d.status === "found" && (d as any).fetchError && { fetchError: true }) },
      });
      return send(res, 200, d);
    }

    case "/api/calc/dividend": {
      const input = dividendInput(p);
      return send(res, 200, await calcDone(rec, "dividend", input, await calcDeemedDividend(input), input.incomeDate));
    }

    case "/api/calc/cgt": {
      // 양도소득세 계산(검색 모드 화면 ?view=calc). 값은 쿼리로 받는다 — 금액 · 날짜뿐이고 이름 · 번호는 받지 않는다.
      const num = (k: string) => numberInput(p.get(k) ?? undefined); // 16진 · 지수 표기 거부(src/calc/input.ts) — 도구 · 화면 · API 세 입구 같은 규칙
      const flag = (k: string) => booleanInput(p.get(k), false);
      const asset = (p.get("asset") ?? "house") as CgtInput["asset"];
      const sa = num("standardAtAcquisition");
      const st = num("standardAtTransfer");
      const input: CgtInput = {
        asset,
        transferDate: p.get("transferDate") ?? "",
        acquisitionDate: p.get("acquisitionDate") ?? "",
        transferPrice: num("transferPrice") as number,
        acquisitionPrice: num("acquisitionPrice"),
        ...(sa !== undefined && st !== undefined && { converted: { standardAtAcquisition: sa, standardAtTransfer: st } }),
        expenses: num("expenses"),
        residenceYears: num("residenceYears"),
        oneHouse: flag("oneHouse"),
        heavy: (p.get("heavy") as CgtInput["heavy"]) || "none",
        nonBusinessLand: flag("nonBusinessLand"),
        unregistered: flag("unregistered"),
        basicDeductionUsed: flag("basicDeductionUsed"),
        ...(asset === "membership" && { membership: { approvalDate: p.get("approvalDate") ?? "", valuation: num("valuation") as number, paidIn: num("paidIn") as number, postExpenses: num("postExpenses") } }),
      };
      return send(res, 200, await calcDone(rec, "cgt", input, await calcCapitalGains(input), input.transferDate));
    }

    case "/api/calc/gift": {
      // 증여세 계산(검색 모드 화면 ?view=gift). 금액 · 날짜 · 관계만 받는다.
      const num = (k: string) => numberInput(p.get(k) ?? undefined); // 16진 · 지수 표기 거부(src/calc/input.ts) — 도구 · 화면 · API 세 입구 같은 규칙
      const flag = (k: string) => booleanInput(p.get(k), false);
      const input: GiftInput = {
        giftDate: p.get("giftDate") ?? "",
        value: num("value") as number,
        debt: num("debt"),
        relation: (p.get("relation") ?? "ascendant") as GiftInput["relation"],
        recipientMinor: flag("recipientMinor"),
        recipientResident: invertedBoolean(flag("recipientNonResident")),
        generationSkip: flag("generationSkip"),
        priorGiftsValue: num("priorGiftsValue"),
        priorGiftsTax: num("priorGiftsTax"),
        priorGiftsDeduction: num("priorGiftsDeduction"),
        priorGiftsTaxBase: num("priorGiftsTaxBase"),
        deductionUsed: num("deductionUsed"),
        marriageBirthDeduction: num("marriageBirthDeduction"),
        appraisalFee: num("appraisalFee"),
        filedOnTime: invertedBoolean(flag("filedLate")),
        installmentYears: num("installmentYears"),
      };
      return send(res, 200, await calcDone(rec, "gift", input, await calcGiftTax(input), input.giftDate));
    }

    case "/api/calc/acq": {
      // 취득세 계산(검색 모드 화면 ?view=acq). 금액 · 날짜 · 구분만 받는다 — 이름 · 주소 · 번호는 받지 않는다.
      const num = (k: string) => numberInput(p.get(k) ?? undefined); // 16진 · 지수 표기 거부(src/calc/input.ts) — 도구 · 화면 · API 세 입구 같은 규칙
      const flag = (k: string) => booleanInput(p.get(k));
      const input: AcqInput = {
        acquisitionDate: p.get("acquisitionDate") ?? "",
        cause: (p.get("cause") ?? "purchase") as AcqInput["cause"],
        property: (p.get("property") ?? "house") as AcqInput["property"],
        value: num("value") as number,
        wholeHouseValue: num("wholeHouseValue"),
        standardValue: num("standardValue"),
        exclusiveArea: num("exclusiveArea"),
        debt: num("debt"),
        onerousBracketBasis: (p.get("onerousBracketBasis") || undefined) as AcqInput["onerousBracketBasis"],
        houseCount: num("houseCount"),
        adjustedArea: flag("adjustedArea"),
        temporaryTwo: flag("temporaryTwo"),
        corporate: flag("corporate"),
        donorOneHouse: flag("donorOneHouse"),
        inheritOneHouse: flag("inheritOneHouse"),
        firstHome: flag("firstHome"),
        firstHomeType: (p.get("firstHomeType") || undefined) as AcqInput["firstHomeType"],
        unitRegistered: flag("unitRegistered"),
        depopulationArea: flag("depopulationArea"),
        firstHomeEducationTax: num("firstHomeEducationTax"),
        metropolitan: flag("metropolitan"),
        redevelopmentArea: flag("redevelopmentArea"),
        ruralSmallHouseArea: flag("ruralSmallHouseArea"),
      };
      return send(res, 200, await calcDone(rec, "acq", input, await calcAcquisitionTax(input), input.acquisitionDate));
    }

    case "/api/compare/presets":
      // 비교 틀 목록(화면이 공통 입력 칸을 그린다). build 함수는 빼고 보낸다
      return send(res, 200, { items: PRESETS.map(({ build: _b, ...x }) => x) });

    case "/api/compare/cases": {
      // 경우 비교(?view=compare): 프리셋 + 공통 입력(쿼리) 또는 c=<base64url(JSON CompareInput)>(자유 조립, 8KB). format=md면 마크다운 글
      let input: CompareInput;
      const c = p.get("c");
      const asMd = p.get("format") === "md";
      if (c) {
        if (c.length > 12_000) return send(res, 400, { status: "not_available", reason: "invalid_input", message: "비교 입력이 너무 깁니다(8KB)." });
        try {
          const parsed = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
          if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.scenarios)) throw new Error("scenarios 없음");
          if (jsonDepth(parsed) > 10) throw new Error("너무 깊게 중첩됨");
          // 아는 칸만 골라 새로 만든다(status 같은 모르는 칸은 버린다)
          input = { ...(parsed.title && { title: String(parsed.title) }), ...(parsed.presetId && { presetId: parsed.presetId }), ...(parsed.shared && typeof parsed.shared === "object" && { shared: parsed.shared }), ...(parsed.baseline && { baseline: String(parsed.baseline) }), scenarios: parsed.scenarios };
        } catch (e) {
          return send(res, 400, { status: "not_available", reason: "invalid_input", message: `비교 입력(c)을 읽지 못했습니다: ${(e as Error).message}` });
        }
      } else {
        const preset = p.get("preset") ?? PRESETS[0].id;
        const shared = Object.fromEntries([...p].filter(([k]) => !["preset", "format", "c"].includes(k)));
        const built = buildPreset(preset, shared);
        if ("status" in built) {
          if (asMd) return send(res, 200, built);
          const resultId = await rec({ kind: "compare", via: "compare_ui", outcome: { status: "not_available", reason: "invalid_input", message: built.message }, payload: { preset, stage: "build" } });
          const historySaved = await activity.capture(resultId, "compare", { preset, shared }, built);
          return send(res, 200, { ...built, resultId, historySaved });
        }
        input = built;
      }
      const r = await compareScenarios(input, { syncedAt });
      let hash = "";
      try {
        hash = inputHash("compare", input);
      } catch {
        hash = "";
      }
      if (r.status !== "found") {
        if (asMd) return send(res, 200, r);
        const resultId = await rec({ kind: "compare", via: "compare_ui", outcome: { status: "not_available", reason: r.reason, message: r.message }, payload: { preset: input.presetId, inputHash: hash, input: input as unknown as Record<string, unknown> } });
        const historySaved = await activity.capture(resultId, "compare", input, r);
        return send(res, 200, { ...r, resultId, historySaved });
      }
      // 마크다운 받기(format=md)는 화면이 이미 기록한 비교를 다시 돌리는 것이라 사건을 적지 않는다
      if (asMd) return send(res, 200, compareMarkdown(r), "text/markdown; charset=utf-8");
      const resultId = await rec({
        kind: "compare",
        via: "compare_ui",
        asOf: r.asOfSpan.min,
        outcome: { status: "found" },
        payload: {
          preset: input.presetId,
          inputHash: hash,
          input: input as unknown as Record<string, unknown>,
          nullTotal: r.columns.some((x) => x.total === null),
          nullTotals: r.columns.filter((x) => x.total === null).length,
          mixed: r.asOfSpan.mixed,
          versionsDiffer: r.versionsMatrix.filter((v) => v.differs).length,
          columns: r.columns.map((x) => ({ id: x.id, label: x.label, total: x.total, missing: x.partial.missing })),
        },
        link: { targetKind: "compare" },
        meta: { calcVersion: CALC_VERSION, compareVersion: COMPARE_VERSION },
      });
      // 화면은 받은 결과로 마크다운을 내려받게 markdown도 함께 준다(서버를 다시 부르지 않게)
      const out = { ...r, resultId, meta: { ...r.meta, inputHash: hash }, markdown: compareMarkdown(r) };
      const historySaved = await activity.capture(resultId, "compare", input, out);
      return send(res, 200, { ...out, historySaved });
    }

    case "/api/status": {
      // 장부를 못 읽어도 화면 상태는 내려준다(내부 계정은 계속 쓰고, 관리자는 장부 오류를 보고 복구한다). 선불 계정의 새 유료 요청은 각 경로에서 따로 막는다.
      let billing: Awaited<ReturnType<typeof billingStatus>> | { mode: "unknown"; error: string } | undefined;
      if (user) { try { billing = await billingStatus(DATA_DIR, user); } catch (e) { billing = { mode: "unknown", error: e instanceof AccountError ? e.message : "충전 장부를 확인하지 못했습니다. 관리자에게 확인을 요청해 주세요." }; } }
      return send(res, 200, { ...status(), ai: aiStatus(billing?.mode === "prepaid"), ...(user && { user, role: roleOf(DATA_DIR, user), billing }), records: { enabled: process.env.EVENTS !== "off", failed: events.failed(), failedSnapshots: activity.failedSnapshots() } });
    }

    case "/api/popular":
      return send(res, 200, { items: popular() });

    default:
      return send(res, 404, "없는 주소입니다.", "text/plain; charset=utf-8");
  }
}

// ── 질문 모드(src/web/ask.ts) ─────────────────────────────────────
// POST /api/ask {question, asOf?, deep?} → {id} · GET /api/ask?id= → 상태 · 결과 · GET /api/ask/list → 지난 질문

// 선례 사후 확인(답이 열지 않은 선례를 코드가 열어 작은 모델이 대조)은 열쇠가 있을 때만 — 테스트 · 열쇠 없는 설치에서는 밖으로 나가지 않는다
function checkBackupMaintenance() {
  if (existsSync(path.join(DATA_DIR, "backup-maintenance"))) throw Error("백업을 준비 중입니다. 잠시 뒤 AI 요청을 다시 보내 주세요.");
}
/** 선불 계정의 사용 가능 잔액이 첫 유료 호출의 예약 상한에 못 미치면 402 — 횟수를 차감하거나 기록을 '실패'로 남기기 전에 거른다. */
function prepaidMinimum(available: number, minimum: number, what: string) {
  if (available < minimum) throw new AccountError(`AI 선불 잔액이 부족합니다. ${what} 최소 ${minimum.toLocaleString()}원이 필요합니다(사용 가능 ${available.toLocaleString()}원). 관리자에게 충전을 요청해 주세요.`, 402);
}
function paidLease() {
  const dir = path.join(DATA_DIR, "runtime"); mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ai-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), pid: process.pid }), { flag: "wx", mode: 0o600 });
  const release = () => { try { unlinkSync(file); } catch { /* backup errs conservatively if marker cannot be removed */ } };
  try { checkBackupMaintenance(); } catch (e) { release(); throw e; }
  return release;
}
const askJobs = createAskJobs({
  dir: DATA_DIR,
  // 횟수(consumeQuota)는 첫 유료 호출이 시작될 수 있을 때만 차감한다: 첫 왕복의 예약 상한(기본 모델 기준 — 심층 모델은 askRoute가 질문 길이까지 보고 먼저 거른다)에 못 미치면 시작 전에 거절한다.
  beforePaid: async (user) => { checkBackupMaintenance(); if (AUTH) { const b=await requireMembership(DATA_DIR,user);if(b.mode==='prepaid')prepaidMinimum(b.available,firstTurnReserveKrw(MODELS.default,''),'질문을 시작하려면');await consumeQuota(DATA_DIR, user, "questions"); } checkBackupMaintenance(); },
  ...(hasApiKey() && { postVerify: (text, targets) => verifyPrecedents(text, targets, { ask: askClaude }) }),
  // 질문이 끝나면 이용 기록 한 줄(질문 · 답 본문 없이 비용 · 도구 횟수 · 대조 결과만)
  recordEvent: (user, ev, text) => events.record({ ...ev, actor: events.actorOf(user === "local" ? undefined : user), ...(roleCached(user === "local" ? undefined : user) && { role: roleCached(user) }) }, text),
});
const ASK_BODY_MAX = 16 * 1024;
const activity = createActivity(DATA_DIR, events, askJobs);
const accountRoutes = createAccountRoutes({ dir: DATA_DIR, publicDir: PUBLIC_DIR, activity, send, readBody: readLimited, renewSession });

/** 본문을 상한까지만 읽는다. 넘으면 나머지는 버리며 끝까지 받아(연결을 끊지 않아야 413을 돌려줄 수 있다) undefined. */
function readLimited(req: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (d: Buffer) => {
      size += d.length;
      if (size > limit) over = true;
      else chunks.push(d);
    });
    req.on("end", () => resolve(over ? undefined : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });
}

/**
 * 로그인을 끈 사무실 방식(AUTH=off)에서 질문 모드는 주소창의 이름(Host)이 이 PC를 가리킬 때만 받는다.
 * 남의 웹 페이지가 자기 도메인 이름을 이 PC의 내부 IP로 바꿔 치는 수법(DNS 리바인딩)을 쓰면, 브라우저는 그 페이지를 이 서버와 같은 곳으로 여겨
 * 머리글 검사도 통과하고 저장된 질문 · 답을 읽을 수 있다 — 그런 이름은 점이 든 바깥 도메인이므로 막는다.
 * 받는 것: IP 주소, localhost, 점 없는 PC 이름, .local, 환경변수 ASK_HOSTS(쉼표로 여럿)에 적은 이름.
 */
function hostAllowed(req: IncomingMessage): boolean {
  if (AUTH) return true; // 로그인 쿠키가 그 이름에만 붙으므로 바꿔 친 이름으로는 로그인이 안 된다
  const host = String(req.headers.host ?? "").toLowerCase();
  const name = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.replace(/:\d+$/, "");
  if (!name) return false;
  const extra = (process.env.ASK_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(":") || name === "localhost" || !name.includes(".") || name.endsWith(".local") || extra.includes(name);
}

async function askRoute(req: IncomingMessage, res: ServerResponse, url: URL, user: string): Promise<void> {
  const bad = (status: number, message: string) => send(res, status, { status: "not_available", reason: "invalid_input", message });
  if (!hostAllowed(req)) return send(res, 403, { status: "not_available", reason: "forbidden", message: "이 주소로는 질문 모드를 쓸 수 없습니다. 이 PC의 IP 주소나 이름으로 접속해 주세요(필요하면 ASK_HOSTS에 이름을 적습니다)." });
  const month = () => ({ monthKrw: monthKrw(), budgetKrw: AI_SEARCH.budgetKrw });
  const charges=async(id?:string)=>AUTH?{billing:await billingStatus(DATA_DIR,user),chargedKrw:id?await billedAmount(DATA_DIR,user,id):0}:{};
  if (url.pathname === "/api/ask/list") {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "쓸 수 없는 요청입니다.", "text/plain; charset=utf-8");
    return send(res, 200, { items: await askJobs.list(user) });
  }
  if (req.method === "POST") {
    // 화면의 보내기 단추만: JSON + x-sebeop-ai 머리글(AI 검색과 같은 방식). 다른 사이트의 폼 · 링크 · 미리 읽기는 이것을 붙일 수 없다
    // (붙이려면 브라우저가 사전 확인을 요구하는데 허락하지 않는다) — AUTH=off는 IP만 보므로 이것이 없으면 사무실 PC가 연 아무 페이지가 돈을 쓸 수 있다.
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) return bad(415, "JSON으로 보내야 합니다.");
    if (req.headers["x-sebeop-ai"] !== "1") return send(res, 403, { status: "not_available", reason: "forbidden", message: "질문은 화면의 보내기 단추로만 보낼 수 있습니다." });
    const text = await readLimited(req, ASK_BODY_MAX);
    if (text === undefined) return bad(413, "질문이 너무 깁니다(16KB — 한글 약 5,000자까지).");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return bad(400, "요청을 읽지 못했습니다(JSON이 아님).");
    }
    // 선불: 고른 모델(심층은 Fable)과 질문 길이로 첫 왕복 예약 상한을 어림해, 못 미치면 시작(횟수 차감 · 기록)하지 않는다. 장부 오류는 앞의 requireMembership이 이미 걸렀다.
    if (AUTH) {
      const b = await billingStatus(DATA_DIR, user), o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      if (b.mode === "prepaid") {
        try { prepaidMinimum(b.available, firstTurnReserveKrw(o.deep === true ? MODELS.deep : MODELS.default, typeof o.question === "string" ? o.question : ""), "질문을 시작하려면"); }
        catch (e) { const { httpStatus: _, ...miss } = quotaMiss(e); return send(res, 200, { ...miss, ...month(), ...await charges() }); }
      }
    }
    const r = await askJobs.start(user, body);
    return send(res, 200, { ...r, ...month(),...await charges(r.id) });
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "쓸 수 없는 요청입니다.", "text/plain; charset=utf-8");
  const id = url.searchParams.get("id");
  if (!id) return bad(400, "작업 번호(id)가 없습니다. 질문은 POST로 보냅니다.");
  return send(res, 200, { ...(await askJobs.get(user, id)), ...month(),...await charges(id) });
}

// ── AI 기능 ───────────────────────────────────────────────────────

/** 한 사람이 1분에 누를 수 있는 AI 단추 횟수(실수로 연달아 눌러 한도를 태우지 않게) */
const AI_PER_MINUTE = 8;
/**
 * 서버 전체가 1분에 받는 AI 요청. 로그인을 끈 사무실 방식(AUTH=off)에서는 사람을 IP로만 구별하고,
 * 이 PC 자신(리버스 프록시 자리)에서 온 요청은 X-Forwarded-For를 믿으므로 한 사람 제한을 돌아갈 수 있다 — 전체 상한으로 막는다.
 */
const AI_ALL_PER_MINUTE = 30;
const aiHits = new Map<string, number[]>();
function aiBusy(who: string): boolean {
  const now = Date.now();
  const recent = (key: string) => (aiHits.get(key) ?? []).filter((t) => now - t < 60_000);
  const mine = recent(`u:${who}`);
  const all = recent("*");
  if (mine.length >= AI_PER_MINUTE || all.length >= AI_ALL_PER_MINUTE) return true;
  aiHits.set(`u:${who}`, [...mine, now]);
  aiHits.set("*", [...all, now]);
  // 오래된 사람 기록은 지운다(IP가 계속 바뀌어도 커지지 않게)
  if (aiHits.size > 500) for (const [k, v] of aiHits) if (!v.some((t) => now - t < 60_000)) aiHits.delete(k);
  return false;
}

/** 화면의 AI 단추가 붙이는 머리글. 링크 · 주소창 · 미리보기 · 다른 사이트의 폼은 이것을 붙일 수 없다(붙이려면 CORS 사전 확인이 필요한데 허락하지 않는다). */
const AI_HEADER = "x-sebeop-ai";

/**
 * AI 요청(/api/ai/*): 돈이 드는 요청이라 단추를 눌렀을 때만 받는다 — POST + 화면 머리글.
 * GET이면 브라우저 미리 읽기 · 메신저 링크 미리보기 · 방문 기록 다시 열기만으로 호출되고,
 * 머리글이 없으면 같은 망의 PC가 연 아무 웹 페이지가 폼으로 보낼 수 있다(AUTH=off는 쿠키 없이 IP만 본다).
 */
async function handleAi(req: IncomingMessage, res: ServerResponse, pathname: string, user: string | undefined): Promise<void> {
  if (pathname !== "/api/ai/search" && pathname !== "/api/ai/case") return send(res, 404, { status: "not_available", reason: "not_found", message: "없는 주소입니다." });
  if (req.method !== "POST") {
    res.setHeader("allow", "POST");
    return send(res, 405, { status: "not_available", reason: "method", message: "AI 요청은 화면의 단추로만 보낼 수 있습니다." });
  }
  if (req.headers[AI_HEADER] !== "1") return send(res, 403, { status: "not_available", reason: "forbidden", message: "AI 요청은 화면의 단추로만 보낼 수 있습니다." });
  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse((await readBody(req, 8192)) || "{}");
    if (parsed && typeof parsed === "object") body = parsed;
  } catch {
    return send(res, 400, { status: "not_available", reason: "invalid_input", message: "요청 형식이 올바르지 않습니다." });
  }
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  if (aiBusy(user ?? clientOf(req))) return send(res, 200, { status: "not_available", reason: "ai_failed", message: "AI 요청이 잇따라 들어왔습니다. 1분쯤 뒤에 다시 눌러 주세요." });
  // AI로 찾기: 검색어는 개인 번호를 가린 뒤 밖으로 나간다(src/ai/mask.ts).
  const kind = pathname === '/api/ai/search' ? 'search' as const : 'summary' as const;
  // 선불은 횟수 차감 전에 최소 잔액(첫 요청의 예약 상한)을 본다 — 횟수만 깎이고 유료 호출 0건으로 끝나지 않게. 거절 사유는 ai_failed가 아니라 한도(over_budget)로 돌려준다.
  let quotaError: unknown;
  const beforePaid = async () => {
    try {
      checkBackupMaintenance();
      if (AUTH && user) { const b = await billingStatus(DATA_DIR, user); if (b.mode === 'prepaid') prepaidMinimum(b.available, aiMinimumKrw(kind), kind === 'search' ? 'AI 검색에는' : '사건 요약에는'); await consumeQuota(DATA_DIR, user, "summaries"); }
      checkBackupMaintenance();
    } catch (e) { quotaError = e; throw e; }
  };
  let release: (() => void) | undefined;
  try {
    release = paidLease();
    const ref=randomUUID();
    const run=()=>pathname==='/api/ai/search'?aiSearch(str('q'),{today:today(),beforePaid,...(user&&{user})}):aiCase(str('src'),str('id'),{beforePaid,...(user&&{user})});
    // 사건 AI 요약: 한 번 만든 것은 저장해 두고 다시 보여준다(비용 0)
    let result=await billingContext({dir:DATA_DIR,user:user??'local',ref,kind},run);
    // 사건 요약(src/ai/case.ts)은 beforePaid의 거절을 아직 ai_failed로 감싼다 — 여기서 한도 사유로 되돌린다
    if (quotaError && result.status === 'not_available' && result.reason === 'ai_failed') result = quotaMiss(quotaError);
    const { httpStatus, ...body } = result as AiMiss & { httpStatus?: number };
    return send(res,httpStatus??200,{...body,...(AUTH&&user&&{billing:await billingStatus(DATA_DIR,user),chargedKrw:await billedAmount(DATA_DIR,user,ref)})});
  } catch (e) { return send(res, 503, { status: "not_available", reason: "busy", message: e instanceof Error ? e.message : "AI 요청을 준비하지 못했습니다." }); }
  finally { release?.(); }
}

/** 화면이 AI 단추를 보일지 정한다: 열쇠 유무 · 이번 달 쓴 돈 · 한도 */
function aiStatus(prepaid = false) {
  const blocked = aiGate({ prepaid });
  return { on: !blocked, ...(blocked && { reason: blocked.reason, message: blocked.message }), monthKrw: monthKrw(), budgetKrw: AI_SEARCH.budgetKrw };
}

// ── 자료 상태 · 매일 갱신 ─────────────────────────────────────────

let lastUpdateWarned = false;

/** 잘린 줄·자유 글 정리 기록은 갱신 성공 기록이 아니다. 기록을 못 읽어도 HTTP 서버는 유지한다. */
function lastUpdate() {
  try { return lastCompletedUpdate(DATA_DIR); }
  catch { if (!lastUpdateWarned) { lastUpdateWarned = true; console.error("[갱신 기록] 실행 기록을 읽지 못했습니다."); } return undefined; }
}

const kstDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date(iso));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

let updating = false;

function status() {
  const t = today();
  const syncedAt = loadCorpus().syncedAt;
  const staleDays = syncedAt ? daysBetween(syncedAt, t) : undefined;
  const last = lastUpdate();
  const health = readUpdateHealth(DATA_DIR);
  return {
    today: t,
    lawsSyncedAt: syncedAt,
    staleDays,
    stale: staleDays === undefined || staleDays >= STALE_DAYS,
    updating: updating || health.running,
    updates: { needsAttention: health.needsAttention, message: health.needsAttention ? "일부 자료의 갱신 확인이 필요합니다. 관리자에게 알려 주세요." : health.message },
    autoUpdate: AUTO_UPDATE,
    lastUpdate: last && { at: last.at, ok: last.ok, failures: last.failures, newVersions: last.newVersions.length, added: last.added },
    recent: recentPromulgations(t),
    /** 예규 본문을 받아 둔 수 / 전체(밤마다 채운다) */
    nts: { ...ntsFillStatus(), filling },
  };
}

/**
 * 최근 60일 사무실에서 자주 찾은 조문 · 법령(두 번 이상). 10분마다 다시 센다.
 * search.jsonl은 회전하지 않아 계속 커지므로 통째로 읽지 않고(lessons 54) 파일 끝 POPULAR_TAIL_BYTES만 읽는다 —
 * 검색 한 줄 ≈ 150~250B라 8MB면 3~5만 건, 사무실 하루 500건이면 60일을 넉넉히 덮는다. 더 오래된 머리는 60일 밖이라 어차피 세지 않는다.
 */
const POPULAR_TAIL_BYTES = 8 * 1024 * 1024;
let popularCache: { at: number; items: { label: string; n: number }[] } | undefined;
function popular(): { label: string; n: number }[] {
  if (popularCache && Date.now() - popularCache.at < 10 * 60 * 1000) return popularCache.items;
  const file = path.join(LOG_DIR, "search.jsonl");
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const counts = new Map<string, number>();
  if (existsSync(file)) {
    let lines: string[] = [];
    try {
      const size = statSync(file).size, start = Math.max(0, size - POPULAR_TAIL_BYTES), buf = Buffer.alloc(size - start);
      const fd = openSync(file, "r");
      try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
      lines = buf.toString("utf8").split("\n");
      if (start) lines.shift(); // 중간에서 시작했으면 첫 조각은 잘린 줄
    } catch (e) {
      void log("errors.jsonl", { where: "popular", error: String((e as Error)?.message ?? e) });
    }
    for (const line of lines) {
      if (!line) continue;
      try {
        const o = JSON.parse(line);
        if (o.label && o.at >= since) counts.set(o.label, (counts.get(o.label) ?? 0) + 1);
      } catch {
        // 깨진 줄은 건너뛴다
      }
    }
  }
  const items = [...counts].filter(([, n]) => n >= 2).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, 8);
  popularCache = { at: Date.now(), items };
  return items;
}

function reloadData(): void {
  memoStore.clear();
  resetCorpus();
  resetRulingsIndex();
  resetCaseLists();
  resetDocuments();
  resetBrowse();
  resetAnnexes();
  resetAdmrul();
  resetBsc();
  resetExe();
  resetTaxlawList();
  resetSemantic();
  resetDelegation();
  warm();
}

function runUpdate(): void {
  if (updating) return;
  updating = true;
  console.log(`[갱신] 시작 ${new Date().toISOString()}`);
  const child = spawn(process.execPath, ["--env-file-if-exists=.env", "scripts/update.ts"], { cwd: path.resolve(import.meta.dirname, "..", ".."), stdio: "inherit" });
  child.on("close", (code) => {
    updating = false;
    console.log(`[갱신] 끝 (코드 ${code}) — 새 자료를 다시 읽습니다`);
    reloadData();
  });
  child.on("error", (e) => {
    updating = false;
    console.error(`[갱신] 실행 실패: ${e.message}`);
  });
}

// ── 예규 본문 채우기 ─────────────────────────────────────────────
// 서버가 켜져 있는 동안 본문이 없는 예규를 최신부터 한 건씩 받는다. 끄면 멈추고, 켜면 받아 둔 것을 건너뛰고 이어서 받는다
// (노트북처럼 껐다 켜는 PC에서도 조금씩 찬다). 속도: 새벽(NTS_FAST_FROM ~ NTS_FAST_UNTIL, 한국 시간)은 요청 간격 2초,
// 낮에는 4초. fetchNtsBody의 줄을 직원 검색과 함께 쓰므로 검색이 뒤로 밀려도 한 건(몇 초)만 기다린다.
// 오류가 연달아 NTS_FILL_MAX_ERRORS번 나면 멈추고 NTS_FILL_COOLDOWN_MIN분 뒤 다시 시도한다(형식이 바뀌었거나 막혔을 수 있다 → 기록을 본다).
const NTS_FAST_FROM = process.env.NTS_FILL_FROM ?? "00:30";
const NTS_FAST_UNTIL = process.env.NTS_FILL_UNTIL ?? "07:00";
const NTS_DAY_EXTRA_MS = 2000;
const NTS_FILL_MAX_ERRORS = 5;
const NTS_FILL_COOLDOWN_MIN = 60;
let filling = false;
let fillPausedUntil = 0;

const kstTime = () =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());

async function fillNts(): Promise<void> {
  // 매일 갱신(scripts/update.ts)은 별도 프로세스라 요청 간격 줄이 따로다 — 같이 돌면 국세법령정보시스템에 2초에 두 번 가게 되므로 갱신 중엔 쉰다.
  if (filling || updating || Date.now() < fillPausedUntil) return;
  filling = true;
  const started = new Date().toISOString();
  let fetched = 0;
  let errors = 0;
  let lastError = "";
  try {
    for (const c of ntsFillCandidates()) {
      if (updating) break;
      const now = kstTime();
      const fast = now >= NTS_FAST_FROM && now < NTS_FAST_UNTIL;
      if (!fast) await new Promise((r) => setTimeout(r, NTS_DAY_EXTRA_MS));
      const r = await fetchNtsBody(c.id, c.dcm);
      if (r.ok) {
        fetched++;
        errors = 0;
      } else {
        errors++;
        lastError = r.message;
        if (errors >= NTS_FILL_MAX_ERRORS) {
          fillPausedUntil = Date.now() + NTS_FILL_COOLDOWN_MIN * 60 * 1000;
          break;
        }
      }
    }
  } finally {
    filling = false;
    const st = ntsFillStatus();
    const stopped = errors >= NTS_FILL_MAX_ERRORS;
    if (fetched || stopped) {
      console.log(`[예규 채우기] ${fetched}건 받음, 누적 ${st.have}/${st.total}${stopped ? ` — 오류 ${errors}번 연속으로 ${NTS_FILL_COOLDOWN_MIN}분 쉼: ${lastError}` : ""}`);
      void log("nts-fill.jsonl", { started, fetched, have: st.have, total: st.total, ...(stopped && { stopped: true, lastError }) });
    }
  }
}

/** 10분마다: 갱신 시각이 지났고 오늘 갱신 기록이 없으면 돌린다. */
let rotatedOn = "";
function scheduleUpdates(): void {
  const check = () => {
    // 타이머 안의 예외는 잡아 주는 곳이 없어 서버를 통째로 꺼뜨린다 — 점검이 실패해도 기록만 남기고 다음 점검을 기다린다.
    try {
      const now = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
      const last = lastUpdate();
      if (now >= UPDATE_AT && (!last || kstDate(last.at) !== today())) runUpdate();
      void fillNts(); // 이미 돌고 있거나 쉬는 중이면 그냥 돌아온다
      // 이용 기록의 자유 글(검색어 · 피드백 설명)은 90일이 지난 달 파일을 하루 한 번 지운다
      if (rotatedOn !== today()) {
        rotatedOn = today();
        void events.rotateText().then((r) => {
          if (r.removed.length) void log("updates.jsonl", { what: "events-text rotate", removed: r.removed });
        });
      }
    } catch (e) {
      console.error(`[점검] 실패: ${(e as Error).stack ?? e}`);
      void log("errors.jsonl", { where: "scheduleUpdates", error: String((e as Error)?.stack ?? e) });
    }
  };
  setInterval(check, 10 * 60 * 1000);
  setTimeout(check, 60 * 1000);
}

function warm(): void {
  const t = Date.now();
  loadCorpus();
  warmDocuments();
  buildArticleIndex(today());
  // 키워드 검색을 한 번 돌려 나머지 목록(국세청 판례 · 심사례 · 예규 요지, 행정규칙, 통칙, 집행기준, 별표)도 미리 읽는다 —
  // 안 그러면 켠 뒤 · 매일 갱신 뒤 첫 검색이 느리다(서버 1코어에서 약 20초).
  void searchRulings("준비")
    .then(() => runSearch("준비", { today: today() }))
    .catch(() => undefined)
    .then(() => console.log(`색인 준비 완료 (${((Date.now() - t) / 1000).toFixed(1)}초)`));
  // 의미 검색: 색인 파일을 읽고 모델을 미리 연다(받아 둔 모델만 — 없으면 키워드 검색만 동작)
  const sem = loadSemantic();
  if (sem.rows) {
    loadModel(false).then(
      () => console.log(`의미 검색 준비 완료 (${sem.rows.toLocaleString()}건)`),
      (e) => console.log(`의미 검색 모델을 열지 못함 — 키워드 검색만 씁니다: ${(e as Error).message}`),
    );
  } else console.log(process.env.SEMANTIC === "off" ? "의미 검색 꺼짐(SEMANTIC=off) — 키워드 검색만 씁니다" : "의미 검색 색인 없음 — 키워드 검색만 씁니다(npm run semantic)");
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    // 주소의 검색어 · 계산 입력도 가린 뒤 적는다(오류 기록에 고객 번호가 남지 않게)
    void log("errors.jsonl", { url: maskPersonal(safeDecode(String(req.url ?? ""))), error: String(e?.stack ?? e) });
    if (!res.headersSent) send(res, 500, { status: "error", message: "서버 오류가 났습니다. 잠시 뒤 다시 시도해 주세요." });
  });
});

server.listen(PORT, "0.0.0.0", () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((n) => n && n.family === "IPv4" && !n.internal)
    .map((n) => n!.address);
  console.log(`세법 검색 서버: http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  다른 PC에서: http://${ip}:${PORT}`);
  // 이전 프로세스가 죽으며 남긴 잠금(죽은 pid · 시효 지남)은 시작할 때 치운다 — 산 프로세스(동시에 도는 CLI)의 잠금은 둔다
  const reclaimed = reclaimStaleLocks([path.join(DATA_DIR, "quota", "write.lock"), path.join(DATA_DIR, "auth", "users.lock")]);
  if (reclaimed.length) {
    console.log(`고아 잠금 정리: ${reclaimed.join(", ")}`);
    void log("errors.jsonl", { where: "startup", what: "stale lock reclaimed", files: reclaimed });
  }
  if (AUTH) {
    const n = listUsers(DATA_DIR).length;
    console.log(n ? `로그인 켜짐(AUTH=on) — 계정 ${n}개` : "로그인 켜짐(AUTH=on) — 계정이 없어 아무도 들어올 수 없습니다. npm run user -- add 이름 으로 만드세요.");
  }

  // 첫 검색이 느리지 않게 색인을 미리 읽는다.
  warm();
  if (AUTO_UPDATE) {
    scheduleUpdates();
    console.log(`매일 ${UPDATE_AT}(한국 시간)에 법령 · 재결례 · 판례를 갱신합니다.`);
  } else console.log("자동 갱신 꺼짐(--no-update)");
});
