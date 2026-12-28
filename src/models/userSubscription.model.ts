import mongoose from "mongoose";

export type SubscriptionPaymentStatus = "Paid" | "Pending" | "Failed";
export type SubscriptionStatus = "Active" | "Expired" | "Cancelled" | "Superseded";
/** Who bills for it. Empty for rows made by an admin or before this was saved. */
export type SubscriptionProvider = "" | "stripe" | "apple" | "google";
export type SubscriptionTarget = "individual" | "community" | "church";

const userSubscriptionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    target: {
      type: String,
      enum: ["individual", "community", "church"],
      default: "individual",
      index: true,
    },
    church: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Church",
      default: null,
      index: true,
    },
    community: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Group",
      default: null,
      index: true,
    },
    plan: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubscriptionPlan",
      default: null,
    },
    planName: { type: String, default: "Monthly" },
    amountCents: { type: Number, default: 0, min: 0 },
    billing: { type: String, default: "Monthly" },
    startDate: { type: Date, default: () => new Date() },
    expiryDate: { type: Date, default: null },
    autoRenew: { type: Boolean, default: true },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    paymentStatus: {
      type: String,
      enum: ["Paid", "Pending", "Failed"],
      default: "Paid",
      index: true,
    },
    status: {
      type: String,
      enum: ["Active", "Expired", "Cancelled", "Superseded"],
      default: "Active",
      index: true,
    },
    transactionId: { type: String, default: "" },
    provider: { type: String, enum: ["", "stripe", "apple", "google"], default: "" },
    /** Stripe subscription id, Apple original transaction id or Google token. */
    providerSubscriptionId: { type: String, default: "" },
  },
  { timestamps: true }
);

userSubscriptionSchema.index({ status: 1, createdAt: -1 });
userSubscriptionSchema.index({ user: 1, target: 1, status: 1 });
// One store purchase can pay for one subscription only.
userSubscriptionSchema.index(
  { provider: 1, providerSubscriptionId: 1 },
  { unique: true, partialFilterExpression: { providerSubscriptionId: { $gt: "" } } }
);
userSubscriptionSchema.index({ church: 1, status: 1 });
userSubscriptionSchema.index({ community: 1, status: 1 });

/** Renewals can be reported a little late. */
const RENEWAL_GRACE_MS = 24 * 60 * 60 * 1000;

/** Matches subscriptions that are active and not past their expiry date. */
export const activeSubscriptionFilter = () => ({
  status: "Active" as const,
  $or: [
    { expiryDate: null },
    { expiryDate: { $gt: new Date(Date.now() - RENEWAL_GRACE_MS) } },
  ],
});

export const UserSubscription = mongoose.model(
  "UserSubscription",
  userSubscriptionSchema
);
