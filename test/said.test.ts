import { describe, it, expect } from "vitest";
import { said } from "../src/said.ts";

describe("said", () => {
  it("puts a numbered run on its own lines and names a link by its site", () => {
    expect(said("Use this: 1) What result? 2) Which way? https://www.producttalk.org/compare/")).toEqual([
      "Use this:\n1) What result?\n2) Which way? ", { url: "https://www.producttalk.org/compare/", site: "producttalk.org" },
    ]);
  });
  it("leaves the sentence's punctuation out of the link", () => {
    expect(said("See (https://a.co/x), then answer.")).toEqual(["See (", { url: "https://a.co/x", site: "a.co" }, "), then answer."]);
    expect(said("https://en.wikipedia.org/wiki/Closure_(programming).")).toEqual([{ url: "https://en.wikipedia.org/wiki/Closure_(programming)", site: "en.wikipedia.org" }, "."]);
  });
  it("leaves a lone 1), and lines the tutor broke, as written", () => {
    expect(said("Only 1) applies here")).toEqual(["Only 1) applies here"]);
    expect(said("1) a\n2) b")).toEqual(["1) a\n2) b"]);
  });
  it("shows a malformed URL instead of throwing", () => {
    expect(said("https://%%% is broken")).toEqual([{ url: "https://%%%", site: "%%%" }, " is broken"]);
  });
});
