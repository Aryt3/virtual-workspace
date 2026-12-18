/** Apple keyboards have ⌘ where every other keyboard has Ctrl. The shortcuts themselves accept either key. */
export const IS_MAC = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent);

/** A shortcut as this keyboard shows it: `shortcut("K")` is "⌘K" on a Mac and "Ctrl K" elsewhere. Never write ⌘ in a label by hand. */
export function shortcut(key: string): string {
  return IS_MAC ? `⌘${key}` : `Ctrl ${key}`;
}
