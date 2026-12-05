// 이용 기록(사건 장부): 검색 · 조문 열람 · 문서 열람 · 계산 · 비교 · 질문 · 피드백 · 검수 · 가림 · 동의를 한 장부에 적는다(docs/이용기록.md).
//
// 왜 장부 하나인가(lessons 45): 기능마다 로그를 따로 두면 "어느 조문을 많이 보는가 · 어디서 확인할 수 없음이 나는가 · 계산기에 어떤 입력이
// 빠지는가 · 질문 답이 쓸모 있었는가"를 한 번에 셀 수 없다. 사건 하나 = 한 줄(JSONL) · 같은 열 사전 v1.
//
//  - 저장: dir/events/YYYY-MM.jsonl — 달은 한국 시간(id · 집계 · 보존도 한국 시간), at은 UTC ISO. 줄 머리는 {"v":1,"at":…} 순서 고정 —
//    쓰다 꺼져 줄바꿈 없이 잘린 조각 뒤에 다음 기록이 이어 붙어도 그 머리를 닻 삼아 나눠 읽는다(src/ai/budget.ts와 같은 복구).
//  - 자유 글(피드백 사유 · 검수 의견)은 events/에 두지 않는다 — dir/events-text/YYYY-MM.jsonl에 가린 글(maskPersonal) 2,000자까지만.
//    events/ 쪽 payload는 구조화 값만: 200자 넘는 문자열은 "[잘림]"으로 바꾸고, 줄이 4KB를 넘으면 payload를 {truncated, keys}로 줄인다.
//  - 사람은 가명(actor)으로만 남는다: HMAC-SHA256(dir/auth/actor-key, 이름) 앞 12자리. 열쇠가 없으면 만든다(auth.ts sessionSecret과 같은 방식).
//  - redact: kind "redact" 사건이 link.target으로 가리킨 사건은 읽을 때 건너뛴다(물리 삭제 없음 — 장부는 덧붙이기만 한다).
//  - 한 프로세스 안에서 record는 promise 사슬로 직렬화한 appendFile. 쓰지 못해도 던지지 않고 센다(failed()). 깨진 줄은 건너뛴다.
//  - 큰 달 파일을 통째로 문자열로 읽지 않는다(lessons 54) — 줄 단위 스트림.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { maskPersonal } from "../ai/mask.ts";
import { ID_SHAPE, newId } from "./id.ts";

export type EventKind = "search" | "article_view" | "doc_view" | "calc" | "compare" | "ask" | "feedback" | "review" | "redact" | "consent";
export type Role = "admin" | "tax" | "staff" | "ext";

export interface UsageEvent {
  v: 1;
  /** UTC ISO */
  at: string;
  id: string;
  site: string;
  /** HMAC-SHA256(auth/actor-key, 이름) 앞 12자리 hex, AUTH=off면 "local" */
  actor: string;
  role?: Role;
  session?: string;
  kind: EventKind;
  via: "search_ui" | "calc_ui" | "compare_ui" | "ask" | "api";
  asOf?: string;
  ref?: { law?: string; article?: string; src?: string; id?: string; label?: string };
  outcome: {
    status: "found" | "not_available" | "error";
    reason?: string;
    message?: string;
    fields?: string[];
    misses?: { part: string; reason: string }[];
    /** payload의 긴 문자열 · 줄 상한 때문에 일부를 잘랐다 */
    truncated?: true;
  };
  /** 구조화 값만 — 자유 글 금지(저장 전 200자 넘는 문자열은 "[잘림]") */
  payload: Record<string, unknown>;
  /** 자유 글은 events-text/에만 */
  text?: { stored: true };
  meta: { syncedAt: string; revision?: string; calcVersion?: string; compareVersion?: string; promptVersion?: string; model?: string };
  link?: { target?: string; targetKind?: "calc" | "compare" | "ask" | "article" | "doc" | "event"; askId?: string };
  ms?: number;
  ttl: "2y" | "keep";
}

export type EventDraft = Omit<UsageEvent, "v" | "at" | "id" | "site" | "meta" | "ttl" | "text"> & { ttl?: UsageEvent["ttl"]; meta?: Partial<UsageEvent["meta"]> };

export interface ReadOptions {
  /** UTC ISO(앞부분만 줘도 된다). 월 파일도 이 범위의 한국 달만 연다 */
  from?: string;
  to?: string;
  kinds?: EventKind[];
  actor?: string;
  includeRedacted?: boolean;
}

export interface RecordOptions {
  /** true면 자유 글을 회전 대상(events-text/, 90일)이 아니라 영구 보존 폴더(events/text-keep/)에 둔다 — 관리자 검수 의견(ttl keep 사건의 글)만 */
  keepText?: boolean;
}

export interface EventsStore {
  enabled(): boolean;
  /** 돌아오는 값 = id. 실패해도 던지지 않고 센다(오류는 onError로) */
  record(ev: EventDraft, text?: string, opts?: RecordOptions): Promise<string>;
  /** 월 파일을 줄 단위 스트림으로(통째로 읽지 않음), redact 대상은 건너뛴다 */
  readEvents(opts?: ReadOptions): AsyncGenerator<UsageEvent>;
  /** events-text(90일) 또는 events/text-keep(영구)에서(없거나 회전됐거나 가려졌으면 undefined) */
  readText(id: string): Promise<string | undefined>;
  /** 기본 90일 지난 자유 글 월 파일 삭제(월 전체가 지났을 때만). 지우기 전에 그 달의 검수 의견 글은 text-keep으로 옮긴다. 돌아오는 값은 지운 달(YYYY-MM) */
  rotateText(days?: number): Promise<{ removed: string[] }>;
  failed(): number;
  /** link.target 또는 payload.inputHash → 사건들(피드백 · 검수 배지용, 기본 3개월) */
  recent(kinds: EventKind[], months?: number): Promise<Map<string, UsageEvent[]>>;
  /** 이름 → 가명. undefined · "" · "local" → "local" */
  actorOf(name: string | undefined): string;
  dir: string;
}

export interface EventsOptions {
  dir: string;
  /** 어느 설치(사무실 PC · 임대 서버)의 기록인가. 기본 "local" */
  site?: string;
  /** 올린 코드 판(REVISION) */
  revision?: string;
  syncedAt: () => string;
  /** 기본 process.env.EVENTS !== "off" */
  enabled?: boolean;
  now?: () => Date;
  onError?: (e: unknown) => void;
}

/** 한국 시간 "YYYY-MM" */
export function kstMonth(d: Date): string {
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 7);
}

/** 열쇠를 정렬한 JSON — 같은 입력이면 열쇠 순서가 달라도 같은 글. undefined 값은 없는 것으로(JSON과 같음). */
function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown> & { toJSON?: () => unknown };
  if (typeof o.toJSON === "function") return stableJson(o.toJSON());
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
}

/** sha256(계산기 이름 + 정렬된 JSON) 앞 16 hex — 같은 입력이면 같은 값(피드백 · 검수 배지가 같은 계산을 알아본다) */
export function inputHash(calc: string, input: unknown): string {
  return createHash("sha256").update(`${calc}\n${stableJson(input)}`).digest("hex").slice(0, 16);
}

const MAX_STRING = 200;
const MAX_LINE = 4096;
const MAX_TEXT = 2000;
const MAX_DEPTH = 8;
const TRUNCATED = "[잘림]";
const MONTH_FILE = /^(\d{4}-\d{2})\.jsonl$/;
/** 한 줄 안에 이어 붙은 기록을 나누는 닻 — 줄 머리 순서를 고정한 이유 */
const ANCHOR = /(?=\{"v":1,"at":)/;
const REDACT_HINT = '"kind":"redact"';
const REDACT_CACHE_MS = 30_000;

/** payload 속 긴 문자열 · 너무 깊은 값을 "[잘림]"으로. 잘랐으면 hit.n을 올린다 */
function scrub(v: unknown, hit: { n: number }, depth = 0): unknown {
  if (typeof v === "string") {
    // 장기 보존 장부의 모든 문자열은 가린 뒤(주민번호 · 전화 · 계좌 모양) 적는다 — 비교 시나리오 제목 · 가정 · 피드백 칸처럼 사람이 쓴 글이 섞여도 번호는 남지 않게
    const m = maskPersonal(v);
    if (m.length <= MAX_STRING) return m;
    hit.n++;
    return TRUNCATED;
  }
  if (v === null || typeof v !== "object") return v;
  if (depth >= MAX_DEPTH) {
    hit.n++;
    return TRUNCATED;
  }
  if (Array.isArray(v)) return v.map((x) => scrub(x, hit, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (x !== undefined) out[k] = scrub(x, hit, depth + 1);
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 줄 하나(또는 이어 붙은 조각)에서 읽을 수 있는 사건들. JSON이 아니거나 모양이 아니면 건너뛴다 */
function parseLine(line: string): UsageEvent[] {
  const out: UsageEvent[] = [];
  for (const piece of line.split(ANCHOR)) {
    const p = piece.trim();
    if (!p) continue;
    try {
      const o = JSON.parse(p) as UsageEvent;
      if (isRecord(o) && o.v === 1 && typeof o.at === "string" && typeof o.id === "string" && typeof o.kind === "string" && isRecord(o.outcome)) {
        if (!isRecord(o.payload)) o.payload = {};
        if (!isRecord(o.meta)) o.meta = { syncedAt: "" };
        out.push(o);
      }
    } catch {
      // 끊긴 조각 · JSON 아님
    }
  }
  return out;
}

/** 파일의 줄을 하나씩(파일 전체를 올리지 않는다). 없는 파일은 빈 결과 */
async function* lines(file: string): AsyncGenerator<string> {
  if (!existsSync(file)) return;
  const input = createReadStream(file, { encoding: "utf8" });
  const rl = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const l of rl) yield l;
  } finally {
    rl.close();
    input.destroy();
  }
}

/** 한국 달 "YYYY-MM"의 끝(다음 달 0시 KST)을 UTC ms로 */
function kstMonthEndMs(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return Date.UTC(y, m, 1) - 9 * 3600_000;
}

/** 달 n개를 거슬러(끝 달 포함) */
function monthsBack(end: string, n: number): string[] {
  const [y, m] = end.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out.reverse();
}

export function createEvents(opts: EventsOptions): EventsStore {
  const dir = opts.dir;
  const site = opts.site ?? "local";
  const enabled = opts.enabled ?? process.env.EVENTS !== "off";
  const now = opts.now ?? (() => new Date());
  const onError = opts.onError ?? ((e: unknown) => console.error(`[이용 기록] ${(e as Error)?.message ?? e}`));
  const eventsDir = path.join(dir, "events");
  const textDir = path.join(dir, "events-text");
  /** 영구 보존 글(검수 의견). events/ 아래라 백업 범위에 들고, 월 파일 모양이 같아 readText가 두 곳을 차례로 본다. rotateText는 건드리지 않는다 */
  const keepDir = path.join(eventsDir, "text-keep");
  let failedN = 0;
  let chain: Promise<void> = Promise.resolve();
  let actorKey: string | undefined;
  let redactCache: { at: number; ids: Set<string> } | undefined;

  const fail = (e: unknown) => {
    failedN++;
    try {
      onError(e);
    } catch {
      // 알림 실패는 세지 않는다
    }
  };

  const syncedAt = () => {
    try {
      return String(opts.syncedAt() ?? "");
    } catch {
      return "";
    }
  };

  /** 가명 열쇠(dir/auth/actor-key, 32바이트 hex). 없으면 만든다. 파일을 못 쓰면 이 프로세스 안에서만 같은 난수 열쇠를 쓴다(기록은 남긴다) */
  function key(): string {
    if (actorKey) return actorKey;
    const file = path.join(dir, "auth", "actor-key");
    try {
      if (existsSync(file)) {
        const s = readFileSync(file, "utf8").trim();
        if (s.length >= 64) return (actorKey = s);
      }
      mkdirSync(path.dirname(file), { recursive: true });
      const s = randomBytes(32).toString("hex");
      writeFileSync(file, s + "\n", { mode: 0o600 });
      return (actorKey = s);
    } catch (e) {
      fail(new Error(`가명 열쇠(${file})를 읽거나 만들지 못해 이 프로세스에서만 쓰는 열쇠로 대신합니다: ${(e as Error)?.message ?? e}`));
      return (actorKey = randomBytes(32).toString("hex"));
    }
  }

  async function monthFiles(base: string, from?: string, to?: string): Promise<{ month: string; file: string }[]> {
    let names: string[];
    try {
      names = existsSync(base) ? await readdir(base) : [];
    } catch (e) {
      fail(e);
      return [];
    }
    const bound = (s: string | undefined) => {
      if (!s) return undefined;
      const t = Date.parse(s);
      return Number.isNaN(t) ? undefined : kstMonth(new Date(t));
    };
    const lo = bound(from);
    const hi = bound(to);
    return names
      .map((n) => MONTH_FILE.exec(n)?.[1])
      .filter((m): m is string => !!m && (!lo || m >= lo) && (!hi || m <= hi))
      .sort()
      .map((month) => ({ month, file: path.join(base, `${month}.jsonl`) }));
  }

  async function* eventsIn(file: string): AsyncGenerator<UsageEvent> {
    try {
      for await (const l of lines(file)) for (const ev of parseLine(l)) yield ev;
    } catch (e) {
      fail(e);
    }
  }

  /** redact 사건이 가리킨 id들(모든 달 파일을 훑되, 그 글자가 든 줄만 푼다). 30초 기억 — 이 프로세스가 redact를 적으면 바로 비운다 */
  async function redactedIds(): Promise<Set<string>> {
    const t = Date.now();
    if (redactCache && t - redactCache.at < REDACT_CACHE_MS) return redactCache.ids;
    const ids = new Set<string>();
    for (const { file } of await monthFiles(eventsDir)) {
      try {
        for await (const l of lines(file)) {
          if (!l.includes(REDACT_HINT)) continue;
          for (const ev of parseLine(l)) if (ev.kind === "redact" && typeof ev.link?.target === "string") ids.add(ev.link.target);
        }
      } catch (e) {
        fail(e);
      }
    }
    redactCache = { at: t, ids };
    return ids;
  }

  async function appendLine(base: string, month: string, line: string): Promise<void> {
    await mkdir(base, { recursive: true });
    await appendFile(path.join(base, `${month}.jsonl`), line + "\n", "utf8");
  }

  /** 초안 → 저장할 사건. 열쇠 순서(v · at 먼저)를 여기서 고정한다 */
  function build(draft: EventDraft, at: string, id: string, stored: boolean): UsageEvent {
    const hit = { n: 0 };
    const payload = scrub(isRecord(draft.payload) ? draft.payload : { value: draft.payload }, hit) as Record<string, unknown>;
    const outcome: UsageEvent["outcome"] = { ...(isRecord(draft.outcome) ? draft.outcome : { status: "error", message: "outcome 없음" }), ...(hit.n > 0 && { truncated: true as const }) };
    const ev: UsageEvent = {
      v: 1,
      at,
      id,
      site,
      actor: typeof draft.actor === "string" && draft.actor ? draft.actor : "local",
      ...(draft.role && { role: draft.role }),
      ...(draft.session && { session: draft.session }),
      kind: draft.kind,
      via: draft.via,
      ...(draft.asOf && { asOf: draft.asOf }),
      ...(draft.ref && { ref: draft.ref }),
      outcome,
      payload,
      ...(stored && { text: { stored: true as const } }),
      meta: { syncedAt: syncedAt(), ...(opts.revision && { revision: opts.revision }), ...draft.meta },
      ...(draft.link && { link: draft.link }),
      ...(draft.ms !== undefined && { ms: draft.ms }),
      ttl: draft.ttl ?? "2y",
    };
    return ev;
  }

  /** 줄 4KB 상한: payload → {truncated, keys}, 그래도 넘으면 outcome의 긴 칸도 줄인다 */
  function serialize(ev: UsageEvent): string {
    let line = JSON.stringify(ev);
    if (Buffer.byteLength(line) <= MAX_LINE) return line;
    ev.payload = { truncated: true, keys: Object.keys(ev.payload).slice(0, 50) };
    ev.outcome = { ...ev.outcome, truncated: true };
    line = JSON.stringify(ev);
    if (Buffer.byteLength(line) <= MAX_LINE) return line;
    const o = ev.outcome;
    ev.outcome = {
      status: o.status,
      ...(o.reason && { reason: o.reason.slice(0, 80) }),
      ...(o.message && { message: o.message.slice(0, 200) }),
      ...(o.fields && { fields: o.fields.slice(0, 20).map((f) => String(f).slice(0, 40)) }),
      ...(o.misses && { misses: o.misses.slice(0, 10).map((m) => ({ part: String(m.part).slice(0, 40), reason: String(m.reason).slice(0, 40) })) }),
      truncated: true,
    };
    if (ev.ref) ev.ref = Object.fromEntries(Object.entries(ev.ref).map(([k, v]) => [k, String(v).slice(0, 120)]));
    return JSON.stringify(ev);
  }

  /** 글 파일 하나에서 id의 글(그 글자가 든 줄만 푼다). 없으면 undefined */
  async function findText(file: string, id: string): Promise<string | undefined> {
    const hint = `"id":"${id}"`;
    try {
      for await (const l of lines(file)) {
        if (!l.includes(hint)) continue;
        for (const piece of l.split(/(?=\{"id":)/)) {
          try {
            const o = JSON.parse(piece.trim()) as { id?: string; text?: string };
            if (o && o.id === id && typeof o.text === "string") return o.text;
          } catch {
            // 끊긴 조각
          }
        }
      }
    } catch (e) {
      fail(e);
    }
    return undefined;
  }

  /**
   * 회전으로 지울 달의 글 가운데 검수 의견(kind review 사건의 글)은 text-keep으로 옮긴다 — 이 판 전에 적힌 검수 의견이 events-text에 있다.
   * 가려진(redact) 검수는 옮기지 않는다. 옮기지 못하면 던져서 그 달 파일을 지우지 않는다.
   */
  async function keepReviewTexts(month: string, textFile: string): Promise<void> {
    const keep = new Set<string>();
    const redacted = await redactedIds();
    for await (const l of lines(path.join(eventsDir, `${month}.jsonl`))) {
      if (!l.includes('"kind":"review"')) continue;
      for (const ev of parseLine(l)) if (ev.kind === "review" && ev.text?.stored && !redacted.has(ev.id)) keep.add(ev.id);
    }
    if (!keep.size) return;
    const moved: string[] = [];
    for await (const l of lines(textFile)) {
      if (!l.includes('"id":"')) continue;
      for (const piece of l.split(/(?=\{"id":)/)) {
        const p = piece.trim();
        if (!p) continue;
        try {
          const o = JSON.parse(p) as { id?: string; text?: string };
          if (o && typeof o.id === "string" && keep.has(o.id) && typeof o.text === "string") moved.push(p);
        } catch {
          // 끊긴 조각
        }
      }
    }
    if (moved.length) {
      await mkdir(keepDir, { recursive: true });
      await appendFile(path.join(keepDir, `${month}.jsonl`), moved.join("\n") + "\n", "utf8");
    }
  }

  const store: EventsStore = {
    dir,

    enabled: () => enabled,
    async record(draft, text, recordOpts) {
      const t = now();
      const id = newId(t);
      if (!enabled) return id;
      const at = t.toISOString();
      const month = kstMonth(t);
      const job = async () => {
        let stored = false;
        if (typeof text === "string" && text.trim()) {
          try {
            await appendLine(recordOpts?.keepText ? keepDir : textDir, month, JSON.stringify({ id, at, text: maskPersonal(text).slice(0, MAX_TEXT) }));
            stored = true;
          } catch (e) {
            fail(e); // 글은 못 남겨도 사건은 남긴다
          }
        }
        const ev = build(draft, at, id, stored);
        await appendLine(eventsDir, month, serialize(ev));
        if (ev.kind === "redact") redactCache = undefined;
      };
      const p = chain.then(job);
      chain = p.catch(() => {});
      try {
        await p;
      } catch (e) {
        fail(e);
      }
      return id;
    },

    async *readEvents(o = {}) {
      const files = await monthFiles(eventsDir, o.from, o.to);
      if (!files.length) return;
      const redacted = o.includeRedacted ? new Set<string>() : await redactedIds();
      const kinds = o.kinds && new Set<string>(o.kinds);
      for (const { file } of files) {
        for await (const ev of eventsIn(file)) {
          if (redacted.has(ev.id)) continue;
          if (kinds && !kinds.has(ev.kind)) continue;
          if (o.actor && ev.actor !== o.actor) continue;
          if (o.from && ev.at < o.from) continue;
          if (o.to && ev.at > o.to && !ev.at.startsWith(o.to)) continue;
          yield ev;
        }
      }
    },

    async readText(id) {
      if (!ID_SHAPE.test(id)) return undefined;
      const name = `${id.slice(0, 4)}-${id.slice(4, 6)}.jsonl`;
      const files = [path.join(textDir, name), path.join(keepDir, name)].filter((f) => existsSync(f));
      if (!files.length) return undefined;
      if ((await redactedIds()).has(id)) return undefined;
      for (const file of files) {
        const found = await findText(file, id);
        if (found !== undefined) return found;
      }
      return undefined;
    },

    async rotateText(days = 90) {
      const removed: string[] = [];
      const cutoff = now().getTime() - days * 86_400_000;
      for (const { month, file } of await monthFiles(textDir)) {
        if (kstMonthEndMs(month) > cutoff) continue; // 그 달의 끝이 아직 기한 안
        try {
          await keepReviewTexts(month, file);
          await rm(file);
          removed.push(month);
        } catch (e) {
          fail(e);
        }
      }
      return { removed };
    },

    failed: () => failedN,

    async recent(kinds, months = 3) {
      const out = new Map<string, UsageEvent[]>();
      const want = new Set<string>(kinds);
      const wantMonths = new Set(monthsBack(kstMonth(now()), Math.max(1, months)));
      const files = (await monthFiles(eventsDir)).filter((f) => wantMonths.has(f.month));
      if (!files.length) return out;
      const redacted = await redactedIds();
      for (const { file } of files) {
        for await (const ev of eventsIn(file)) {
          if (!want.has(ev.kind) || redacted.has(ev.id)) continue;
          const k = typeof ev.link?.target === "string" ? ev.link.target : typeof ev.payload.inputHash === "string" ? ev.payload.inputHash : undefined;
          if (!k) continue;
          const list = out.get(k) ?? [];
          list.push(ev);
          out.set(k, list);
        }
      }
      return out;
    },

    actorOf(name) {
      const n = (name ?? "").trim();
      if (!n || n === "local") return "local";
      return createHmac("sha256", key()).update(n).digest("hex").slice(0, 12);
    },
  };
  return store;
}
