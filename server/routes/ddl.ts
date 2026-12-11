import { Router, type Response } from "express";
import { z } from "zod";
import { storage } from "../storage.js";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { RealDebridClient, type DdlLinkCheck } from "../downloaders/realdebrid.js";
import { TorBoxClient } from "../downloaders/torbox.js";
import { AllDebridClient } from "../downloaders/alldebrid.js";
import { hosterHasRoom, hosterUsageToday } from "../downloaders/ddl-staging.js";
import type { DownloadResult } from "../downloaders/types.js";
import {
  canFetchHosterLinks,
  formatGigabytes,
  getHosterCaps,
} from "../../shared/downloader-types.js";
import { DDL_MAX_LINKS, extractHosterLinks } from "../../shared/ddl-links.js";
import type { Downloader } from "../../shared/schema.js";

// Mounted at /api/games/:gameId/ddl. Direct-download links the user supplies themselves: Questarr
// ships no source of links, it only hands them to a debrid service and imports the result.
export const ddlRouter = Router({ mergeParams: true });

const MAX_CONTAINER_BYTES = 1024 * 1024;

const linksBodySchema = z.object({
  // Free text: one link per line, or a whole forum post.
  links: z.string().max(500_000).default(""),
  // A DLC/CCF/RSDF container file, base64 encoded.
  containerBase64: z.string().max(2_000_000).optional(),
  downloaderId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(300).optional(),
  archivePassword: z.string().max(200).optional(),
});

async function resolveGame(req: { params: unknown; user?: { id: string } }, res: Response) {
  const { gameId } = req.params as { gameId: string };
  const game = await storage.getGame(gameId);
  if (!game) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  if (game.userId !== req.user?.id) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return game;
}

/** The debrid downloaders able to fetch hoster links, in priority order. */
async function debridDownloaders(id: string | undefined): Promise<Downloader[]> {
  if (id) {
    const downloader = await storage.getDownloader(id);
    return downloader && isDdlCapable(downloader) ? [downloader] : [];
  }
  return (await storage.getEnabledDownloaders()).filter(isDdlCapable);
}

const isDdlCapable = canFetchHosterLinks;

interface DdlProviderClient {
  checkLinks(links: string[]): Promise<DdlLinkCheck[]>;
  addLinks(input: {
    gameId: string;
    title: string;
    links: string[];
    password?: string | null | undefined;
  }): Promise<DownloadResult>;
}

function clientFor(downloader: Downloader): DdlProviderClient {
  switch (downloader.type) {
    case "torbox":
      return new TorBoxClient(downloader);
    case "alldebrid":
      return new AllDebridClient(downloader);
    default:
      return new RealDebridClient(downloader);
  }
}

const PROVIDER_NAMES: Record<string, string> = {
  torbox: "TorBox",
  alldebrid: "AllDebrid",
};

const providerName = (downloader: Downloader) => PROVIDER_NAMES[downloader.type] ?? "Real-Debrid";

function decodeContainer(base64: string | undefined): Buffer | undefined {
  if (!base64) return undefined;
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0 || bytes.length > MAX_CONTAINER_BYTES) {
    throw new Error("The link container file is empty or larger than 1 MB");
  }
  return bytes;
}

/** One link and the provider that will take it (none when no configured service supports it). */
interface AssignedLink extends DdlLinkCheck {
  provider?: { id: string; type: string; name: string };
}

/** For each link, why its hoster is out of daily traffic on this provider (undefined when it is not). */
async function cappedReasons(
  downloader: Downloader,
  links: string[]
): Promise<Array<string | undefined>> {
  const caps = getHosterCaps(downloader.settings);
  if (caps.length === 0) return links.map(() => undefined);
  const usage = await hosterUsageToday(downloader.id, caps);
  return links.map((link) => {
    const room = hosterHasRoom(caps, usage, link, 1);
    return room.ok
      ? undefined
      : `Daily cap for ${room.host} reached on ${providerName(downloader)} (${formatGigabytes(room.used)} of ${formatGigabytes(room.cap.bytesPerDay)} used today)`;
  });
}

/**
 * Asks each provider in priority order whether it supports each link; a link goes to the first
 * provider that does. With a single provider nothing is asked and every link goes to it.
 */
async function assignLinks(
  providers: Downloader[],
  links: string[],
  options: { forceCheck: boolean }
): Promise<AssignedLink[]> {
  const result: AssignedLink[] = links.map((link) => ({ link, supported: false }));
  const only = providers.length === 1 ? providers[0] : undefined;
  if (only && !options.forceCheck) {
    const provider = { id: only.id, type: only.type, name: providerName(only) };
    return links.map((link) => ({ link, supported: true, provider }));
  }
  let pending = result.map((_, index) => index);
  for (const downloader of providers) {
    if (pending.length === 0) break;
    const checks = await clientFor(downloader).checkLinks(pending.map((index) => links[index]!));
    const capped = await cappedReasons(
      downloader,
      pending.map((index) => links[index]!)
    );
    const provider = { id: downloader.id, type: downloader.type, name: providerName(downloader) };
    const stillPending: number[] = [];
    pending.forEach((index, position) => {
      const check = checks[position];
      if (check?.supported && capped[position]) {
        // The hoster's daily cap is used up on this provider: let the next one take the link.
        result[index] = result[index]!.error
          ? result[index]!
          : { ...check, supported: false, error: capped[position]! };
        stillPending.push(index);
      } else if (check?.supported) result[index] = { ...check, provider };
      else {
        // Keep the first reason a link was refused; a later provider may still take it.
        result[index] = result[index]!.error
          ? result[index]!
          : { ...(check ?? result[index]!), link: links[index]! };
        stillPending.push(index);
      }
    });
    pending = stillPending;
  }
  return result;
}

/** Shared by both endpoints: the parsed body, the providers and the final list of links. */
async function prepare(req: { body: unknown }, res: Response) {
  const parsed = linksBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return null;
  }
  const providers = await debridDownloaders(parsed.data.downloaderId);
  if (providers.length === 0) {
    res.status(400).json({ error: "No enabled debrid downloader is configured" });
    return null;
  }
  let container: Buffer | undefined;
  try {
    container = decodeContainer(parsed.data.containerBase64);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid container" });
    return null;
  }
  const pasted = extractHosterLinks(parsed.data.links);
  if (pasted.length === 0 && !container) {
    res.status(400).json({ error: "No links found" });
    return null;
  }
  // Folders and DLC containers can only be unpacked by Real-Debrid.
  const expander = providers.find((d) => d.type === "realdebrid");
  if (container && !expander) {
    res.status(400).json({ error: "Link containers need a Real-Debrid downloader" });
    return null;
  }
  const links = expander
    ? await new RealDebridClient(expander).expandLinks(pasted, container)
    : pasted;
  if (links.length > DDL_MAX_LINKS) {
    res
      .status(400)
      .json({ error: `Too many links (${links.length}); the limit is ${DDL_MAX_LINKS}` });
    return null;
  }
  if (links.length === 0) {
    res.status(400).json({ error: "No links found" });
    return null;
  }
  return { data: parsed.data, providers, links };
}

// POST .../check - is each link supported and alive? Nothing is downloaded.
ddlRouter.post("/check", sensitiveEndpointLimiter, async (req, res) => {
  try {
    if (!(await resolveGame(req, res))) return;
    const prepared = await prepare(req, res);
    if (!prepared) return;
    const assigned = await assignLinks(prepared.providers, prepared.links, { forceCheck: true });
    return res.json({
      links: assigned,
      limit: DDL_MAX_LINKS,
      // Links of one archive set sent to different services cannot be extracted together.
      split: new Set(assigned.map((l) => l.provider?.id).filter(Boolean)).size > 1,
    });
  } catch (error) {
    logger.error({ error }, "error checking direct-download links");
    return res.status(502).json({ error: "Could not check the links with the debrid service" });
  }
});

// POST .../links - send the links to the debrid services and track them against the game
ddlRouter.post("/links", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const game = await resolveGame(req, res);
    if (!game) return;
    const prepared = await prepare(req, res);
    if (!prepared) return;

    const title = prepared.data.title ?? game.title;
    // Links no service supports still go to the first one, which reports its own error.
    const assigned = await assignLinks(prepared.providers, prepared.links, { forceCheck: false });
    const firstProvider = prepared.providers[0]!;
    const groups = new Map<string, { downloader: Downloader; links: string[] }>();
    for (const entry of assigned) {
      const downloader =
        prepared.providers.find((d) => d.id === entry.provider?.id) ?? firstProvider;
      const group = groups.get(downloader.id) ?? { downloader, links: [] };
      group.links.push(entry.link);
      groups.set(downloader.id, group);
    }

    const failures: string[] = [];
    const failedLinks: string[] = [];
    const jobs: Array<{ downloaderId: string; provider: string; links: number; id: string }> = [];
    for (const { downloader, links } of groups.values()) {
      const result = await clientFor(downloader).addLinks({
        gameId: game.id,
        title,
        links,
        password: prepared.data.archivePassword,
      });
      if (!result.success || !result.id) {
        // Keep going: other providers' jobs must still start and be tracked.
        failures.push(`${providerName(downloader)}: ${result.message}`);
        failedLinks.push(...links);
        continue;
      }
      await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: result.id,
        downloadTitle: title,
        status: "downloading",
        downloadType: "torrent",
      });
      jobs.push({
        downloaderId: downloader.id,
        provider: providerName(downloader),
        links: links.length,
        id: result.id,
      });
    }
    if (jobs.length === 0) return res.status(502).json({ error: failures.join("; ") });
    await storage.updateGameStatus(game.id, { status: "downloading" }, { preserveCurated: true });
    await storage.updateGameSearchResultsAvailable(game.id, false);
    return res.json({
      success: true,
      id: jobs[0]?.id,
      links: prepared.links.length,
      jobs,
      failures,
      // Links whose job did not start, so a retry never repeats the ones that did.
      failedLinks,
    });
  } catch (error) {
    logger.error({ error }, "error adding direct-download links");
    return res.status(502).json({ error: "Could not send the links to the debrid service" });
  }
});
