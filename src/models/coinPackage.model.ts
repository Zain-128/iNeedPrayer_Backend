import mongoose from "mongoose";

/** A coin package sold in the app. Position (sortOrder) never changes, so purchases by index stay correct. */
const coinPackageSchema = new mongoose.Schema(
  {
    sortOrder: { type: Number, required: true, unique: true, index: true },
    name: { type: String, default: "" },
    label: { type: String, default: "" },
    coins: { type: Number, required: true, min: 1 },
    baseCoins: { type: Number, default: 0 },
    bonusCoins: { type: Number, default: 0, min: 0 },
    priceCents: { type: Number, required: true, min: 0 },
    tag: { type: String, default: "" },
    positioning: { type: String, default: "" },
    bonusText: { type: String, default: "" },
    appStoreProductId: { type: String, default: "" },
    googlePlayProductId: { type: String, default: "" },
    stripeProductId: { type: String, default: "" },
    stripePriceId: { type: String, default: "" },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const CoinPackage = mongoose.model("CoinPackage", coinPackageSchema);
