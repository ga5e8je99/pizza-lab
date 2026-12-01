import { getDb, saveDb } from "@/app/lib/db";
import { jsonResponse, handleCors } from "@/app/lib/cors";
import { hashPassword, isHashed, verifyPassword, newToken, publicUser } from "@/app/lib/auth";

export async function OPTIONS(req) {
  return handleCors(req);
}

export async function POST(req) {
  try {
    const body = await req.json();
    const { email, password } = body;

    if (!email || !password) {
      return jsonResponse(
        { success: false, error: "Please enter your email and password." },
        400
      );
    }

    const cleanEmail = email.toLowerCase().trim();
    const db = await getDb();
    db.users = db.users || [];

    const user = db.users.find((u) => (u.email || "").toLowerCase() === cleanEmail);

    // Same message for unknown email and wrong password (no account enumeration)
    if (!user || !verifyPassword(password, user.password)) {
      return jsonResponse(
        { success: false, error: "Invalid email or password." },
        401
      );
    }

    // Upgrade legacy plain-text passwords on successful login
    if (!isHashed(user.password)) {
      user.password = hashPassword(password);
    }

    const { token, tokenExpiresAt } = newToken();
    user.token = token;
    user.tokenExpiresAt = tokenExpiresAt;
    await saveDb(db);

    const safeUser = publicUser(user);

    return jsonResponse({
      success: true,
      message: "Login successful",
      token,
      user: safeUser,
    });
  } catch (error) {
    return jsonResponse({ success: false, error: "Server error" }, 500);
  }
}
