import type { Downloader, DownloadStatus, DownloadDetails } from "../../shared/schema.js";
import {
  isTorrentDownloaderType,
  isUsenetCapableDownloaderType,
} from "../../shared/downloader-types.js";
import { downloadersLogger } from "../logger.js";
import type {
  DownloadRequest,
  DownloaderActionResult,
  DownloadResult,
  DownloaderClient,
} from "./types.js";
import { TransmissionClient } from "./transmission.js";
import { RTorrentClient } from "./rtorrent.js";
import { QBittorrentClient } from "./qbittorrent.js";
import { SABnzbdClient } from "./sabnzbd.js";
import { NZBGetClient } from "./nzbget.js";
import { SynologyDownloadStationClient } from "./synology.js";
import { DelugeClient } from "./deluge.js";
import { RealDebridClient } from "./realdebrid.js";
import { TorBoxClient } from "./torbox.js";
import { AllDebridClient } from "./alldebrid.js";
import { getErrorMessage } from "./utils.js";

// To add a new downloader:
// 1. Create server/downloaders/mynewclient.ts — implement DownloaderClient from ./types.js
// 2. Register the type in shared/schema.ts (downloaders table enum)
// 3. Classify in shared/downloader-types.ts (TORRENT_DOWNLOADER_TYPES or USENET_DOWNLOADER_TYPES)
// 4. Add a case below in createClient()
// 5. Export from downloaders/index.ts

export class DownloaderManager {
  static createClient(downloader: Downloader): DownloaderClient {
    switch (downloader.type) {
      case "transmission":
        return new TransmissionClient(downloader);
      case "rtorrent":
        return new RTorrentClient(downloader);
      case "qbittorrent":
        return new QBittorrentClient(downloader);
      case "sabnzbd":
        return new SABnzbdClient(downloader);
      case "nzbget":
        return new NZBGetClient(downloader);
      case "synology":
        return new SynologyDownloadStationClient(downloader);
      case "deluge":
        return new DelugeClient(downloader);
      case "realdebrid":
        return new RealDebridClient(downloader);
      case "torbox":
        return new TorBoxClient(downloader);
      case "alldebrid":
        return new AllDebridClient(downloader);
      default:
        throw new Error(`Unsupported downloader type: ${downloader.type}`);
    }
  }

  static async testDownloader(downloader: Downloader): Promise<DownloaderActionResult> {
    try {
      const client = this.createClient(downloader);
      return await client.testConnection();
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return { success: false, message: errorMessage };
    }
  }

  static async logVersionInfo(downloader: Downloader): Promise<void> {
    try {
      const client = this.createClient(downloader);
      await client.logVersionInfo();
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      downloadersLogger.warn(
        { downloaderId: downloader.id, downloaderType: downloader.type, error: errorMessage },
        "Downloader version probe failed"
      );
    }
  }

  static async addDownload(
    downloader: Downloader,
    request: DownloadRequest
  ): Promise<DownloadResult> {
    try {
      const client = this.createClient(downloader);
      return await client.addDownload(request);
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return { success: false, message: errorMessage };
    }
  }

  // See getDownloadStatus below for `throwOnError`: the cron tracker needs an
  // unreachable client to throw, not to look like a client with no downloads.
  static async getAllDownloads(
    downloader: Downloader,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus[]> {
    const client = this.createClient(downloader);
    const downloads = await client.getAllDownloads(options);

    // Filter by configured category if set
    if (downloader.category) {
      const filterCategory = downloader.category.toLowerCase();
      return downloads.filter((t) => {
        if (t.category) {
          return t.category.toLowerCase() === filterCategory;
        }
        // No category on the download item means it is uncategorised — exclude when a filter is active.
        return false;
      });
    }

    return downloads;
  }

  // `throwOnError` lets a caller distinguish "the downloader confirmed this
  // download doesn't exist" (a clean `null`) from "we couldn't reach the
  // downloader to find out" (a thrown error) -- collapsing both to `null`,
  // as the default below does for backwards compatibility, means a transient
  // network blip looks identical to genuine absence to any caller that acts
  // on repeated misses (e.g. cron's stale-download detection).
  static async getDownloadStatus(
    downloader: Downloader,
    id: string,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus | null> {
    try {
      const client = this.createClient(downloader);
      return await client.getDownloadStatus(id, options);
    } catch (error) {
      downloadersLogger.error({ error }, "error getting download status");
      if (options?.throwOnError) throw error;
      return null;
    }
  }

  static async getDownloadDetails(
    downloader: Downloader,
    id: string
  ): Promise<DownloadDetails | null> {
    try {
      const client = this.createClient(downloader);
      return await client.getDownloadDetails(id);
    } catch (error) {
      downloadersLogger.error(
        { error, downloaderId: downloader.id, id },
        "Error getting download details"
      );
      return null;
    }
  }

  static async pauseDownload(
    downloader: Downloader,
    id: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      const client = this.createClient(downloader);
      return await client.pauseDownload(id);
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return { success: false, message: errorMessage };
    }
  }

  static async resumeDownload(
    downloader: Downloader,
    id: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      const client = this.createClient(downloader);
      return await client.resumeDownload(id);
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return { success: false, message: errorMessage };
    }
  }

  static async removeDownload(
    downloader: Downloader,
    id: string,
    deleteFiles = false
  ): Promise<{ success: boolean; message: string }> {
    try {
      const client = this.createClient(downloader);
      return await client.removeDownload(id, deleteFiles);
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return { success: false, message: errorMessage };
    }
  }

  /** A fresh download link for a finished link-only download, or null when there is none. */
  static async getRemoteDownloadUrl(downloader: Downloader, id: string): Promise<string | null> {
    const client = this.createClient(downloader);
    return client.getRemoteDownloadUrl ? await client.getRemoteDownloadUrl(id) : null;
  }

  static async getFreeSpace(downloader: Downloader): Promise<number> {
    try {
      const client = this.createClient(downloader);
      return await client.getFreeSpace();
    } catch (error) {
      downloadersLogger.error({ error, downloaderId: downloader.id }, "Error getting free space");
      return 0;
    }
  }

  static async addDownloadWithFallback(
    downloaders: Downloader[],
    request: DownloadRequest
  ): Promise<{
    success: boolean;
    id?: string | undefined;
    correlationTag?: string | undefined;
    message?: string;
    downloaderId?: string;
    downloaderName?: string;
    attemptedDownloaders: string[];
  }> {
    if (downloaders.length === 0) {
      return {
        success: false,
        message: "No downloaders available",
        attemptedDownloaders: [],
      };
    }

    const attemptedDownloaders: string[] = [];
    const errors: string[] = [];

    // Filter downloaders by compatibility if downloadType is specified
    let compatibleDownloaders = downloaders;
    if (request.downloadType === "usenet") {
      compatibleDownloaders = downloaders.filter((d) => isUsenetCapableDownloaderType(d.type));
    } else if (request.downloadType === "torrent") {
      compatibleDownloaders = downloaders.filter((d) => isTorrentDownloaderType(d.type));
    }

    if (compatibleDownloaders.length === 0) {
      return {
        success: false,
        message: `No compatible downloaders found for type: ${request.downloadType || "unknown"}`,
        attemptedDownloaders: [],
      };
    }

    for (const downloader of compatibleDownloaders) {
      attemptedDownloaders.push(downloader.name);

      try {
        const result = await this.addDownload(downloader, request);

        if (result.success) {
          return {
            ...result,
            downloaderId: downloader.id,
            downloaderName: downloader.name,
            attemptedDownloaders,
          };
        } else {
          errors.push(`${downloader.name}: ${result.message}`);
        }
      } catch (error) {
        const errorMessage = getErrorMessage(error);
        errors.push(`${downloader.name}: ${errorMessage}`);
      }
    }

    // All downloaders failed
    return {
      success: false,
      message: `All downloaders failed. Errors: ${errors.join("; ")}`,
      attemptedDownloaders,
    };
  }

  /**
   * Resolve a correlation tag to a real torrent hash. Only relevant for
   * qBittorrent async adds where the hash wasn't known upfront.
   * Returns null when the lookup succeeded but no torrent carries the tag.
   * Lookup failures propagate so the cron can skip the cycle rather than
   * counting a broken lookup as a missing torrent.
   */
  static async findDownloadByTag(downloader: Downloader, tag: string): Promise<string | null> {
    const client = this.createClient(downloader);
    return await client.findTorrentByTag(tag);
  }
}
