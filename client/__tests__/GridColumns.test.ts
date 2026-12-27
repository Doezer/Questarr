import { describe, expect, it } from "vitest";
import { columnsAtWidth, gridColumnClasses } from "@/lib/grid-columns";

describe("columnsAtWidth", () => {
  it("follows the Tailwind breakpoints of the classes it is given", () => {
    const classes = gridColumnClasses(6);
    expect(columnsAtWidth(classes, 390)).toBe(2);
    expect(columnsAtWidth(classes, 640)).toBe(3);
    expect(columnsAtWidth(classes, 767)).toBe(3);
    expect(columnsAtWidth(classes, 768)).toBe(6);
    expect(columnsAtWidth(classes, 1920)).toBe(6);
  });

  it("reads the wider default used for unknown column counts", () => {
    const classes = gridColumnClasses(99);
    expect(columnsAtWidth(classes, 1024)).toBe(8);
    expect(columnsAtWidth(classes, 1280)).toBe(10);
  });

  it("is 1 for the list layout", () => {
    expect(columnsAtWidth("grid-cols-1", 1280)).toBe(1);
  });

  it("matches every column setting the Library offers", () => {
    for (let columns = 2; columns <= 10; columns += 1) {
      const classes = gridColumnClasses(columns);
      expect(columnsAtWidth(classes, 390)).toBe(2);
      expect(columnsAtWidth(classes, 1400)).toBe(columns);
    }
  });
});
