import type { Eol, TextInfo } from "../types/ops.ts";

export interface SplitText {
  lines: string[];
  info: TextInfo;
}

/** Split on LF or CRLF. A final newline does not create an extra empty line. */
export function splitText(text: string): SplitText {
  if (text.length === 0) return { lines: [], info: { lines: 0, eol: "none", finalNewline: false } };
  let lf = 0;
  let crlf = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++;
    else lf++;
  }
  const lines = text.split(/\r?\n/);
  const finalNewline = lines.length > 1 && lines[lines.length - 1] === "";
  if (finalNewline) lines.pop();
  const eol: Eol = lf && crlf ? "mixed" : crlf ? "crlf" : lf ? "lf" : "none";
  return { lines, info: { lines: lines.length, eol, finalNewline } };
}
