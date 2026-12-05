// 기준일 조문 조회.
//
// 원칙(CLAUDE.md 8 · 9): 조회는 실패해도 예외를 던지지 않고, 추정하지도 않는다.
// 확인한 것은 found로, 확인할 수 없는 것은 not_available로 그 이유와 확인 가능한 범위를 돌려준다.
import {
  circled,
  findArticle,
  flat,
  formatDate,
  formatRef,
  joinLines,
  list,
  loadCorpus,
  loadVersion,
  normalizeDate,
  paragraphNumber,
  parseRef,
  resolveLaw,
} from "./corpus.ts";

export type LookupResult = Found | NotAvailable;

export interface Found {
  status: "found";
  /** 현재 법령명 */
  law: string;
  /** 기준일 당시 법령명. 옛 명칭 · 붙여쓴 표기일 수 있다(예: "상속세법"). */
  nameAtDate: string;
  lawId: string;
  /** 정규화된 조문 표기. 예: "제97조의2" */
  article: string;
  title: string;
  /** 조문 전체(본문 · 항 · 호 · 목)를 줄바꿈으로 이은 평문 */
  text: string;
  /** 요청이 항 · 호까지 지정했을 때 그 부분 */
  focus?: { paragraph?: string; item?: string; text: string };
  /** 요청 기준일 YYYY-MM-DD */
  asOf: string;
  /** 근거: 이 본문이 온 시행본 */
  version: { effectiveDate: string; mst: string; status: string };
  /** 답변에 함께 밝혀야 할 사항 */
  notes: Note[];
}

export interface Note {
  /** after_sync: 기준일이 마지막 수집 이후라 그 사이 개정이 있었을 수 있다 */
  code: "after_sync";
  message: string;
}

export interface NotAvailable {
  status: "not_available";
  reason:
    | "unknown_law" //          수집 대상이 아닌 법령
    | "not_collected" //        수집 대상이지만 아직 받지 않음
    | "before_coverage" //      기준일이 수집된 가장 이른 시행본보다 앞섬
    | "article_not_in_force" // 그 기준일 시행본에 해당 조문 · 항 · 호가 없음
    | "ambiguous_ref" //        항을 빼고 호만 지정했는데 여러 항에 같은 호가 있음
    | "unparseable_ref" //      조문 표기를 해석하지 못함
    | "invalid_input"; //       기준일 형식 오류 · 빈 입력
  /** 확인할 수 없다는 사실과 이유. 이용자에게 그대로 보여줄 수 있어야 하고, 추정한 내용을 담지 않는다. */
  message: string;
  law: string;
  article: string;
  asOf: string;
  /** 이 법령에서 확인 가능한 시행일 범위(법령을 알 때) */
  coverage?: { from: string; to: string };
}

// ── 본문 조립 ─────────────────────────────────────────────────────

export function itemText(ho: any): string {
  return joinLines([flat(ho.호내용), ...list(ho.목).map((m: any) => flat(typeof m === "object" ? m.목내용 : m))]);
}

export function paragraphText(h: any): string {
  return joinLines([flat(h.항내용), ...list(h.호).map(itemText)]);
}

export function articleText(j: any): string {
  return joinLines([flat(j.조문내용), ...list(j.항).map(paragraphText)]);
}

const itemKey = (호번호: unknown) => flat(호번호).trim().replace(/\.$/, "");

// ── 조회 ─────────────────────────────────────────────────────────

/**
 * 기준일에 시행 중이던 조문을 돌려준다.
 * @param law 법령명 또는 실무 약칭 (예: "소득세법", "소법", "소득세법 시행령", "소령"). 옛 명칭도 받는다.
 * @param article "97의2" · "97조의2" · "제97조의2" · "제45조제3항" · "45③" · "제89조제1항제3호"
 * @param asOf 기준일 YYYY-MM-DD (YYYYMMDD · YYYY.M.D. 도 받는다). 시행일 당일부터 새 조문이 적용된다.
 */
export async function getArticle(law: string, article: string, asOf: string): Promise<LookupResult> {
  const miss = (reason: NotAvailable["reason"], message: string, coverage?: NotAvailable["coverage"]): NotAvailable => ({
    status: "not_available",
    reason,
    message,
    law,
    article,
    asOf,
    ...(coverage && { coverage }),
  });

  if (!law?.trim() || !article?.trim()) return miss("invalid_input", "법령명과 조문을 모두 입력해야 조회할 수 있습니다.");
  const date = normalizeDate(asOf ?? "");
  if (!date) return miss("invalid_input", `기준일 "${asOf}"을 날짜로 해석하지 못했습니다. 예: 2025-12-31`);
  const ref = parseRef(article);
  if (!ref) return miss("unparseable_ref", `조문 표기 "${article}"을 해석하지 못했습니다. 예: 제97조의2, 제45조제3항, 45③`);

  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);
  const idx = resolved.law;

  const coverage = { from: idx.versions[0].effectiveDate, to: idx.versions.at(-1)!.effectiveDate };
  const ymd = date.replaceAll("-", "");
  const version = idx.versions.findLast((v) => v.effectiveDate <= ymd);
  if (!version) {
    return miss(
      "before_coverage",
      `${idx.currentName}은 ${formatDate(coverage.from)} 시행본부터 수집되어 있어, 기준일 ${date} 당시 조문은 확인할 수 없습니다.`,
      coverage,
    );
  }

  const where = `${version.name} ${formatDate(version.effectiveDate)} 시행본`;
  const j = findArticle(loadVersion(version), ref);
  if (!j) {
    return miss(
      "article_not_in_force",
      `${where}에 ${formatRef(ref)}가 없습니다(기준일 ${date}). 신설 전이거나 삭제되었거나 번호가 다를 수 있습니다.`,
      coverage,
    );
  }

  let focus: Found["focus"];
  if (ref.paragraph !== undefined || ref.item !== undefined) {
    const paragraphs = list<any>(j.항);
    let scope: any[] = paragraphs;
    let paragraph: string | undefined;

    if (ref.paragraph !== undefined) {
      paragraph = circled(ref.paragraph);
      // 16항부터는 원문에 "<16>"으로 적혀 있다 — 동그라미와 같은 항으로 읽는다(paragraphNumber)
      const hit = paragraphs.find((h) => paragraphNumber(flat(h.항번호)) === ref.paragraph);
      // 항 번호가 없는 조문은 전체가 제1항이다.
      const unnumbered = paragraphs.every((h) => !flat(h.항번호).trim());
      if (!hit && !(ref.paragraph === 1 && unnumbered)) {
        return miss("article_not_in_force", `${where}의 ${formatRef(ref)}에 제${ref.paragraph}항이 없습니다.`, coverage);
      }
      scope = hit ? [hit] : paragraphs;
      focus = { paragraph, text: hit ? paragraphText(hit) : articleText(j) };
    }

    if (ref.item !== undefined) {
      const hits = scope.flatMap((h) => list<any>(h.호).filter((ho) => itemKey(ho.호번호) === ref.item));
      if (hits.length === 0) {
        const at = paragraph ? `제${ref.paragraph}항` : formatRef(ref);
        return miss("article_not_in_force", `${where}의 ${formatRef(ref)} ${at}에 제${ref.item}호가 없습니다.`, coverage);
      }
      if (hits.length > 1) {
        return miss(
          "ambiguous_ref",
          `${formatRef(ref)}에는 제${ref.item}호가 여러 항에 있어 어느 것인지 정할 수 없습니다. 항을 함께 지정해 주세요.`,
          coverage,
        );
      }
      focus = { ...(paragraph && { paragraph }), item: `${ref.item}.`, text: itemText(hits[0]) };
    }
  }

  const notes: Note[] = [];
  const { syncedAt } = loadCorpus();
  if (syncedAt && date > syncedAt) {
    notes.push({
      code: "after_sync",
      message: `기준일(${date})이 마지막 수집일(${syncedAt}) 이후입니다. 그 사이 개정 · 공포된 내용은 반영되지 않았습니다.`,
    });
  }

  return {
    status: "found",
    law: idx.currentName,
    nameAtDate: version.name,
    lawId: idx.lawId,
    article: formatRef(ref),
    title: flat(j.조문제목),
    text: articleText(j),
    ...(focus && { focus }),
    asOf: date,
    version: { effectiveDate: version.effectiveDate, mst: version.mst, status: version.status },
    notes,
  };
}
