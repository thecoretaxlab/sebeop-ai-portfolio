// 질문 하나에 답한다. 도구를 켜면 모델이 조문 · 부칙 조회를 호출하며 답하고, 끄면 채팅에 그냥 묻는 것과 같다(평가 baseline).
import Anthropic from "@anthropic-ai/sdk";
import { PRICING, PROMPT_VERSION, type ModelId } from "./config.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import { runTool, TOOLS, type ToolCallRecord } from "./tools.ts";
import { costUsd as tokenCost } from '../ai/budget.ts';
import { meteredCall, prepaidCall, reserveCeiling } from '../billing/meter.ts';
import { AccountError } from '../web/auth.ts';

/** 왕복 하나의 출력 상한. 선불 예약(meteredCall)과 시작 전 최소 잔액 안내가 같은 값을 쓴다. */
export const ANSWER_MAX_TOKENS = 64000;
let fixedPromptChars: number | undefined;
/**
 * 첫 왕복 전에 있어야 하는 사용 가능 잔액(원) — meteredCall이 첫 왕복에 예약할 상한의 추정. 입력은 시스템 프롬프트 · 도구 설명 · 질문 글자 수로
 * 넉넉히 어림한다(영문 · JSON은 3자에 1토큰쯤, 한글은 글자당 1토큰 안쪽). 실제 countTokens가 더 작으면 예약도 그만큼 작다.
 */
export function firstTurnReserveKrw(model: ModelId, question: string, grounded = true): number {
  fixedPromptChars ??= SYSTEM_PROMPT.length + JSON.stringify(TOOLS).length;
  return reserveCeiling(model, (grounded ? Math.ceil(fixedPromptChars / 3) : 0) + question.length, ANSWER_MAX_TOKENS);
}

export interface AnswerOptions {
  model: ModelId;
  /** 조문 · 부칙 조회 도구와 시스템 프롬프트를 쓴다. false면 질문만 보낸다. */
  grounded: boolean;
  /** 도구 호출 왕복 상한 */
  maxTurns?: number;
  /** 사고 깊이. 단순 확인 질문은 medium으로 비용을 줄인다. 기본 high */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** 왕복 하나가 끝날 때마다 그 비용을 알린다(질문 모드가 도중에도 월 한도에 바로 적는다). 여기서 난 오류는 답을 막지 않는다. */
  onTurn?: (turn: { model: string; input: number; output: number; usd: number; estimated?: boolean }) => void | Promise<void>;
}

export interface AnswerResult {
  text: string;
  model: ModelId;
  /** 실제로 응답한 모델. 정책상 거절로 폴백이 돌면 요청 모델과 달라진다. */
  servedBy: string[];
  fallbackRan: boolean;
  stopReason: string | null;
  toolCalls: ToolCallRecord[];
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costUsd: number;
  promptVersion: string;
  effort: string;
  turns: number;
  durationMs: number;
}

/** 도중에 실패했을 때 그때까지 쓴 만큼(던지는 오류의 partial에 붙는다 — 과금된 비용을 기록하려고) */
export interface AnswerPartial {
  costUsd: number;
  usage: AnswerResult["usage"];
  servedBy: string[];
  toolCalls: ToolCallRecord[];
  turns: number;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** 스트림이 끊겼을 때 다시 보내는 횟수 */
const STREAM_RETRIES = 2;

function cost(model: string, u: Anthropic.Beta.BetaUsage, requested: ModelId): number {
  return tokenCost(Object.hasOwn(PRICING,model)?model as ModelId:requested,u);
}

export async function answer(question: string, opts: AnswerOptions): Promise<AnswerResult> {
  const prepaid=await prepaidCall();
  // 선불은 생성 호출만 재시도를 끈다(여러 시도의 사용량을 구분해 청구할 수 없어서). 무료인 countTokens는 기본 재시도를 유지한다(src/ai/ask.ts와 같은 방식).
  const client = new Anthropic();
  const started = Date.now();
  const maxTurns = opts.maxTurns ?? 20;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: question }];

  const toolCalls: ToolCallRecord[] = [];
  const servedBy: string[] = [];
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let costUsd = 0;
  let fallbackRan = false;
  let final: Anthropic.Beta.BetaMessage | undefined;
  let turns = 0;

  while (turns < maxTurns) {
    turns++;
    const params = {
      model: opts.model,
      ...(prepaid&&{service_tier:'standard_only' as const}),
      max_tokens: ANSWER_MAX_TOKENS,
      ...(!prepaid&&{betas: [FALLBACK_BETA], fallbacks: "default" as const}),
      thinking: { type: "adaptive" as const, display: "summarized" as const },
      output_config: { effort: opts.effort ?? "high" },
      cache_control: { type: "ephemeral" as const },
      ...(opts.grounded && {
        system: [{ type: "text" as const, text: SYSTEM_PROMPT }],
        tools: TOOLS,
      }),
      messages,
    };
    // 스트림이 도중에 끊기면(연결 종료 · 서버 오류) 같은 요청을 다시 보낸다. 대화 이력은 성공한 뒤에만 덧붙이므로 재시도해도 꼬이지 않는다.
    let msg: Anthropic.Beta.BetaMessage | undefined;
    for (let attempt = 0; ; attempt++) {
      let stream: ReturnType<typeof client.beta.messages.stream> | undefined;
      try {
        msg = await meteredCall<Anthropic.Beta.BetaMessage>({model:opts.model,maxTokens:params.max_tokens,
          count:async()=>(await client.beta.messages.countTokens({model:params.model,messages:params.messages,...(params.system&&{system:params.system}),...(params.tools&&{tools:params.tools}),thinking:params.thinking})).input_tokens,
          run:()=>{stream=client.beta.messages.stream(params,prepaid?{maxRetries:0}:undefined);return stream.finalMessage();}});
        break;
      } catch (e) {
        // 도중에 끊긴 시도도 과금됐을 수 있다. 받은 데까지의 사용량(입력은 첫 이벤트에 온다)으로 어림해 적는다 — 출력은 끝에야 오므로 실제보다 적게 잡힌다.
        const snap = stream?.currentMessage;
        if (snap?.usage) {
          const u = snap.usage;
          const usd = cost(snap.model ?? opts.model, u, opts.model);
          costUsd += usd;
          usage.input += u.input_tokens ?? 0;
          usage.output += u.output_tokens ?? 0;
          usage.cacheRead += u.cache_read_input_tokens ?? 0;
          usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
          try {
            await opts.onTurn?.({ model: snap.model ?? opts.model, input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, usd, estimated: true });
          } catch {
            // 비용 알림 실패는 재시도를 막지 않는다
          }
        }
        const status = e instanceof Anthropic.APIError ? e.status : undefined;
        const retryable = status === undefined || status === 429 || status >= 500;
        if (prepaid || e instanceof AccountError || !retryable || attempt >= STREAM_RETRIES) {
          const partial: AnswerPartial = { costUsd, usage: { ...usage }, servedBy: [...new Set(servedBy)], toolCalls: [...toolCalls], turns };
          throw e instanceof Object ? Object.assign(e, { partial }) : e;
        }
        await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
      }
    }

    servedBy.push(msg.model);
    fallbackRan ||= (msg.usage.iterations ?? []).some((it) => it.type === "fallback_message");
    usage.input += msg.usage.input_tokens;
    usage.output += msg.usage.output_tokens;
    usage.cacheRead += msg.usage.cache_read_input_tokens ?? 0;
    usage.cacheWrite += msg.usage.cache_creation_input_tokens ?? 0;
    const turnUsd = cost(msg.model, msg.usage, opts.model);
    costUsd += turnUsd;
    try {
      await opts.onTurn?.({ model: msg.model, input: msg.usage.input_tokens, output: msg.usage.output_tokens, usd: turnUsd });
    } catch {
      // 비용 알림이 실패해도 답은 이어 간다(부른 쪽이 끝에 남은 비용을 맞춘다)
    }

    // 생각 블록까지 그대로 이어 붙인다(대화 이력은 덧붙이기만 한다).
    messages.push({ role: "assistant", content: msg.content });

    if (msg.stop_reason === "tool_use") {
      const uses = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const u of uses) {
        const { content, record } = await runTool(u.name, u.input as Record<string, string>);
        toolCalls.push(record);
        results.push({ type: "tool_result", tool_use_id: u.id, content, ...(record.status === "error" && { is_error: true }) });
      }
      // 병렬 호출 결과는 한 메시지에 모아 돌려준다.
      messages.push({ role: "user", content: results });
      continue;
    }
    if (msg.stop_reason === "pause_turn") continue;
    final = msg;
    break;
  }

  let text: string;
  if (!final) {
    text = `[중단] 도구 호출이 ${maxTurns}회 왕복을 넘어 답변을 끝내지 못했습니다.`;
  } else if (final.stop_reason === "refusal") {
    text = `[거절] ${final.stop_details?.category ?? ""} ${final.stop_details?.explanation ?? ""}`.trim();
  } else {
    text = final.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (final.stop_reason === "max_tokens") text += "\n\n[출력 한도에서 잘림]";
  }

  return {
    text,
    model: opts.model,
    servedBy: [...new Set(servedBy)],
    fallbackRan,
    stopReason: final?.stop_reason ?? null,
    toolCalls,
    usage,
    costUsd,
    promptVersion: PROMPT_VERSION,
    effort: opts.effort ?? "high",
    turns,
    durationMs: Date.now() - started,
  };
}
