// Pure helpers for Design-section previews.

/** All #rrggbb hex codes in the text, in order. */
export function hexCodes(text: string): string[] {
  return text.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
}

/**
 * Font names from a Typography item's title, e.g. "Typography: Inter / Fira Code".
 * Undefined when the title is not a Typography title.
 */
export function typographyFonts(title: string): string[] | undefined {
  const m = /^typography\b[\s:\-–—]*(.*)$/i.exec(title.trim());
  if (!m) return undefined;
  return m[1]
    .split(/[,/+&]|\band\b/)
    .map((s) => s.replace(/["'`]/g, "").trim())
    .filter(Boolean);
}

/** A CSS font-family value previewing the given fonts with a system fallback. */
export function fontStack(fonts: string[]): string {
  return [...fonts.map((f) => `"${f.replace(/["\\]/g, "")}"`), "system-ui", "sans-serif"].join(", ");
}
