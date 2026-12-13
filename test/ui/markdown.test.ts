import { describe, expect, test } from "bun:test";
import { blockMarkdown, inlineMarkdown, summaryLine } from "../../src/ui/markdown.ts";

describe("inline markdown", () => {
  test("code, strong and em; everything else literal, nothing parsed as HTML", () => {
    expect(inlineMarkdown("Use `a*b` **now**, *maybe* _later_ <b>x</b> snake_case_name")).toEqual([
      { kind: "text", text: "Use " },
      { kind: "code", text: "a*b" },
      { kind: "text", text: " " },
      { kind: "strong", text: "now" },
      { kind: "text", text: ", " },
      { kind: "em", text: "maybe" },
      { kind: "text", text: " " },
      { kind: "em", text: "later" },
      { kind: "text", text: " <b>x</b> snake_case_name" },
    ]);
    expect(inlineMarkdown("")).toEqual([]);
    expect(inlineMarkdown("2 * 3 * 4")).toEqual([{ kind: "text", text: "2 * 3 * 4" }]);
  });

  test("links to http(s) and mailto only; other targets keep their text and lose the link", () => {
    expect(inlineMarkdown("see [the docs](https://x.dev/a_b) and [me](mailto:a@b.c)")).toEqual([
      { kind: "text", text: "see " },
      { kind: "link", text: "the docs", href: "https://x.dev/a_b" },
      { kind: "text", text: " and " },
      { kind: "link", text: "me", href: "mailto:a@b.c" },
    ]);
    expect(inlineMarkdown("[click](javascript:alert(1)) [x](data:text/html,hi) [y](/rel)")).toEqual([
      { kind: "text", text: "[click](javascript:alert(1)) x y" },
    ]);
    expect(inlineMarkdown("`[not](https://a.b)`")).toEqual([{ kind: "code", text: "[not](https://a.b)" }]);
  });

  test("autolinks and bare URLs, without trailing punctuation", () => {
    expect(inlineMarkdown("<https://a.b/c> or https://x.y/z_1?q=2. Done")).toEqual([
      { kind: "link", text: "https://a.b/c", href: "https://a.b/c" },
      { kind: "text", text: " or " },
      { kind: "link", text: "https://x.y/z_1?q=2", href: "https://x.y/z_1?q=2" },
      { kind: "text", text: ". Done" },
    ]);
    expect(inlineMarkdown("<javascript:x>")).toEqual([{ kind: "text", text: "<javascript:x>" }]);
  });

  test("backslash escapes are literal", () => {
    expect(inlineMarkdown("\\*not em\\* and \\`tick\\`")).toEqual([{ kind: "text", text: "*not em* and `tick`" }]);
  });
});

describe("block markdown", () => {
  test("paragraphs split on blank lines and keep their line breaks; CRLF is a line break", () => {
    expect(blockMarkdown("one\r\n  two\r\n\r\n\r\nthree")).toEqual([
      { kind: "p", text: "one\ntwo" },
      { kind: "p", text: "three" },
    ]);
    expect(blockMarkdown("")).toEqual([]);
    expect(blockMarkdown(" \n\n")).toEqual([]);
  });

  test("fenced code keeps its text as is, an unclosed fence runs to the end", () => {
    expect(blockMarkdown("Before:\n```ts\nconst a = `x`;\n\n  **b**\n```\nafter")).toEqual([
      { kind: "p", text: "Before:" },
      { kind: "code", lang: "ts", text: "const a = `x`;\n\n  **b**" },
      { kind: "p", text: "after" },
    ]);
    expect(blockMarkdown("~~~~\n~~~\nx")).toEqual([{ kind: "code", lang: "", text: "~~~\nx" }]);
    // An indented fence takes its indentation off the code lines.
    expect(blockMarkdown("  ```\n    a\n  b\n  ```")).toEqual([{ kind: "code", lang: "", text: "  a\nb" }]);
  });

  test("bullet and numbered lists, with lazy and indented continuation lines", () => {
    expect(blockMarkdown("Changes:\n- one\n  more\n* two\nlazy\n\n1. first\n2) second")).toEqual([
      { kind: "p", text: "Changes:" },
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: [[{ kind: "p", text: "one\nmore" }], [{ kind: "p", text: "two\nlazy" }]],
      },
      { kind: "list", ordered: true, start: 1, items: [[{ kind: "p", text: "first" }], [{ kind: "p", text: "second" }]] },
    ]);
    expect(blockMarkdown("3. third\n4. fourth")[0]).toMatchObject({ kind: "list", ordered: true, start: 3 });
  });

  test("nested lists and code inside an item; a blank line then unindented text ends the list", () => {
    expect(blockMarkdown("- a\n  - a1\n  - a2\n- b\n\n  ```\n  code\n  ```\n\nafter")).toEqual([
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: [
          [
            { kind: "p", text: "a" },
            { kind: "list", ordered: false, start: 1, items: [[{ kind: "p", text: "a1" }], [{ kind: "p", text: "a2" }]] },
          ],
          [
            { kind: "p", text: "b" },
            { kind: "code", lang: "", text: "code" },
          ],
        ],
      },
      { kind: "p", text: "after" },
    ]);
  });

  test("things that only look like blocks stay text", () => {
    expect(blockMarkdown("v1.2 shipped\n-not a list\n#tag\n1.5x faster")).toEqual([{ kind: "p", text: "v1.2 shipped\n-not a list\n#tag\n1.5x faster" }]);
    // A numbered list interrupts a paragraph only when it starts at 1, as in CommonMark.
    expect(blockMarkdown("in\n2. no")).toEqual([{ kind: "p", text: "in\n2. no" }]);
    expect(blockMarkdown("*em* text\n**strong**")).toEqual([{ kind: "p", text: "*em* text\n**strong**" }]);
  });

  test("headings and quotes", () => {
    expect(blockMarkdown("## Why ##\n> quoted\n> - item\ntext")).toEqual([
      { kind: "heading", level: 2, text: "Why" },
      {
        kind: "quote",
        blocks: [
          { kind: "p", text: "quoted" },
          { kind: "list", ordered: false, start: 1, items: [[{ kind: "p", text: "item" }]] },
        ],
      },
      { kind: "p", text: "text" },
    ]);
  });

  test("summary line: the first text, without block syntax", () => {
    expect(summaryLine("- **first** item\n- second")).toBe("**first** item");
    expect(summaryLine("\n```ts\nconst x = 1;\n```")).toBe("const x = 1;");
    expect(summaryLine("## Title\nbody")).toBe("Title");
    expect(summaryLine("> quoted\nmore")).toBe("quoted");
    expect(summaryLine("")).toBe("");
  });
});
