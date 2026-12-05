// 모델 호출 한 곳. 검색 · 사건 요약이 이 함수만 거쳐 밖으로 나간다(테스트는 가짜로 바꿔 끼운다 — 비용 0).
import Anthropic from "@anthropic-ai/sdk";
import { MODELS } from "../answer/config.ts";
import { meteredCall, prepaidCall } from '../billing/meter.ts';
import { AccountError } from '../web/auth.ts';

export interface AskRequest {
  /** rewrite(검색어 풀이) · search(결과 요약) · case(사건 요약) */
  kind: "rewrite" | "search" | "case";
  system: string;
  user: string;
  /** 답의 JSON 모양(structured outputs) */
  schema: Record<string, unknown>;
  maxTokens: number;
}

export interface AskUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens:number; ephemeral_1h_input_tokens:number } | null;
}

/** maybeBilled: 사용량을 못 받았지만 요청이 모델에 닿아 과금됐을 수 있는 실패(시간 초과) — 비용 기록이 어림값을 적는다 */
export type AskResult = { ok: true; json: unknown; usage: AskUsage; model: string } | { ok: false; message: string; usage?: AskUsage; model?: string; maybeBilled?: boolean };

export type Ask = (req: AskRequest) => Promise<AskResult>;

export const hasApiKey = () => !!process.env.ANTHROPIC_API_KEY;

let client: Anthropic | undefined;

export const THINK_ROOM = 12_000;

/** 실패해도 예외를 던지지 않는다(CLAUDE.md 8). */
export const askClaude: Ask = async (req) => {
  try {
    client ??= new Anthropic({ maxRetries: 2, timeout: 90_000 });
    const prepaid=await prepaidCall();
    const params = {
      model: MODELS.search,
      ...(prepaid&&{service_tier:'standard_only' as const}),
      // Sonnet은 답하기 전에 생각하는 토큰도 max_tokens에서 쓴다 — 답 길이에 생각할 여유를 더한다(쓴 만큼만 과금)
      max_tokens: req.maxTokens + THINK_ROOM,
      system: req.system,
      messages: [{ role: "user" as const, content: req.user }],
      output_config: { effort: req.kind === "rewrite" ? "low" as const : "medium" as const, format: { type: "json_schema" as const, schema: req.schema } },
    };
    const msg=await meteredCall({model:MODELS.search,maxTokens:params.max_tokens,
      count:async()=>(await client!.messages.countTokens({model:params.model,system:params.system,messages:params.messages,output_config:{format:params.output_config.format}})).input_tokens,
      run:()=>client!.messages.create(params,{maxRetries:prepaid?0:2})});
    const meta = { usage: msg.usage, model: msg.model };
    if (msg.stop_reason === "refusal") return { ok: false, message: "AI가 이 요청에 답하지 않았습니다.", ...meta };
    if (msg.stop_reason === "max_tokens") return { ok: false, message: "답이 길어 중간에 끊겼습니다.", ...meta };
    const text = msg.content.find((b) => b.type === "text")?.text ?? "";
    try {
      return { ok: true, json: JSON.parse(text), ...meta };
    } catch {
      return { ok: false, message: "AI의 답을 읽지 못했습니다(형식 오류).", ...meta };
    }
  } catch (e) {
    if(e instanceof AccountError)return {ok:false,message:e.message};
    // 시간 초과는 모델이 이미 답을 만들고 있었을 수 있다(과금). 연결 자체가 안 된 것 · 4xx · 5xx는 과금되지 않는다.
    if (e instanceof Anthropic.APIConnectionTimeoutError) return { ok: false, message: "AI가 제때 답하지 않았습니다. 조금 뒤 다시 눌러 주세요.", maybeBilled: true };
    const status = e instanceof Anthropic.APIError ? e.status : undefined;
    const message =
      status === 401
        ? "AI 열쇠가 맞지 않습니다."
        : status === 429
          ? "요청이 많아 잠시 막혔습니다. 조금 뒤 다시 눌러 주세요."
          : status !== undefined && status >= 500
            ? "AI 서버가 바쁩니다. 조금 뒤 다시 눌러 주세요."
            : status === 400
              ? "AI가 요청을 받아들이지 않았습니다(요청 형식)."
              : "AI에 연결하지 못했습니다.";
    return { ok: false, message };
  }
};
