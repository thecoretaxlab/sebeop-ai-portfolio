// 행정규칙(국세청 고시 · 훈령, 재정경제부 · 행정안전부 세제 관련 규칙, 대법원 등기예규 등) 조회 · 검색.
//
// 재결례 · 판례와 달리 버전이 있는 문서다. 한 규칙(행정규칙ID)에 발령 · 시행일이 다른 버전(행정규칙일련번호)이 여럿 있고,
// 이름도 버전마다 바뀔 수 있다("2009년 귀속 경비율 및 배율" → "2025년 귀속 경비율 고시", 같은 ID 37081).
// 원본: DATA_DIR/admrul/index.jsonl(목록 원본) · body/{끝 2자리}/{일련번호}.json.gz — scripts/fetch-rulings.ts admrul.
// 확인된 동작(시행일자 99991231, nw=2 목록 등)은 docs/sources.md.
//
// 원칙(CLAUDE.md 2 · 8): 예외를 던지지 않고 추정하지 않는다. 기준일에 시행 중인 버전만 고르고, 없으면 없다고 돌려준다.
// 기준일 없이 부르면 현행본을 주되 그 사실을 notes에 밝힌다.
//
// 메모리: 목록(2,499줄)과 현행본 조문(약 2백만 자)만 들고 있고, 옛 버전 본문은 getAdmrul이 부를 때 읽는다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { compact, normalizeDate } from "./corpus.ts";
import { DATA_DIR } from "./paths.ts";

const DIR = path.join(DATA_DIR, "admrul");
/** 법제처가 시행일자를 모를 때 넣는 값(대법원 등기예규 등 30건, 2026-09-29 확인) */
const UNKNOWN_EFFECTIVE = "99991231";

// ── 결과 형태 ─────────────────────────────────────────────────────

export interface AdmrulVersion {
  /** 행정규칙일련번호 — 버전마다 다르다 */
  serial: string;
  name: string;
  /** 발령일자 YYYYMMDD */
  issued: string;
  /** 시행일자 YYYYMMDD. 원천이 99991231(미상)이면 발령일자로 대신한다 — effectiveFromIssued */
  effective: string;
  effectiveFromIssued: boolean;
  /** 법제처 목록의 현행 표시 */
  current: boolean;
  /** 제정 · 일부개정 · 전부개정 · 폐지제정 … */
  revision: string;
}

export interface AdmrulHit {
  /** 행정규칙ID — 버전을 가로질러 같다 */
  id: string;
  /** 고른 버전의 일련번호 */
  serial: string;
  name: string;
  /** 소관부처명(빈칸일 수 있다 — 대법원 옛 예규 일부) */
  org: string;
  /** 행정규칙종류: 고시 · 훈령 · 예규 · 등기예규 … */
  kind: string;
  issued: string;
  effective: string;
  /** 이 규칙이 지금도 현행인지 */
  current: boolean;
  /** 폐지된 규칙이면 폐지 시행일(YYYYMMDD). current가 false인데 이것이 없으면 폐지 시점을 원천에서 알 수 없는 것 */
  abolished?: string;
  snippet: string;
  matched: { term: string; in: "name" | "text" }[];
}

export interface AdmrulSearchFound {
  status: "found";
  query: string;
  terms: string[];
  /** 기준일(YYYYMMDD). 없으면 현행 기준 */
  asOf?: string;
  total: number;
  hits: AdmrulHit[];
  notes: string[];
}

export interface AdmrulMiss {
  status: "not_available";
  reason: "invalid_input" | "not_collected" | "not_found" | "not_in_force" | "body_missing";
  message: string;
}

export type AdmrulSearchResult = AdmrulSearchFound | AdmrulMiss;

export interface AdmrulAnnex {
  title: string;
  /** 별표 · 서식 구분 */
  kind: string;
  /** 본문 텍스트(표는 괘선 문자로 그린 줄) — 없으면 "" */
  text: string;
  /** 원본 파일(HWP 등) · PDF 링크 */
  file?: string;
  pdf?: string;
}

export interface AdmrulFound {
  status: "found";
  id: string;
  serial: string;
  name: string;
  org: string;
  kind: string;
  issued: string;
  effective: string;
  effectiveFromIssued: boolean;
  current: boolean;
  /** 폐지된 규칙이면 폐지 시행일(YYYYMMDD) */
  abolished?: string;
  /** 요청한 기준일(YYYYMMDD). 없으면 현행본을 준 것 */
  asOf?: string;
  /** 이 규칙의 모든 버전, 시행일 오름차순 */
  versions: AdmrulVersion[];
  /** 조문내용 원문 그대로(장 제목 줄 포함). 조문 없이 첨부파일로만 공개된 규칙은 [] */
  articles: string[];
  /** 부칙 원문(여러 부칙이면 줄바꿈으로 잇는다) */
  addenda: string;
  /**
   * 제개정이유 원문(줄바꿈으로 이음) — 없으면 "". 국토교통부의 조정대상지역 · 투기과열지구 지정 공고는 조문내용이 비어 있고
   * 지정 · 해제 지역과 기간이 여기에만 적혀 있다(2026-10-10 확인). 원문 글자 그대로이며 공고 제목과 함께 읽어야 한다.
   */
  reason: string;
  annexes: AdmrulAnnex[];
  attachments: { name: string; link: string }[];
  /** 이 버전의 국가법령정보센터 화면(버전 고정) */
  link: string;
  /** 규칙 이름으로 여는 현행본 화면 */
  currentLink: string;
  notes: string[];
}

export type AdmrulResult = AdmrulFound | AdmrulMiss;

// ── 적재 ─────────────────────────────────────────────────────────

interface Rule {
  id: string;
  org: string;
  kind: string;
  /** 시행일 오름차순(같으면 발령일 오름차순) */
  versions: AdmrulVersion[];
  /** 띄어쓰기 뺀 버전별 이름(검색용) */
  namesC: string[];
}

interface Loaded {
  rules: Map<string, Rule>;
  /** 현행본 조문 원문과 띄어쓰기 뺀 사본 — 일련번호 → 본문 */
  currentText: Map<string, { text: string; textC: string }>;
}

let loaded: Loaded | undefined;

/** 새로 받은 뒤 다시 읽게 한다(검색 서버의 매일 갱신). */
export function resetAdmrul(): void {
  loaded = undefined;
}

const ymd8 = (s: unknown) => {
  const d = String(s ?? "").replace(/\D/g, "").slice(0, 8);
  return d.length === 8 ? d : "";
};

function bodyPath(serial: string): string {
  return path.join(DIR, "body", serial.slice(-2), `${serial}.json.gz`);
}

function readBody(serial: string): any | undefined {
  const file = bodyPath(serial);
  if (!existsSync(file)) return undefined;
  try {
    const body = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
    const root = body[Object.keys(body)[0]];
    return root && typeof root === "object" ? root : undefined;
  } catch {
    return undefined;
  }
}

/** 문자열 · 배열 · 중첩 배열을 줄 목록으로 */
const lines = (v: unknown): string[] =>
  v === undefined || v === null ? [] : Array.isArray(v) ? v.flatMap(lines) : [String(v)].filter((s) => s.trim() !== "");

function load(): Loaded | undefined {
  if (loaded) return loaded;
  const indexFile = path.join(DIR, "index.jsonl");
  if (!existsSync(indexFile)) return undefined;
  const rules = new Map<string, Rule>();
  const meta = new Map<AdmrulVersion, { org: string; kind: string }>();
  for (const line of readFileSync(indexFile, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const it = o.item ?? {};
    const id = String(it.행정규칙ID ?? "");
    if (!id) continue;
    const issued = ymd8(it.발령일자);
    const rawEffective = ymd8(it.시행일자);
    const fromIssued = !rawEffective || rawEffective === UNKNOWN_EFFECTIVE;
    const v: AdmrulVersion = {
      serial: String(o.id),
      name: String(it.행정규칙명 ?? ""),
      issued,
      effective: fromIssued ? issued : rawEffective,
      effectiveFromIssued: fromIssued,
      current: it.현행연혁구분 === "현행",
      revision: String(it.제개정구분명 ?? ""),
    };
    const rule = rules.get(id) ?? { id, org: "", kind: "", versions: [], namesC: [] };
    rule.versions.push(v);
    rules.set(id, rule);
    meta.set(v, { org: String(it.소관부처명 ?? ""), kind: String(it.행정규칙종류 ?? "") });
  }
  const currentText = new Map<string, { text: string; textC: string }>();
  for (const rule of rules.values()) {
    // 같은 일련번호가 두 번 적혔으면 나중 줄을 쓴다
    rule.versions = [...new Map(rule.versions.map((v) => [v.serial, v])).values()];
    rule.versions.sort((a, b) => a.effective.localeCompare(b.effective) || a.issued.localeCompare(b.issued));
    // 목록 색인은 덧붙이기만 해서, 새 버전 · 폐지 버전이 들어와도 옛 버전의 "현행" 표시는 받을 때 그대로 남는다.
    // 가장 나중의 현행 · 폐지 버전보다 앞선 버전은 현행이 아니다.
    let lastAuthoritative = -1;
    rule.versions.forEach((v, i) => {
      if (v.current || isAbolition(v)) lastAuthoritative = i;
    });
    rule.versions.forEach((v, i) => {
      if (i < lastAuthoritative) v.current = false;
    });
    // 부처 · 종류는 대표 버전(현행, 없으면 마지막) 것을 쓴다 — 정부조직 개편으로 부처명이 바뀐다(기획재정부 → 재정경제부)
    const m = meta.get(representative(rule));
    rule.org = m?.org ?? "";
    rule.kind = m?.kind ?? "";
    rule.namesC = [...new Set(rule.versions.map((v) => compact(v.name)))];
    for (const v of rule.versions) {
      if (!v.current) continue;
      const body = readBody(v.serial);
      const text = body ? lines(body.조문내용).join("\n") : "";
      currentText.set(v.serial, { text, textC: compact(text) });
    }
  }
  loaded = { rules, currentText };
  return loaded;
}

/**
 * 폐지 버전: 이 버전의 시행일부터 규칙이 없어진다(본문은 폐지 예규 · 부칙뿐). "폐지제정"(폐지 후 다시 제정)은 해당하지 않는다.
 * 수집분 131건(폐지 87 · 타법폐지 40 · 일괄폐지 4, 2026-09-29).
 */
export function isAbolition(v: AdmrulVersion): boolean {
  return /^(폐지|타법폐지|일괄폐지)$/.test(v.revision);
}

/** 규칙이 폐지됐으면 그 폐지 버전 */
function abolitionOf(rule: Rule): AdmrulVersion | undefined {
  const last = rule.versions[rule.versions.length - 1];
  return last && isAbolition(last) && !rule.versions.some((v) => v.current) ? last : undefined;
}

/**
 * 기준일 없을 때 대표 버전: 현행 표시가 있으면 그것. 없으면(폐지 · 대체된 규칙) 폐지 버전이 아닌 마지막 버전.
 */
function representative(rule: Rule): AdmrulVersion {
  return (
    rule.versions.findLast((v) => v.current) ??
    rule.versions.findLast((v) => !isAbolition(v)) ??
    rule.versions[rule.versions.length - 1]
  );
}

/** 기준일에 시행 중이던 버전: 시행일이 기준일 이전인 것 중 마지막. 그것이 폐지 버전이면 그날은 이미 없던 규칙이다. */
function versionAt(rule: Rule, asOf: string): AdmrulVersion | undefined {
  return rule.versions.findLast((v) => v.effective && v.effective <= asOf);
}

function parseAsOf(asOf: string | undefined): { value?: string; bad?: string } {
  if (!asOf) return {};
  const v = normalizeDate(asOf)?.replaceAll("-", "");
  return v ? { value: v } : { bad: asOf };
}

const fmt = (d: string) => (d.length === 8 ? `${d.slice(0, 4)}. ${Number(d.slice(4, 6))}. ${Number(d.slice(6))}.` : d);

// ── 검색 ─────────────────────────────────────────────────────────

export interface AdmrulSearchOptions {
  /** 기준일(YYYY-MM-DD). 주면 규칙마다 그날 시행 중이던 버전으로 보고, 그때 없던 규칙은 뺀다. */
  asOf?: string;
  /** 상위 몇 건 (기본 10) */
  limit?: number;
  offset?: number;
  /**
   * 기준일이 없을 때: true(기본)면 지금 현행인 규칙만, false면 폐지 · 대체된 규칙도 (각 규칙의 마지막 버전으로).
   * 기준일을 주면 쓰지 않는다 — 그날 시행 중이던 버전을 고르되, 지금은 현행이 아닌 규칙이면 current: false로 알린다.
   */
  currentOnly?: boolean;
}

function toTerms(query: string): string[] {
  return [...new Set(query.split(/[\s,、·ㆍ]+/).map(compact).filter((t) => t.length > 0))];
}

function originalIndex(original: string, compactPos: number): number {
  let seen = 0;
  for (let i = 0; i < original.length; i++) {
    if (/\s/.test(original[i])) continue;
    if (seen === compactPos) return i;
    seen++;
  }
  return original.length;
}

function snippet(text: string, textC: string, term: string): string {
  const at = originalIndex(text, Math.max(0, textC.indexOf(term)));
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + 110);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}

/**
 * 행정규칙 검색. 규칙 이름(모든 버전의 이름) · 현행본 조문에서 찾는다. 공백으로 나눈 말이 모두 있어야 한다(AND). 띄어쓰기는 무시한다.
 * 이름 일치가 먼저, 그다음 발령일 최신순.
 * @param query 예: "경비율", "간이과세 배제", "기준시가 오피스텔"
 */
export function searchAdmrul(query: string, opts: AdmrulSearchOptions = {}): AdmrulSearchResult {
  const terms = toTerms(query ?? "");
  if (terms.length === 0) return { status: "not_available", reason: "invalid_input", message: "검색어를 입력해 주세요." };
  const data = load();
  if (!data) return { status: "not_available", reason: "not_collected", message: "행정규칙을 아직 받지 않아 검색할 수 없습니다(npm run fetch:rulings -- admrul)." };

  const notes: string[] = [];
  const asOf = parseAsOf(opts.asOf);
  if (asOf.bad) return { status: "not_available", reason: "invalid_input", message: `기준일 "${asOf.bad}"을 날짜로 해석하지 못했습니다. 예: 2024-06-30` };
  const currentOnly = opts.currentOnly ?? true;

  const found: { hit: AdmrulHit; score: number }[] = [];
  for (const rule of data.rules.values()) {
    const rep = representative(rule);
    const isCurrent = rep.current;
    const abolished = abolitionOf(rule)?.effective;
    let v: AdmrulVersion | undefined;
    if (asOf.value) v = versionAt(rule, asOf.value);
    else if (!currentOnly || isCurrent) v = rep;
    if (!v || isAbolition(v)) continue;

    // 이름은 어느 버전의 이름이든 맞으면 된다(이름이 해마다 바뀌는 고시). 조문은 현행본만 들고 있다.
    const cur = isCurrent ? data.currentText.get(rep.serial) : undefined;
    const matched: AdmrulHit["matched"] = [];
    let ok = true;
    for (const term of terms) {
      if (compact(v.name).includes(term) || rule.namesC.some((n) => n.includes(term))) matched.push({ term, in: "name" });
      else if (cur?.textC.includes(term)) matched.push({ term, in: "text" });
      else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const textTerm = matched.find((m) => m.in === "text");
    found.push({
      score: matched.filter((m) => m.in === "name").length,
      hit: {
        id: rule.id,
        serial: v.serial,
        name: v.name,
        org: rule.org,
        kind: rule.kind,
        issued: v.issued,
        effective: v.effective,
        current: isCurrent,
        ...(abolished && { abolished }),
        snippet: textTerm && cur ? snippet(cur.text, cur.textC, textTerm.term) : v.name,
        matched,
      },
    });
  }
  found.sort((a, b) => b.score - a.score || b.hit.issued.localeCompare(a.hit.issued));

  const offset = Math.max(0, opts.offset ?? 0);
  const limit = opts.limit ?? 10;
  const hits = found.slice(offset, offset + limit).map((f) => f.hit);
  if (!asOf.value) notes.push(currentOnly ? "기준일이 없어 지금 현행인 규칙만 찾았습니다." : "기준일이 없어 규칙마다 마지막 버전으로 보였습니다(폐지 · 대체된 규칙 포함).");
  if (asOf.value && hits.some((h) => !h.current && !h.abolished))
    notes.push("current: false이고 abolished가 없는 규칙은 지금은 현행이 아니며 폐지 · 대체 시점을 원천에서 알 수 없습니다(기준일에 이미 없었을 수 있음).");
  // 옛 버전 · 폐지 규칙의 조문은 메모리에 두지 않는다
  if (asOf.value || !currentOnly) notes.push("조문 검색은 현행본으로만 합니다. 현행이 아닌 규칙은 이름으로만 찾습니다.");
  if (found.length === 0) notes.push(`"${terms.join(" ")}"가 이름 · 현행 조문에 모두 든 행정규칙이 없습니다. 수집 범위는 국세청 소관 전부와 이름에 세법 낱말이 있는 타 부처 규칙입니다.`);
  return { status: "found", query, terms, ...(asOf.value && { asOf: asOf.value }), total: found.length, hits, notes };
}

// ── 한 규칙 조회 ─────────────────────────────────────────────────

/**
 * 행정규칙 한 건을 기준일 시행본으로.
 * @param ruleId 행정규칙ID(버전을 가로질러 같은 번호). 일련번호를 주면 그 버전의 규칙으로 찾는다.
 * @param asOf 기준일(YYYY-MM-DD). 없으면 현행본(폐지된 규칙이면 마지막 버전) — notes에 밝힌다.
 */
export function getAdmrul(ruleId: string, asOf?: string): AdmrulResult {
  const miss = (reason: AdmrulMiss["reason"], message: string): AdmrulMiss => ({ status: "not_available", reason, message });
  const key = String(ruleId ?? "").trim();
  if (!key) return miss("invalid_input", "행정규칙ID를 입력해 주세요.");
  const data = load();
  if (!data) return miss("not_collected", "행정규칙을 아직 받지 않아 확인할 수 없습니다(npm run fetch:rulings -- admrul).");
  const date = parseAsOf(asOf);
  if (date.bad) return miss("invalid_input", `기준일 "${date.bad}"을 날짜로 해석하지 못했습니다. 예: 2024-06-30`);

  const rule = data.rules.get(key) ?? [...data.rules.values()].find((r) => r.versions.some((v) => v.serial === key));
  if (!rule) return miss("not_found", `행정규칙 ${key}은 수집한 목록에 없습니다(국세청 소관 전부와 이름에 세법 낱말이 있는 타 부처 규칙만 받았습니다).`);

  const notes: string[] = [];
  let v: AdmrulVersion | undefined;
  if (date.value) {
    v = versionAt(rule, date.value);
    if (!v) {
      const first = rule.versions[0];
      return miss(
        "not_in_force",
        `「${first.name}」은 기준일 ${fmt(date.value)}에 시행 중인 버전이 수집돼 있지 않습니다. 수집된 가장 이른 버전은 ${fmt(first.effective)} 시행(${first.revision || "개정 구분 미상"})입니다.`,
      );
    }
    if (isAbolition(v)) {
      return miss("not_in_force", `「${v.name}」은 ${fmt(v.effective)}부터 폐지(${v.revision})되어 기준일 ${fmt(date.value)}에는 시행 중이 아니었습니다.`);
    }
    if (!representative(rule).current && !abolitionOf(rule))
      notes.push("이 규칙은 지금은 현행이 아닙니다. 폐지 · 대체 시점은 원천에 없어, 기준일에 이미 없었을 수 있습니다.");
    const later = rule.versions.filter((x) => x.effective > date.value!);
    if (later.length) notes.push(`기준일 이후 버전이 ${later.length}개 더 있습니다(마지막 ${fmt(later[later.length - 1].effective)} 시행).`);
  } else {
    v = representative(rule);
    const ab = abolitionOf(rule);
    notes.push(
      v.current
        ? "기준일이 없어 현행본을 보였습니다."
        : ab
          ? `이 규칙은 ${fmt(ab.effective)}부터 폐지(${ab.revision})되었습니다. 기준일이 없어 폐지 전 마지막 버전을 보였습니다.`
          : "기준일이 없고 현행본도 없어(폐지 · 대체 시점 미상) 마지막 버전을 보였습니다.",
    );
  }
  const abolished = abolitionOf(rule)?.effective;
  if (v.effectiveFromIssued) notes.push(`원천의 시행일자가 미상(${UNKNOWN_EFFECTIVE})이라 발령일자 ${fmt(v.issued)}를 시행일로 보았습니다.`);

  const body = readBody(v.serial);
  if (!body) return miss("body_missing", `「${v.name}」(일련번호 ${v.serial}) 본문 원문이 없습니다(npm run fetch:rulings -- admrul로 다시 받기).`);

  const addendaParts = lines(body.부칙?.부칙내용);
  const annexUnits = [body.별표?.별표단위 ?? []].flat().filter((u: any) => u && typeof u === "object");
  const abs = (link: unknown) => (link ? new URL(String(link), "https://www.law.go.kr").toString() : undefined);
  const annexes: AdmrulAnnex[] = annexUnits.map((u: any) => ({
    title: String(u.별표제목 ?? ""),
    kind: String(u.별표구분 ?? ""),
    text: lines(u.별표내용).join("\n"),
    ...(u.별표서식파일링크 && { file: abs(u.별표서식파일링크) }),
    ...(u.별표서식PDF파일링크 && { pdf: abs(u.별표서식PDF파일링크) }),
  }));
  const names = lines(body.첨부파일?.첨부파일명);
  const links = lines(body.첨부파일?.첨부파일링크);
  const attachments = links.map((link, i) => ({ name: names[i] ?? "", link }));
  const articles = lines(body.조문내용);
  const reason = lines(body.제개정이유?.제개정이유내용).join("\n");
  if (articles.length === 0)
    notes.push(
      reason
        ? `조문이 본문에 없습니다 — 내용은 제개정이유(reason)${attachments.length ? "와 첨부파일" : ""}에 있습니다.`
        : attachments.length
          ? "조문이 본문에 없고 첨부파일로만 공개된 규칙입니다."
          : "조문내용이 비어 있습니다.",
    );

  return {
    status: "found",
    id: rule.id,
    serial: v.serial,
    name: v.name,
    org: rule.org,
    kind: rule.kind,
    issued: v.issued,
    effective: v.effective,
    effectiveFromIssued: v.effectiveFromIssued,
    current: v.current,
    ...(abolished && { abolished }),
    ...(date.value && { asOf: date.value }),
    versions: rule.versions,
    articles,
    addenda: addendaParts.join("\n"),
    reason,
    annexes,
    attachments,
    link: admrulLink(v.serial),
    // 이름 화면은 그 이름의 현행본을 연다(2026-09-29 확인: 간이과세 배제기준 → 현행 일련번호 2100000281834를 띄움)
    currentLink: `https://www.law.go.kr/${encodeURIComponent("행정규칙")}/${encodeURIComponent(representative(rule).name)}`,
    notes,
  };
}

/** 국가법령정보센터의 버전 고정 화면(2026-09-29 확인: 옛 버전 일련번호로도 그 버전이 열린다) */
export function admrulLink(serial: string): string {
  return `https://www.law.go.kr/LSW/admRulInfoP.do?admRulSeq=${encodeURIComponent(serial)}`;
}
