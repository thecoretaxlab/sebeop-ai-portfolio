// 법령 수집 계획: 목록(현행 · 시행예정 · 연혁)과 받아 둔 매니페스트를 견줘 무엇을 받을지 정한다.
//
// 본문은 "시행일 기준 통합본"이고 받을 때 알려진 공포까지만 담는다(docs/sources.md). 그래서 시행일만으로 "받았다"고 보면,
// 받아 둔 시행예정본과 같은 시행일에 더 새 공포가 나와도(연말 개정: 12월 공포 · 1월 1일 시행) 영영 다시 받지 않고,
// 그 시행일이 지난 뒤에는 "현행"이라며 개정 전 글자를 보여 주게 된다. 같은 시행일이라도 더 새 공포면 다시 받는다.
import type { LawVersion } from "./lawApi.ts";

export interface FetchPlanItem {
  version: LawVersion;
  /** 다시 받는 경우: 매니페스트에서 이 MST의 항목을 바꾼다(옛 원본 파일은 남긴다 — CLAUDE.md 6) */
  replaces?: string;
}

/** 더 새 공포인가: 공포일이 늦거나, 같으면 MST(일련번호, 숫자)가 크다 */
function newer(a: LawVersion, b: LawVersion): boolean {
  return a.promulgationDate !== b.promulgationDate ? a.promulgationDate > b.promulgationDate : Number(a.mst) > Number(b.mst);
}

export function planFetch(versions: LawVersion[], have: LawVersion[]): FetchPlanItem[] {
  const key = (x: LawVersion) => `${x.lawId}:${x.effectiveDate}`;
  // 시행일마다 가장 최근 공포 하나(목록 순서에 기대지 않는다)
  const latest = new Map<string, LawVersion>();
  for (const x of versions) {
    const cur = latest.get(key(x));
    if (!cur || newer(x, cur)) latest.set(key(x), x);
  }
  const held = new Map<string, LawVersion>();
  for (const x of have) {
    const cur = held.get(key(x));
    if (!cur || newer(x, cur)) held.set(key(x), x);
  }
  const plan: FetchPlanItem[] = [];
  for (const [k, x] of latest) {
    const mine = held.get(k);
    if (!mine) plan.push({ version: x });
    else if (mine.mst !== x.mst && newer(x, mine)) plan.push({ version: x, replaces: mine.mst });
  }
  return plan;
}
