import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";
import { notifyUser } from "./socket.js";
import { appriseClient } from "./apprise.js";
import { resolvePrefs } from "./notification-prefs.js";
import type { Notification, PlannedSession } from "../shared/schema.js";

const log = routesLogger;

function formatLead(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return hours >= 24 ? `${Math.round(hours / 24)} d` : `${hours} h`;
}

async function remind(session: PlannedSession, now: Date): Promise<void> {
  // Claimed before sending: the mark only applies while the session still has the schedule that
  // was read, so a deleted, disabled or rescheduled session never produces a stale reminder.
  // Marked even when the user muted the event, so enabling it later does not replay old sessions.
  const claimed = await storage.markSessionReminderSent(session.id, now, {
    startsAt: session.startsAt,
    reminderMinutes: session.reminderMinutes,
  });
  if (!claimed) return;
  try {
    const [game, settings] = await Promise.all([
      storage.getGame(session.gameId),
      storage.getUserSettings(session.userId),
    ]);
    const prefs = resolvePrefs(settings).sessionReminder;
    if (!game || !(prefs.inApp || prefs.apprise)) return;
    const minutesLeft = Math.max(
      1,
      Math.round((session.startsAt.getTime() - now.getTime()) / 60_000)
    );
    const withWho = session.invitees.length > 0 ? ` with ${session.invitees.join(", ")}` : "";
    const content = {
      type: "info" as const,
      title: "Game session starting soon",
      message: `"${game.title}"${withWho} starts in ${formatLead(minutesLeft)}.`,
      link: "/calendar",
      userId: session.userId,
    };
    if (prefs.inApp) {
      const notification = await storage.addNotification(content);
      notifyUser("notification", notification, notification.userId);
      if (prefs.apprise) void appriseClient.send(notification);
    } else {
      // Apprise only: nothing is stored in the app, so the push goes out from a transient copy.
      void appriseClient.send({
        ...content,
        id: `session-${session.id}`,
        read: false,
        createdAt: now,
      } as Notification);
    }
  } catch (error) {
    // Delivery failed after the claim: release it so the next run retries this reminder.
    await storage.releaseSessionReminder(session.id, now).catch(() => undefined);
    throw error;
  }
}

/**
 * Sends the reminder of every planned session whose lead time has been reached. One failing
 * session does not stop the others, but any failure is rethrown afterwards so the task registry
 * does not record the run as successful.
 */
export async function checkSessionReminders(now: Date = new Date()): Promise<void> {
  const failures: unknown[] = [];
  for (const session of await storage.getDueSessionReminders(now)) {
    try {
      await remind(session, now);
    } catch (error) {
      log.error({ error, sessionId: session.id }, "Failed to send session reminder");
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} session reminder(s) failed`);
  }
}
