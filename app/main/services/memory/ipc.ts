import {ipcMain} from "electron";
import {z} from "zod";
import type {MemoryService} from "./service";
import {readCache,writeCache} from "../session-cache";
import {withSessionCreationLock} from "../session-permission-gate";
import {broadcast} from "../ipc-broadcast";
import {isSafeSessionId} from "../../../shared/session-id";
import type { KnowledgeRevision } from "../../../shared/memory";
const projectIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const optionalProjectPayload = z.object({ projectId: projectIdSchema.optional() }).strict().optional();

/** 设置页按作用域独立读取或编辑主记忆文档（全局 MEMORY.md 或项目 projects/<id>/MEMORY.md）。 */
export function registerMemoryIpc(
  service: MemoryService,
  authorize: (event: Electron.IpcMainInvokeEvent, id: string) => Promise<{ guard: () => void }>,
): void {
 ipcMain.handle("memory:state",()=>service.state());
 ipcMain.handle("memory:configure",(_event,payload)=>service.configure(z.object({enabled:z.boolean().optional(),background:z.boolean().optional()}).strict().parse(payload)));
 ipcMain.handle("memory:knowledge-search", async (event, input: unknown) => {
   if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw Error("Main window required");
   const request = z.object({ query: z.string().trim().max(240), projectId: projectIdSchema.optional(),
     history: z.boolean().optional(), offset: z.int().min(0).max(10000).optional() }).strict().parse(input);
   if (request.projectId && !service.projectById(request.projectId)) throw Error("Unknown project");
   const db = await service.management();
   if (!db) return { items: [], total: 0 };
   const page = await db.call("query", { ...request, scope: request.projectId ? "project" : "global",
     view: request.history ? "history" : "current", limit: 20 });
   // The browser only receives the links needed to identify sources, never storage paths.
   return { ...page, items: page.items.map(item => ({ ...item,
     sources: item.sources.map(({ type, ref, sessionId, entryId, deleted }) => ({ type, ref, sessionId, entryId, deleted })),
   })) };
 });
 ipcMain.handle("memory:knowledge-revisions", async (event, input: unknown): Promise<KnowledgeRevision[]> => {
   if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw Error("Main window required");
   const { key, projectId } = z.object({ key: z.string().min(1).max(350), projectId: projectIdSchema.optional() }).strict().parse(input);
   if (projectId && !service.projectById(projectId)) throw Error("Unknown project");
   const db = await service.management();
   const known = await db?.call("get", key, projectId, { strictScope: true });
   if (!known || (known.confidence !== "confirmed" && !known.invalidatedAt)) return [];
   const revisions = await db?.call("revisions", key, projectId, { strictScope: true, limit: 25 }) ?? [];
   return revisions.filter(item => item.confidence === "confirmed").map(({ revision, text, details, updatedAt, sources }) => ({
     revision, text, details, updatedAt,
     sources: sources.map(({ type, sessionId, entryId, deleted }) => ({ type, sessionId, entryId, deleted })),
   }));
 });
 ipcMain.handle("memory:read-document",(_event,payload)=>{
   const parsed = optionalProjectPayload.parse(payload);
   return service.readDocument(parsed?.projectId);
 });
 ipcMain.handle("memory:read-editable-document", (event, payload) => {
   if (event.senderFrame !== event.sender.mainFrame) throw new Error("请在设置中编辑记忆");
   const parsed = optionalProjectPayload.parse(payload);
   return service.readEditableDocument(parsed?.projectId);
 });
 ipcMain.handle("memory:save-document", (event, payload: unknown) => {
   if (event.senderFrame !== event.sender.mainFrame) throw new Error("请在设置中编辑记忆");
   const { content, hash, projectId } = z.object({ content: z.string().max(8 * 1024 * 1024), hash: z.hash("sha256"), projectId: projectIdSchema.optional() }).strict().parse(payload);
   return service.saveDocument(content, hash, projectId);
 });
 // Keep stored per-chat privacy choices effective for existing sessions; no GUI mode picker.
 ipcMain.handle("memory:session-mode", async (event, payload) => {
   if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw Error("Main window required");
   const { sessionId, mode } = z.object({
     sessionId: z.string().refine(isSafeSessionId),
     mode: z.enum(["record", "use", "off"]).optional(),
   }).strict().parse(payload);
   const { guard } = await authorize(event, sessionId);
   return withSessionCreationLock(async () => {
     guard();
     if (mode) {
       writeCache(sessionId, { memoryMode: mode });
       service.frontActivity();
       broadcast("memory:changed", { session: { sessionId, mode } });
     }
     return readCache(sessionId)?.memoryMode ?? "record";
   });
 });
}
