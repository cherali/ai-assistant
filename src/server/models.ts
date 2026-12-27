import { request } from "./client";

const norm = (n: string) => n.replace(/:latest$/, "");
const mine = new Map<string, { base: string; model: string }>();

// remember which models this extension asked a server to load (this session only).
export function trackModel(base: string, model: string) {
  mine.set(base + "|" + norm(model), { base, model });
}

// Ollama unloads a model when it gets keep_alive: 0.
export async function unloadModel(base: string, model: string): Promise<void> {
  await request("POST", base + "/api/generate", { model, keep_alive: 0 }, 10000);
  mine.delete(base + "|" + norm(model));
}

export async function unloadTracked(): Promise<number> {
  let n = 0;
  for (const { base, model } of [...mine.values()]) {
    try {
      await unloadModel(base, model);
      n++;
    } catch {
      /* already gone */
    }
  }
  return n;
}

export async function unloadAll(bases: string[]): Promise<number> {
  let n = 0;
  for (const base of new Set(bases)) {
    const ps = await request("GET", base + "/api/ps", undefined, 3000, undefined, { quiet: true });
    for (const m of Array.isArray(ps?.models) ? ps.models : []) {
      try {
        await unloadModel(base, String(m.name ?? m.model));
        n++;
      } catch {
        /* keep going */
      }
    }
  }
  return n;
}
