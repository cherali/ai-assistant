import { execFile } from "child_process";
import * as os from "os";
import { buildBaseUrl, request } from "./client";

export interface GpuInfo {
  name: string;
  utilPercent: number | null;
  memUsedBytes: number | null;
  memTotalBytes: number | null;
}

export interface LoadedModel {
  name: string;
  sizeBytes: number;
  vramBytes: number;
  server?: string; // which server reported it (set when several servers are polled)
}

export interface UsageSample {
  cpuPercent: number | null;
  ramUsedBytes: number;
  ramTotalBytes: number;
  gpus: GpuInfo[] | null; // null = not available (no NVIDIA GPU or no nvidia-smi)
  models: LoadedModel[] | null; // null = no server reports loaded models
}

export interface Target {
  url: string;
  port: string;
}

// step 1: CPU load from two snapshots of the cumulative CPU times.
export interface CpuSnapshot {
  idle: number;
  total: number;
}

export function cpuSnapshot(): CpuSnapshot {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

export function cpuPercent(a: CpuSnapshot, b: CpuSnapshot): number | null {
  const total = b.total - a.total;
  const idle = b.idle - a.idle;
  if (total <= 0) return null;
  return Math.round(Math.min(100, Math.max(0, (1 - idle / total) * 100)));
}

// step 2: parse "nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits".
export function parseNvidiaSmi(text: string): GpuInfo[] {
  const MIB = 1048576;
  const num = (v: string): number | null => {
    const n = Number(v);
    return v !== "" && Number.isFinite(n) ? n : null; // "[N/A]" becomes null
  };
  const out: GpuInfo[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const p = line.split(",").map(x => x.trim());
    if (p.length < 4) continue;
    const total = num(p[p.length - 1]);
    const used = num(p[p.length - 2]);
    out.push({
      name: p.slice(0, p.length - 3).join(", "),
      utilPercent: num(p[p.length - 3]),
      memUsedBytes: used === null ? null : used * MIB,
      memTotalBytes: total === null ? null : total * MIB,
    });
  }
  return out;
}

// step 3: parse Ollama's /api/ps (models currently loaded in memory).
export function parsePs(j: any): LoadedModel[] | null {
  if (!Array.isArray(j?.models)) return null;
  return j.models.map((m: any) => ({
    name: String(m.name ?? m.model ?? "unknown"),
    sizeBytes: Number(m.size) || 0,
    vramBytes: Number(m.size_vram) || 0,
  }));
}

function run(cmd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    ),
  );
}

// step 4: the monitor. it only polls between start() and stop(), so a closed tab costs nothing. it asks every distinct server (autocomplete and chat), so both models show up.
export class UsageMonitor {
  private timer?: NodeJS.Timeout;
  private quick?: NodeJS.Timeout;
  private prev: CpuSnapshot = cpuSnapshot();
  private busy = false;
  private gpuGone = false;
  private gpuFailures = 0;
  private psGone = new Set<string>();

  constructor(
    private getTargets: () => Target[],
    private onSample: (s: UsageSample) => void,
    private intervalMs = 5000,
  ) {}

  start() {
    if (this.timer) return;
    this.gpuGone = false;
    this.gpuFailures = 0;
    this.psGone = new Set();
    this.prev = cpuSnapshot();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    void this.tick();
    // CPU load needs two snapshots. One quick follow-up avoids a 5 second "measuring…" wait.
    this.quick = setTimeout(() => void this.tick(), 1200);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.quick) clearTimeout(this.quick);
    this.timer = undefined;
    this.quick = undefined;
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = cpuSnapshot();
      const cpu = cpuPercent(this.prev, now);
      this.prev = now;
      const [gpus, models] = await Promise.all([this.readGpus(), this.readModels()]);
      if (!this.timer) return; // stopped while waiting
      const total = os.totalmem();
      this.onSample({
        cpuPercent: cpu,
        ramUsedBytes: total - os.freemem(),
        ramTotalBytes: total,
        gpus,
        models,
      });
    } finally {
      this.busy = false;
    }
  }

  private async readGpus(): Promise<GpuInfo[] | null> {
    if (this.gpuGone) return null;
    try {
      const out = await run(
        "nvidia-smi",
        [
          "--query-gpu=name,utilization.gpu,memory.used,memory.total",
          "--format=csv,noheader,nounits",
        ],
        2000,
      );
      const list = parseNvidiaSmi(out);
      if (!list.length) {
        this.gpuGone = true;
        return null;
      }
      this.gpuFailures = 0;
      return list;
    } catch (e: any) {
      // not installed means no NVIDIA GPU. other failures get a few retries before we stop trying.
      if (e?.code === "ENOENT" || ++this.gpuFailures >= 3) this.gpuGone = true;
      return null;
    }
  }

  private async readModels(): Promise<LoadedModel[] | null> {
    const bases = new Set<string>();
    for (const t of this.getTargets()) {
      try {
        bases.add(buildBaseUrl(t.url, t.port));
      } catch {
        // no URL yet
      }
    }
    const out: LoadedModel[] = [];
    let reported = false;
    await Promise.all(
      [...bases]
        .filter(b => !this.psGone.has(b))
        .map(async b => {
          try {
            const list = parsePs(
              await request("GET", b + "/api/ps", undefined, 1500, undefined, { quiet: true }),
            );
            if (list) {
              reported = true;
              out.push(...list.map(m => ({ ...m, server: b })));
            } else {
              this.psGone.add(b);
            }
          } catch (e: any) {
            if (e?.kind === "http" || e?.kind === "config") this.psGone.add(b); // not Ollama
          }
        }),
    );
    return reported ? out : null;
  }
}
