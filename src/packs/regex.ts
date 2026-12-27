// Helpers for building regular expression source from literal text.

/** Escapes one character for use outside a character class in a `u` flag pattern. */
function escapeChar(char: string): string {
  return /[\\^$.*+?()[\]{}|/]/.test(char) ? `\\${char}` : char;
}

/** Pattern source that matches the text exactly, case included. */
export function exactPattern(text: string): string {
  return [...text].map(escapeChar).join("");
}

/** The upper and lower case forms of a character that are a single code point each. */
function caseForms(char: string): string[] {
  const forms = new Set([char]);
  for (const form of [char.toLowerCase(), char.toUpperCase()]) {
    if ([...form].length === 1) forms.add(form);
  }
  return [...forms];
}

/**
 * Pattern source for literal text as SPEC 6.2 matches it: letters match in either case,
 * and a whitespace run matches zero or more whitespace characters.
 */
export function literalPattern(literal: string): string {
  let source = "";
  let inWhitespace = false;
  for (const char of literal) {
    if (/\s/.test(char)) {
      if (!inWhitespace) source += "\\s*";
      inWhitespace = true;
      continue;
    }
    inWhitespace = false;
    const forms = caseForms(char);
    source += forms.length > 1 ? `[${forms.join("")}]` : escapeChar(char);
  }
  return source;
}
