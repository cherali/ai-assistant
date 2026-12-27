import { execFile } from "child_process";

export interface GpuDevice {
  index: number;
  name: string;
  memTotalBytes: number;
}

// parses: nvidia-smi --query-gpu=index,name,memory.total --format=csv,noheader,nounits
export function parseGpuList(text: string): GpuDevice[] {
  const out: GpuDevice[] = [];
  for (const line of text.split("\n")) {
    const p = line
      .trim()
      .split(",")
      .map(x => x.trim());
    if (p.length < 3) continue;
    const index = Number(p[0]);
    const mem = Number(p[p.length - 1]);
    if (!Number.isInteger(index)) continue;
    out.push({
      index,
      name: p.slice(1, p.length - 1).join(", "),
      memTotalBytes: Number.isFinite(mem) ? mem * 1048576 : 0,
    });
  }
  return out;
}

// NVIDIA only. anything else (or no driver) gives an empty list, and the UI falls back to "Auto".
export function listGpus(): Promise<GpuDevice[]> {
  return new Promise(resolve =>
    execFile(
      "nvidia-smi",
      ["--query-gpu=index,name,memory.total", "--format=csv,noheader,nounits"],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => resolve(err ? [] : parseGpuList(String(stdout))),
    ),
  );
}
