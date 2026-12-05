// 도구 결과를 모델에 넘기기 전에 줄인다(비용 절감 2번). 정보를 바꾸지 않고, 모델이 쓰지 않는 필드와 요청 범위 밖 본문만 뺀다.
//
// 원칙: 잘라낸 것은 잘라냈다고 표시한다(추정 방지). 조문 · 부칙의 문장 자체는 손대지 않는다.
import { dotDate, type AddendaResult, type Addendum } from "../corpus/addenda.ts";
import type { LookupResult } from "../corpus/lookup.ts";

/** 부칙은 이만큼만 넘긴다(이 조문 경과조치 · 적용례 먼저, 같은 무리는 최신 공포부터). 그 이상은 뺀 조항의 공포일 · 번호를 알린다. */
export const MAX_ADDENDA = 12;

/** "20180401" → "2018.4.1. 시행본" — 답변에 적을 시행본 표기. 조회에 넣은 기준일(asOf)과 섞이지 않게 도구가 만들어 준다(평가 15번: 기준일을 시행본으로 적은 오류) */
export const citeLabel = (ymd: string) =>
  /^\d{8}$/.test(ymd) ? `${Number(ymd.slice(0, 4))}.${Number(ymd.slice(4, 6))}.${Number(ymd.slice(6, 8))}. 시행본` : "";

export function trimArticle(r: LookupResult): unknown {
  if (r.status !== "found") return r;
  const { lawId, ...found } = r;
  void lawId;
  const cite = citeLabel(found.version.effectiveDate);
  const rest = cite ? { ...found, version: { ...found.version, cite } } : found;
  // 항 · 호를 지정한 조회면 그 부분만 넘기고, 전체 본문은 뺀다.
  if (rest.focus) {
    const { text, focus, ...meta } = rest;
    void text;
    return { ...meta, focus, note: `조문 전체가 아니라 ${focus.paragraph ?? ""}${focus.item ?? ""} 부분만 실었습니다. 전체가 필요하면 항 · 호 없이 다시 조회하세요.` };
  }
  return rest.notes.length ? rest : { ...rest, notes: undefined };
}

const KIND_ORDER: Record<Addendum["kind"], number> = { 경과조치: 0, 적용례: 1, 시행일: 2, 일반경과조치: 3, 일반적용례: 4, 기타: 5 };
/** 한도를 넘을 때 먼저 남기는 무리: 이 조문 경과조치 · 적용례(0), 그다음 이 조문 시행일과 그 조문을 고친 공포의 일반 조항(1) */
const TIER: Record<Addendum["kind"], number> = { 경과조치: 0, 적용례: 0, 시행일: 1, 일반경과조치: 1, 일반적용례: 1, 기타: 2 };
const newestFirst = (a: Addendum, b: Addendum) => b.promulgationDate.localeCompare(a.promulgationDate);

export function trimAddenda(r: AddendaResult): unknown {
  if (r.status !== "found") return r;
  const { lawId, source, ...rest } = r;
  void lawId;
  void source;
  // 무리마다 최신 공포부터 남기고, 실은 것은 경과조치 · 적용례 · 시행일 · 일반 조항 순으로 보인다.
  // "기타"는 조문을 언급만 하는 조항(다른 법률의 개정 등)이라 뺀다.
  const picked = rest.addenda
    .filter((a) => a.kind !== "기타")
    .sort((a, b) => TIER[a.kind] - TIER[b.kind] || newestFirst(a, b))
    .slice(0, MAX_ADDENDA)
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || newestFirst(a, b));
  const pickedSet = new Set(picked);
  // 무엇을 뺐는지 공포마다 한 토막으로 적는다 — 개수만 적으면 모델이 빠진 것을 최신 부칙으로 짐작한다
  const omittedByUnit = new Map<string, Addendum[]>();
  for (const a of rest.addenda) {
    if (pickedSet.has(a)) continue;
    const k = `${a.promulgationDate}|${a.lawNumber}`;
    omittedByUnit.set(k, [...(omittedByUnit.get(k) ?? []), a]);
  }
  const omitted = [...omittedByUnit.values()];
  const segment = (xs: Addendum[]) =>
    `${dotDate(xs[0].promulgationDate)} 부칙${xs[0].lawNumber ? `(제${xs[0].lawNumber}호)` : ""} ` +
    xs.map((a) => `${a.provision || "본문"} ${a.kind === "기타" ? "기타(조문 언급만)" : a.kind}`).join("ㆍ");
  // 고유 경과조치 없음 노트는 공포마다 한 토막으로 모은다(자주 고친 조문은 수십 건이다)
  const nst = rest.notes.filter((n) => n.code === "no_specific_transition");
  const notes =
    nst.length <= 1
      ? rest.notes
      : [
          ...rest.notes.filter((n) => n.code !== "no_specific_transition"),
          {
            code: "no_specific_transition" as const,
            message:
              `${rest.article.replace(/(제\d+조(?:의\d+)?).*$/, "$1")} 개정 공포 중 ${rest.article} 고유 경과조치 없음(최신순) — ` +
              nst.map((n) => n.message.replace(/^(제\S*호\([^)]*\)) 부칙(?:\([^)]*\))?에 .+? 고유 경과조치 없음 — (.*?)\.?$/, "$1: $2")).join(" / ") +
              ".",
          },
        ];
  // 시행일 조항 원문은 부칙(공포번호)마다 한 번만 — 같은 부칙의 경과조치 · 적용례가 여럿이어도 되풀이하지 않는다. 그 조항이 곧 항목이면 다시 싣지 않는다.
  const enforcement: Record<string, string> = {};
  for (const a of picked) if (a.enforcementText && a.enforcementText !== a.text) enforcement[a.lawNumber] ??= a.enforcementText;
  const shown = picked.map(({ heading, refs, enforcementText, ...a }) => {
    void heading;
    void refs;
    void enforcementText;
    return a;
  });
  return {
    ...rest,
    notes,
    addenda: shown,
    ...(Object.keys(enforcement).length > 0 && { enforcement }),
    ...(omitted.length > 0 && {
      note:
        `관련 부칙 조항 ${rest.addenda.length}건 중 ${shown.length}건만 실었습니다(이 조문 경과조치 · 적용례를 먼저, 그다음 이 조문 시행일 · 일반 조항, 같은 무리는 최신 공포부터). ` +
        `생략: ${omitted.map(segment).join("; ")}.` +
        (omitted.some((xs) => xs.some((a) => a.kind === "기타")) ? " 기타는 다른 법령의 개정 등 조문을 언급만 한 조항입니다." : ""),
    }),
  };
}
