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
  it("keeps balanced parentheses and resolves reference images", () => {
    const body = [
      "![a](https://example.com/screen(1).png)",
      "![b][ref]",
      "![c][]",
      "[ref]: https://example.com/b.png",
      '[c]: <https://example.com/c.png> "title"',
    ].join("\n");
    expect(extractImages(body).map((i: { url: string }) => i.url)).toEqual([
      "https://example.com/screen(1).png",
      "https://example.com/b.png",
      "https://example.com/c.png",
    ]);
  });

  it("escapes characters that would end a link destination", () => {
    const md = renderGallery([
      { number: 1, title: "T", images: [{ alt: "x", url: "https://example.com/a).png" }] },
    ]);
    expect(md).toContain("![x](https://example.com/a%29.png)");
  });
});

describe("reference definitions", () => {
  it("normalises labels, keeps the first definition and accepts a destination on the next line", () => {
    const body = [
      "![a][screen one]",
      "![b][next]",
      "[screen   one]: https://example.com/first.png",
      "[Screen One]: https://example.com/second.png",
      "[next]:",
      "   https://example.com/next.png",
    ].join("\n");
    expect(extractImages(body).map((i: { url: string }) => i.url)).toEqual([
      "https://example.com/first.png",
      "https://example.com/next.png",
    ]);
  });
});

describe("reference definitions, stricter cases", () => {
  it("ignores fenced code, folds case and rejects a definition with trailing text", () => {
    const body = [
      "```md",
      "[shot]: https://example.com/example.png",
      "![code](https://example.com/in-code.png)",
      "```",
      "![a][ẞ]",
      "[SS]: https://example.com/fold.png",
      "![b][shot]",
      '[shot]: https://example.com/wrong.png "title" extra',
      '[shot]: https://example.com/right.png "title"',
    ].join("\n");
    expect(extractImages(body).map((i: { url: string }) => i.url)).toEqual([
      "https://example.com/fold.png",
      "https://example.com/right.png",
    ]);
  });
});
