/**
 * Characters that must never appear in a stored or exported file name: control characters (C0 and DEL) and the
 * bidirectional-override / isolate characters that can disguise an extension (a right-to-left override can make "photo[RLO]gpj.exe" display as "photoexe.jpg").
 * Checked by code point (not by a regular expression) so the rule is explicit.
 */
export function isUnsafeNameChar(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0
  return c < 0x20 || c === 0x7f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)
}

export const hasUnsafeNameChars = (name: string): boolean => [...name].some(isUnsafeNameChar)
