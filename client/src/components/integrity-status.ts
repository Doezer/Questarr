export type IntegrityStatus = "ok" | "corrupt" | "missing" | "incomplete" | "unverifiable";

export const INTEGRITY_LABELS: Record<IntegrityStatus, string> = {
  ok: "Healthy",
  corrupt: "Corrupted",
  incomplete: "Incomplete",
  missing: "Files missing",
  unverifiable: "Not verifiable",
};

export interface IntegrityFile {
  gameFileId: string;
  fileName: string;
  filePath: string;
  status: IntegrityStatus;
  source: "sidecar" | "baseline" | "archive";
  detail: string | null;
  checkedAt: string;
}

export function integrityTone(status: IntegrityStatus): string {
  if (status === "ok") return "text-emerald-700 in-[.dark]:text-emerald-400";
  if (status === "unverifiable") return "text-muted-foreground";
  return "text-destructive";
}

export const INTERVAL_LABELS: Record<number, string> = {
  0: "Automatic check: off",
  1440: "Every day",
  10080: "Every week",
  43200: "Every 30 days",
};

export function throttleLabel(mbPerSecond: number): string {
  return mbPerSecond === 0 ? "No read limit" : `Up to ${mbPerSecond} MB/s`;
}
