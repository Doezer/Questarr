import { describe, expect, it } from "vitest";
import { insertGameSchema } from "../../shared/schema.js";

describe("insertGameSchema userRating", () => {
  it("accepts half-step ratings from 0.5 to 10 and no rating", () => {
    for (const userRating of [0.5, 7, 9.5, 10, null, undefined]) {
      expect(insertGameSchema.safeParse({ title: "T", userRating }).success).toBe(true);
    }
  });

  it("rejects ratings the rating endpoint would reject", () => {
    for (const userRating of [0, 100, 9.3, -1]) {
      expect(insertGameSchema.safeParse({ title: "T", userRating }).success).toBe(false);
    }
  });
});
