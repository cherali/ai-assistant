import { ChatMessage, ChatSession } from "../shared/types";

export interface KV {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: any): Thenable<void>;
}

// the default user keeps the old key, so existing history survives the update.
export function chatKey(userId: string): string {
  return userId === "default" ? "ai-assistant.chats" : "ai-assistant.chats." + userId;
}

export function makeTitle(messages: ChatMessage[]): string {
  const first =
    messages
      .find(m => m.role === "user")
      ?.content.replace(/\s+/g, " ")
      .trim() ?? "";
  if (!first) return "New chat";
  return first.length > 48 ? first.slice(0, 47) + "…" : first;
}

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// saved conversations of ONE user, newest first. capped so the stored data never grows without limit.
export class ChatStore {
  constructor(
    private kv: KV,
    private key = "ai-assistant.chats",
    private maxSessions = 30,
    private maxMessages = 200,
  ) {}

  private all(): ChatSession[] {
    const raw = this.kv.get<ChatSession[]>(this.key, []);
    return Array.isArray(raw) ? raw : [];
  }
  list(): ChatSession[] {
    return [...this.all()].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  get(id: string): ChatSession | undefined {
    return this.all().find(s => s.id === id);
  }

  async save(id: string, messages: ChatMessage[]): Promise<void> {
    if (!messages.length) return;
    const trimmed = messages.slice(-this.maxMessages);
    const others = this.all().filter(s => s.id !== id);
    const session: ChatSession = {
      id,
      title: makeTitle(trimmed),
      updatedAt: Date.now(),
      messages: trimmed,
    };
    await this.kv.update(
      this.key,
      [session, ...others].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, this.maxSessions),
    );
  }
  async remove(id: string): Promise<void> {
    await this.kv.update(
      this.key,
      this.all().filter(s => s.id !== id),
    );
  }
  async clear(): Promise<void> {
    await this.kv.update(this.key, []);
  }
}
