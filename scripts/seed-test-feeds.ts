// Run by `dev:test` after the test database is wiped and before the server boots.
//
// A fresh server seeds public RSS feeds (FitGirl, DODI) and refreshes them once, STARTUP_DELAY_MS
// after boot. In CI that is a live network fetch whose items queue behind IGDB lookups for
// minutes, so manual searches in the e2e suite stall. Seeding the defaults here, already
// disabled, means the startup refresh has nothing to fetch no matter how slowly the suite starts.
// The server's own seeding only runs on an empty feed table, so it leaves these rows alone.
import { logger } from "../server/logger.js";
import { runMigrations } from "../server/migrate.js";
import { rssService } from "../server/rss.js";
import { storage } from "../server/storage.js";
import { closeDatabase } from "../server/db.js";

try {
  await runMigrations();
  await rssService.initialize();
  for (const feed of await storage.getAllRssFeeds()) {
    if (feed.enabled) await storage.updateRssFeed(feed.id, { enabled: false });
  }
  logger.info("Default RSS feeds seeded disabled for the e2e server.");
  await closeDatabase();
  process.exit(0);
} catch (error) {
  logger.error({ error }, "Seeding the e2e RSS feeds failed");
  process.exit(1);
}
