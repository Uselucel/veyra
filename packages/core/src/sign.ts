import { recoverMessageAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { signingPayload } from "./canonical";
import { VerifiedResultSchema, type UnsignedResult, type VerifiedResult } from "./schema";
import { VeyraError } from "./errors";

/** Lucel's side: sign a result with the verifier key (EIP-191 over the canonical form). */
export async function signResult(privateKey: Hex, unsigned: UnsignedResult): Promise<VerifiedResult> {
  const account = privateKeyToAccount(privateKey);
  const signature = await account.signMessage({ message: signingPayload(unsigned as Record<string, unknown>) });
  return { ...unsigned, signature };
}

/**
 * Veyra's side: parse strictly, then check the signature against the verifier
 * address resolved from `verifier.veyra.eth`. Throws INVALID_INPUT on anything off.
 */
export async function verifyResult(input: unknown, verifierAddress: Address): Promise<VerifiedResult> {
  const parsed = VerifiedResultSchema.safeParse(input);
  if (!parsed.success) {
    throw new VeyraError("INVALID_INPUT", "The result does not match veyra.verified-result/v1.", {
      issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`),
    });
  }
  const result = parsed.data;
  let signer: Address;
  try {
    signer = await recoverMessageAddress({
      message: signingPayload(result as unknown as Record<string, unknown>),
      signature: result.signature as Hex,
    });
  } catch {
    throw new VeyraError("INVALID_INPUT", "The signature could not be read.");
  }
  if (signer.toLowerCase() !== verifierAddress.toLowerCase()) {
    throw new VeyraError("INVALID_INPUT", "The result was not signed by the verifier.", { signer });
  }
  return result;
}

export function assertFresh(result: VerifiedResult, now: Date, replayWindowSec: number): void {
  const signedAt = Date.parse(result.verifiedAt);
  const ageSec = (now.getTime() - signedAt) / 1000;
  if (ageSec > replayWindowSec) {
    throw new VeyraError("STALE_INPUT", "The result was signed outside the replay window.", { ageSec, replayWindowSec });
  }
  if (ageSec < -60) {
    throw new VeyraError("INVALID_INPUT", "The result is dated in the future.", { ageSec });
  }
}
