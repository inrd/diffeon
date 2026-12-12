import { describe, expect, test } from "bun:test";
import { getTokenizer, languageFromPath, splitText } from "../../src/engine/index.ts";
import { myers } from "../../src/engine/myers.ts";
import { rng } from "../helpers/generate.ts";

describe("myers", () => {
  const lcsLength = (a: number[], b: number[]) => {
    const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    return dp[0]![0]!;
  };

  test("returns an optimal, increasing common subsequence", () => {
    const r = rng(7);
    for (let n = 0; n < 2000; n++) {
      const a = Array.from({ length: Math.floor(r() * 25) }, () => Math.floor(r() * 4));
      const b = Array.from({ length: Math.floor(r() * 25) }, () => Math.floor(r() * 4));
      const p = myers(a, b);
      p.forEach(([i, j], k) => {
        expect(a[i]).toBe(b[j]!);
        if (k) expect(i > p[k - 1]![0] && j > p[k - 1]![1]).toBe(true);
      });
      expect(p.length).toBe(lcsLength(a, b));
    }
  });
});

describe("tokenizers", () => {
  const samples = [
    "  const x = a?.b ?? \"s\\\"q\" + 1.5e3; // hi",
    "\tfor (size_t i = 0; i < n; ++i) { /* c */ }",
    "def f(x): return x ** 2  # square",
    "s = 'it''s' + \"\"\"doc\"\"\"",
    "été += 2 → ∞",
    "unterminated \"string",
  ];
  for (const lang of ["generic", "c", "javascript", "go", "rust", "python", "shell"]) {
    test(`${lang}: every non-space character is in exactly one token`, () => {
      const t = getTokenizer(lang);
      for (const line of samples) {
        const covered = new Array<number>(line.length).fill(0);
        for (const tok of t.tokenize(line)) {
          expect(line.slice(tok.col, tok.col + tok.text.length)).toBe(tok.text);
          for (let k = tok.col; k < tok.col + tok.text.length; k++) covered[k]!++;
        }
        for (let k = 0; k < line.length; k++) expect(covered[k]).toBe(/\s/.test(line[k]!) && covered[k] === 0 ? 0 : 1);
      }
    });
  }

  test("keywords are not identifiers", () => {
    const toks = getTokenizer("javascript").tokenize("const value = 1");
    expect(toks.map((t) => t.kind)).toEqual(["keyword", "identifier", "punct", "number"]);
  });

  test("language from path", () => {
    expect(languageFromPath("src/a.tsx")).toBe("javascript");
    expect(languageFromPath("x/y/Main.CPP")).toBe("c");
    expect(languageFromPath("README")).toBe("generic");
    expect(getTokenizer("nope").language).toBe("generic");
  });
});

describe("splitText", () => {
  test("eol and final newline", () => {
    expect(splitText("")).toEqual({ lines: [], info: { lines: 0, eol: "none", finalNewline: false } });
    expect(splitText("a")).toEqual({ lines: ["a"], info: { lines: 1, eol: "none", finalNewline: false } });
    expect(splitText("a\r\nb\r\n").info).toEqual({ lines: 2, eol: "crlf", finalNewline: true });
    expect(splitText("a\nb\r\n").info.eol).toBe("mixed");
    expect(splitText("\n").lines).toEqual([""]);
  });
});
