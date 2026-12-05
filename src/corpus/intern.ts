// 짧고 자주 되풀이되는 문자열(법령명 · 법령ID · 조 번호 · 세목 · 결과 · 날짜)을 한 개로 공유한다.
//
// JSON.parse는 같은 값이라도 줄마다 새 문자열을 만든다. 조문 참조 24만 개 · 국세청 목록 22만 건 · 사건 목록 34만 건에서
// "소득세법" · "법인" · "국승" 같은 값이 수십만 번 따로 살아 있었다 — 짧은 값 5개짜리 객체 하나가 192바이트, 공유하면 72바이트
// (2026-11 용량 점검 실측). 문자열은 바뀌지 않는 값이라 공유해도 결과는 같다.
// 표(Map)는 읽는 동안만 쓰고 버린다 — 고유한 값(제목 · 요지)에는 쓰지 않는다(표가 오히려 메모리를 더 쓴다).

export type Intern = (s: string) => string;

/** 새 공유 표. 반환한 함수가 살아 있는 동안만 표가 남는다. */
export function makeIntern(): Intern {
  const seen = new Map<string, string>();
  return (s) => {
    if (typeof s !== "string") return s;
    const hit = seen.get(s);
    if (hit !== undefined) return hit;
    seen.set(s, s);
    return s;
  };
}

// ── 목록 사이의 같은 글자 공유 ─────────────────────────────────────
// 같은 문서의 제목 · 요지가 여러 목록에 따로 들어 있다: 재결례 · 판례 제목은 사건 목록(documents.ts)과 조문 참조 색인(rulings.ts)에,
// 예규 요지는 국세청 목록(taxlawList.ts)과 예규 색인에. 서버는 둘 다 올리므로 글자가 같으면 먼저 올린 쪽의 문자열을 쓴다.
// 찾아 주는 쪽은 "이미 올려 둔 것"만 본다 — 공유하려고 다른 목록을 새로 올리지 않는다(매일 갱신의 자식 프로세스가 커지지 않게).

/** (종류, 일련번호) → 이미 올려 둔 글자. 없거나 아직 안 올렸으면 undefined */
export type SharedLookup = (src: string, id: string) => string | undefined;

const sharedLookups: { title?: SharedLookup; summary?: SharedLookup } = {};

/** 목록을 가진 모듈이 한 번 등록한다(목록을 올리지 않는 가벼운 함수여야 한다). */
export function registerShared(kind: "title" | "summary", lookup: SharedLookup): void {
  sharedLookups[kind] = lookup;
}

/** text와 글자가 똑같은 문자열이 이미 올라와 있으면 그것을, 아니면 text를 그대로 돌려준다(값은 바뀌지 않는다). */
export function shared(kind: "title" | "summary", src: string, id: string, text: string): string {
  if (typeof text !== "string" || !text) return text;
  const other = sharedLookups[kind]?.(src, id);
  return other === text ? other : text;
}
