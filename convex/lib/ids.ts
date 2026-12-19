const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // 32 chars, Crockford-like

export function generateShortId(prefix: "i" | "l" | "a"): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i++) {
    suffix += ID_ALPHABET[bytes[i]! % ID_ALPHABET.length];
  }
  return `${prefix}${suffix}`;
}

export function generateScopedId(prefix: "w" | "m"): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i++) {
    suffix += ID_ALPHABET[bytes[i]! % ID_ALPHABET.length];
  }
  return `${prefix}${suffix}`;
}

export function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return `lat_${hex}`;
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}
