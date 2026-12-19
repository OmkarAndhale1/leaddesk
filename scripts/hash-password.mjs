#!/usr/bin/env node
/**
 * CLI utility to generate an ADMIN_PASSWORD_HASH using the exact same scrypt
 * parameters and format as src/lib/password.ts.
 *
 * Usage (interactive prompt, hides input in a TTY):
 *   npm run hash:password
 *
 * Usage (piped from stdin):
 *   echo "YourStrongPassword" | npm run hash:password
 */
import { randomBytes, scrypt } from "node:crypto";
import readline from "node:readline";

const SCRYPT_SCHEME = "scrypt";
const HASH_DELIMITER = ":";
const N = 16384;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

function hashPassword(password) {
  const salt = randomBytes(SALT_BYTES);
  const maxmem = 128 * N * R * P * 2;
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P, maxmem }, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(
        [
          SCRYPT_SCHEME,
          String(N),
          String(R),
          String(P),
          salt.toString("hex"),
          derived.toString("hex"),
        ].join(HASH_DELIMITER)
      );
    });
  });
}

async function readPassword() {
  if (!process.stdin.isTTY) {
    let data = "";
    for await (const chunk of process.stdin) {
      data += chunk;
    }
    return data.replace(/\r?\n$/, "");
  }

  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    process.stdout.write("Enter admin password (input hidden): ");
    rl._writeToOutput = function writeMuted(stringToWrite) {
      if (stringToWrite === "\n" || stringToWrite === "\r\n" || stringToWrite === "\r") {
        process.stdout.write("\n");
      }
    };

    rl.question("", (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

const password = await readPassword();
if (!password || password.length < 10) {
  console.error("Error: Admin password must be at least 10 characters long.");
  process.exit(1);
}
if (password.length > 256) {
  console.error("Error: Admin password must be 256 characters or fewer.");
  process.exit(1);
}

const hash = await hashPassword(password);
console.log(hash);
