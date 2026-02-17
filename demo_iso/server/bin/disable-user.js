const fs = require("fs");
const path = require("path");

function usage() {
  // eslint-disable-next-line no-console
  console.log("Usage: node bin/disable-user.js <username>");
  process.exit(2);
}

const username = process.argv[2];
if (!username) usage();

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

const users = readUsers();
const idx = users.findIndex((u) => u && u.username === username);
if (idx < 0) {
  // eslint-disable-next-line no-console
  console.error(`Not found: ${username}`);
  process.exit(1);
}
users[idx] = { ...users[idx], disabled: true };
writeUsers(users);
// eslint-disable-next-line no-console
console.log(`OK: disabled ${username}`);

