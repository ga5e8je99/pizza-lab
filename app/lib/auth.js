import crypto from "crypto";

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function isHashed(stored) {
  return typeof stored === "string" && stored.startsWith("scrypt$");
}

export function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  if (!isHashed(stored)) {
    // Legacy plain-text record: compare safely, caller should re-hash on success.
    return safeEqual(password, stored);
  }
  const [, salt, hash] = stored.split("$");
  const candidate = crypto.scryptSync(password, salt, 64).toString("hex");
  return safeEqual(candidate, hash);
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function newToken() {
  return {
    token: "pizza_" + crypto.randomBytes(32).toString("hex"),
    tokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
  };
}

export function findUserByToken(db, token) {
  if (!token) return null;
  const user = (db.users || []).find((u) => u.token && safeEqual(u.token, token));
  if (!user) return null;
  if (user.tokenExpiresAt && new Date(user.tokenExpiresAt) < new Date()) return null;
  return user;
}

export function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone || "",
    address: user.address || "",
    createdAt: user.createdAt,
  };
}

// Admin protection: requests must send the admin PIN in the x-admin-pin header.
// The PIN comes from the ADMIN_PIN environment variable (see .env.example).
// Returns null when allowed, or a Response to return immediately.
export function requireAdmin(req, jsonResponse) {
  const expected = process.env.ADMIN_PIN;
  if (!expected) {
    return jsonResponse(
      { success: false, error: "ADMIN_PIN is not configured on the server." },
      503
    );
  }
  const given = req.headers.get("x-admin-pin") || "";
  if (!safeEqual(given, expected)) {
    return jsonResponse({ success: false, error: "Unauthorized" }, 401);
  }
  return null;
}
