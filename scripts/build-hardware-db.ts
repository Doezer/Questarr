/**
 * Builds `shared/data/hardware-db.json`, the relative CPU and GPU scores used to compare a
 * game's requirements with a hardware profile.
 *
 * Source: the Blender Open Data snapshot (CC0), https://opendata.blender.org/download/.
 * Unzip it, then run:
 *
 *   npx tsx scripts/build-hardware-db.ts path/to/opendata-<date>.jsonl
 *
 * A device's score is the sum, over three Cycles scenes, of the median samples per minute that
 * Blender 3.x and 4.x submissions reported for it. It ranks devices roughly; it is not a
 * frame rate.
 */
import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { extractCpuModels, extractGpuModels } from "../shared/hardware-models.js";

const SCENES = ["monster", "junkshop", "classroom"];
const MIN_RUNS = 5;
// One backend per vendor keeps scores comparable. OptiX is left out on purpose: it uses ray
// tracing hardware and would rank NVIDIA far above AMD cards that play games just as well.
const GPU_BACKENDS = ["CUDA", "HIP", "ONEAPI", "METAL"];

interface Run {
  blender_version?: { version?: string };
  device_info?: {
    device_type?: string;
    compute_devices?: (string | { name?: string; type?: string })[];
  };
  scene?: { label?: string };
  stats?: { samples_per_minute?: number };
}

/** model -> backend -> scene -> samples per minute */
type Samples = Map<string, Map<string, Map<string, number[]>>>;

function child<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}

function addRun(run: Run, gpus: Samples, cpus: Samples): void {
  const spm = run.stats?.samples_per_minute;
  const scene = run.scene?.label;
  const version = run.blender_version?.version ?? "";
  if (!spm || !scene || !SCENES.includes(scene) || !/^[34]\./.test(version)) return;

  const backend = run.device_info?.device_type ?? "";
  const isCpu = backend === "CPU";
  if (!isCpu && !GPU_BACKENDS.includes(backend)) return;

  const names = (run.device_info?.compute_devices ?? []).map((device) =>
    typeof device === "string" ? device : (device.name ?? "")
  );
  const first = names[0];
  // A multi-card render scores the cards together, so it says nothing about one of them.
  // CPU runs list one entry per socket or core group and are kept.
  if (!first || (!isCpu && names.length > 1)) return;

  const [model, ...others] = isCpu ? extractCpuModels(first) : extractGpuModels(first);
  // "Radeon RX 470/480/570" style driver names do not identify a single card.
  if (!model || others.length > 0 || first.includes("/")) return;

  const backends = child(isCpu ? cpus : gpus, model, () => new Map());
  const scenes = child(backends, backend, () => new Map<string, number[]>());
  child(scenes, scene, (): number[] => []).push(spm);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function scores(samples: Samples, backendOrder: string[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const model of [...samples.keys()].sort()) {
    for (const backend of backendOrder) {
      const scenes = samples.get(model)!.get(backend);
      if (!scenes || !SCENES.every((s) => (scenes.get(s)?.length ?? 0) >= MIN_RUNS)) continue;
      const total = SCENES.reduce((sum, s) => sum + median(scenes.get(s)!), 0);
      result[model] = Math.round(total * 10) / 10;
      break;
    }
  }
  return result;
}

const input = process.argv[2];
if (!input) {
  console.error("Usage: npx tsx scripts/build-hardware-db.ts <opendata.jsonl>");
  process.exit(1);
}

const gpus: Samples = new Map();
const cpus: Samples = new Map();
for await (const line of createInterface({ input: createReadStream(input), crlfDelay: Infinity })) {
  if (!line) continue;
  const { data } = JSON.parse(line) as { data?: Run | Run[] };
  for (const run of Array.isArray(data) ? data : data ? [data] : []) addRun(run, gpus, cpus);
}

const database = {
  source: "Blender Open Data (CC0), https://opendata.blender.org",
  snapshot: basename(input),
  gpu: scores(gpus, GPU_BACKENDS),
  cpu: scores(cpus, ["CPU"]),
};
await writeFile(
  new URL("../shared/data/hardware-db.json", import.meta.url),
  `${JSON.stringify(database, null, 2)}\n`
);
console.log(
  `Wrote ${Object.keys(database.gpu).length} GPUs and ${Object.keys(database.cpu).length} CPUs.`
);
