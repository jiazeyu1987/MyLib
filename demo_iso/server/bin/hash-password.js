const crypto = require("crypto");

function usage() {
  // eslint-disable-next-line no-console
  console.log("Usage: node bin/hash-password.js <password>");
  process.exit(2);
}

const password = process.argv[2];
if (!password) usage();

const salt = crypto.randomBytes(16);
const N = 16384;
const r = 8;
const p = 1;
const keyLen = 32;

const hash = crypto.scryptSync(password, salt, keyLen, { N, r, p });
// eslint-disable-next-line no-console
console.log(`scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${hash.toString("hex")}`);

