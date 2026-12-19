import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";

/**
 * Password hashing and opaque session token utilities using Node.js native
 * `node:crypto` (no external dependency).
 *
 * Stored password hash format (colon-delimited to avoid `$` variable
 * expansion in `.env` loaders such as Next.js `@next/env`, Docker, and shells):
 *   scrypt:<N>:<r>:<p>:<saltHex>:<derivedKeyHex>
 *
 * Legacy `scrypt$<N>$<r>$<p>$<saltHex>$<derivedKeyHex>` hashes remain safely
 * verifiable for backward compatibility with identical parameter and memory
 * guards. Mixed delimiters are always rejected.
 *
 * Defaults follow OWASP recommendations for scrypt while staying responsive
 * on serverless Node.js runtimes (N=16384, r=8, p=1, keylen=64, 16-byte salt).
 */
const SCRYPT_SCHEME = "scrypt";
const HASH_DELIMITER = ":";
const LEGACY_HASH_DELIMITER = "$";
const DEFAULT_N = 16384;
const DEFAULT_R = 8;
const DEFAULT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

// Bounded parameter guards to prevent memory/CPU DoS from malformed or
// tampered hash strings on serverless runtimes (max derived working set: 64 MB,
// explicit maxmem cap: 128 MB).
const MAX_N = 65536; // 2^16
const MAX_R = 8;
const MAX_P = 1;
const MAX_KEY_BYTES = 128;
const MAX_MEMORY_BYTES = 128 * 1024 * 1024; // 128 MB hard ceiling

function deriveKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  params: { N: number; r: number; p: number }
): Promise<Buffer> {
  // OpenSSL requires maxmem > 128 * N * r * p. Compute needed memory and fail
  // closed if it exceeds our explicit serverless memory ceiling.
  const requiredMem = 128 * params.N * params.r * params.p;
  const maxmem = requiredMem * 2;
  if (maxmem > MAX_MEMORY_BYTES) {
    return Promise.reject(
      new Error("scrypt parameters exceed maximum allowed memory.")
    );
  }
  return new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      keyLength,
      { N: params.N, r: params.r, p: params.p, maxmem },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      }
    );
  });
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0;
}

/**
 * Checks whether a stored password hash string starts with a supported scrypt
 * scheme delimiter (`scrypt:` or legacy `scrypt$`). Does not log or reveal
 * the hash contents.
 */
export function isSupportedPasswordHashFormat(
  storedHash: string | undefined | null
): boolean {
  if (!storedHash) return false;
  const trimmed = storedHash.trim();
  return (
    trimmed.startsWith(`${SCRYPT_SCHEME}${HASH_DELIMITER}`) ||
    trimmed.startsWith(`${SCRYPT_SCHEME}${LEGACY_HASH_DELIMITER}`)
  );
}

/**
 * Hashes a plaintext password with a fresh cryptographically random salt using
 * the colon-delimited `scrypt:<N>:<r>:<p>:<saltHex>:<derivedKeyHex>` format.
 */
export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length > 256) {
    throw new Error("Password must be between 1 and 256 characters.");
  }

  const salt = randomBytes(SALT_BYTES);
  const derivedKey = await deriveKey(password, salt, KEY_LENGTH, {
    N: DEFAULT_N,
    r: DEFAULT_R,
    p: DEFAULT_P,
  });

  return [
    SCRYPT_SCHEME,
    String(DEFAULT_N),
    String(DEFAULT_R),
    String(DEFAULT_P),
    salt.toString("hex"),
    derivedKey.toString("hex"),
  ].join(HASH_DELIMITER);
}

/**
 * Verifies a plaintext password against a stored `scrypt:...` (or legacy
 * `scrypt$...`) hash using a constant-time comparison to prevent timing
 * side-channel attacks. Mixed delimiters are rejected.
 */
export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  if (!password || !storedHash || password.length > 256) {
    return false;
  }

  let delimiter: string;
  if (storedHash.startsWith(`${SCRYPT_SCHEME}${HASH_DELIMITER}`)) {
    delimiter = HASH_DELIMITER;
  } else if (storedHash.startsWith(`${SCRYPT_SCHEME}${LEGACY_HASH_DELIMITER}`)) {
    delimiter = LEGACY_HASH_DELIMITER;
  } else {
    return false;
  }

  const parts = storedHash.split(delimiter);
  if (parts.length !== 6) {
    return false;
  }

  const [scheme, nStr, rStr, pStr, saltHex, expectedHex] = parts;
  if (scheme !== SCRYPT_SCHEME) {
    return false;
  }

  if (
    !/^\d+$/.test(nStr) ||
    !/^\d+$/.test(rStr) ||
    !/^\d+$/.test(pStr)
  ) {
    return false;
  }

  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);

  if (
    !isPowerOfTwo(N) ||
    N > MAX_N ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > MAX_R ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > MAX_P
  ) {
    return false;
  }

  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(expectedHex)) {
    return false;
  }
  if (saltHex.length % 2 !== 0 || expectedHex.length % 2 !== 0) {
    return false;
  }

  const salt = Buffer.from(saltHex, "hex");
  const expectedKey = Buffer.from(expectedHex, "hex");
  if (salt.length < 8 || expectedKey.length < 16 || expectedKey.length > MAX_KEY_BYTES) {
    return false;
  }

  try {
    const derivedKey = await deriveKey(password, salt, expectedKey.length, {
      N,
      r,
      p,
    });
    if (derivedKey.length !== expectedKey.length) {
      return false;
    }
    return timingSafeEqual(derivedKey, expectedKey);
  } catch {
    return false;
  }
}

/**
 * Generates a cryptographically strong opaque token (base64url encoded).
 */
export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Computes a lowercase hex SHA-256 hash. Used for storing opaque session
 * tokens and optionally hashing client IP addresses.
 */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Constant-time UTF-8 string comparison (hashes both inputs first so length
 * differences do not leak timing information).
 */
export function safeEqualStrings(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a, "utf8").digest();
  const hashB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(hashA, hashB);
}
