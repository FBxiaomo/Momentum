import { z } from "zod";
import { isSafeSessionId } from "./session-id";
import type { SquadChannels, SquadMaterial, SquadRecommendation } from "./squad-routing";
import { squadRole, type GroupExecution, type GroupWorkspace, type SquadHistory, type SquadModel, type SquadOperation, type SquadPreview, type SquadSettings,
  type SquadRole, type SquadSpeaker, type SquadTurn } from "./squad-team";

export const squadProject = z.object({
  projectId: z.string().min(1).max(256),
  sessionId: z.string().refine(isSafeSessionId),
}).strict();
const source = z.discriminatedUnion("kind", [
  squadProject.extend({ kind: z.literal("project"), entryId: z.string().min(1).max(256) }),
  z.object({ kind: z.literal("group"), messageId: z.uuid() }).strict(),
  z.object({ kind: z.literal("direct") }).strict(),
]);
const text = z.string().trim().min(1).max(4000);
const revision = z.int().min(1).max(1000000);
export const squadScope = z.enum(["all", "output", "review"]);
export type SquadScope = z.infer<typeof squadScope>;
export const squadCommand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), id: z.uuid(), text }).strict(),
  z.object({ kind: z.literal("create"), id: z.uuid(), source, brief: text, criteria: z.string().trim().max(2000) }).strict(),
  z.object({ kind: z.literal("deliver"), id: z.uuid(), revision: revision.optional(), result: z.string().trim().min(1).max(12000) }).strict(),
  z.object({ kind: z.literal("accept"), id: z.uuid(), revision: revision.optional() }).strict(),
  z.object({ kind: z.literal("cancel"), id: z.uuid(), revision: revision.optional() }).strict(),
  z.object({ kind: z.literal("revise"), id: z.uuid(), revision, note: text, scope: squadScope,
    requestId: z.uuid(), status: z.enum(["open", "delivered", "accepted"]), runId: z.uuid().nullable(),
    from: z.enum(["team", "source"]), questionId: z.uuid().optional(), reference: z.boolean().optional(),
    preserve: z.array(squadRole).max(3).optional() }).strict(),
]);

export type SquadProject = z.infer<typeof squadProject>;
export type SquadSource = z.infer<typeof source>;
export type SquadCommand = z.infer<typeof squadCommand>;
export type SquadStatus = "open" | "delivered" | "accepted" | "cancelled";
export const squadFilter = z.enum(["all", "open", "running", "attention", "delivered", "closed", "mlin"]);
export type SquadFilter = z.infer<typeof squadFilter>;
export interface SquadListOptions { filter?: SquadFilter; search?: string; page?: number }
export interface GroupFile { workspace: string; path: string; bytes: number; previewable: boolean }
export type GroupFileAction = "preview" | "reveal" | "copy";
export interface SquadMessage {
  groupRunId?: string;
  files?: GroupFile[];
  local?: boolean;
  failure?: NonNullable<SquadTurn["failures"]>[number] & {
    runId: string; questionId?: string; workspace?: string; mode?: GroupExecution["mode"]; original: string; route: string;
  };
  interjection?: { delivery: "steer" | "queue"; status: "pending" | "sent" | "cancelled" | "applied" };
  id: string; text: string; createdAt: number; receipts: SquadReceipt[];
  sequence?: number;
  speaker?: SquadSpeaker; turn?: SquadTurn; quote?: string;
}
export interface GroupQuestion { id: number; text: string; timestamp: number }
export interface SquadReceipt {
  id: string;
  source: SquadSource;
  status: SquadStatus;
  brief: string;
  origin: string;
  updatedAt: number;
  result: string | null;
  revision: number;
  activity?: "running" | "paused" | "done";
  runId: string | null;
  solo?: boolean;
  question?: { id: string; text: string };
}
export interface SquadRevision {
  revision: number; note: string; scope: SquadScope; createdAt: number; from: "team" | "source";
  previous: string | null; previousStatus: SquadStatus; planId?: string; draftId?: string;
  question?: { id: string; text: string }; reference?: boolean;
  kept?: Partial<Record<SquadRole, string>>;
}
export interface SquadTask extends SquadReceipt {
  criteria: string;
  linked: boolean;
  groupPage?: number;
  changes: Omit<SquadRevision, "previous">[];
  reusable: { plan?: string; draft?: string; parts: Partial<Record<SquadRole, string>>;
    members?: Partial<Record<SquadRole, string>>; roles?: SquadRole[] };
}
export interface SquadPage<T> { items: T[]; more: boolean; activeTurn?: SquadTurn }
export type SquadChange = { kind: "message" } | { kind: "attention" } | { kind: "task"; source: SquadSource; id: string }
  | { kind: "settings" } | { kind: "catalog" } | { kind: "run"; id: string } | { kind: "preview"; id: string }
  | { kind: "source"; projectId?: string; sessionId?: string };
export type SquadImageRef = { actionId: string } | { messageId: string; index: number };
export interface SquadApi {
  image(ref: SquadImageRef): Promise<string>;
  openMonitor(): Promise<void>;
  prepare(project: SquadProject): Promise<{ entryId: string; prompt: string } | null>;
  commit(command: SquadCommand | SquadOperation): Promise<void>;
  settings(): Promise<SquadSettings>;
  catalog(): Promise<SquadModel[]>;
  workspaces(): Promise<GroupWorkspace[]>;
  openWorkspace(key: string): Promise<void>;
  fileAction(messageId: string, index: number, action: GroupFileAction): Promise<void>;
  actionFile(actionId: string, action: GroupFileAction): Promise<void>;
  actionDiff(actionId: string): Promise<string | null>;
  history(id: string, page: number): Promise<SquadHistory>;
  revisions(id: string, page: number): Promise<SquadPage<SquadRevision>>;
  preview(id: string): Promise<SquadPreview[]>;
  recommend(id: string): Promise<SquadRecommendation | null>;
  channels(): Promise<SquadChannels>;
  pickMaterials(id: string): Promise<SquadMaterial[]>;
  artifact(id: string): Promise<string>;
  mlinPending(): Promise<number>;
  exportFile(id: string): Promise<boolean>;
  room(page: number): Promise<SquadPage<SquadMessage>>;
  questions(query: string, page: number): Promise<SquadPage<GroupQuestion>>;
  questionPage(sequence: number): Promise<number>;
  tasks(page: number, filter: SquadFilter, search?: string): Promise<SquadPage<SquadReceipt>>;
  detail(id: string): Promise<SquadTask | null>;
  receipts(project: SquadProject): Promise<SquadReceipt[]>;
  pending(): Promise<number>;
  linkedCount(target: { projectId: string; sessionId?: string }): Promise<number>;
  onChanged(callback: (event: SquadChange) => void): () => void;
}
