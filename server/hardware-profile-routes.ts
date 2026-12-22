import { Router, type Request, type Response } from "express";
import { body, param } from "express-validator";
import { z } from "zod";

import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { validateRequest } from "./middleware.js";
import { HardwareProfileGoneError } from "./db/transactional-ops.shared.js";
import {
  insertHardwareProfileSchema,
  updateHardwareProfileSchema,
  type User,
} from "../shared/schema.js";
import { HARDWARE_PRESETS, findHardwarePreset } from "../shared/hardware-presets.js";

const router = Router();
const logger = routesLogger;

const sanitizeProfileIdParam = [
  param("profileId")
    .trim()
    .matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    .withMessage("Invalid profile ID format"),
];

const validateCreateBody = [
  body("name")
    .exists({ values: "falsy" })
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage("Profile name is required and must be between 1 and 100 characters"),
];

const validateUpdateBody = [
  body("name")
    .optional()
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage("Profile name must be between 1 and 100 characters"),
];

/** Fields a client may send; ids, owner, kind and timestamps are always server-side. */
const FIELDS = [
  "name",
  "presetKey",
  "cpuName",
  "gpuName",
  "ramMb",
  "vramMb",
  "diskFreeMb",
  "os",
  "isDefaultFilter",
] as const;

function pickFields(source: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of FIELDS) {
    if (field in source) picked[field] = source[field];
  }
  return picked;
}

/** A preset fills in the hardware values the user did not type in themselves. */
function applyPreset(values: Record<string, unknown>): Record<string, unknown> {
  const presetKey = typeof values.presetKey === "string" ? values.presetKey : null;
  if (!presetKey) return values;
  const preset = findHardwarePreset(presetKey);
  if (!preset)
    throw new z.ZodError([{ code: "custom", path: ["presetKey"], message: "Unknown preset" }]);
  return {
    kind: "preset",
    cpuName: preset.cpuName,
    gpuName: preset.gpuName,
    ramMb: preset.ramMb,
    vramMb: preset.vramMb,
    os: preset.os,
    ...values,
  };
}

function withNulls(values: Record<string, unknown>): Record<string, unknown> {
  const filled: Record<string, unknown> = {
    kind: "custom",
    presetKey: null,
    cpuName: null,
    gpuName: null,
    ramMb: null,
    vramMb: null,
    diskFreeMb: null,
    os: null,
    isDefaultFilter: false,
  };
  return { ...filled, ...values };
}

// GET /api/hardware-presets - Static list of handheld presets
router.get("/api/hardware-presets", authenticateToken, (_req: Request, res: Response) => {
  return res.json(HARDWARE_PRESETS);
});

// GET /api/hardware-profiles - Profiles of the current user
router.get("/api/hardware-profiles", authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user as User;
    return res.json(await storage.getHardwareProfiles(user.id));
  } catch (error) {
    logger.error({ error }, "Failed to get hardware profiles");
    return res.status(500).json({ error: "Failed to get hardware profiles" });
  }
});

// POST /api/hardware-profiles - Create a profile (optionally from a preset)
router.post(
  "/api/hardware-profiles",
  authenticateToken,
  ...validateCreateBody,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const user = req.user as User;
      const values = withNulls(applyPreset(pickFields(req.body as Record<string, unknown>)));
      const validated = insertHardwareProfileSchema.parse(values);
      const profile = await storage.createHardwareProfile({ userId: user.id, ...validated });
      logger.info(`User ${user.id} created hardware profile ${profile.id}`);
      return res.status(201).json(profile);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues[0]?.message ?? "Validation failed" });
      }
      if (error instanceof HardwareProfileGoneError) {
        return res.status(409).json({ error: error.message });
      }
      logger.error({ error }, "Failed to create hardware profile");
      return res.status(500).json({ error: "Failed to create hardware profile" });
    }
  }
);

// PATCH /api/hardware-profiles/:profileId - Update a profile
router.patch(
  "/api/hardware-profiles/:profileId",
  authenticateToken,
  ...sanitizeProfileIdParam,
  ...validateUpdateBody,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const user = req.user as User;
      const { profileId } = req.params as { profileId: string };
      const values = pickFields(req.body as Record<string, unknown>);
      if (Object.keys(values).length === 0) {
        return res.status(400).json({ error: "At least one field must be provided" });
      }
      if (typeof values.presetKey === "string" && !findHardwarePreset(values.presetKey)) {
        return res.status(400).json({ error: "Unknown preset" });
      }
      // The kind always follows the preset key; clients never set it themselves.
      if ("presetKey" in values) values.kind = values.presetKey ? "preset" : "custom";
      const validated = updateHardwareProfileSchema.parse(values);
      const profile = await storage.updateHardwareProfile(profileId, user.id, validated);
      if (!profile) return res.status(404).json({ error: "Hardware profile not found" });
      return res.json(profile);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues[0]?.message ?? "Validation failed" });
      }
      logger.error({ error }, "Failed to update hardware profile");
      return res.status(500).json({ error: "Failed to update hardware profile" });
    }
  }
);

// DELETE /api/hardware-profiles/:profileId - Delete a profile
router.delete(
  "/api/hardware-profiles/:profileId",
  authenticateToken,
  ...sanitizeProfileIdParam,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const user = req.user as User;
      const { profileId } = req.params as { profileId: string };
      const deleted = await storage.deleteHardwareProfile(profileId, user.id);
      if (!deleted) return res.status(404).json({ error: "Hardware profile not found" });
      return res.status(204).send();
    } catch (error) {
      logger.error({ error }, "Failed to delete hardware profile");
      return res.status(500).json({ error: "Failed to delete hardware profile" });
    }
  }
);

export default router;
