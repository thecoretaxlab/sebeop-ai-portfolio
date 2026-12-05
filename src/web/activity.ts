// 관리자의 사례 검토. 기존 이용 장부를 재사용하고, 계산 당시 결과는 별도 불변 파일로 보존한다.
//
// 읽는 양(점검 2026-10-17 확정 11): 목록 · 상세는 요청 범위(from) 밖의 달 파일을 열지 않는다 — 검수 · 의견 · 가림은 대상 사건보다 늦게 적히므로
// 대상이 범위 안이면 그 후속 사건도 범위 안이다. 달마다 작은 집계(검수 · 의견 · 질문 연결 · 가림 대상)를 파일 크기 · mtime 열쇠로 기억해
// 본 목록 훑기 한 번 외에 같은 파일을 다시 읽지 않는다. 응답 모양은 그대로다.
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { maskPersonal } from "../ai/mask.ts";
import { AccountError, listUsers, publicUser } from "./auth.ts";
import type { AskJobs, AskSummary } from "./ask.ts";
import { kstMonth, type EventsStore, type EventKind, type UsageEvent } from "./events.ts";
import { ID_SHAPE } from "./id.ts";

export const REVIEW_STATES = ["pending", "verified", "needs_fix", "excluded"] as const;
/** 검수 분류 — 장기 장부(events/)의 payload에 남으므로 자유 글이 아니라 정해진 목록에서만 고른다(피드백 FB_ISSUES와 같은 집합). 자유 분류는 의견 글에 적는다. */
export const REVIEW_TAGS = ["세율", "공제", "기한", "시행본", "인용", "쟁점누락", "입력안내", "기타"] as const;
const KINDS: EventKind[] = ["search", "article_view", "doc_view", "calc", "compare", "ask", "feedback"];
const MONTH_FILE = /^(\d{4}-\d{2})\.jsonl$/;
function masked(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return maskPersonal(v);
  if (depth > 20) return "[생략]";
  if (Array.isArray(v)) return v.map((x) => masked(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x, depth + 1)]));
  return v;
}
/** 질문 번호(YYYYMMDD-…, 한국 날짜)의 그날 0시(KST)를 UTC ISO로 — 질문 사건은 그 뒤에 적힌다 */
function askDayStart(askId: string): string {
  return new Date(Date.UTC(Number(askId.slice(0, 4)), Number(askId.slice(4, 6)) - 1, Number(askId.slice(6, 8))) - 9 * 3600_000).toISOString();
}
/** 한국 달 "YYYY-MM"의 [시작, 끝] UTC ISO */
function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1) - 9 * 3600_000).toISOString(), to: new Date(Date.UTC(y, m, 1) - 9 * 3600_000 - 1).toISOString() };
}

interface Review { id: string; at: string; target: string; verdict: unknown; tags: unknown }
interface Opinion { id: string; at: string; actor: string; target: string; verdict: unknown }
/** 한 달 파일의 부수 집계 — 파일 크기 · mtime이 같으면 다시 읽지 않는다 */
interface MonthSide { size: number; mtimeMs: number; reviews: Review[]; feedback: Opinion[]; askKeys: string[]; redacted: string[] }

export function createActivity(dir: string, events: EventsStore, asks: Pick<AskJobs, "get"> & Partial<Pick<AskJobs, "list">>) {
  let failedSnapshots = 0;
  const resultsDir = path.join(dir, "events", "results");
  const eventsDir = path.join(dir, "events");
  const sideCache = new Map<string, MonthSide>();
  function savedQuestion(name: string, q: AskSummary) {
    return { id: q.id, at: q.startedAt, kind: "ask" as const, actor: events.actorOf(name), source: "saved_question" as const, questionStatus: q.status,
      payload: {}, outcome: { status: q.status === "done" ? "found" as const : q.status === "failed" ? "error" as const : "not_available" as const },
      meta: { syncedAt: "" }, link: { askId: q.id }, v: 1 as const, site: "", via: "ask" as const, ttl: "keep" as const };
  }
  async function find(id: string): Promise<UsageEvent | undefined> {
    if (!ID_SHAPE.test(id)) return undefined;
    const month = Number(id.slice(4, 6));
    if (month < 1 || month > 12) return undefined;
    const { from, to } = monthRange(`${id.slice(0, 4)}-${id.slice(4, 6)}`);
    for await (const ev of events.readEvents({ from, to })) if (ev.id === id && KINDS.includes(ev.kind)) return ev;
    return undefined;
  }
  /** from 이후(그 달 포함)의 달 파일 이름들 */
  async function monthsSince(from: string): Promise<string[]> {
    const lo = kstMonth(new Date(from));
    let names: string[] = [];
    try { names = await readdir(eventsDir); } catch { return []; }
    return names.map((n) => MONTH_FILE.exec(n)?.[1]).filter((m): m is string => !!m && m >= lo).sort();
  }
  async function sideOf(month: string): Promise<MonthSide | undefined> {
    const file = path.join(eventsDir, `${month}.jsonl`);
    let st: { size: number; mtimeMs: number };
    try { st = await stat(file); } catch { sideCache.delete(month); return undefined; }
    const hit = sideCache.get(month);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;
    const side: MonthSide = { size: st.size, mtimeMs: st.mtimeMs, reviews: [], feedback: [], askKeys: [], redacted: [] };
    // 가림(redact)은 여기서 적용하지 않고 대상 id만 모아 둔다 — 가린 질문의 연결 열쇠는 저장 파일을 다시 끌어오지 않기 위해 필요하다
    for await (const ev of events.readEvents({ ...monthRange(month), kinds: ["review", "feedback", "ask", "redact"], includeRedacted: true })) {
      if (ev.kind === "review") {
        const target = typeof ev.payload.recordId === "string" ? ev.payload.recordId : ev.link?.target;
        if (target) side.reviews.push({ id: ev.id, at: ev.at, target, verdict: ev.payload.verdict, tags: ev.payload.tags });
      } else if (ev.kind === "feedback") {
        if (ev.link?.target) side.feedback.push({ id: ev.id, at: ev.at, actor: ev.actor, target: ev.link.target, verdict: ev.payload.verdict });
      } else if (ev.kind === "ask") {
        if (ev.link?.askId) side.askKeys.push(ev.actor + ":" + ev.link.askId);
      } else if (typeof ev.link?.target === "string") side.redacted.push(ev.link.target);
    }
    sideCache.set(month, side); // 읽기 전 크기로 기억한다 — 읽는 동안 덧붙여졌으면 다음 요청이 다시 읽는다
    return side;
  }
  /** from 이후 달들의 부수 집계를 합친 것 */
  async function sides(from: string) {
    const list = (await Promise.all((await monthsSince(from)).map(sideOf))).filter((s): s is MonthSide => !!s);
    const redacted = new Set(list.flatMap((s) => s.redacted));
    const reviewMap = new Map<string, Review>();
    for (const s of list) for (const r of s.reviews) if (!redacted.has(r.id) && (!reviewMap.has(r.target) || r.at >= reviewMap.get(r.target)!.at)) reviewMap.set(r.target, r);
    const feedback = list.flatMap((s) => s.feedback).filter((f) => !redacted.has(f.id));
    const askKeys = new Set(list.flatMap((s) => s.askKeys));
    return { reviewMap, feedback, askKeys };
  }
  return {
    failedSnapshots: () => failedSnapshots,
    /** 저장 실패는 계산을 막지 않는다. 결과 파일은 덮어쓰지 않고 실패 수를 관리 화면에 표시한다. */
    async capture(id: string, kind: "calc" | "compare", input: unknown, result: unknown): Promise<boolean> {
      if (!events.enabled() || !ID_SHAPE.test(id)) return false;
      try {
        await mkdir(resultsDir, { recursive: true });
        await writeFile(path.join(resultsDir, `${id}.json`), JSON.stringify(masked({ id, kind, capturedAt: new Date().toISOString(), original: true, input, result })), { flag: "wx", mode: 0o600 });
        return true;
      } catch { failedSnapshots++; return false; }
    },
    find,
    async list(p: URLSearchParams, owner?: string) {
      const days = Number(p.get("days") ?? "30"), limit = Number(p.get("limit") ?? "40");
      if (!Number.isInteger(days) || days < 1 || days > 730 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new AccountError("기간은 1~730일, 건수는 1~100건으로 지정해 주세요.");
      const before = p.get("before") ?? "";
      if (before && !ID_SHAPE.test(before)) throw new AccountError("페이지 지정을 확인해 주세요.");
      // 본인 조회는 주소의 user 값에 관계없이 세션 소유자로 고정한다.
      const name = owner ?? p.get("user") ?? "", kind = p.get("kind") ?? "";
      const category = p.get("category") ?? "all", calc = p.get("calc") ?? "", reviewFilter = owner ? "" : p.get("review") ?? "";
      const groups: Record<string, EventKind[]> = { all: KINDS, work: ["ask", "calc", "compare"], ask: ["ask"], calc: ["calc", "compare"], lookup: ["search", "article_view", "doc_view"], feedback: ["feedback"] };
      if (!groups[category] || (calc && !["cgt", "gift", "acq", "dividend", "compare"].includes(calc)) || (reviewFilter && ![...REVIEW_STATES, "attention"].includes(reviewFilter as any))) throw new AccountError("기록 분류·계산기·확인 상태를 확인해 주세요.");
      const users = listUsers(dir), actors = new Map(users.map((u) => [events.actorOf(u.name), publicUser(u)]));
      if (name && !users.some((u) => u.name === name)) throw new AccountError("계정이 없습니다.", 404);
      if (kind && !KINDS.includes(kind as EventKind)) throw new AccountError("기록 종류를 확인해 주세요.");
      const from = new Date(Date.now() - days * 86_400_000).toISOString();
      // 검수 · 의견 · 질문 연결은 범위 안 달들의 집계에서 — 대상보다 늦게 적히므로 범위 밖 달을 열 필요가 없다
      const side = await sides(from);
      const reviewMap = owner ? new Map<string, Review>() : side.reviewMap;
      const votes = new Map<string, { useful: number; wrong: number; unsure: number }>();
      const ownerActor = owner ? events.actorOf(owner) : undefined;
      for (const f of side.feedback) {
        if (ownerActor && f.actor !== ownerActor) continue;
        if (!["useful", "wrong", "unsure"].includes(String(f.verdict))) continue;
        const key = f.actor + ":" + f.target, counts = votes.get(key) ?? { useful: 0, wrong: 0, unsure: 0 };
        counts[f.verdict as keyof typeof counts]++; votes.set(key, counts);
      }
      const feedback = (ev: UsageEvent) => votes.get(ev.actor + ":" + (ev.kind === "ask" ? ev.link?.askId ?? ev.id : ev.id)) ?? { useful: 0, wrong: 0, unsure: 0 };
      const reviewOf = (ev: UsageEvent) => ["ask", "calc", "compare"].includes(ev.kind) ? reviewMap.get(ev.id)?.verdict ?? "pending" : null;
      const items: (UsageEvent & { source?: "saved_question"; questionStatus?: string })[] = [], byUser = new Map<string, { name: string; displayName: string; firm?: string; count: number; asks: number; calculations: number; unresolved: number; lastAt: string }>();
      let count = 0, calculations = 0, asksCount = 0, unresolved = 0;
      function consider(ev: UsageEvent & { source?: "saved_question"; questionStatus?: string }) {
        if (!groups[category].includes(ev.kind)) return;
        if (calc && !(calc === "compare" ? ev.kind === "compare" : ev.kind === "calc" && ev.payload.calc === calc)) return;
        const review = reviewOf(ev), f = feedback(ev);
        if (reviewFilter === "attention" ? !(review === "needs_fix" || review === "pending" && (f.wrong || f.unsure)) : reviewFilter && review !== reviewFilter) return;
        count++;
        if (ev.kind === "calc" || ev.kind === "compare") calculations++;
        if (ev.kind === "ask") asksCount++;
        if (ev.outcome.status !== "found") unresolved++;
        const n = actors.get(ev.actor)?.name ?? "계정 미연결";
        const stat = byUser.get(ev.actor) ?? { name: n, displayName: actors.get(ev.actor)?.displayName ?? n, firm: actors.get(ev.actor)?.firm, count: 0, asks: 0, calculations: 0, unresolved: 0, lastAt: "" };
        stat.count++; stat.asks += Number(ev.kind === "ask"); stat.calculations += Number(ev.kind === "calc" || ev.kind === "compare");
        stat.unresolved += Number(ev.outcome.status !== "found"); if (ev.at > stat.lastAt) stat.lastAt = ev.at;
        byUser.set(ev.actor, stat);
        if (before && ev.id >= before) return;
        // 메모리에는 한 페이지 + 다음 페이지 존재 확인용 한 건만 둔다.
        const i = items.findIndex((x) => x.id < ev.id);
        if (i < 0) items.push(ev); else items.splice(i, 0, ev);
        if (items.length > limit + 1) items.pop();
      }
      for await (const ev of events.readEvents({ from, kinds: kind ? [kind as EventKind] : KINDS, ...(name && { actor: events.actorOf(name) }) })) consider(ev);
      // 이용 장부 도입 전 질문·현재 작성 중인 질문도 기존 답변 저장소에서 읽기만 한다.
      if (asks.list && groups[category].includes("ask") && (!kind || kind === "ask") && !calc && !reviewFilter) {
        // 가린 질문을 저장 파일에서 다시 끌어오지 않도록 비표시 사건까지 연결 여부를 확인한다(집계의 askKeys는 가림을 거르지 않은 것).
        for (const u of users.filter(u => !name || u.name === name)) for (const q of await asks.list(u.name)) {
          if (q.startedAt < from || !ID_SHAPE.test(q.id) || side.askKeys.has(events.actorOf(u.name) + ":" + q.id)) continue;
          consider(savedQuestion(u.name, q));
        }
      }
      const page = items.slice(0, limit);
      const rows = [];
      for (const ev of page) {
        const user = actors.get(ev.actor);
        const answer = ev.kind === "ask" && user && ev.link?.askId ? await asks.get(user.name, ev.link.askId) : undefined;
        const preview = answer && "question" in answer ? answer.question.slice(0, 160) : ["search", "feedback"].includes(ev.kind) ? (await events.readText(ev.id))?.slice(0,160) : undefined;
        rows.push({ ...ev, user, preview, feedback: feedback(ev), ...(!owner && { review: ev.source ? null : reviewOf(ev) }) });
      }
      return { items: rows,
        next: items.length > limit ? page.at(-1)!.id : null, summary: { count, calculations, asks: asksCount, unresolved }, ...(!owner && { byUser: [...byUser.values()].sort((a, b) => b.count - a.count) }),
        records: { enabled: events.enabled(), ...(!owner && { failed: events.failed(), failedSnapshots }) }, from };
    },
    async savedDetail(id: string, name: string) {
      const user=listUsers(dir).find(u=>u.name===name);
      if (!user || !ID_SHAPE.test(id)) throw new AccountError("질문을 찾을 수 없습니다.",404);
      // 장부에 연결된 질문은 기존 상세의 소유권·가림 검사를 사용해야 한다. 질문 사건은 질문을 시작한 날 뒤에 적힌다.
      for await (const ev of events.readEvents({kinds:["ask"],actor:events.actorOf(name),includeRedacted:true,from:askDayStart(id)})) if(ev.link?.askId===id) throw new AccountError("이용 내역의 질문 항목에서 열어 주세요.",404);
      const answer=await asks.get(name,id);
      if (!('question' in answer)) throw new AccountError("질문을 찾을 수 없습니다.",404);
      return {event:savedQuestion(name,{id,title:answer.question,startedAt:answer.startedAt,status:answer.status,deep:answer.deep}),user:publicUser(user),answer,originalAvailable:false};
    },
    async detail(id: string, viewer?: string) {
      const ev = await find(id);
      if (!ev || viewer && ev.actor !== events.actorOf(viewer)) throw new AccountError("기록이 없거나 열람할 수 없는 기록입니다.", 404);
      const owner = listUsers(dir).find((u) => events.actorOf(u.name) === ev.actor);
      let original: unknown, answer: unknown;
      if (ev.kind === "calc" || ev.kind === "compare") {
        try { original = JSON.parse(await readFile(path.join(resultsDir, `${ev.id}.json`), "utf8")); } catch { /* 도입 전 기록은 요약만 표시, 재계산하지 않는다. */ }
      }
      if (ev.kind === "ask" && owner && ev.link?.askId) answer = await asks.get(owner.name, ev.link.askId);
      // 검수 · 의견은 이 사건보다 늦게 적혔으므로 이 사건의 달부터만 본다
      const side = await sides(ev.at);
      const review = viewer ? undefined : side.reviewMap.get(id);
      let target = ev.link?.target ? await find(ev.link.target) : undefined;
      if (!target && ev.kind === "feedback" && ev.link?.targetKind === "ask" && ev.link.target && ID_SHAPE.test(ev.link.target)) {
        // 질문 의견의 대상은 질문 번호 — 질문 사건은 질문을 시작한 날부터 이 의견 사이에 적혔다
        for await (const item of events.readEvents({ kinds: ["ask"], actor: ev.actor, from: askDayStart(ev.link.target), to: ev.at })) if (item.link?.askId === ev.link.target) { target = item; break; }
      }
      if (viewer && target?.actor !== ev.actor) target = undefined;
      const opinions=[];
      const opinionTarget=ev.kind==='ask'?ev.link?.askId:ev.id;
      if (['ask','calc','compare'].includes(ev.kind)) for (const opinion of side.feedback) if(opinion.actor===ev.actor&&opinion.target===opinionTarget){
        opinions.push({at:opinion.at,verdict:opinion.verdict,text:await events.readText(opinion.id)});if(opinions.length>10)opinions.shift();
      }
      return { event: ev, user: owner ? publicUser(owner) : undefined, original, answer, text: await events.readText(id),
        opinions,
        ...(!viewer && { review: review ? { verdict: review.verdict, at: review.at, text: await events.readText(review.id), tags: review.tags } : { verdict: "pending" } }),
        originalAvailable: !!original, ...(target && { target }) };
    },
    async review(operator: string, id: string, verdict: string, note: string, tags: string[]) {
      if (!events.enabled()) throw new AccountError("기록 저장이 꺼져 있어 검수 결과를 저장할 수 없습니다.", 503);
      const picked = [...new Set(tags)];
      if (!(REVIEW_STATES as readonly string[]).includes(verdict) || note.length > 1500 || picked.length > 5 || picked.some((t) => !(REVIEW_TAGS as readonly string[]).includes(t)))
        throw new AccountError(`검수 상태·의견(1,500자 이내)·분류(${REVIEW_TAGS.join(" · ")} 중 5개 이내)를 확인해 주세요. 그 밖의 분류는 의견 글에 적어 주세요.`);
      const source = await find(id);
      if (!source) throw new AccountError("기록이 없거나 열람에서 제외된 기록입니다.", 404);
      const target = source.kind === "ask" ? source.link?.askId ?? id : source.kind === "feedback" ? source.link?.target ?? id : id;
      // 단순히 AI가 답을 완성했다고 verified로 올리지 않는다. 관리자의 명시적 검토 결과만 기록한다.
      // 의견 글은 가린 뒤 영구 보존 폴더(events/text-keep)에 — 90일 회전 대상이 아니다(검수 기록은 사례 검토용으로 별도 보관한다는 안내와 같게).
      const failures = events.failed();
      const reviewId = await events.record({ kind: "review", actor: events.actorOf(operator), role: "admin", via: "api", outcome: { status: "found" },
        payload: { verdict, tags: picked, recordId: id, unverified: verdict !== "verified" }, link: { target, targetKind: "event" }, ttl: "keep" }, note || undefined, { keepText: true });
      if (!reviewId || events.failed() !== failures) throw new AccountError("검수 기록을 저장하지 못했습니다. 다시 시도해 주세요.", 503);
      return { id: reviewId };
    },
  };
}
