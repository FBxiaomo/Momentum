export interface MlinCapabilityProject { id:string; name:string }
export interface MlinProjectGrant {
  projectId:string; projectName:string; paths:string[]; revision:number; expiresAt:number;
}
export interface MlinProjectSource { path:string; text:string; truncated:boolean }
export interface MlinCapabilityJob {
  id:string; kind:"project_read"|"event";
  status:"queued"|"running"|"completed"|"blocked"|"awaiting_review";
  createdAt:number; projectId?:string; childId?:string; paths?:string[];
  sources?:MlinProjectSource[]; label?:string;
}
export interface MlinWebhookStatus { active:boolean; url?:string }
export interface MlinWebhookReceipt extends MlinWebhookStatus { token?:string }
export interface MlinRemoteGrant {
  deviceId: string;
  projectId: string;
  projectName: string;
  paths: string[];
  expiresAt: number;
}

export interface MlinEventRule {
  id: string;
  projectId: string;
  paths: string[];
  grantRevision: number;
}

export interface MlinAutomationApi {
  devices(): Promise<MlinCapabilityProject[]>;
  deviceGrants(): Promise<MlinRemoteGrant[]>;
  grantDevice(deviceId: string, projectId: string, paths: string[], revision: number, minutes: number): Promise<MlinRemoteGrant>;
  revokeDevice(deviceId: string, projectId: string): Promise<void>;
  login(enabled?: boolean): Promise<{ supported: boolean; enabled: boolean }>;
  rules(): Promise<MlinEventRule[]>;
  saveRule(name: string, projectId: string, paths: string[], revision: number): Promise<void>;
  removeRule(name: string): Promise<void>;
}
