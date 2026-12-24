import { describe, expect, it } from "vitest";
import { quizUrl } from "@/components/DiscoverQuiz";

describe("quizUrl", () => {
  it("sends no filter for 'any' answers", () => {
    expect(quizUrl({ genre: "any", theme: "any", mode: "any", era: "any" })).toBe(
      "/api/igdb/quiz?limit=20"
    );
  });

  it("maps answers and eras to query parameters", () => {
    const url = new URL(
      quizUrl({ genre: "RPG", theme: "Fantasy", mode: "Co-operative", era: "2000s" }),
      "http://x"
    );
    expect(url.searchParams.get("genre")).toBe("RPG");
    expect(url.searchParams.get("theme")).toBe("Fantasy");
    expect(url.searchParams.get("mode")).toBe("Co-operative");
    expect(url.searchParams.get("since")).toBe("2000");
    expect(url.searchParams.get("until")).toBe("2010");
  });

  it("leaves classics open at the start", () => {
    const url = new URL(
      quizUrl({ genre: "any", theme: "any", mode: "any", era: "classics" }),
      "http://x"
    );
    expect(url.searchParams.get("since")).toBeNull();
    expect(url.searchParams.get("until")).toBe("2000");
  });
});
