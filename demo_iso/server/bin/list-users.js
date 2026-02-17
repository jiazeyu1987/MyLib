const fs = require("fs");
const path = require("path");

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

const users = readUsers();
for (const u of users) {
  if (!u || !u.username) continue;
  const roles = Array.isArray(u.roles) ? u.roles.join(",") : "";
  const tenants = Array.isArray(u.allowed_tenants) ? u.allowed_tenants.join(",") : "";
  const disabled = u.disabled === true ? "disabled" : "active";
  // eslint-disable-next-line no-console
  console.log(`${u.username}\t${disabled}\troles=${roles}\ttenants=${tenants}`);
}

