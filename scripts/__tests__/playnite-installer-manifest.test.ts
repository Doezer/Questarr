// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildInstallerManifest,
  pextFileName,
  stableVersionFromTag,
  // @ts-expect-error plain ES module without type declarations
} from "../playnite/installer-manifest-lib.mjs";

describe("playnite installer manifest", () => {
  it("accepts only stable tags", () => {
    expect(stableVersionFromTag("v1.8.0")).toBe("1.8.0");
    expect(stableVersionFromTag("1.8.0")).toBeNull();
    expect(stableVersionFromTag("v1.8.0-rc1")).toBeNull();
    expect(stableVersionFromTag("v1.8.0-dev.20261224")).toBeNull();
  });

  it("names the package after the add-on id and version", () => {
    expect(pextFileName("1.8.0")).toBe("Questarr_Integration_1_8_0.pext");
  });

  it("lists the current release plus earlier ones that shipped a package, newest first", () => {
    const manifest = buildInstallerManifest(
      [
        { tag: "v1.7.2", date: "2026-12-18", draft: false, assets: [] },
        { tag: "v1.8.0", date: "2027-01-10", draft: true, assets: [] },
        {
          tag: "v1.8.1",
          date: "2027-02-01",
          draft: false,
          assets: ["Questarr_Integration_1_8_1.pext"],
        },
        { tag: "v1.9.0-rc1", date: "2027-03-01", draft: false, assets: [] },
      ],
      "Doezer/Questarr",
      "v1.8.0"
    );
    expect(manifest.startsWith("AddonId: Questarr_Integration\nPackages:\n")).toBe(true);
    const newer = manifest.indexOf("Version: 1.8.1");
    const older = manifest.indexOf("Version: 1.8.0");
    expect(newer).toBeGreaterThanOrEqual(0);
    expect(older).toBeGreaterThanOrEqual(0);
    expect(newer).toBeLessThan(older);
    expect(manifest).not.toContain("1.7.2");
    expect(manifest).not.toContain("rc1");
    expect(manifest).toContain(
      "PackageUrl: https://github.com/Doezer/Questarr/releases/download/v1.8.0/Questarr_Integration_1_8_0.pext"
    );
  });
});
