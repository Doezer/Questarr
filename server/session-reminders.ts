import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";
import { notifyUser } from "./socket.js";
import { appriseClient } from "./apprise.js";
import { resolvePrefs } from "./notification-prefs.js";
import type { Notification, PlannedSession } from "../shared/schema.js";

const log = routesLogger.child({ module: "session-reminders" });

function formatLead(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return hours >= 24 ? `${Math.round(hours / 24)} d` : `${hours} h`;
}

async function remind(session: PlannedSession, now: Date): Promise<void> {
  const [game, settings] = await Promise.all([
    storage.getGame(session.gameId),
    storage.getUserSettings(session.userId),
  ]);
  const prefs = resolvePrefs(settings).sessionReminder;
  if (game && (prefs.inApp || prefs.apprise)) {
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
  }
  // Marked even when the user muted the event, so enabling it later does not replay old sessions.
  await storage.markSessionReminderSent(session.id, now, session.startsAt);
}

/** Sends the reminder of every planned session whose lead time has been reached. */
export async function checkSessionReminders(now: Date = new Date()): Promise<void> {
  try {
    for (const session of await storage.getDueSessionReminders(now)) {
      try {
        await remind(session, now);
      } catch (error) {
        log.error({ error, sessionId: session.id }, "Failed to send session reminder");
      }
    }
  } catch (error) {
    log.error({ error }, "Failed to check session reminders");
  }
}
