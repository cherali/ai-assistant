import { KV, newId } from "../chat/chatStore";
import { normalizeSettings } from "../shared/config";
import { Settings } from "../shared/types";

export interface UserProfile {
  id: string;
  name: string;
  settings: Settings;
}
interface State {
  activeId: string;
  users: UserProfile[];
}

const KEY = "ai-assistant.users";
const LEGACY = "ai-assistant.settings"; // settings saved by older versions
export const DEFAULT_USER_ID = "default";

// every user owns their settings. Chat history is stored per user too (see chatKey in chatStore.ts).
export class UserStore {
  private st: State;

  constructor(private kv: KV) {
    const raw = kv.get<State | undefined>(KEY, undefined);
    if (raw && Array.isArray(raw.users) && raw.users.length) {
      const users = raw.users.map(u => ({
        id: String(u.id),
        name: String(u.name || "User"),
        settings: normalizeSettings(u.settings),
      }));
      this.st = {
        activeId: users.some(u => u.id === raw.activeId) ? raw.activeId : users[0].id,
        users,
      };
    } else {
      // first run after the update: the old settings become the default user.
      this.st = {
        activeId: DEFAULT_USER_ID,
        users: [
          {
            id: DEFAULT_USER_ID,
            name: "Me",
            settings: normalizeSettings(kv.get<unknown>(LEGACY, {})),
          },
        ],
      };
    }
  }

  private persist() {
    return this.kv.update(KEY, this.st);
  }
  list() {
    return this.st.users;
  }
  get(id: string) {
    return this.st.users.find(u => u.id === id);
  }
  active(): UserProfile {
    return this.get(this.st.activeId) ?? this.st.users[0];
  }

  async setActive(id: string) {
    if (!this.get(id)) return;
    this.st.activeId = id;
    await this.persist();
  }
  async saveActive(settings: Settings) {
    this.active().settings = settings;
    await this.persist();
  }
  async create(name: string, settings: Settings): Promise<UserProfile> {
    const u: UserProfile = { id: newId(), name, settings: JSON.parse(JSON.stringify(settings)) };
    this.st.users.push(u);
    await this.persist();
    return u;
  }
  async rename(id: string, name: string) {
    const u = this.get(id);
    if (u) u.name = name;
    await this.persist();
  }
  // returns false when it is the last user.
  async remove(id: string): Promise<boolean> {
    if (this.st.users.length <= 1) return false;
    this.st.users = this.st.users.filter(u => u.id !== id);
    if (this.st.activeId === id) this.st.activeId = this.st.users[0].id;
    await this.persist();
    return true;
  }
}
