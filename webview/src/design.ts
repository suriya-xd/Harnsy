// Pure helpers for Design-section previews.

/** All #rrggbb hex codes in the text, in order. */
export function hexCodes(text: string): string[] {
  return text.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
}

// Capitalised words that label a role rather than name a font.
const NOT_FONTS = new Set(["Use", "Using", "Headings", "Heading", "Headers", "Body", "Code", "Text", "UI", "Primary", "Secondary", "Display", "For", "With", "And"]);

/** Font-like names in free text: quoted names, else the leading run of capitalised words in each segment. */
function fontNames(text: string): string[] {
  const names: string[] = [];
  for (const segment of text.split(/[,;/+&\n]|\band\b/)) {
    const quoted = /["'`]([^"'`]+)["'`]/.exec(segment);
    const part = quoted ? quoted[1] : segment.slice(segment.lastIndexOf(":") + 1);
    const words = part.trim().split(/\s+/);
    while (words.length && NOT_FONTS.has(words[0])) words.shift();
    const run: string[] = [];
    for (const w of words) {
      if (!/^[A-Z0-9][\w-]*$/.test(w) || (run.length && NOT_FONTS.has(w) && w !== "Display")) break;
      run.push(w);
    }
    const name = quoted ? quoted[1].trim() : run.join(" ");
    if (name && !names.includes(name)) names.push(name);
  }
  return names.slice(0, 6);
}

/**
 * Font names for a Typography item: from the title ("Typography: Inter / Fira Code"),
 * falling back to the detail when the title names none. Undefined for non-Typography titles.
 */
export function typographyFonts(title: string, detail = ""): string[] | undefined {
  const m = /^typography\b[\s:\-–—]*(.*)$/i.exec(title.trim());
  if (!m) return undefined;
  const fromTitle = fontNames(m[1]);
  return fromTitle.length ? fromTitle : fontNames(detail);
}

/** A CSS font-family value previewing the given fonts with a system fallback. */
export function fontStack(fonts: string[]): string {
  return [...fonts.map((f) => `"${f.replace(/["\\]/g, "")}"`), "system-ui", "sans-serif"].join(", ");
}
