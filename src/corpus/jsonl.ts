// 큰 JSONL 파일을 줄 단위로 읽는다 — 파일 전체를 문자열 하나로 올리지 않는다.
// readFileSync(…).split("\n")은 139MB 색인에서 문자열 + 조각 배열이 한꺼번에 살아 있어, 다른 목록을 먼저 읽어 둔 서버(2GB · 힙 1.5GB)가
// 색인을 읽다 죽었다(2026-10-06). 1MB씩 읽어 줄마다 부르면 봉우리가 한 조각 크기로 내려간다. 줄 내용은 split과 같다(\r을 떼지 않는다).
import { closeSync, openSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

/**
 * 파일의 줄마다 `each`를 부른다(빈 줄 포함). 마지막 줄 뒤의 줄바꿈은 빈 줄을 만들지 않는다.
 * 여러 바이트 글자가 조각 경계에 걸려도 깨지지 않는다(StringDecoder). 파일이 없으면 예외 — 부르는 쪽이 existsSync로 거른다.
 */
export function eachLineSync(file: string, each: (line: string) => void, chunkBytes = 1 << 20): void {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(chunkBytes);
    const dec = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const n = readSync(fd, buf, 0, chunkBytes, null);
      if (n === 0) break;
      const text = rest + dec.write(buf.subarray(0, n));
      let start = 0;
      for (;;) {
        const nl = text.indexOf("\n", start);
        if (nl < 0) break;
        each(text.slice(start, nl));
        start = nl + 1;
      }
      rest = text.slice(start);
    }
    const tail = rest + dec.end();
    if (tail) each(tail);
  } finally {
    closeSync(fd);
  }
}

// ── 쓰기 ─────────────────────────────────────────────────────────
// 색인(15만 줄 · 139MB)을 줄 배열에 모았다가 join으로 한 문자열을 만들어 쓰면, 매일 갱신의 자식 프로세스가 줄 배열 + 합친 문자열을
// 한꺼번에 들고 있어 수백 MB를 더 쓴다 — 서버(2GB)가 같은 시각에 떠 있다(2026-11 용량 점검). 줄을 받는 대로 임시 파일에 쓰고,
// 끝에 첫 줄({ meta })을 앞에 붙여 이름을 바꾼다. 서버가 읽는 파일은 다 쓴 뒤에만 바뀐다(lessons 5 · 반쪽 파일 없음).

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** 같은 폴더 안 이름 바꾸기. 윈도우 백신이 새 파일을 잠깐 잡고 있을 수 있어 몇 번 다시 시도한다(atomicWrite.ts와 같은 규칙). */
function renameRetrySync(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
      sleepSync(200 * (attempt + 1));
    }
  }
}

export interface JsonlWriter {
  /** 한 줄(객체는 JSON.stringify, 문자열은 그대로). 줄바꿈은 붙여 준다. */
  write(line: unknown): void;
  /** 지금까지 쓴 줄 수(첫 줄 meta 제외) */
  readonly count: number;
  /** 첫 줄로 head(보통 { meta })를 놓고 파일을 자리에 놓는다. head가 undefined면 첫 줄 없이. */
  close(head?: unknown): void;
  /** 쓰다 실패했을 때: 임시 파일을 지우고 원래 파일은 그대로 둔다. */
  abort(): void;
}

/**
 * 큰 JSONL 파일을 줄 단위로 쓴다. 메모리에는 버퍼 한 개(기본 1MB)만 둔다.
 * 결과는 `[head, ...lines].join("\n") + "\n"`을 writeFile한 것과 바이트까지 같다(head가 있을 때).
 */
export function openJsonlWriter(file: string, bufferBytes = 1 << 20): JsonlWriter {
  const bodyTmp = `${file}.${process.pid}.body.tmp`;
  const fd = openSync(bodyTmp, "w");
  const buf = Buffer.allocUnsafe(bufferBytes);
  let used = 0;
  let count = 0;
  let closed = false;
  const flush = () => {
    let off = 0;
    while (off < used) off += writeSync(fd, buf, off, used - off);
    used = 0;
  };
  const put = (s: string) => {
    const need = Buffer.byteLength(s, "utf8");
    if (need > bufferBytes) {
      flush();
      const big = Buffer.from(s, "utf8");
      let off = 0;
      while (off < big.length) off += writeSync(fd, big, off, big.length - off);
      return;
    }
    if (used + need > bufferBytes) flush();
    used += buf.write(s, used, "utf8");
  };
  return {
    write(line) {
      if (closed) throw new Error("이미 닫은 JSONL 기록기입니다.");
      put(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
      count++;
    },
    get count() {
      return count;
    },
    close(head) {
      if (closed) return;
      closed = true;
      flush();
      closeSync(fd);
      if (head === undefined) {
        renameRetrySync(bodyTmp, file);
        return;
      }
      // 첫 줄을 앞에 붙인 새 임시 파일을 만들고(본문은 1MB씩 복사) 그것을 자리에 놓는다.
      const finalTmp = `${file}.${process.pid}.tmp`;
      const out = openSync(finalTmp, "w");
      try {
        const headBuf = Buffer.from(`${typeof head === "string" ? head : JSON.stringify(head)}\n`, "utf8");
        let off = 0;
        while (off < headBuf.length) off += writeSync(out, headBuf, off, headBuf.length - off);
        const inp = openSync(bodyTmp, "r");
        try {
          for (;;) {
            const n = readSync(inp, buf, 0, bufferBytes, null);
            if (n === 0) break;
            let w = 0;
            while (w < n) w += writeSync(out, buf, w, n - w);
          }
        } finally {
          closeSync(inp);
        }
      } finally {
        closeSync(out);
      }
      renameRetrySync(finalTmp, file);
      rmSync(bodyTmp, { force: true });
    },
    abort() {
      if (!closed) {
        closed = true;
        try {
          closeSync(fd);
        } catch {
          // 이미 닫힘
        }
      }
      rmSync(bodyTmp, { force: true });
      rmSync(`${file}.${process.pid}.tmp`, { force: true });
    },
  };
}
