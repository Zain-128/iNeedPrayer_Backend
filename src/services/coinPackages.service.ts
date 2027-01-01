import mongoose from "mongoose";
import { COINS_PACKAGES, type CoinPackageDef } from "../contants.js";
import { CoinPackage } from "../models/coinPackage.model.js";
import { CoinPurchase } from "../models/coins.model.js";
import { User } from "../models/user.model.js";

export type StoredCoinPackage = CoinPackageDef & { index: number; isActive: boolean };

const ADMIN_FIELDS = [
  "name", "label", "coins", "baseCoins", "bonusCoins", "priceCents", "tag",
  "positioning", "bonusText", "appStoreProductId", "googlePlayProductId",
  "stripeProductId", "stripePriceId", "isActive",
] as const;

let seeded = false;

/** The first time, copy the packages from the constants into the database. */
async function ensureSeeded() {
  if (seeded) return;
  const count = await CoinPackage.estimatedDocumentCount();
  if (count === 0) {
    await CoinPackage.insertMany(
      COINS_PACKAGES.map((p, i) => ({
        ...p,
        baseCoins: p.baseCoins ?? p.coins,
        bonusCoins: p.bonusCoins ?? 0,
        sortOrder: i,
        isActive: true,
      })),
      { ordered: false }
    ).catch(() => undefined); // another instance may have seeded first
  }
  seeded = true;
}

function toStored(d: Record<string, any>): StoredCoinPackage & { id: string } {
  return {
    id: String(d._id),
    index: d.sortOrder,
    isActive: d.isActive !== false,
    name: d.name ?? d.label ?? "",
    coins: d.coins,
    baseCoins: d.baseCoins ?? d.coins,
    bonusCoins: d.bonusCoins ?? 0,
    priceCents: d.priceCents,
    label: d.label ?? "",
    tag: d.tag ?? "",
    positioning: d.positioning ?? "",
    bonusText: d.bonusText ?? "",
    appStoreProductId: d.appStoreProductId ?? "",
    googlePlayProductId: d.googlePlayProductId ?? "",
    stripeProductId: d.stripeProductId || undefined,
    stripePriceId: d.stripePriceId || undefined,
  };
}

/** Packages in sale order. `index` is the position the app sends when it buys one. */
export async function loadCoinPackages(opts: { activeOnly: boolean }): Promise<StoredCoinPackage[]> {
  await ensureSeeded();
  const docs = await CoinPackage.find(opts.activeOnly ? { isActive: true } : {})
    .sort({ sortOrder: 1 })
    .lean();
  return docs.map((d) => toStored(d as Record<string, any>));
}

export async function listCoinPackages() {
  const data = await loadCoinPackages({ activeOnly: false });
  return { data };
}

function bad(message: string) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function validateFields(body: Record<string, unknown>, creating: boolean) {
  if (creating) {
    if (typeof body.name !== "string" || !body.name.trim()) throw bad("name is required");
    if (!Number.isInteger(body.coins) || (body.coins as number) < 1) throw bad("coins must be a whole number of 1 or more");
    if (!Number.isInteger(body.priceCents) || (body.priceCents as number) < 0) throw bad("priceCents must be a whole number of 0 or more");
  }
  if (body.coins !== undefined && (!Number.isInteger(body.coins) || (body.coins as number) < 1)) {
    throw bad("coins must be a whole number of 1 or more");
  }
  if (body.priceCents !== undefined && (!Number.isInteger(body.priceCents) || (body.priceCents as number) < 0)) {
    throw bad("priceCents must be a whole number of 0 or more");
  }
}

export async function createCoinPackage(body: Record<string, unknown>) {
  await ensureSeeded();
  validateFields(body, true);
  const ids = [body.appStoreProductId, body.googlePlayProductId].filter((x): x is string => typeof x === "string" && !!x);
  if (ids.length) {
    const clash = await CoinPackage.exists({
      $or: [{ appStoreProductId: { $in: ids } }, { googlePlayProductId: { $in: ids } }],
    });
    if (clash) throw Object.assign(new Error("Another package already uses this store product ID"), { statusCode: 409 });
  }
  const last = await CoinPackage.findOne().sort({ sortOrder: -1 }).select("sortOrder").lean();
  const fields: Record<string, unknown> = {};
  for (const k of ADMIN_FIELDS) if (body[k] !== undefined) fields[k] = body[k];
  const payload: Record<string, unknown> = {
    ...fields,
    label: (fields.label as string) || `${fields.coins} Coins`,
    baseCoins: fields.baseCoins ?? fields.coins,
    sortOrder: (last?.sortOrder ?? -1) + 1,
  };
  const doc = await CoinPackage.create(payload as never);
  return toStored((doc as unknown as { toObject(): Record<string, any> }).toObject());
}

export async function updateCoinPackage(id: string, body: Record<string, unknown>) {
  if (!mongoose.isValidObjectId(id)) throw Object.assign(new Error("Invalid id"), { statusCode: 400 });
  validateFields(body, false);
  const update: Record<string, unknown> = {};
  for (const k of ADMIN_FIELDS) if (body[k] !== undefined) update[k] = body[k];
  if (Object.keys(update).length === 0) throw Object.assign(new Error("Nothing to update"), { statusCode: 400 });
  const doc = await CoinPackage.findByIdAndUpdate(id, update, { new: true, runValidators: true }).lean();
  if (!doc) throw Object.assign(new Error("Coin package not found"), { statusCode: 404 });
  return toStored(doc as Record<string, any>);
}

/** Purchases, newest first, with the buyer's name and email. */
export async function listCoinPurchases(query: Record<string, unknown>) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const filter: Record<string, unknown> = {};
  if (typeof query.status === "string" && query.status) filter.status = query.status;
  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const users = await User.find({ $or: [{ name: rx }, { email: rx }] }).distinct("_id");
    filter.$or = [{ packageLabel: rx }, { user: { $in: users } }];
  }
  const [total, rows] = await Promise.all([
    CoinPurchase.countDocuments(filter),
    CoinPurchase.find(filter)
      .populate("user", "name email avatar")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);
  return {
    data: rows.map((r) => {
      const u = r.user as unknown as { name?: string; email?: string; avatar?: string } | null;
      return {
        id: String(r._id),
        userName: u?.name ?? "",
        userEmail: u?.email ?? "",
        avatar: u?.avatar ?? "",
        packageLabel: r.packageLabel,
        coins: r.coins,
        amountCents: r.amountCents,
        amount: `$${(r.amountCents / 100).toFixed(2)}`,
        status: r.status,
        purchasedAt: r.createdAt,
      };
    }),
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
  };
}
