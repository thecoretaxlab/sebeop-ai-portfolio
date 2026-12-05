// 기록 번호(id): 질문 모드(src/web/ask.ts)가 쓰던 모양 YYYYMMDD-HHMMSS-6hex를 공용으로 — 날짜 · 시각은 한국 시간, 뒤 6자리는 난수.
// 번호만 보고 어느 달 파일에 있는지(앞 6자리 = YYYYMM, 한국 시간) 알 수 있어 이용 기록(events.ts)의 자유 글 찾기가 파일 하나로 끝난다.
// ask.ts의 newId와 같은 모양을 보장한다(검사: tests/events.test.ts "id").
import { randomBytes } from "node:crypto";

export const ID_SHAPE = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/;

export function newId(now: Date = new Date()): string {
  const k = new Date(now.getTime() + 9 * 3600_000).toISOString(); // 한국 시간
  return `${k.slice(0, 10).replaceAll("-", "")}-${k.slice(11, 19).replaceAll(":", "")}-${randomBytes(3).toString("hex")}`;
}
