import { describe, expect, it, vi } from "vitest";

vi.mock("../dictionaries/en/index.aff", () => ({ default: "SET UTF-8\n" }));
vi.mock("../dictionaries/en/index.dic", () => ({
  default: "5\nhello\nworld\nreceive\nwrong\nMiggy\n",
}));

import {
  checkSpellingSegments,
  extractMarkdownSegments,
  extractMarkupSegments,
  parseSpellWords,
} from "./spelling";

describe("spellcheck text extraction", () => {
  it("ignores Markdown code and extracts HTML prose and attributes", () => {
    const markdown = extractMarkdownSegments(
      "A typo here.\n`codetypo`\n```ts\nconst typo = 'not prose';\n```\n",
    );
    expect(markdown[0].text).toContain("typo here");
    expect(markdown[0].text).not.toContain("codetypo");
    expect(markdown[0].text).not.toContain("not prose");

    const markup = extractMarkupSegments(
      '<p>Visible typo</p><!-- comment typo --><img alt="Alt typo"><script>const typo = 1;</script>',
    );
    expect(markup.map((segment) => segment.text).join(" ")).toContain("Visible typo");
    expect(markup.map((segment) => segment.text).join(" ")).toContain("comment typo");
    expect(markup.map((segment) => segment.text).join(" ")).toContain("Alt typo");
    expect(markup.map((segment) => segment.text).join(" ")).not.toContain("const typo");

    const entities = extractMarkupSegments("<p>Don&apos;t use &amp; signs</p>");
    expect(entities.map((segment) => segment.text).join(" ")).not.toMatch(/apos|amp/);
  });

  it("parses ignored words and flags malformed entries", () => {
    const parsed = parseSpellWords("Miggy\n# project terms\ninvalid phrase\n");
    expect(parsed.words.has("miggy")).toBe(true);
    expect(parsed.invalidLines).toEqual([3]);
  });
});

describe("spellcheck", () => {
  it("finds misspellings, offers suggestions, and honors ignored words", () => {
    const ignored = parseSpellWords("Miggy").words;
    const result = checkSpellingSegments(
      [{ text: "Hello wrld, recieve. Miggy camelCase", line: 8 }],
      ignored,
      100,
      100,
    );

    expect(result.wordsChecked).toBe(5);
    expect(result.findings).toEqual([
      { word: "wrld", line: 8, suggestions: ["world"] },
      { word: "recieve", line: 8, suggestions: ["receive"] },
    ]);
    expect(result.truncated).toBe(false);
  });

  it("stops at the configured word budget", () => {
    const result = checkSpellingSegments(
      [{ text: "hello world typo", line: 1 }],
      new Set(),
      1,
      10,
    );

    expect(result.wordsChecked).toBe(1);
    expect(result.truncated).toBe(true);
  });
});
