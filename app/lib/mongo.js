import { MongoClient } from "mongodb";

// One document per record in these collections (keyed by the given field).
const COLLECTIONS = {
  users: "id",
  categories: "id",
  items: "id",
  orders: "id",
  offers: "id",
  promoCodes: "code",
};

// Snapshot of what was loaded, so saveDb only writes what changed.
const snapshots = new WeakMap();

let clientPromise;
function getClient() {
  if (!clientPromise) {
    clientPromise = new MongoClient(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000,
    })
      .connect()
      .catch((err) => {
        clientPromise = undefined;
        throw err;
      });
  }
  return clientPromise;
}

async function database() {
  const client = await getClient();
  return client.db(process.env.MONGODB_DB || "pizza_lab");
}

function strip(doc) {
  const { _id, ...rest } = doc;
  return rest;
}

export async function mongoGetDb(seed) {
  const db = await database();

  const meta = db.collection("meta");
  if (!(await meta.findOne({ _id: "seeded" }))) {
    // First run: load the seed data once (safe against concurrent first requests)
    try {
      await meta.insertOne({ _id: "seeded", at: new Date() });
      for (const [name, key] of Object.entries(COLLECTIONS)) {
        const docs = (seed[name] || []).map((d) => ({ _id: String(d[key]), ...d }));
        if (docs.length) await db.collection(name).insertMany(docs, { ordered: false });
      }
      await db
        .collection("settings")
        .updateOne({ _id: "settings" }, { $set: { value: seed.settings } }, { upsert: true });
    } catch (err) {
      if (err.code !== 11000) throw err; // duplicate key = another request seeded first
    }
  }

  const data = {};
  const snap = { settings: null };
  for (const [name, key] of Object.entries(COLLECTIONS)) {
    const docs = await db.collection(name).find({}).toArray();
    // newest-first collections keep their stored order via natural order of insertion;
    // orders/items/offers are re-sorted by the routes where needed.
    data[name] = docs.map(strip);
    snap[name] = new Map(docs.map((d) => [String(d._id), JSON.stringify(strip(d))]));
  }
  const settingsDoc = await db.collection("settings").findOne({ _id: "settings" });
  data.settings = settingsDoc?.value || seed.settings;
  snap.settings = JSON.stringify(data.settings);
  snapshots.set(data, snap);
  return data;
}

export async function mongoSaveDb(data) {
  const db = await database();
  const snap = snapshots.get(data) || {};

  for (const [name, key] of Object.entries(COLLECTIONS)) {
    const col = db.collection(name);
    const before = snap[name] || new Map();
    const ops = [];
    const seen = new Set();
    for (const doc of data[name] || []) {
      const id = String(doc[key]);
      seen.add(id);
      const json = JSON.stringify(doc);
      if (before.get(id) !== json) {
        ops.push({ replaceOne: { filter: { _id: id }, replacement: { _id: id, ...doc }, upsert: true } });
      }
    }
    for (const id of before.keys()) {
      if (!seen.has(id)) ops.push({ deleteOne: { filter: { _id: id } } });
    }
    if (ops.length) await col.bulkWrite(ops, { ordered: false });
  }

  if (JSON.stringify(data.settings) !== snap.settings) {
    await db
      .collection("settings")
      .updateOne({ _id: "settings" }, { $set: { value: data.settings } }, { upsert: true });
  }

  // Refresh the snapshot so a second save on the same object only writes new changes
  snapshots.delete(data);
  return data;
}
