import { randomUUID } from "node:crypto";
import type { ChatQueueItem, ChatQueueSubmission } from "../../shared/chat-message-queue";

export interface QueuedChatMessage extends ChatQueueSubmission {
  id: string;
  projectPath: string;
}

/** Each session can reserve one message for delivery. Edit and delete skip that message. */
export class ChatMessageQueue {
  private readonly entries = new Map<string, QueuedChatMessage[]>();
  private readonly reserved = new Map<string, QueuedChatMessage>();

  add(sessionId: string, projectPath: string, message: ChatQueueSubmission, id: string = randomUUID()): QueuedChatMessage {
    const items = this.entries.get(sessionId);
    const existing = items?.find(item => item.id === id);
    if (existing) return existing;
    const entry = { ...message, projectPath, id };
    if (items) items.push(entry);
    else this.entries.set(sessionId, [entry]);
    return entry;
  }

  list(sessionId: string): ChatQueueItem[] {
    return (this.entries.get(sessionId) ?? [])
      .map(({ id, text, attaches }) => ({ id, text: text.trim(), filenames: attaches.map(file => file.name) }));
  }

  has(sessionId: string): boolean {
    return this.entries.has(sessionId);
  }

  take(sessionId: string, id: string): QueuedChatMessage | undefined {
    const items = this.entries.get(sessionId);
    const index = items?.findIndex(item => item.id === id && !this.owns(sessionId, item)) ?? -1;
    if (!items || index < 0) return;
    const [item] = items.splice(index, 1);
    if (!items.length) this.entries.delete(sessionId);
    return item;
  }

  reserve(sessionId: string, id?: string): QueuedChatMessage | undefined {
    if (this.reserved.has(sessionId)) return;
    const items = this.entries.get(sessionId);
    const item = id === undefined ? items?.[0] : items?.find(candidate => candidate.id === id);
    if (item) this.reserved.set(sessionId, item);
    return item;
  }

  owns(sessionId: string, item: QueuedChatMessage): boolean {
    return this.reserved.get(sessionId) === item;
  }

  settle(sessionId: string, item: QueuedChatMessage, delivered: boolean): boolean {
    if (!this.owns(sessionId, item)) return false;
    this.reserved.delete(sessionId);
    if (delivered) this.take(sessionId, item.id);
    return true;
  }

  clear(sessionId: string): string[] {
    const dropped = (this.entries.get(sessionId) ?? [])
      .map(item => item.text.trim() || item.attaches.map(file => file.name).join(", "));
    this.reserved.delete(sessionId);
    this.entries.delete(sessionId);
    return dropped;
  }
}
