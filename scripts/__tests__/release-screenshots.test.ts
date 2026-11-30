// @vitest-environment node
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ES module without type declarations
import { extractImages, normalizeImageUrl, renderGallery } from "../release-screenshots-lib.mjs";

describe("release screenshots", () => {
  it("pins blob links to raw.githubusercontent.com", () => {
    expect(
      normalizeImageUrl("https://github.com/Doezer/Questarr/blob/abc1234/docs/x.png?raw=true")
    ).toBe("https://raw.githubusercontent.com/Doezer/Questarr/abc1234/docs/x.png");
    expect(normalizeImageUrl("https://github.com/user-attachments/assets/1")).toBe(
      "https://github.com/user-attachments/assets/1"
    );
  });

  it("extracts markdown and html images without duplicates or badges", () => {
    const body = [
      "![One](https://example.com/a.png)",
      '<img alt="Two" src="https://example.com/b.png" width="300">',
      "![again](https://example.com/a.png)",
      "![ci](https://img.shields.io/badge/x-y-green)",
      "![local](./relative.png)",
    ].join("\n");
    expect(extractImages(body)).toEqual([
      { alt: "One", url: "https://example.com/a.png" },
      { alt: "Two", url: "https://example.com/b.png" },
    ]);
    expect(extractImages(null)).toEqual([]);
  });

  it("renders a gallery, listing pull requests without images apart", () => {
    const md = renderGallery([
      { number: 1, title: "Add A", images: [{ alt: "A", url: "https://example.com/a.png" }] },
      { number: 2, title: "Fix B", images: [] },
    ]);
    expect(md).toContain("### Add A (#1)");
    expect(md).toContain("![A](https://example.com/a.png)");
    expect(md).toContain("- Fix B (#2)");
    expect(renderGallery([{ number: 2, title: "Fix B", images: [] }])).toBe("");
  });
});

describe("release screenshots edge cases", () => {
  it("handles fence edge cases", () => {
    const alts = (b: string) => extractImages(b).map((i: { alt: string }) => i.alt);
    expect(
      alts(
        "```md\n```~\n![example](https://example.com/e.png)\n```\n![real](https://example.com/r.png)"
      )
    ).toEqual(["real"]);
    expect(alts("```code``` inline\n![real](https://example.com/r.png)")).toEqual(["real"]);
  });

  it("ignores images inside fenced code blocks", () => {
    const body = [
      "![real](https://example.com/a.png)",
      "```md",
      "![example](https://example.com/example.png)",
      "```",
      "~~~~",
      "![tilde](https://example.com/t.png)",
      "~~~~",
      "![after](https://example.com/b.png)",
    ].join("\n");
    expect(extractImages(body).map((i: { alt: string }) => i.alt)).toEqual(["real", "after"]);
  });

  it("keeps balanced parentheses in inline destinations", () => {
    expect(
      extractImages("![a](https://example.com/screen(1).png)").map((i: { url: string }) => i.url)
    ).toEqual(["https://example.com/screen(1).png"]);
  });

  it("escapes characters that would end a link destination", () => {
    const md = renderGallery([
      { number: 1, title: "T", images: [{ alt: "x", url: "https://example.com/a).png" }] },
    ]);
    expect(md).toContain("![x](https://example.com/a%29.png)");
  });
});
