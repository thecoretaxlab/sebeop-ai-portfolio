// 관리자 API와 본인 계정 설정. 화면 숨김에 의존하지 않고 요청마다 서버에서 권한을 확인한다.
import { appendFile, mkdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { AccountError, inviteUser, listUsers, makeLimiter, manageUser, NOTICE_VERSION, publicUser, setAiLimits, updateAccount, USAGE_NOTICE, type User } from "./auth.ts";
import { quotaCounts, quotaStatus } from "./quota.ts";
import type { createActivity } from "./activity.ts";
import { readUpdateHealth } from "../ops/updateHealth.ts";
import { billingStatus, billingHistory, billingCsv, registerPayment, registerRefund, acceptBilling, releaseInterrupted } from '../billing/wallet.ts';

interface Deps {
  dir: string;
  publicDir: string;
  activity: ReturnType<typeof createActivity>;
  send: (res: ServerResponse, status: number, body: unknown, type?: string) => void;
  readBody: (req: IncomingMessage, limit: number) => Promise<string | undefined>;
  renewSession: (req: IncomingMessage, res: ServerResponse, user: User) => void;
}
export function createAccountRoutes(d: Deps) {
  const limit = makeLimiter(15, 60_000), passwordLimit = makeLimiter(5, 10 * 60_000);
  const auditDir = path.join(d.dir, "auth");
  /** 자격 증명·비밀번호·본문은 기록하지 않는다. 변경 요청과 결과는 별도 감사 장부에 남긴다. */
  async function audit(operator: string, action: string, target: string, phase: "requested" | "completed") {
    await mkdir(auditDir, { recursive: true });
    await appendFile(path.join(auditDir, "admin-audit.jsonl"), JSON.stringify({ at: new Date().toISOString(), operator, action, target, phase }) + "\n", { mode: 0o600 });
  }
  return async (req: IncomingMessage, res: ServerResponse, url: URL, name: string | undefined): Promise<boolean> => {
    const p = url.pathname;
    const admin = p === "/admin" || p.startsWith("/api/admin/");
    // 정적 자산(/assets/*)은 server.ts가 로그인 · 내부망 검사 뒤 한 곳에서 제공한다 — 여기는 계정이 있어야 여는 화면과 API만.
    if (!admin && !["/account", "/api/account", "/api/billing", "/history", "/api/activity"].includes(p)) return false;
    const reply = (status: number, body: unknown) => d.send(res, status, body);
    const u = name && listUsers(d.dir).find((x) => x.name === name && !x.disabledAt);
    if (!u || (admin && u.role !== "admin")) { reply(403, { message: "관리자 권한이 없거나 로그인하지 않았습니다." }); return true; }
    try {
      if (["/admin", "/account", "/history"].includes(p)) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new AccountError("쓸 수 없는 요청입니다.", 405);
        const file = p === "/history" ? "history.html" : admin ? "admin.html" : "account.html";
        d.send(res, 200, await readFile(path.join(d.publicDir, file), "utf8"), "text/html; charset=utf-8"); return true;
      }
      if (req.method === "GET" || req.method === "HEAD") {
        if (p === "/api/activity") reply(200, url.searchParams.has("question") ? await d.activity.savedDetail(url.searchParams.get("question")!, u.name) : url.searchParams.has("id") ? await d.activity.detail(url.searchParams.get("id")!, u.name) : await d.activity.list(url.searchParams, u.name));
        else if (p === "/api/account") reply(200, { user: publicUser(u), quota: await quotaStatus(d.dir, u), billing:await billingStatus(d.dir,u.name), notice: { version: NOTICE_VERSION, paragraphs: USAGE_NOTICE } });
        else if (p === '/api/billing'||p === '/api/admin/billing') {
          const target=admin?url.searchParams.get('user')??'':u.name;
          if(!listUsers(d.dir).some(x=>x.name===target))throw new AccountError('계정이 없습니다.',404);
          if(url.searchParams.get('format')==='csv'){
            const csv=await billingCsv(d.dir,target);res.setHeader('Content-Disposition','attachment; filename="billing-ledger.csv"');d.send(res,200,csv,'text/csv; charset=utf-8');
          }else reply(200,await billingHistory(d.dir,target,url.searchParams.get('before')||undefined));
        }
        // 장부가 깨져도 계정 목록은 보인다(복구 동선) — 그 계정의 billing 칸에 오류를 적는다
        else if (p === "/api/admin/users") {
          // 이번 달 횟수 파일은 한 번만 읽고 계정마다 나눠 준다(계정 N × 파일 읽기였다).
          const quotaOf = await quotaCounts(d.dir);
          reply(200, { user: u.name, items: await Promise.all(listUsers(d.dir).map(async (x) => ({ ...publicUser(x), quota: quotaOf(x), billing:await billingStatus(d.dir,x.name).catch((e)=>({mode:'unknown' as const,error:e instanceof AccountError?e.message:'충전 장부를 확인하지 못했습니다.'})) }))) });
        }
        else if (p === "/api/admin/operations") {
          let backup = null, offsiteAt = null;
          try { backup = JSON.parse(await readFile(path.join(d.dir, "stats/backup.json"), "utf8")); } catch { /* not installed or damaged */ }
          try { offsiteAt = (await readFile(path.join(d.dir, "stats/backup-offsite.txt"), "utf8")).trim(); } catch { /* PC has not copied yet */ }
          reply(200, { backup, offsiteAt, updates: readUpdateHealth(d.dir) });
        } else if (p === "/api/admin/activity") {
          if (url.searchParams.has("id") || url.searchParams.has("question")) {
            const detail = url.searchParams.has("question") ? await d.activity.savedDetail(url.searchParams.get("question")!, url.searchParams.get("user") ?? "") : await d.activity.detail(url.searchParams.get("id")!);
            await audit(u.name, "view_record", detail.event.id, "completed");
            reply(200, detail);
          } else reply(200, await d.activity.list(url.searchParams));
        } else throw new AccountError("없는 주소입니다.", 404);
        return true;
      }
      if (req.method !== "POST") throw new AccountError("쓸 수 없는 요청입니다.", 405);
      // JSON 사용자 정의 머리글 + Origin 확인. CORS는 허용하지 않는다.
      if (req.headers["x-sebeop-ui"] !== "1") throw new AccountError("화면의 단추로 요청해 주세요.", 403);
      if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) throw new AccountError("JSON으로 보내야 합니다.", 415);
      if (req.headers.origin) {
        let origin: URL;
        try { origin = new URL(req.headers.origin); } catch { throw new AccountError("요청 출처를 확인할 수 없습니다.", 403); }
        if (origin.host !== req.headers.host || !["http:", "https:"].includes(origin.protocol)) throw new AccountError("다른 사이트에서 보낸 요청입니다.", 403);
      }
      if (req.headers["sec-fetch-site"] === "cross-site") throw new AccountError("다른 사이트에서 보낸 요청입니다.", 403);
      const limiter = admin ? limit : passwordLimit;
      if (limiter.blocked(u.name, Date.now())) throw new AccountError("요청이 잦습니다. 잠시 뒤 다시 시도해 주세요.", 429);
      const raw = await d.readBody(req, 8192);
      if (raw === undefined) throw new AccountError("요청이 너무 깁니다.", 413);
      let b: Record<string, unknown>;
      try { b = JSON.parse(raw); if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error(); }
      catch { throw new AccountError("요청 내용을 읽지 못했습니다."); }
      const str = (key: string, fallback = "") => {
        const value = b[key] ?? fallback;
        if (typeof value !== "string") throw new AccountError("입력 내용을 확인해 주세요.");
        return value;
      };
      limiter.fail(u.name, Date.now());
      if (p === '/api/billing') {
        if(b.accept!==true)throw new AccountError('요금 안내 확인을 선택해 주세요.');await acceptBilling(d.dir,u.name,str('version'));reply(200,{ok:true});
      } else if(p==='/api/admin/billing') {
        if(b.confirmed!==true)throw new AccountError('실제 입금·환불 내역을 확인한 뒤 등록해 주세요.');
        const action=str('action');
        if(action==='payment') reply(200,await registerPayment(d.dir,u.name,{name:str('name'),amount:b.amount as number,reference:str('reference'),month:b.month as boolean,key:str('key'),policyVersion:str('policyVersion')}));
        else if(action==='refund') reply(200,await registerRefund(d.dir,u.name,{name:str('name'),amount:b.amount as number,reference:str('reference'),key:str('key')}));
        else if(action==='release'){await releaseInterrupted(d.dir,u.name,str('id'));reply(200,{ok:true});}
        else throw new AccountError('충전·환불 작업을 확인해 주세요.');
      } else if (p === "/api/account") {
        await audit(u.name, "account_setup", u.name, "requested");
        const updated = await updateAccount(d.dir, u.name, str("currentPassword"), str("newPassword") || undefined, b.acceptNotice === true);
        d.renewSession(req, res, updated); passwordLimit.reset(u.name);
        let auditSaved = true;
        try { await audit(u.name, "account_setup", u.name, "completed"); } catch { auditSaved = false; }
        reply(200, { user: publicUser(updated), auditSaved });
      } else if (p === "/api/admin/users") {
        const action = str("action"), target = str("name");
        if (!["create", "reset", "disable", "enable", "limits"].includes(action)) throw new AccountError("계정 작업을 확인해 주세요.");
        await audit(u.name, action, target.slice(0, 40), "requested");
        const result = action === "limits" ? await setAiLimits(d.dir, u.name, target, { questions: b.questions, summaries: b.summaries }) : action === "create"
          ? await inviteUser(d.dir, u.name, { name: target, displayName: str("displayName"), firm: str("firm") })
          : await manageUser(d.dir, u.name, target, action as "reset" | "disable" | "enable");
        // 변경 뒤 감사 기록 실패로 자격 증명을 잃지 않도록 완료 기록 실패는 명시한다.
        let auditSaved = true;
        try { await audit(u.name, action, target, "completed"); } catch { auditSaved = false; }
        reply(200, { ...result, auditSaved });
      } else if (p === "/api/admin/review") {
        const tags = b.tags ?? [];
        if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) throw new AccountError("분류를 확인해 주세요.");
        reply(200, await d.activity.review(u.name, str("id"), str("verdict"), str("note"), tags));
      } else throw new AccountError("없는 주소입니다.", 404);
    } catch (e) {
      reply(e instanceof AccountError ? e.status : 503, { message: e instanceof AccountError ? e.message : "저장소를 읽거나 변경하지 못했습니다. 잠시 뒤 다시 시도해 주세요." });
    }
    return true;
  };
}
