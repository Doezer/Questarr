import type { Game, PlannedSession } from "../shared/schema.js";

function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function formatUtc(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** RFC 5545 lines are limited to 75 octets; continuation lines start with a space. */
function fold(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const charSize = Buffer.byteLength(char, "utf8");
    const limit = parts.length === 0 ? 75 : 74;
    if (size + charSize > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += charSize;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function buildPlannedSessionsIcs(
  entries: Array<{ session: PlannedSession; game: Pick<Game, "title"> | undefined }>
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Questarr//Planned sessions//EN",
    "CALSCALE:GREGORIAN",
  ];
  for (const { session, game } of entries) {
    const end = new Date(session.startsAt.getTime() + session.durationMinutes * 60_000);
    const description = [
      session.invitees.length > 0 ? `With: ${session.invitees.join(", ")}` : "",
      session.notes ?? "",
    ]
      .filter(Boolean)
      .join("\n");
    const summary = escapeText(`Play ${game?.title ?? "a game"}`);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${session.id}@questarr`,
      `DTSTAMP:${formatUtc(session.updatedAt ?? session.startsAt)}`,
      `DTSTART:${formatUtc(session.startsAt)}`,
      `DTEND:${formatUtc(end)}`,
      `SUMMARY:${summary}`
    );
    if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
