// 국세청 예규 본문: 국세법령정보시스템(taxlaw.nts.go.kr) 상세 화면이 쓰는 조회를 한 건씩 부른다.
//
// 법제처 API는 예규 목록만 준다(docs/sources.md). 본문은 (1) 직원이 예규를 열거나 검색 결과에 뜰 때 그 건만,
// (2) 새벽에 몇 초 간격으로 최신부터 조금씩(scripts/fetch-nts-bodies.ts) 받아 원본 그대로 저장한다(2026-09-29 사용자 결정 —
// 국세청 저작권정책: 공공저작물 자유이용, 출처 표시. 자동 수집 금지 문구 없음. robots.txt 허용).
// 받을 때마다 요지를 gist.jsonl에 한 줄 적어, 검색 목록에 요지를 보이고 요지로도 찾게 한다.
// 공식 API가 아니어서 형식이 바뀔 수 있다. 실패하면 예외 대신 이유를 돌려주고, 화면은 목록 · 원문 링크로 돌아간다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { DATA_DIR } from "./paths.ts";
import { htmlToText, taxlawAction } from "./taxlaw.ts";

/** 문서 상세 조회(예규 · 판례 · 심사례 공통) */
const ACTION_ID = "ASIQTB002PR01";

/** 예규 본문 저장 위치: DATA_DIR/ntsCgmExpc/body/{끝 2자리}/{목록 일련번호}.json.gz (재결례 · 판례와 같은 배치) */
export function ntsBodyPath(listId: string): string {
  return path.join(DATA_DIR, "ntsCgmExpc", "body", listId.slice(-2), `${listId}.json.gz`);
}

const GIST_FILE = path.join(DATA_DIR, "ntsCgmExpc", "gist.jsonl");

/** 받아 둔 예규의 요지: 목록 일련번호 → 요지. 처음 부를 때 gist.jsonl을 읽는다(없으면 받아 둔 본문을 한 번 훑어 만든다). */
let gists: Map<string, string> | undefined;
export function gistIndex(): Map<string, string> {
  if (gists) return gists;
  gists = new Map();
  if (existsSync(GIST_FILE)) {
    for (const line of readFileSync(GIST_FILE, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const o = JSON.parse(line);
        gists.set(o.id, o.gist);
      } catch {
        // 깨진 줄은 건너뛴다
      }
    }
  } else {
    const root = path.join(DATA_DIR, "ntsCgmExpc", "body");
    if (existsSync(root)) {
      for (const shard of readdirSync(root)) {
        for (const f of readdirSync(path.join(root, shard))) {
          const id = f.replace(/\.json\.gz$/, "");
          const b = readNtsBody(id);
          if (b) gists.set(id, b.gist || b.answer.slice(0, 300));
        }
      }
    }
  }
  return gists;
}

async function recordGist(listId: string): Promise<void> {
  const b = readNtsBody(listId);
  if (!b) return;
  const gist = b.gist || b.answer.slice(0, 300);
  gistIndex().set(listId, gist);
  await appendFile(GIST_FILE, JSON.stringify({ id: listId, gist }) + "\n", "utf8");
}

/** 원문 링크(…USEQTA002P.do?ntstDcmId=…)에서 국세법령정보시스템 문서 ID */
export function ntstDcmIdOf(link: string | undefined): string | undefined {
  const m = (link ?? "").match(/ntstDcmId=(\d+)/);
  return m?.[1];
}

const inFlight = new Map<string, Promise<NtsFetch>>();

export type NtsFetch = { ok: true } | { ok: false; message: string };

/**
 * 한 건을 받아 저장한다. 이미 있으면 받지 않는다 — 다만 본문은 있는데 요지 색인에 빠져 있으면(본문 저장 뒤 요지 기록 전에 꺼진 경우)
 * 요지만 채운다. 동시에 같은 건을 부르면 한 번만 받는다. 요청 간격은 taxlaw.ts가 지킨다. 어떤 실패도 예외 대신 { ok: false }.
 */
export function fetchNtsBody(listId: string, ntstDcmId: string): Promise<NtsFetch> {
  const pending = inFlight.get(listId);
  if (pending) return pending;
  const job = (async (): Promise<NtsFetch> => {
    try {
      const file = ntsBodyPath(listId);
      if (existsSync(file)) {
        if (!gistIndex().has(listId)) await recordGist(listId);
        return { ok: true };
      }
      const r = await taxlawAction(ACTION_ID, { dcmDVO: { ntstDcmId } });
      if (!r.ok) return r;
      if (!r.data.dcmDVO) return { ok: false, message: "국세법령정보시스템에서 이 예규 본문을 찾지 못했습니다." };
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, gzipSync(r.raw)); // 원본 보존(CLAUDE.md 6)
      await recordGist(listId);
      return { ok: true };
    } catch (e) {
      // 디스크 가득 참 · 깨진 파일 등. 거부된 프로미스가 아무 데도 잡히지 않으면 서버가 꺼지므로 여기서 결과로 바꾼다.
      return { ok: false, message: `예규 본문을 저장 · 읽지 못했습니다: ${(e as Error).message}` };
    } finally {
      inFlight.delete(listId);
    }
  })();
  inFlight.set(listId, job);
  return job;
}

// ── 저장본 읽기 ────────────────────────────────────────────────────

export interface NtsBody {
  /** 안건번호 */
  no: string;
  title: string;
  /** YYYYMMDD */
  date: string;
  gist: string;
  /** 회신(결론) */
  answer: string;
  /** 사실관계 · 질의요지 · 관련 법령 · 회신 전문 */
  full: string;
  /** 관련 법령 표기. 예: "부가가치세법 제17조" */
  laws: string[];
}


export function readNtsBody(listId: string): NtsBody | undefined {
  const file = ntsBodyPath(listId);
  if (!existsSync(file)) return undefined;
  let d: any;
  try {
    d = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")).data?.[ACTION_ID];
  } catch {
    d = undefined;
  }
  if (!d?.dcmDVO) return undefined; // 깨진 파일 — 본문 없음으로 다룬다(화면은 원문 링크로 돌아간다)
  const v = d.dcmDVO;
  const html = (d.dcmHwpEditorDVOList ?? []).find((h: any) => h?.dcmFleTy === "html")?.dcmFleByte;
  return {
    no: String(v.ntstDcmDscmCntn ?? ""),
    title: htmlToText(String(v.ntstDcmTtl ?? "")),
    date: String(v.ntstDcmRgtDt ?? ""),
    gist: htmlToText(String(v.ntstDcmGistCntn ?? "")),
    answer: htmlToText(String(v.ntstDcmCntn ?? "")),
    full: html ? htmlToText(String(html)) : "",
    laws: [...new Set<string>((d.dcmRltnStttList ?? []).map((x: any) => String(x?.ntstTextNm ?? "")).filter(Boolean))],
  };
}
