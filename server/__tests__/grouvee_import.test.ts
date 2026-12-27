import { describe, it, expect } from "vitest";
import { parseGrouveeExport, parseCsvRows } from "../../shared/grouvee-import.js";

const csv = [
  "id,name,shelves,platforms,rating,review,dates",
  '1,Hades,"{""Played"": {""url"": ""/x"", ""date_added"": ""2024-01-01""}}",PC,5,"Great,',
  'multi-line ""review""",',
  '2,Celeste,"{""Wish List"": {}}",,,,',
  '3,"Hello, Neighbor","{""Backlog"": {}, ""Playing"": {}}",,3,,',
  '4,Odd,"{""My custom shelf"": {}}",,0,,',
  "5,,,,,,",
].join("\r\n");

describe("parseGrouveeExport", () => {
  it("maps shelves and ratings, handles quoted commas and line breaks", () => {
    const { games, skipped } = parseGrouveeExport(csv);
    expect(skipped).toBe(1);
    expect(games).toEqual([
      { title: "Hades", igdbId: undefined, status: "completed", rating: 10 },
      { title: "Celeste", igdbId: undefined, status: "wanted", rating: undefined },
      { title: "Hello, Neighbor", igdbId: undefined, status: "playing", rating: 6 },
      { title: "Odd", igdbId: undefined, status: "owned", rating: undefined },
    ]);
  });

  it("reads an igdb_id column and plain-text shelves when present", () => {
    const { games } = parseGrouveeExport("Name,Shelves,IGDB_ID\nFoo,Dropped; Backlog,42\n");
    expect(games).toEqual([{ title: "Foo", igdbId: 42, status: "shelved", rating: undefined }]);
  });

  it("rejects a file without a name column", () => {
    expect(() => parseGrouveeExport("a,b\n1,2")).toThrow(/Grouvee export/);
    // A CSV with a name column but no shelves is some other list, not a Grouvee export.
    expect(() => parseGrouveeExport("name,year\nHades,2020")).toThrow(/Grouvee export/);
  });

  it("reads the statuses column too", () => {
    const { games } = parseGrouveeExport(
      'name,shelves,statuses\nFoo,"{}","[{""status"": ""Dropped"", ""date"": ""2024-01-01""}]"\n'
    );
    expect(games[0]?.status).toBe("shelved");
  });

  it("does not let a status history or a custom shelf name change the shelf status", () => {
    const { games } = parseGrouveeExport(
      [
        "name,shelves,statuses,igdb_id",
        'Played game,"{""Played"": {}}","[{""status"": ""Playing""}]",1e20',
        'Custom,"{""Not on wishlist"": {}}",,',
      ].join("\n")
    );
    expect(games[0]).toMatchObject({ status: "completed", igdbId: undefined });
    expect(games[1]?.status).toBe("owned");
    const listed = parseGrouveeExport(
      'name,shelves\nA,"{""Wish Listed"": {}}"\nB,"{""Wishlisted"": {}}"\n'
    );
    expect(listed.games.map((g) => g.status)).toEqual(["owned", "wanted"]);
  });

  it("keeps a stray quote in an unquoted field literal", () => {
    const { games } = parseGrouveeExport('name,shelves\n5" Screen,"{}"\nGame "Remastered",{}\n');
    expect(games.map((g) => g.title)).toEqual(['5" Screen', 'Game "Remastered"']);
  });

  it("rejects an unterminated quoted field", () => {
    expect(() => parseGrouveeExport('name,shelves\n"Hades,{}\nCeleste,{}\n')).toThrow(
      /unterminated/
    );
  });

  it("uses the status history only without a recognized shelf, and never for wanted", () => {
    const { games } = parseGrouveeExport(
      [
        "name,shelves,statuses",
        'A,"{""Custom"": {}}","[{""status"": ""Playing""}, {""status"": ""Dropped""}]"',
        'B,"{""Custom"": {}}","[{""status"": ""Wish List""}]"',
        'C,"{""Custom"": {}}","[{""status"": ""Wish List""}, {""status"": ""Dropped""}]"',
      ].join("\n")
    );
    expect(games.map((g) => g.status)).toEqual(["playing", "owned", "shelved"]);
  });

  it("parses CRLF and BOM", () => {
    expect(parseCsvRows("\uFEFFa,b\r\n1,2\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});
