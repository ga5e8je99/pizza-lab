import crypto from "crypto";
import { getDb, saveDb } from "@/app/lib/db";
import { jsonResponse, handleCors } from "@/app/lib/cors";
import { hashPassword, newToken, publicUser } from "@/app/lib/auth";

export async function OPTIONS(req) {
  return handleCors(req);
}

export async function POST(req) {
  try {
    const body = await req.json();
    const { name, email, password, phone, address } = body;

    if (!email || !password || !name) {
      return jsonResponse(
        { success: false, error: "Please provide name, email, and password." },
        400
      );
    }

    if (password.length < 6) {
      return jsonResponse(
        { success: false, error: "Password must be at least 6 characters long." },
        400
      );
    }

    const cleanEmail = email.toLowerCase().trim();
    const db = await getDb();
    db.users = db.users || [];

    const existingUser = db.users.find(
      (u) => u.email.toLowerCase() === cleanEmail
    );
    if (existingUser) {
      return jsonResponse(
        { success: false, error: "An account with this email already exists." },
        409
      );
    }

    const { token, tokenExpiresAt } = newToken();

    const newUser = {
      id: `usr-${crypto.randomUUID()}`,
      name: name.trim(),
      email: cleanEmail,
      password: hashPassword(password),
      phone: phone || "",
      address: address || "",
      token,
      tokenExpiresAt,
      createdAt: new Date().toISOString(),
    };

    db.users.push(newUser);
    await saveDb(db);

    const safeUser = publicUser(newUser);

    return jsonResponse(
      {
        success: true,
        message: "Registration successful",
        token,
        user: safeUser,
      },
      201
    );
  } catch (error) {
    return jsonResponse({ success: false, error: "Server error" }, 500);
  }
}
