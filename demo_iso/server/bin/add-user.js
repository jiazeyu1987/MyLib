const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function usage() {
  // eslint-disable-next-line no-console
  console.log(
    [
      "Usage:",
      "  node bin/add-user.js <username> <password> <roles_csv> <tenants_csv_or_asterisk>",
      "",
      "Examples:",
      '  node bin/add-user.js alice "P@ssw0rd" ra_manager,qa_manager "*"',
      '  node bin/add-user.js bob "P@ssw0rd" engineer tenant_a,tenant_b',
      "",
      "Notes:",
      "- Updates demo_iso/server/users.json (creates it if missing).",
      "- Password stored as password_scrypt (scrypt)."
    ].join("\n")
  );
  process.exit(2);
}

const username = process.argv[2];
const password = process.argv[3];
const rolesCsv = process.argv[4];
const tenantsCsv = process.argv[5];
if (!username || !password || !rolesCsv || !tenantsCsv) usage();

const roles = rolesCsv
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
if (roles.length === 0) usage();

const allowedTenants = tenantsCsv.trim() === "*"
  ? ["*"]
  : tenantsCsv
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
if (allowedTenants.length === 0) usage();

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
const record = {
  username,
  password_scrypt: scryptHash(password),
  display_name: username,
  roles,
  allowed_tenants: allowedTenants,
  disabled: false
};

if (idx >= 0) users[idx] = { ...users[idx], ...record, disabled: users[idx]?.disabled === true ? true : false };
else users.push(record);

writeUsers(users);
// eslint-disable-next-line no-console
console.log(`OK: user=${username} roles=${roles.join(",")} tenants=${allowedTenants.join(",")}`);
