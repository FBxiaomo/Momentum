import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { TextDecoder } from "node:util";

export interface MlinWebhookAccess { url: string; token: string }
export interface MlinWebhookEvent { id: string; label: string; ruleId?: string }
const route = "/mlin/events/check";
const limit = 1024;
const label = "本机 webhook 检查";
interface Listener {
  server: Server;
  access?: MlinWebhookAccess;
  ready: Promise<MlinWebhookAccess>;
  revoked: boolean;
  closing?: Promise<void>;
}
function reply(res:ServerResponse, status:number) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Cache-Control":"no-store", "Content-Length":"0", "Connection":"close" });
  res.end();
}
function parseEvent(data: Buffer): MlinWebhookEvent | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const body: unknown = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    const fields = Object.keys(body);
    if ((text.match(/"(?:[^"\\]|\\.)*"\s*:/g) ?? []).length !== fields.length) return;
    const { kind, eventId, ruleId } = body as Record<string, unknown>;
    if (typeof eventId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(eventId)) return;
    if (kind === "check" && fields.length === 2) return { id: eventId, label };
    if (kind === "rule" && fields.length === 3 && typeof ruleId === "string" && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(ruleId)) {
      return { id: eventId, ruleId, label: "Webhook · " + ruleId };
    }
  } catch { /* malformed text is not an event */ }
}

export class MlinLocalWebhook {
  private listener?: Listener;
  constructor(private readonly receive:(event:MlinWebhookEvent)=>boolean) {}

  status(): MlinWebhookAccess | null {
    const s=this.listener;
    return s && !s.revoked && s.access ? {...s.access} : null;
  }
  start(): Promise<MlinWebhookAccess> {
    if (this.listener?.revoked) return Promise.reject(new Error("Webhook is stopping"));
    if (this.listener) return this.listener.ready.then(value=>({...value}));
    const token=randomBytes(32).toString("hex"), secret=Buffer.from("Bearer "+token, "ascii");
    const server=createServer({maxHeaderSize:4096,headersTimeout:3000,requestTimeout:5000,connectionsCheckingInterval:500},
      (req,res)=>this.handle(s,secret,req,res));
    const s:Listener={server,revoked:false,ready:Promise.resolve({url:"",token:""})};
    this.listener=s;
    server.maxConnections=16; server.maxRequestsPerSocket=1; server.timeout=5000; server.keepAliveTimeout=1000;
    server.on("checkContinue", (_req,res)=>reply(res,417));
    server.on("checkExpectation", (_req,res)=>reply(res,417));
    s.ready=new Promise<MlinWebhookAccess>((resolve,reject)=>{
      const fail=(err: Error)=>{
        s.revoked=true;
        if (this.listener===s) this.listener=undefined;
        reject(err);
      };
      server.once("error",fail);
      server.listen({host:"127.0.0.1",port:0,exclusive:true},()=>{
        server.removeListener("error",fail);
        server.on("error",()=>{ if (this.listener===s) void this.stop().catch(()=>{}); });
        const address=server.address();
        if (!address || typeof address==="string" || address.address!=="127.0.0.1" || s.revoked) {
          reject(new Error("Webhook listener unavailable")); return;
        }
        s.access={url:`http://127.0.0.1:${address.port}${route}`,token};
        resolve(s.access);
      });
    });
    return s.ready.then(value=>({...value}));
  }

  stop(): Promise<void> {
    const s=this.listener;
    if (!s) return Promise.resolve();
    if (s.closing) return s.closing;
    s.revoked=true; s.access=undefined;
    s.closing=(async()=>{
      try {
        await s.ready.catch(()=>undefined);
        if (s.server.listening) {
          const closed=new Promise<void>(resolve=>s.server.close(()=>resolve()));
          s.server.closeAllConnections();
          await closed;
        }
      } finally { if (this.listener===s) this.listener=undefined; }
    })();
    return s.closing;
  }

  private handle(s:Listener,secret:Buffer,req:IncomingMessage,res:ServerResponse) {
    const access=s.access;
    if (s.revoked || !access || req.socket.remoteAddress!=="127.0.0.1" ||
        req.headers.host!==new URL(access.url).host || req.headersDistinct.host?.length!==1 ||
        req.headers.origin!==undefined || req.headers["sec-fetch-site"]==="cross-site") { reply(res,403); return; }
    if (req.url!==route) { reply(res,404); return; }
    if (req.method!=="POST") { reply(res,405); return; }
    const auth=Buffer.from(req.headers.authorization ?? "", "utf8");
    if (req.headersDistinct.authorization?.length!==1 || auth.length!==secret.length || !timingSafeEqual(auth,secret)) {reply(res,401);return;}
    if (req.headersDistinct["content-type"]?.length!==1 ||
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
        req.headers["content-encoding"]!==undefined) {reply(res,415);return;}
    const len=req.headers["content-length"];
    if (len!==undefined && (Number(len)>limit || !/^\d+$/.test(len))) {reply(res,413);return;}
    let size=0;
    const chunks:Buffer[]=[];
    const timeout=setTimeout(()=>reply(res,408),4500);
    timeout.unref();
    res.once("close",()=>clearTimeout(timeout));
    req.on("error",()=>reply(res,400));
    req.on("data",(chunk:Buffer)=>{
      size+=chunk.length;
      if (size>limit) {reply(res,413); return;}
      if (!res.writableEnded) chunks.push(chunk);
    });
    req.on("end",()=>{
      clearTimeout(timeout);
      if (res.writableEnded || res.destroyed || s.revoked || this.listener!==s) return;
      const event = parseEvent(Buffer.concat(chunks));
      if (!event) { reply(res,400); return; }
      try {reply(res,this.receive(event)===true ? 202 : 409);}
      catch {reply(res,503);}
    });
  }
}
