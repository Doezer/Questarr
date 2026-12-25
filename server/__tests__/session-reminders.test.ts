import { describe, it, expect, beforeEach, vi } from "vitest";

const sent = vi.hoisted(() => ({ apprise: [] as unknown[] }));

vi.mock("../db.js", () => ({ dialect: "sqlite", pool: {}, db: {} }));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../apprise.js", () => ({
  appriseClient: { send: vi.fn(async (n: unknown) => void sent.apprise.push(n)) },
}));
vi.mock("../storage.js", async () => {
  const actual = await vi.importActual<typeof import("../storage.js")>("../storage.js");
  return { ...actual, storage: new actual.MemStorage() };
});

import { storage } from "../storage.js";
import { checkSessionReminders as runReminders } from "../session-reminders.js";

const START = new Date("2027-01-10T19:00:00.000Z");
// Scan at a fixed instant with a clock frozen on it, so the tests do not depend on today's date.
const checkSessionReminders = (now: Date, clock: () => Date = () => now) =>
  runReminders(now, clock);
const minutesBefore = (m: number) => new Date(START.getTime() - m * 60_000);

describe("checkSessionReminders", () => {
  let gameId: string;
  let baseline = 0;
  const allReminders = async () =>
    (await storage.getNotifications("user-1")).filter(
      (n) => n.title === "Game session starting soon"
    ).length;
  const reminderCount = async () => (await allReminders()) - baseline;

  beforeEach(async () => {
    sent.apprise.length = 0;
    vi.restoreAllMocks();
    baseline = await allReminders();
    // Apprise is opt-in for this event; most tests exercise the channel, so enable it.
    vi.spyOn(storage, "getUserSettings").mockResolvedValue({
      notificationPreferences: JSON.stringify({ sessionReminder: { inApp: true, apprise: true } }),
    } as Awaited<ReturnType<typeof storage.getUserSettings>>);
    for (const s of await storage.getPlannedSessions("user-1")) {
      await storage.deletePlannedSession(s.id, "user-1");
    }
    const game = await storage.addGame({
      userId: "user-1",
      title: "It Takes Two",
      status: "wanted",
    } as Parameters<typeof storage.addGame>[0]);
    gameId = game.id;
  });

  const plan = (reminderMinutes: number | null) =>
    storage.createPlannedSession({
      userId: "user-1",
      gameId,
      startsAt: START,
      durationMinutes: 120,
      invitees: ["Sam"],
      notes: null,
      reminderMinutes,
    });

  it("waits until the lead time is reached, then reminds once", async () => {
    const session = await plan(60);
    expect(await reminderCount()).toBe(0);
    expect(sent.apprise).toHaveLength(0);
    await checkSessionReminders(minutesBefore(90));
    expect(await reminderCount()).toBe(0);
    expect(sent.apprise).toHaveLength(0);
    expect((await storage.getPlannedSession(session!.id, "user-1"))?.reminderSentAt).toBeNull();
    expect(await storage.getDueSessionReminders(minutesBefore(90))).toHaveLength(0);

    await checkSessionReminders(minutesBefore(59));
    await checkSessionReminders(minutesBefore(30));
    const notes = await storage.getNotifications("user-1");
    expect(notes.filter((n) => n.title === "Game session starting soon")).toHaveLength(1);
    expect(notes[0]?.message).toContain("It Takes Two");
    expect(notes[0]?.message).toContain("Sam");
    expect(sent.apprise).toHaveLength(1);
    expect((await storage.getPlannedSession(session!.id, "user-1"))?.reminderSentAt).toBeTruthy();
  });

  it("skips sessions without a reminder", async () => {
    await plan(null);
    await checkSessionReminders(minutesBefore(10));
    expect(sent.apprise).toHaveLength(0);
    expect(await reminderCount()).toBe(0);
  });

  it("skips sessions that already started", async () => {
    await plan(60);
    await checkSessionReminders(new Date(START.getTime() + 60_000));
    expect(sent.apprise).toHaveLength(0);
    expect(await reminderCount()).toBe(0);
  });

  it("does not send to Apprise unless the user opted in", async () => {
    vi.mocked(storage.getUserSettings).mockResolvedValue(undefined);
    await plan(60);
    await checkSessionReminders(minutesBefore(30));
    expect(sent.apprise).toHaveLength(0);
    expect(await reminderCount()).toBe(1);
  });

  it("re-arms the reminder when the session is rescheduled", async () => {
    const session = await plan(60);
    await checkSessionReminders(minutesBefore(30));
    await storage.updatePlannedSession(session!.id, "user-1", {
      startsAt: new Date(START.getTime() + 3600_000),
    });
    expect(await storage.getDueSessionReminders(minutesBefore(-30))).toHaveLength(1);
    await checkSessionReminders(minutesBefore(-30));
    expect(sent.apprise).toHaveLength(2);
  });

  it("skips a session that started while the batch was being processed", async () => {
    await plan(60);
    await checkSessionReminders(minutesBefore(30), () => new Date(START.getTime() + 1000));
    expect(sent.apprise).toHaveLength(0);
    expect(await reminderCount()).toBe(0);
  });

  it("keeps the reminder sent when only notes change, and ignores a stale mark", async () => {
    const session = await plan(60);
    await checkSessionReminders(minutesBefore(30));
    await storage.updatePlannedSession(session!.id, "user-1", {
      startsAt: START,
      reminderMinutes: 60,
      notes: "Bring snacks",
    });
    expect(await storage.getDueSessionReminders(minutesBefore(30))).toHaveLength(0);

    // A reminder read before a reschedule must not mark the re-armed session as sent.
    const later = new Date(START.getTime() + 3600_000);
    await storage.updatePlannedSession(session!.id, "user-1", { startsAt: later });
    expect(
      await storage.markSessionReminderSent(session!.id, new Date(), {
        startsAt: START,
        reminderMinutes: 60,
      })
    ).toBe(false);
    expect((await storage.getPlannedSession(session!.id, "user-1"))?.reminderSentAt).toBeNull();
  });

  it("does not mark a reminder sent after the lead time changed", async () => {
    const session = await plan(60);
    await storage.updatePlannedSession(session!.id, "user-1", { reminderMinutes: 15 });
    expect(
      await storage.markSessionReminderSent(session!.id, new Date(), {
        startsAt: START,
        reminderMinutes: 60,
      })
    ).toBe(false);
    expect((await storage.getPlannedSession(session!.id, "user-1"))?.reminderSentAt).toBeNull();
  });

  it("does not send for a session deleted after it was read", async () => {
    const session = await plan(60);
    const due = await storage.getDueSessionReminders(minutesBefore(30));
    await storage.deletePlannedSession(session!.id, "user-1");
    expect(due).toHaveLength(1);
    // Deliver the stale snapshot so the claim itself has to reject the deleted session.
    vi.spyOn(storage, "getDueSessionReminders").mockResolvedValueOnce(due);
    await checkSessionReminders(minutesBefore(30));
    expect(sent.apprise).toHaveLength(0);
  });

  it("rethrows and releases the claim so a failed delivery is retried", async () => {
    await plan(60);
    const spy = vi.spyOn(storage, "addNotification").mockRejectedValueOnce(new Error("db down"));
    await expect(checkSessionReminders(minutesBefore(30))).rejects.toThrow("1 session reminder");
    spy.mockRestore();
    expect(await storage.getDueSessionReminders(minutesBefore(30))).toHaveLength(1);
    await checkSessionReminders(minutesBefore(29));
    expect(sent.apprise).toHaveLength(1);
  });

  it("retries releasing the claim when the first release fails", async () => {
    await plan(60);
    vi.spyOn(storage, "addNotification").mockRejectedValueOnce(new Error("db down"));
    vi.spyOn(storage, "releaseSessionReminder").mockRejectedValueOnce(new Error("db down"));
    await expect(checkSessionReminders(minutesBefore(30))).rejects.toThrow("1 session reminder");
    expect(await storage.getDueSessionReminders(minutesBefore(30))).toHaveLength(1);
  });
});
