import crypto from "crypto";
import { getDb, saveDb } from "@/app/lib/db";
import { jsonResponse, handleCors } from "@/app/lib/cors";
import { requireAdmin } from "@/app/lib/auth";

export async function OPTIONS(req) {
  return handleCors(req);
}

export async function GET(req) {
  const denied = requireAdmin(req, jsonResponse);
  if (denied) return denied;
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");

    let orders = [...(db.orders || [])];

    // Sort newest first
    orders.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    if (status && status !== "all") {
      orders = orders.filter((o) => o.status === status);
    }

    return jsonResponse({
      success: true,
      orders,
      total: orders.length,
      counts: {
        all: db.orders?.length || 0,
        pending: db.orders?.filter((o) => o.status === "pending").length || 0,
        preparing: db.orders?.filter((o) => o.status === "preparing").length || 0,
        on_the_way: db.orders?.filter((o) => o.status === "on_the_way").length || 0,
        delivered: db.orders?.filter((o) => o.status === "delivered").length || 0,
        cancelled: db.orders?.filter((o) => o.status === "cancelled").length || 0,
      },
    });
  } catch (error) {
    return jsonResponse({ success: false, error: "Server error" }, 500);
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const db = await getDb();

    if (!body.items || !Array.isArray(body.items) || body.items.length === 0) {
      return jsonResponse({ success: false, error: "Cart is empty" }, 400);
    }

    if (body.items.length > 50) {
      return jsonResponse({ success: false, error: "Too many items" }, 400);
    }

    // Prices are computed on the server: client subtotal/tax/total are ignored.
    const settings = db.settings || {};
    const taxRate = Number(settings.taxRate ?? 0.05);
    let deliveryFee = Number(settings.deliveryFee ?? 30);

    const catalog = [
      ...(db.items || []).map((i) => ({
        id: String(i.id),
        floor: Math.min(
          ...[i.price, ...Object.values(i.priceBySize || {})]
            .map(Number)
            .filter((n) => Number.isFinite(n) && n > 0)
        ),
      })),
      ...(db.offers || []).map((o) => ({ id: String(o.id), floor: Number(o.price) || 0 })),
    ];

    const orderItems = [];
    let subtotal = 0;
    for (const item of body.items) {
      const quantity = Math.floor(Number(item.quantity) || 1);
      const unit = Number(item.price ?? item.priceWithAddonOnesItem);
      if (quantity < 1 || quantity > 99 || !Number.isFinite(unit) || unit <= 0) {
        return jsonResponse({ success: false, error: "Invalid item in cart" }, 400);
      }
      // Cart ids look like "<menuId>-<size>-<addons>": match the known menu/offer id
      const itemId = String(item.id || "");
      const match = catalog
        .filter((c) => itemId === c.id || itemId.startsWith(c.id + "-"))
        .sort((x, y) => y.id.length - x.id.length)[0];
      if (!match) {
        return jsonResponse({ success: false, error: `Unknown item: ${itemId}` }, 400);
      }
      // A discounted item can't cost less than half of its cheapest listed price
      if (Number.isFinite(match.floor) && unit < match.floor * 0.5) {
        return jsonResponse({ success: false, error: "Invalid item price" }, 400);
      }
      subtotal += unit * quantity;
      orderItems.push({
        id: item.id,
        name: String(item.name || "").slice(0, 120),
        size: item.size || null,
        price: unit,
        quantity,
        addons: Array.isArray(item.addons) ? item.addons : [],
      });
    }

    let tax = subtotal * taxRate;
    let discount = null;
    let discountToSubtract = 0;
    const promoCode = String(body.promoCode || "").trim().toUpperCase();
    if (promoCode) {
      const promo = (db.promoCodes || []).find((p) => p.code === promoCode && p.active !== false);
      if (!promo) {
        return jsonResponse({ success: false, error: "Promo code is not valid" }, 400);
      }
      if (subtotal < (Number(promo.minOrder) || 0)) {
        return jsonResponse(
          { success: false, error: `Minimum order for this code is ${promo.minOrder} EGP` },
          400
        );
      }
      const before = subtotal + deliveryFee + tax;
      let amount = 0;
      if (promo.type === "delivery") {
        amount = deliveryFee;
        deliveryFee = 0;
      } else if (promo.type === "fixed") {
        amount = Math.min(before, Number(promo.value) || 0);
      } else {
        amount = before * ((Number(promo.value) || Number(promo.discountPercentage) || 0) / 100);
      }
      discount = { code: promo.code, amount: Math.round(amount * 100) / 100 };
      if (promo.type !== "delivery") discountToSubtract = discount.amount; // delivery promo already zeroed the fee
    }

    const round2 = (n) => Math.round(n * 100) / 100;
    subtotal = round2(subtotal);
    tax = round2(tax);
    const total = round2(subtotal + deliveryFee + tax - discountToSubtract);

    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const orderId = `ORD-${dateStr}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const newOrder = {
      id: orderId,
      createdAt: new Date().toISOString(),
      customer: {
        name: String(body.customer?.name || body.name || "عميل غير معروف").slice(0, 100),
        phone: String(body.customer?.phone || body.phone || "").slice(0, 30),
        city: String(body.customer?.city || body.city || "Cairo").slice(0, 100),
        street: String(body.customer?.street || body.street || "").slice(0, 200),
        building: String(body.customer?.building || body.building || "").slice(0, 50),
        floor: String(body.customer?.floor || body.floor || "").slice(0, 50),
        apartment: String(body.customer?.apartment || body.apartment || "").slice(0, 50),
        notes: String(body.customer?.notes || body.notes || "").slice(0, 500),
      },
      items: orderItems,
      subtotal,
      deliveryFee,
      tax,
      discount,
      total,
      paymentMethod: body.paymentMethod === "card" ? "card" : "cash",
      status: "pending", // Always start as pending
    };

    db.orders = db.orders || [];
    db.orders.unshift(newOrder);
    await saveDb(db);

    return jsonResponse({ success: true, order: newOrder }, 201);
  } catch (error) {
    return jsonResponse({ success: false, error: "Server error" }, 500);
  }
}

