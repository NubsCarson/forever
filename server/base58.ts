const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALPHABET_MAP = new Map<string, number>();
for (let i = 0; i < ALPHABET.length; i += 1) {
  ALPHABET_MAP.set(ALPHABET[i], i);
}

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros += 1;
  }

  const digits: number[] = [0];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j += 1) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let out = "1".repeat(zeros);
  if (zeros < bytes.length) {
    for (let i = digits.length - 1; i >= 0; i -= 1) {
      out += ALPHABET[digits[i]];
    }
  }
  return out;
}

export function decodeBase58(input: string): Uint8Array {
  const clean = input.trim();
  if (clean.length === 0) {
    throw new Error("Empty Base58 string");
  }

  let zeros = 0;
  while (zeros < clean.length && clean[zeros] === "1") {
    zeros += 1;
  }

  const bytes: number[] = [0];
  for (let i = zeros; i < clean.length; i += 1) {
    const val = ALPHABET_MAP.get(clean[i]);
    if (val === undefined) {
      throw new Error(`Invalid Base58 character: ${clean[i]}`);
    }
    let carry = val;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const nonZero = zeros === clean.length ? [] : bytes.reverse();
  const out = new Uint8Array(zeros + nonZero.length);
  for (let i = 0; i < nonZero.length; i += 1) {
    out[zeros + i] = nonZero[i];
  }
  return out;
}

export function isValidSolanaPubkey(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) {
    return false;
  }
  try {
    return decodeBase58(value).length === 32;
  } catch {
    return false;
  }
}
