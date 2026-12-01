// Web Crypto primitives for Cloudflare Workers runtime (zero Node-only crypto deps).

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomToken(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function createId(prefix?: string): string {
  const raw = crypto.randomUUID().replace(/-/g, "");
  return prefix ? `${prefix}_${raw}` : raw;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return toBase64Url(new Uint8Array(digest));
}

// Constant-time string comparison using SHA-256 digests so lengths never leak timing.
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const ba = new Uint8Array(da);
  const bb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i]! ^ bb[i]!;
  }
  return diff === 0;
}

// PBKDF2-SHA256 password hashing (100k iterations, compatible with Workers CPU limits).
export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    baseKey,
    256,
  );
  return `pbkdf2_sha256$100000$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number(parts[1]);
  const salt = fromBase64Url(parts[2]!);
  const expected = parts[3]!;
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    baseKey,
    256,
  );
  const actual = toBase64Url(new Uint8Array(bits));
  return timingSafeEqual(actual, expected);
}

// Per-workspace AES-256-GCM envelope encryption.
async function importAesKey(rawBytes: Uint8Array): Promise<CryptoKey> {
  // Normalize arbitrary secret strings into an exact 32-byte AES-256 key if needed.
  const keyBytes =
    rawBytes.byteLength === 32
      ? rawBytes
      : new Uint8Array(await crypto.subtle.digest("SHA-256", rawBytes as BufferSource));
  return crypto.subtle.importKey("raw", keyBytes as BufferSource, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function aesGcmEncrypt(key: CryptoKey, plaintext: Uint8Array, aad: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    key,
    plaintext as BufferSource,
  );
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

async function aesGcmDecrypt(key: CryptoKey, packed: string, aad: string): Promise<Uint8Array> {
  const [ivPart, cipherPart] = packed.split(".");
  if (!ivPart || !cipherPart) {
    throw new Error("Malformed encrypted payload");
  }
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64Url(ivPart) as BufferSource,
      additionalData: encoder.encode(aad),
    },
    key,
    fromBase64Url(cipherPart) as BufferSource,
  );
  return new Uint8Array(plain);
}

export class EnvelopeVault {
  private readonly kekSecret: string;
  private readonly kekVersion: string;

  constructor(kekSecret: string, kekVersion = "v1") {
    if (!kekSecret || kekSecret.length < 16) {
      throw new Error("MASTER_KEK secret must be configured and at least 16 characters");
    }
    this.kekSecret = kekSecret;
    this.kekVersion = kekVersion;
  }

  private async getKek(): Promise<CryptoKey> {
    return importAesKey(encoder.encode(this.kekSecret));
  }

  // Generate a fresh per-workspace 32-byte DEK and wrap it with the Master KEK bound to workspaceId.
  async generateWrappedWorkspaceDek(workspaceId: string): Promise<{ wrappedDek: string; kekVersion: string }> {
    const rawDek = new Uint8Array(32);
    crypto.getRandomValues(rawDek);
    const kek = await this.getKek();
    const wrappedDek = await aesGcmEncrypt(kek, rawDek, `dek:${workspaceId}:${this.kekVersion}`);
    return { wrappedDek, kekVersion: this.kekVersion };
  }

  private async unwrapWorkspaceDek(workspaceId: string, wrappedDek: string, kekVersion: string): Promise<CryptoKey> {
    const kek = await this.getKek();
    const rawDek = await aesGcmDecrypt(kek, wrappedDek, `dek:${workspaceId}:${kekVersion}`);
    return importAesKey(rawDek);
  }

  async encryptForWorkspace(
    workspaceId: string,
    wrappedDek: string,
    kekVersion: string,
    plaintext: string,
    purpose: string,
  ): Promise<string> {
    const dek = await this.unwrapWorkspaceDek(workspaceId, wrappedDek, kekVersion);
    return aesGcmEncrypt(dek, encoder.encode(plaintext), `ws:${workspaceId}:${purpose}`);
  }

  async decryptForWorkspace(
    workspaceId: string,
    wrappedDek: string,
    kekVersion: string,
    ciphertext: string,
    purpose: string,
  ): Promise<string> {
    const dek = await this.unwrapWorkspaceDek(workspaceId, wrappedDek, kekVersion);
    const raw = await aesGcmDecrypt(dek, ciphertext, `ws:${workspaceId}:${purpose}`);
    return decoder.decode(raw);
  }
}

export async function signHmacToken(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyHmacToken(secret: string, payload: string, signature: string): Promise<boolean> {
  const expected = await signHmacToken(secret, payload);
  return timingSafeEqual(expected, signature);
}
