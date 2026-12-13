import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Short readable ID such as `p_k3x9q2m1`. */
export function newId(prefix: string, length = 8): string {
  const bytes = randomBytes(length);
  let id = "";
  for (const b of bytes) id += ALPHABET[b % ALPHABET.length];
  return `${prefix}_${id}`;
}

export function newToken(): string {
  return randomBytes(18).toString("base64url");
}
