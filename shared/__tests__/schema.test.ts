import { describe, expect, it } from "vitest";

import {
  insertApiKeySchema,
  insertDownloaderSchema,
  collectionRulesSchema,
  insertGameSchema,
  insertIndexerSchema,
  updateGameTargetPlatformSchema,
  updateUserSettingsSchema,
} from "@shared/schema";

describe("insertGameSchema", () => {
  it("accepts a complete target platform pair", () => {
    expect(
      insertGameSchema.safeParse({
        title: "God of War",
        targetPlatformId: 8,
        targetPlatformName: "PlayStation 2",
      }).success
    ).toBe(true);
  });

  it.each([{ targetPlatformId: 8 }, { targetPlatformName: "PlayStation 2" }])(
    "rejects partial target platform data",
    (target) => {
      const result = insertGameSchema.safeParse({ title: "God of War", ...target });
      expect(result.success).toBe(false);
      expect(result.error?.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: "Target platform ID and name must be provided together",
          }),
        ])
      );
    }
  );

  it("rejects a mismatched complete target platform pair", () => {
    const result = insertGameSchema.safeParse({
      title: "God of War",
      targetPlatformId: 8,
      targetPlatformName: "PlayStation 5",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Target platform ID and name must match a supported platform",
        }),
      ])
    );
  });
});

describe("game modes validation", () => {
  it("accepts a string array, null and omission for insertGameSchema.gameModes", () => {
    for (const gameModes of [["Single player", "Co-operative"], null, undefined]) {
      expect(insertGameSchema.safeParse({ title: "Hades", gameModes }).success).toBe(true);
    }
  });

  it.each([[{}], ["Multiplayer"], [[1, 2]], [[""]]])(
    "rejects malformed insertGameSchema.gameModes %j",
    (gameModes) => {
      expect(insertGameSchema.safeParse({ title: "Hades", gameModes }).success).toBe(false);
    }
  );

  it("accepts gameModes in collection rules", () => {
    expect(collectionRulesSchema.safeParse({ gameModes: ["Multiplayer"] }).success).toBe(true);
  });
});

describe("updateGameTargetPlatformSchema", () => {
  it("allows an existing game to return to the account default", () => {
    expect(
      updateGameTargetPlatformSchema.parse({
        targetPlatformId: null,
        targetPlatformName: null,
      })
    ).toEqual({ targetPlatformId: null, targetPlatformName: null });
  });

  it("rejects malformed target-platform updates", () => {
    expect(
      updateGameTargetPlatformSchema.safeParse({
        targetPlatformId: 8,
        targetPlatformName: null,
      }).success
    ).toBe(false);
  });

  it("rejects mismatched target-platform updates", () => {
    expect(
      updateGameTargetPlatformSchema.safeParse({
        targetPlatformId: 8,
        targetPlatformName: "PlayStation 5",
      }).success
    ).toBe(false);
  });
});

describe("updateUserSettingsSchema array fields", () => {
  const nonArrays: Array<[string, unknown]> = [
    ["string", "oops"],
    ["number", 42],
    ["object", { a: 1 }],
    ["mixed array", ["ok", 5]],
  ];

  it.each(nonArrays)("rejects a %s for importPlatformIds", (_label, value) => {
    const result = updateUserSettingsSchema.safeParse({ importPlatformIds: value });
    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      importPlatformIds: ["importPlatformIds must be an array of numbers"],
    });
  });

  it("accepts an array of platform ids", () => {
    const result = updateUserSettingsSchema.safeParse({ importPlatformIds: [130, 6] });
    expect(result.success).toBe(true);
  });

  it("rejects string ids for the numeric importPlatformIds field", () => {
    const result = updateUserSettingsSchema.safeParse({ importPlatformIds: ["130"] });
    expect(result.success).toBe(false);
  });

  it("still requires a valid transferMode", () => {
    const result = updateUserSettingsSchema.safeParse({ transferMode: "teleport" });
    expect(result.success).toBe(false);
  });
});

describe("updateUserSettingsSchema releaseNameBlacklist", () => {
  it.each([
    ["non-JSON text", "HYPERVISOR"],
    ["a JSON object", '{"a":"b"}'],
    ["a JSON string", '"HYPERVISOR"'],
    ["an array with a non-string element", '["HYPERVISOR", 123]'],
  ])("rejects %s", (_label, value) => {
    const result = updateUserSettingsSchema.safeParse({ releaseNameBlacklist: value });
    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      releaseNameBlacklist: ["releaseNameBlacklist must be a JSON-encoded array of strings"],
    });
  });

  it("accepts a JSON-encoded array of strings", () => {
    const result = updateUserSettingsSchema.safeParse({
      releaseNameBlacklist: '["HYPERVISOR", "CAM"]',
    });
    expect(result.success).toBe(true);
  });

  it("accepts null to clear the blacklist", () => {
    const result = updateUserSettingsSchema.safeParse({ releaseNameBlacklist: null });
    expect(result.success).toBe(true);
  });
});

describe("insertIndexerSchema", () => {
  it("requires non-empty name, url, and apiKey", () => {
    const result = insertIndexerSchema.safeParse({
      name: " ",
      protocol: "torznab",
      url: " ",
      apiKey: " ",
      enabled: true,
      priority: 1,
      categories: [],
      rssEnabled: true,
      autoSearchEnabled: true,
    });

    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      name: ["Name is required"],
      url: ["URL is required"],
      apiKey: ["API key is required"],
    });
  });
});

describe("insertDownloaderSchema", () => {
  it("requires non-empty name and host", () => {
    const result = insertDownloaderSchema.safeParse({
      name: " ",
      type: "transmission",
      url: " ",
      enabled: true,
      priority: 1,
      category: "games",
    });

    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      name: ["Name is required"],
      url: ["Host is required"],
    });
  });

  it("requires an API key for SABnzbd", () => {
    const result = insertDownloaderSchema.safeParse({
      name: "SABnzbd",
      type: "sabnzbd",
      url: "http://localhost",
      username: " ",
      enabled: true,
      priority: 1,
      category: "games",
    });

    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      username: ["API key is required for SABnzbd"],
    });
  });

  it("allows other downloaders without authentication details", () => {
    const result = insertDownloaderSchema.safeParse({
      name: "Transmission",
      type: "transmission",
      url: "http://localhost",
      username: "",
      password: "",
      enabled: true,
      priority: 1,
      category: "games",
    });

    expect(result.success).toBe(true);
  });
});

describe("insertApiKeySchema", () => {
  it("trims the name and rejects a blank one", () => {
    const result = insertApiKeySchema.safeParse({
      userId: "user-1",
      name: "  ",
      keyHash: "hash",
      prefix: "qsr_abc12345",
    });

    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      name: ["Name is required"],
    });
  });

  it("rejects a name longer than 100 characters", () => {
    const result = insertApiKeySchema.safeParse({
      userId: "user-1",
      name: "a".repeat(101),
      keyHash: "hash",
      prefix: "qsr_abc12345",
    });

    expect(result.success).toBe(false);
    expect(result.error?.flatten().fieldErrors).toMatchObject({
      name: ["Name is too long"],
    });
  });

  it("accepts a trimmed, reasonably-sized name", () => {
    const result = insertApiKeySchema.safeParse({
      userId: "user-1",
      name: "  Playnite on the living room PC  ",
      keyHash: "hash",
      prefix: "qsr_abc12345",
    });

    expect(result.success).toBe(true);
    expect(result.data?.name).toBe("Playnite on the living room PC");
  });
});

describe("resolveUpgradePolicy", () => {
  it("prefers the game override, then the account default, then notify", async () => {
    const { resolveUpgradePolicy } = await import("../schema");
    expect(resolveUpgradePolicy("off", "notify")).toBe("off");
    expect(resolveUpgradePolicy(null, "off")).toBe("off");
    expect(resolveUpgradePolicy(null, null)).toBe("notify");
    expect(resolveUpgradePolicy("bogus", "off")).toBe("off");
  });
  it("takes a Hydra catalog without an API key, over HTTPS only", () => {
    const base = {
      name: "Catalog",
      protocol: "hydra",
      apiKey: "",
      enabled: true,
      priority: 1,
      categories: [],
      rssEnabled: false,
      autoSearchEnabled: true,
    };
    expect(
      insertIndexerSchema.safeParse({ ...base, url: "https://catalog.example/source.json" }).success
    ).toBe(true);
    // the key can be left out altogether
    const { apiKey: _omitted, ...withoutKey } = base;
    expect(
      insertIndexerSchema.safeParse({ ...withoutKey, url: "https://catalog.example/a.json" })
    ).toMatchObject({ success: true, data: { apiKey: "" } });
    expect(
      insertIndexerSchema.safeParse({
        ...withoutKey,
        protocol: "torznab",
        url: "https://indexer.example/api",
      }).success
    ).toBe(false);
    const plain = insertIndexerSchema.safeParse({ ...base, url: "http://catalog.example/a.json" });
    expect(plain.success).toBe(false);
    expect(plain.error?.flatten().fieldErrors.url).toEqual([
      "A Hydra catalog must be served over HTTPS",
    ]);
  });
});
