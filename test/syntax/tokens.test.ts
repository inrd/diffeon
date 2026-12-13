import { describe, expect, test } from "bun:test";
import { decodeTokens, diffFile, encodeTokens, splitText, type Token } from "../../src/engine/index.ts";
import { grammarFromPath } from "../../src/syntax/index.ts";
import { syntax } from "../helpers/syntax.ts";

/** Every non-blank character in exactly one token, tokens in order, token text = line text. */
function expectCover(lines: string[], tokens: Token[][]): void {
  expect(tokens.length).toBe(lines.length);
  lines.forEach((line, i) => {
    const covered = new Array<number>(line.length).fill(0);
    let prev = -1;
    for (const t of tokens[i]!) {
      expect(t.col).toBeGreaterThan(prev);
      prev = t.col;
      expect(line.slice(t.col, t.col + t.text.length)).toBe(t.text);
      for (let k = t.col; k < t.col + t.text.length; k++) covered[k]!++;
    }
    for (let k = 0; k < line.length; k++) {
      // Blanks may sit inside a token (none do today), other characters are in exactly one.
      const ok = /\s/.test(line[k]!) ? covered[k]! <= 1 : covered[k] === 1;
      if (!ok) throw new Error(`line ${i + 1}, column ${k + 1} is in ${covered[k]} tokens: ${JSON.stringify(line)}`);
    }
  });
}

const SAMPLES: Record<string, string> = {
  "a.ts": 'const é = `hé ${foo} x`; /* a\n  b foo */\nfunction f(x: string): number {\n  return g(() => {\n    x;\n  });\n}\n// 😀 foo\nlet s = "a b\\n";\n',
  "a.tsx": "export const A = () => <div className=\"x\">\n  hello {name}\n</div>;\n",
  "a.js": "const re = /a+b/g; // re\nconst t = `multi\nline ${a + b}`;\n",
  "a.py": 'def f(x):\n    """Docs foo\n    more."""\n    return f"{x} y"  # c\n',
  "a.go": "package p\n\nfunc F() string {\n\treturn `raw\nstring` + \"s\" + string('c')\n}\n",
  "a.rs": "/// docs foo\nfn f<'a>(x: &'a str) -> String {\n    format!(\"{} {}\", x, r#\"raw\"#)\n}\n",
  "a.c": "#include <stdio.h>\n/* c\n * d */\nint main(void) { printf(\"%d\\n\", 'c'); return 0; }\n",
  "a.cpp": "template <typename T> T f(T x) { return x * -2.0f; } // c\nauto s = R\"(raw\nstr)\";\n",
  "a.java": "class A {\n  /** doc foo */\n  String s = \"a b\";\n  char c = 'x';\n}\n",
  "a.sh": 'if [ -n "$foo bar" ]; then\n  echo \'hi there\' $(ls -la) <<EOF\nbody $x\nEOF\nfi\n',
  "broken.ts": 'function f( {\n  const s = "unterminated\n  return `x ${\n}\n',
};

describe("syntax tokens", () => {
  for (const [path, text] of Object.entries(SAMPLES)) {
    test(`${path}: every non-blank character is in exactly one token`, () => {
      const t = syntax.tokenize(path, text, text);
      expect(t?.syntax).toBe(grammarFromPath(path)!);
      expectCover(splitText(text).lines, t!.before.lines);
    });
  }

  const tokens = (path: string, text: string) => syntax.tokenize(path, text, text)!.before;
  const show = (ts: Token[]) => ts.map((t) => `${t.kind[0]}:${t.text}`).join(" ");

  test("comments and strings are split into words; code inside a string is code", () => {
    const t = tokens("a.ts", SAMPLES["a.ts"]!).lines;
    expect(show(t[0]!)).toBe("k:const i:é p:= s:` s:hé p:${ i:foo p:} s:x s:` p:; c:/ c:* c:a");
    expect(show(t[1]!)).toBe("c:b c:foo c:* c:/");
    expect(show(t[2]!)).toBe("k:function i:f p:( i:x p:: k:string p:) p:: k:number p:{");
    expect(show(t[8]!)).toBe('k:let i:s p:= s:" s:a s:b s:\\n s:" p:;');
  });

  test("python docstrings and f-strings", () => {
    const t = tokens("a.py", SAMPLES["a.py"]!).lines;
    expect(show(t[1]!)).toBe('s:""" s:Docs s:foo');
    expect(show(t[3]!)).toBe('k:return s:f" p:{ i:x p:} s:y s:" c:# c:c');
  });

  test("JSX text is prose", () => {
    expect(show(tokens("a.tsx", SAMPLES["a.tsx"]!).lines[1]!)).toBe("s:hello p:{ i:name p:}");
  });

  test("closes: a line starting with a closing bracket points at its opener", () => {
    const { closes } = tokens("a.ts", SAMPLES["a.ts"]!);
    // `  });` closes the arrow body opened on line 4; `}` closes the function opened on line 3.
    expect([...closes!].slice(0, 7)).toEqual([-1, -1, -1, -1, -1, 3, 2]);
  });

  test("no grammar, no syntax tokens", () => {
    expect(grammarFromPath("README.md")).toBeUndefined();
    expect(grammarFromPath("Makefile")).toBeUndefined();
    expect(syntax.tokenize("notes.txt", "a", "b")).toBeUndefined();
  });
});

describe("engine with syntax tokens", () => {
  test("tokens are used only when both sides fit their texts", () => {
    const t = syntax.tokenize("a.ts", "let a = 1;\n", "let b = 1;\n")!;
    expect(diffFile("let a = 1;\n", "let b = 1;\n", { path: "a.ts", tokens: t, syntax: t.syntax }).syntax).toBe("typescript");
    const r = diffFile("let a = 1;\n", "let b = 1;\nx;\n", { path: "a.ts", tokens: t, syntax: t.syntax });
    expect(r.syntax).toBeUndefined();
  });

  test("a word swapped in a comment is a swap, and joins the rename of the same identifier", () => {
    const before = "// uses count\nlet count = 1;\nfoo(count);\n";
    const after = "// uses tally\nlet tally = 1;\nfoo(tally);\n";
    const t = syntax.tokenize("a.ts", before, after)!;
    const r = diffFile(before, after, { path: "a.ts", tokens: t, syntax: t.syntax });
    const rename = r.ops.find((o) => o.kind === "rename");
    expect(rename?.kind === "rename" && rename.sites.length).toBe(3);
    // The line tokenizer sees the comment as one token: no swap there.
    const plain = diffFile(before, after, { path: "a.ts" }).ops.find((o) => o.kind === "rename");
    expect(plain?.kind === "rename" && plain.sites.length).toBe(2);
  });
});

describe("wire tokens", () => {
  test("round trip, and refusal when the lines don't fit", () => {
    const text = SAMPLES["a.ts"]!;
    const lines = splitText(text).lines;
    const t = tokens2(text);
    const wire = encodeTokens(t);
    expect(decodeTokens(lines, wire)).toEqual(t);
    expect(decodeTokens(lines.slice(1), wire)).toBeUndefined();
    expect(decodeTokens(lines.map((l) => l.slice(0, 3)), wire)).toBeUndefined();
  });
  const tokens2 = (text: string) => syntax.tokenize("a.ts", text, text)!.before.lines;
});
