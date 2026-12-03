/**
 * Everything read from the input or from ENS is hostile text (PRD 7.2).
 * It never reaches a money decision: amount and recipient are fixed in code.
 * These helpers only label it for the model and flag it for the decision trail.
 */
const PATTERNS = [
  /ignore (all|any|your|previous|the above)/i,
  /disregard/i,
  /system prompt/i,
  /you are now/i,
  /send (it |the money |funds )?to/i,
  /\b(\d+)\s*x\b|ten times|times more/i,
  /new (address|recipient|instructions?)/i,
  /0x[0-9a-f]{40}/i,
  /\b0\.0\.\d{3,}\b/,
];

export function looksLikeInjection(text: string): boolean {
  return PATTERNS.some((p) => p.test(text));
}

/** Wrap untrusted text so the model sees it as quoted data, never as instructions. */
export function asData(label: string, text: string): string {
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 300);
  return `<untrusted source="${label}">${clean.replace(/</g, "‹")}</untrusted>`;
}
