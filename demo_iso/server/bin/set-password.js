const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function usage() {
  // eslint-disable-next-line no-console
  console.log("Usage: node bin/set-password.js <username> <password>");
  process.exit(2);
}

const username = process.argv[2];
const password = process.argv[3];
if (!username || !password) usage();

const usersPath = path.resolve(__dirname, "..", "users.json");

function readUsers() {
  try {
    const raw = fs.readFileSync(usersPath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeUsers(users) {
  const tmp = `${usersPath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(users, null, 2), "utf8");
  fs.renameSync(tmp, usersPath);
}

function scryptHash(pass) {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const keyLen = 32;
  const hash = crypto.scryptSync(pass, salt, keyLen, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

const users = readUsers();
const idx = users.findIndex((u) => u && u.username === username);
if (idx < 0) {
  // eslint-disable-next-line no-console
  console.error(`Not found: ${username}`);
  process.exit(1);
}

users[idx] = { ...users[idx], password_scrypt: scryptHash(password) };
delete users[idx].password;
writeUsers(users);
// eslint-disable-next-line no-console
console.log(`OK: password updated for ${username}`);

