// Detection only feeds the decision trail. Nothing here gates money.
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

export function asData(label: string, text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 300);
  return `<untrusted source="${label}">${clean.replace(/</g, "‹")}</untrusted>`;
}
