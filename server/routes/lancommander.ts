import z from "zod";
import {
  lanCommanderClient,
  readLanCommanderSettings,
  writeLanCommanderSettings,
} from "../lancommander.js";
import { createCredentialedSettingsRouter, urlSchema } from "./credentialed-settings.js";

const settingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
    uploadAfterImport: z.boolean().optional(),
  })
  .strict();

const testSchema = z
  .object({
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
  })
  .strict();

export const lanCommanderRouter = createCredentialedSettingsRouter({
  name: "LANCommander",
  settingsSchema,
  testSchema,
  read: readLanCommanderSettings,
  write: writeLanCommanderSettings,
  test: async (credentials) => ({
    games: (await lanCommanderClient.testConnection(credentials)).games,
  }),
});
