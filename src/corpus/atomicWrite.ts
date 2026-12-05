// 서버 전체가 기대는 파일(eflaw/manifest.json 등)은 반쪽만 쓰인 채 남으면 안 된다 — JSON.parse가 실패해 조회 전체가 죽는다.
// 임시 파일에 다 쓴 뒤 이름을 바꿔 자리에 놓는다(같은 폴더 안 rename은 통째로 바뀌거나 안 바뀌거나 둘 중 하나).
import { rename, writeFile } from "node:fs/promises";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  // 윈도우에서는 백신이 새 파일을 잠깐 잡고 있을 수 있어 몇 번 다시 시도한다.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
      await sleep(200 * (attempt + 1));
    }
  }
}
