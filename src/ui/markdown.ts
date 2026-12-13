/**
 * The markdown of agent notes and the changeset description (SOL-205): a safe subset, parsed into
 * plain data that the UI turns into DOM nodes one by one. Never produces or parses HTML. No DOM
 * here, so tests can run it.
 *
 * Blocks: paragraphs (line breaks kept), fenced code (``` or ~~~), bullet and numbered lists
 * (nested by indentation, items may hold any block), ATX headings (#) and block quotes (>).
 * Inline: `code`, **strong**, *em* / _em_, [links](https://…), <https://…> and bare http(s) URLs,
 * and backslash escapes. Links go only to http(s) and mailto; any other target stays literal text.
 */

export type Inline = { kind: "text" | "code" | "strong" | "em"; text: string } | { kind: "link"; text: string; href: string };

export type Block =
  | { kind: "p"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; lang: string; text: string }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "list"; ordered: boolean; start: number; items: Block[][] };

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

const INLINE = new RegExp(
  [
    /\\([\\`*_[\]()#>!+\-.<])/.source, // 1: escaped character
    /`([^`\n]+)`/.source, // 2: code
    /\[([^\]\n]+)\]\(\s*([^()\s]+)\s*\)/.source, // 3, 4: [text](href)
    /<((?:https?:\/\/|mailto:)[^\s<>]+)>/.source, // 5: <autolink>
    /(?<![\w/])(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/.source, // 6: bare URL, without trailing punctuation
    /\*\*([^*\n]+)\*\*/.source, // 7: strong
    /\*([^*\s][^*\n]*?)\*/.source, // 8: em
    /(?<![\w])_([^_\s][^_\n]*?)_(?![\w])/.source, // 9: em
  ].join("|"),
  "g",
);

/** Inline markdown of one paragraph (or title). Everything it does not know stays literal text. */
export function inlineMarkdown(src: string): Inline[] {
  const out: Inline[] = [];
  const push = (part: Inline) => {
    const last = out.at(-1);
    if (part.kind === "text" && last?.kind === "text") last.text += part.text;
    else if (part.text) out.push(part);
  };
  const text = (t: string) => push({ kind: "text", text: t });
  let at = 0;
  for (const m of src.matchAll(INLINE)) {
    text(src.slice(at, m.index));
    if (m[1] !== undefined) text(m[1]);
    else if (m[2] !== undefined) push({ kind: "code", text: m[2] });
    else if (m[3] !== undefined) {
      if (SAFE_HREF.test(m[4]!)) push({ kind: "link", text: m[3], href: m[4]! });
      // An unsafe target keeps its text, without the link.
      else text(m[3]);
    } else if (m[5] !== undefined || m[6] !== undefined) {
      const href = (m[5] ?? m[6])!;
      push({ kind: "link", text: href.replace(/^mailto:/i, ""), href });
    } else if (m[7] !== undefined) push({ kind: "strong", text: m[7] });
    else push({ kind: "em", text: (m[8] ?? m[9])! });
    at = m.index + m[0].length;
  }
  text(src.slice(at));
  return out;
}

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})(?:([-*+])|(\d{1,9})([.)]))(?:([ \t]+)|$)/;

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Lines that end a paragraph without a blank line (a numbered list only when it starts at 1). */
function interrupts(line: string): boolean {
  if (FENCE.test(line) || HEADING.test(line) || QUOTE.test(line)) return true;
  const m = ITEM.exec(line);
  return m !== null && m[5] !== undefined && (m[2] !== undefined || m[3] === "1");
}

/** The blocks of a markdown text. */
export function blockMarkdown(src: string): Block[] {
  return blocks(src.replace(/\r\n?/g, "\n").split("\n"));
}

function blocks(lines: readonly string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if (!line.trim()) {
      i++;
    } else if ((m = FENCE.exec(line))) {
      // An unclosed fence runs to the end, as in CommonMark.
      const indent = m[1]!.length;
      const fence = m[2]!;
      const close = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
      const body: string[] = [];
      for (i++; i < lines.length && !close.test(lines[i]!); i++) body.push(lines[i]!.slice(Math.min(indent, indentOf(lines[i]!))));
      i++;
      out.push({ kind: "code", lang: m[3]!, text: body.join("\n") });
    } else if ((m = HEADING.exec(line))) {
      out.push({ kind: "heading", level: m[1]!.length, text: m[2] ?? "" });
      i++;
    } else if (QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) body.push(lines[i]!.replace(QUOTE, ""));
      out.push({ kind: "quote", blocks: blocks(body) });
    } else if ((m = ITEM.exec(line))) {
      const ordered = m[3] !== undefined;
      const items: Block[][] = [];
      for (let im: RegExpExecArray | null = m; im && (im[3] !== undefined) === ordered; im = i < lines.length ? ITEM.exec(lines[i]!) : null) {
        // Item text starts after the marker and its spaces; more than 4 spaces is code-like, keep 1.
        const gap = im[5]?.length ?? 0;
        const width = im[0].length - gap + (gap === 0 || gap > 4 ? 1 : gap);
        const body = [lines[i]!.slice(width)];
        let blank = false;
        for (i++; i < lines.length; i++) {
          const l = lines[i]!;
          if (!l.trim()) {
            body.push("");
            blank = true;
          } else if (indentOf(l) >= width) {
            body.push(l.slice(width));
            blank = false;
          } else if (!blank && !ITEM.test(l) && !interrupts(l)) {
            // A lazy continuation line of the item's last paragraph.
            body.push(l.trimStart());
          } else break;
        }
        items.push(blocks(body));
      }
      out.push({ kind: "list", ordered, start: ordered ? Number(m[3]) : 1, items });
    } else {
      const body: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && (body.length === 0 || !interrupts(lines[i]!)); i++) body.push(lines[i]!.trim());
      out.push({ kind: "p", text: body.join("\n") });
    }
  }
  return out;
}

/**
 * A one-line summary of a markdown text, for an untitled note's title: its first line of text,
 * without the block syntax around it (list marker, heading hashes, quote marks, code fences).
 */
export function summaryLine(src: string): string {
  const first = (bs: readonly Block[]): string | undefined => {
    for (const b of bs) {
      const s = b.kind === "quote" ? first(b.blocks) : b.kind === "list" ? b.items.map(first).find((x) => x) : b.text.split("\n", 1)[0]!.trim();
      if (s) return s;
    }
    return undefined;
  };
  return first(blockMarkdown(src)) ?? "";
}
