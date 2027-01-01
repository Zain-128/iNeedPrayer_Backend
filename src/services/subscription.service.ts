import mongoose from "mongoose";
import { AdminSettings } from "../models/adminSettings.model.js";
import { User } from "../models/user.model.js";
import {
  UserSubscription,
  activeSubscriptionFilter,
  type SubscriptionTarget,
} from "../models/userSubscription.model.js";
import { SubscriptionPlan } from "../models/subscriptionPlan.model.js";
import { Church } from "../models/church.model.js";
import { Group } from "../models/group.model.js";
import * as stripeService from "./stripe.service.js";
import { assertEntityManager } from "./wallet.service.js";
import {
  verifyAppleJws,
  verifyAppleSubscription,
  verifyAppleTransaction,
  verifyGoogleSubscription,
  type VerifySubscriptionResult,
} from "./iapVerify.service.js";

function httpError(message: string, statusCode: number) {
  const err = new Error(message);
  (err as Error & { statusCode?: number }).statusCode = statusCode;
  return err;
}

/** The church or group a plan is for. Only its managers may change its plan. */
async function resolveOwner(
  userId: string,
  target: SubscriptionTarget,
  opts: { churchId?: string; communityId?: string }
) {
  if (target === "individual") return {};

  const id = String((target === "church" ? opts.churchId : opts.communityId) ?? "");
  if (!mongoose.isValidObjectId(id)) {
    throw httpError(`${target === "church" ? "churchId" : "communityId"} is required`, 400);
  }

  await assertEntityManager(target === "church" ? "church" : "group", id, userId);
  return target === "church" ? { churchId: id } : { communityId: id };
}

export function normalizeTarget(raw?: string | null): SubscriptionTarget {
  const lower = String(raw ?? "").trim().toLowerCase();
  if (lower === "church" || lower === "churches") return "church";
  if (lower === "community" || lower === "communities" || lower === "group" || lower === "groups") {
    return "community";
  }
  return "individual";
}

// The nine plans the app shows (INeedPrayer/src/data/subscriptionPlans.ts).
// Used only when a target has no plans at all, and only the first time the server starts.
// After that, plans are changed from the admin dashboard and are never recreated by the server.
const DEFAULT_PLANS: Array<Record<string, unknown>> = [
  {
    name: "Starter",
    description: "Everything you need to pray together.",
    target: "individual",
    tier: "starter",
    badge: "",
    priceCents: 0,
    billingCycle: "Monthly",
    features: [
      "Prayer & praise posts",
      "Personal messaging",
      "Church discovery",
      "Join up to 2 groups",
      "Watch live streams",
      "Live stream chat",
    ],
    limits: { liveStreamEnabled: false, analyticsEnabled: false, prioritySupport: false },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "",
    googlePlayProductId: "",
  },
  {
    name: "Standard",
    description: "For prayer leaders and creators.",
    target: "individual",
    tier: "standard",
    badge: "",
    priceCents: 499,
    billingCycle: "Monthly",
    features: [
      "Everything in Starter",
      "Join unlimited groups",
      "Create up to 5 private groups",
      "Host live streams, 10 hours a month",
      "Live stream recording",
      "Replays kept for 30 days",
      "Download recordings",
      "Priority prayer requests",
      "Receive virtual gifts",
      "Advanced notifications",
    ],
    limits: { liveStreamEnabled: true, analyticsEnabled: false, prioritySupport: false },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "com.ineedprayer.sub.individual.standard",
    googlePlayProductId: "com.ineedprayer.sub.individual.standard",
  },
  {
    name: "Premium",
    description: "For creators who go live often.",
    target: "individual",
    tier: "premium",
    badge: "",
    priceCents: 999,
    billingCycle: "Monthly",
    features: [
      "Everything in Standard",
      "Create up to 15 private groups",
      "Host live streams, 30 hours a month",
      "Replays kept while you are subscribed",
      "Events & announcements",
      "Advanced analytics",
      "Priority support",
      "Early access to features",
    ],
    limits: { liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "com.ineedprayer.sub.individual.premium",
    googlePlayProductId: "com.ineedprayer.sub.individual.premium",
  },
  {
    name: "Starter",
    description: "The basics to run your group.",
    target: "community",
    tier: "starter",
    badge: "",
    priceCents: 0,
    billingCycle: "Monthly",
    features: [
      "Group posts & discussions",
      "Group messaging",
      "Member management",
      "Invite members",
      "Watch live streams",
    ],
    limits: { liveStreamEnabled: false, analyticsEnabled: false, prioritySupport: false },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "",
    googlePlayProductId: "",
  },
  {
    name: "Growth",
    description: "Go live and grow your group.",
    target: "community",
    tier: "growth",
    badge: "",
    priceCents: 999,
    billingCycle: "Monthly",
    features: [
      "Everything in Starter",
      "Host group live streams, 3 hours a month",
      "Live stream recording",
      "Replays kept for 6 months",
      "Download recordings",
      "Up to 2 additional administrators",
      "Receive virtual gifts",
      "Advanced events & announcements",
    ],
    limits: { liveStreamEnabled: true, analyticsEnabled: false, prioritySupport: false },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "com.ineedprayer.sub.community.growth",
    googlePlayProductId: "com.ineedprayer.sub.community.growth",
  },
  {
    name: "Pro",
    description: "For large and active groups.",
    target: "community",
    tier: "pro",
    badge: "",
    priceCents: 1999,
    billingCycle: "Monthly",
    features: [
      "Everything in Growth",
      "Host group live streams, 8 hours a month",
      "Replays kept while you are subscribed",
      "Up to 5 additional administrators",
      "Advanced moderation",
      "Group analytics",
      "Priority support",
    ],
    limits: { liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "com.ineedprayer.sub.community.pro",
    googlePlayProductId: "com.ineedprayer.sub.community.pro",
  },
  {
    name: "Starter",
    description: "Bring your church online.",
    target: "church",
    tier: "starter",
    badge: "",
    priceCents: 0,
    billingCycle: "Monthly",
    features: [
      "Church profile",
      "Church posts",
      "Congregation engagement",
      "Receive direct donations",
      "Watch live streams",
    ],
    limits: { liveStreamEnabled: false, analyticsEnabled: false, prioritySupport: false },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "",
    googlePlayProductId: "",
  },
  {
    name: "Growth",
    description: "Stream services and hold events.",
    target: "church",
    tier: "growth",
    badge: "",
    priceCents: 1999,
    billingCycle: "Monthly",
    features: [
      "Everything in Starter",
      "Church events",
      "Host church live streams, 5 hours a month",
      "Live stream recording",
      "Replays kept for 1 year",
      "Download recordings",
      "Up to 2 additional administrators",
      "Receive virtual gifts",
    ],
    limits: { liveStreamEnabled: true, analyticsEnabled: false, prioritySupport: false },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "com.ineedprayer.sub.church.growth",
    googlePlayProductId: "com.ineedprayer.sub.church.growth",
  },
  {
    name: "Pro",
    description: "For churches that stream every week.",
    target: "church",
    tier: "pro",
    badge: "",
    priceCents: 4999,
    billingCycle: "Monthly",
    features: [
      "Everything in Growth",
      "Host church live streams, 15 hours a month",
      "Replays kept while you are subscribed",
      "Up to 5 additional administrators",
      "Advanced church management",
      "Advanced moderation",
      "Church analytics",
      "Priority support",
    ],
    limits: { liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
    isActive: true,
    trialPeriodDays: 0,
    appStoreProductId: "com.ineedprayer.sub.church.pro",
    googlePlayProductId: "com.ineedprayer.sub.church.pro",
  },
];

const SEED_MARKER = "subscriptionPlansSeeded";

export async function ensureSubscriptionPlansSeed(): Promise<void> {
  // Once the server has looked at the plans, it never seeds again, even if an admin deletes them all.
  if (await AdminSettings.exists({ key: SEED_MARKER })) return;

  const [indivCount, commCount, churchCount] = await Promise.all([
    SubscriptionPlan.countDocuments({ target: "individual" }),
    SubscriptionPlan.countDocuments({ target: "community" }),
    SubscriptionPlan.countDocuments({ target: "church" }),
  ]);

  const toInsert: Array<Record<string, unknown>> = [];

  if (indivCount === 0) {
    toInsert.push(...DEFAULT_PLANS.filter((p) => p.target === "individual"));
  }
  if (commCount === 0) {
    toInsert.push(...DEFAULT_PLANS.filter((p) => p.target === "community"));
  }
  if (churchCount === 0) {
    toInsert.push(...DEFAULT_PLANS.filter((p) => p.target === "church"));
  }

  if (toInsert.length > 0) {
    await SubscriptionPlan.insertMany(toInsert);
    console.log(`[subscription] Seeded ${toInsert.length} subscription plans (indiv: ${indivCount}, comm: ${commCount}, church: ${churchCount})`);
  }
  await AdminSettings.updateOne(
    { key: SEED_MARKER },
    { key: SEED_MARKER, value: true, category: "system" },
    { upsert: true }
  );
}

export function formatPlan(p: any) {
  const target: SubscriptionTarget = (p.target as SubscriptionTarget) || "individual";
  return {
    id: p._id.toString(),
    _id: p._id.toString(),
    name: p.name,
    target,
    tier: p.tier || "starter",
    badge: p.badge || "",
    description: p.description || "",
    priceCents: p.priceCents,
    priceDisplay: `$${(p.priceCents / 100).toFixed(2)}`,
    billingCycle: p.billingCycle,
    features: p.features || [],
    limits: p.limits || {},
    isActive: p.isActive !== false,
    trialPeriodDays: p.trialPeriodDays ?? 0,
    subscribersCount: p.subscribersCount ?? 0,
    // Only the store IDs the admin set. A guessed ID could match another plan's product.
    appStoreProductId: p.appStoreProductId || "",
    googlePlayProductId: p.googlePlayProductId || "",
  };
}

export async function getActiveSubscriptionPlans(rawTarget?: string | null) {
  await ensureSubscriptionPlansSeed();

  const query: Record<string, unknown> = { isActive: true };
  if (rawTarget && rawTarget !== "all" && rawTarget !== "All") {
    query.target = normalizeTarget(rawTarget);
  }

  const allDocs = await SubscriptionPlan.find(query).sort({ priceCents: 1 }).lean();

  const formatted = allDocs.map(formatPlan);

  // Group by category so clients can consume either flat array or tabs
  const categorized = {
    individual: formatted.filter((p) => p.target === "individual"),
    community: formatted.filter((p) => p.target === "community"),
    church: formatted.filter((p) => p.target === "church"),
  };

  return {
    plans: formatted,
    categorized,
  };
}

export async function getSubscriptionStatus(
  userId: string,
  opts?: { target?: string; churchId?: string; communityId?: string }
) {
  const target = opts?.target ? normalizeTarget(opts.target) : "individual";

  const filter: Record<string, unknown> = activeSubscriptionFilter();

  if (target === "church" && opts?.churchId) {
    filter.target = "church";
    filter.church = opts.churchId;
  } else if (target === "community" && opts?.communityId) {
    filter.target = "community";
    filter.community = opts.communityId;
  } else {
    filter.target = "individual";
    filter.user = userId;
  }

  const activeSub = await UserSubscription.findOne(filter)
    .populate("plan")
    .populate("church", "name image")
    .populate("community", "name image")
    .sort({ createdAt: -1 })
    .lean();

  if (activeSub) {
    const plan = activeSub.plan as any;
    return {
      active: true,
      target: (activeSub as any).target || target,
      plan: plan?.name || activeSub.planName,
      planId: plan?._id?.toString() || null,
      tier: plan?.tier || "starter",
      badge: plan?.badge || "",
      billingCycle: activeSub.billing,
      amountCents: activeSub.amountCents,
      expiryDate: activeSub.expiryDate,
      autoRenew: activeSub.autoRenew,
      startDate: activeSub.startDate,
      church: (activeSub as any).church
        ? { id: (activeSub as any).church._id?.toString(), name: (activeSub as any).church.name }
        : null,
      community: (activeSub as any).community
        ? { id: (activeSub as any).community._id?.toString(), name: (activeSub as any).community.name }
        : null,
    };
  }

  return {
    active: false,
    target,
    plan: "none",
    planId: null,
    billingCycle: null,
    expiryDate: null,
    autoRenew: false,
  };
}

export async function createOrCheckoutSubscription(
  userId: string,
  opts: {
    planId: string;
    target?: string;
    churchId?: string;
    communityId?: string;
  }
) {
  const plan = await SubscriptionPlan.findById(opts.planId);
  if (!plan) {
    const err = new Error("Subscription plan not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (plan.priceCents <= 0) throw httpError("The free plan does not need a subscription", 400);

  const target: SubscriptionTarget = plan.target || normalizeTarget(opts.target);
  const owner = await resolveOwner(userId, target, opts);

  // Nothing is active until Stripe reports the payment (see handleCheckoutCompleted).
  return stripeService.createSubscriptionCheckout(userId, plan._id.toString(), owner);
}

export async function cancelSubscription(
  userId: string,
  opts?: { subscriptionId?: string; target?: string; churchId?: string; communityId?: string }
) {
  const filter: Record<string, unknown> = activeSubscriptionFilter();

  if (opts?.subscriptionId && mongoose.isValidObjectId(opts.subscriptionId)) {
    filter._id = opts.subscriptionId;
  } else if (opts?.target === "church" || opts?.target === "community") {
    const owner = await resolveOwner(userId, opts.target, opts);
    filter.target = opts.target;
    if (owner.churchId) filter.church = owner.churchId;
    if (owner.communityId) filter.community = owner.communityId;
  } else {
    filter.user = userId;
    filter.target = "individual";
  }

  const sub = await UserSubscription.findOne(filter).sort({ createdAt: -1 });
  if (!sub) throw httpError("Active subscription not found to cancel", 404);

  if (sub.user.toString() !== userId) {
    if (sub.target === "individual") {
      throw httpError("Active subscription not found to cancel", 404);
    }
    await resolveOwner(userId, sub.target, {
      churchId: sub.church?.toString(),
      communityId: sub.community?.toString(),
    });
  }

  // Only the store can stop its own billing.
  if (sub.provider === "apple" || sub.provider === "google") {
    throw httpError(
      `This plan is billed by ${
        sub.provider === "apple" ? "the App Store" : "Google Play"
      }. Please cancel it in your store subscription settings.`,
      409
    );
  }

  if (sub.provider === "stripe") {
    await stripeService.stopRenewal(sub.providerSubscriptionId);
  }

  // What was paid for stays usable until it runs out.
  const keepsAccess = Boolean(sub.expiryDate && sub.expiryDate > new Date());
  if (!keepsAccess) sub.status = "Cancelled";
  sub.autoRenew = false;
  sub.cancelAtPeriodEnd = true;
  await sub.save();

  if (!keepsAccess && sub.plan) {
    await SubscriptionPlan.updateOne(
      { _id: sub.plan, subscribersCount: { $gt: 0 } },
      { $inc: { subscribersCount: -1 } }
    );
  }

  return {
    success: true,
    active: keepsAccess,
    message: keepsAccess
      ? "Subscription will end at the end of the paid period"
      : "Subscription cancelled successfully",
    subscription: {
      id: sub._id.toString(),
      status: sub.status,
      expiryDate: sub.expiryDate,
      cancelAtPeriodEnd: true,
    },
  };
}

/** Verify and activate an In-App Purchase subscription (StoreKit / Google Play) */
export async function verifyAndProcessIapSubscription(opts: {
  userId: string;
  platform: "ios" | "android";
  productId: string;
  receipt?: string;
  purchaseToken?: string;
  transactionId?: string;
  target?: string;
  churchId?: string;
  communityId?: string;
}) {
  const { userId, platform, productId } = opts;
  const receiptOrToken =
    platform === "ios"
      ? opts.receipt || opts.purchaseToken || ""
      : opts.purchaseToken || opts.receipt || "";

  if (!receiptOrToken.trim()) {
    const err = new Error(`Receipt or purchaseToken is required for ${platform}`);
    (err as any).statusCode = 400;
    throw err;
  }

  const cleanSku = productId.trim().toLowerCase();

  // Find matching SubscriptionPlan
  let plan = await SubscriptionPlan.findOne({
    $or: [
      { appStoreProductId: productId },
      { googlePlayProductId: productId },
      ...(mongoose.isValidObjectId(productId) ? [{ _id: productId }] : []),
    ],
  });

  if (!plan) {
    // Suffix match fallback
    const allPlans = await SubscriptionPlan.find({ isActive: true });
    plan = allPlans.find(
      (p) =>
        (p.appStoreProductId && cleanSku.endsWith(p.appStoreProductId.toLowerCase())) ||
        (p.googlePlayProductId && cleanSku.endsWith(p.googlePlayProductId.toLowerCase())) ||
        cleanSku.includes(p.name.toLowerCase().replace(/\s+/g, ""))
    ) || null;
  }

  if (!plan) {
    const err = new Error(`Unrecognized subscription productId: ${productId}`);
    (err as any).statusCode = 400;
    throw err;
  }

  // Verify with Apple / Google Play
  const verified: VerifySubscriptionResult =
    platform === "ios"
      ? await verifyAppleSubscription(receiptOrToken.trim(), plan.appStoreProductId || productId)
      : await verifyGoogleSubscription(plan.googlePlayProductId || productId, receiptOrToken.trim());

  if (!verified.valid || !verified.subscriptionId || !verified.expiresAt) {
    throw httpError(
      `Subscription verification failed: ${verified.reason || "Invalid receipt"}`,
      400
    );
  }

  const target: SubscriptionTarget = plan.target || normalizeTarget(opts.target);
  const owner = await resolveOwner(userId, target, opts);

  const sub = await stripeService.activateSubscription({
    userId,
    plan,
    target,
    ...owner,
    provider: platform === "ios" ? "apple" : "google",
    providerSubscriptionId: verified.subscriptionId,
    transactionId: verified.transactionId ?? verified.subscriptionId,
    amountCents: plan.priceCents,
    expiryDate: verified.expiresAt,
    autoRenew: verified.autoRenew ?? true,
    method: platform === "ios" ? "IAP (Apple)" : "IAP (Google)",
  });

  return {
    success: true,
    active: true,
    message: `${plan.name} subscription successfully verified and activated!`,
    subscription: {
      id: sub._id.toString(),
      active: true,
      target,
      plan: plan.name,
      planId: plan._id.toString(),
      planName: plan.name,
      billing: plan.billingCycle,
      billingCycle: plan.billingCycle,
      startDate: sub.startDate,
      expiryDate: sub.expiryDate,
      autoRenew: sub.autoRenew,
      status: sub.status,
    },
  };
}

/**
 * Apple App Store Server Notifications V2. Everything used here is signed by
 * Apple, so the open webhook address cannot be used to change a subscription.
 */
export async function handleAppleServerNotification(payload: any) {
  if (typeof payload?.signedPayload !== "string") throw httpError("signedPayload is required", 400);

  const notification = verifyAppleJws(payload.signedPayload);
  const type = String(notification?.notificationType ?? "");
  const signedTransaction = notification?.data?.signedTransactionInfo;
  if (!signedTransaction) return { received: true };

  const transaction = verifyAppleTransaction(signedTransaction);
  const sub = await UserSubscription.findOne({
    provider: "apple",
    providerSubscriptionId: String(transaction.originalTransactionId ?? ""),
  });
  // Coins, or a purchase the app has not reported yet.
  if (!sub) return { received: true };

  const expiresAt = new Date(Number(transaction.expiresDate));
  if (Number.isNaN(expiresAt.getTime())) return { received: true };

  if (type === "REFUND" || type === "REVOKE") {
    // A refund of an old period does not end the current one.
    if (!sub.expiryDate || expiresAt >= sub.expiryDate) {
      sub.status = "Cancelled";
      sub.autoRenew = false;
    }
  } else if (type === "DID_CHANGE_RENEWAL_STATUS") {
    sub.autoRenew = notification.subtype === "AUTO_RENEW_ENABLED";
    sub.cancelAtPeriodEnd = !sub.autoRenew;
  } else if (type === "EXPIRED" || type === "GRACE_PERIOD_EXPIRED") {
    // Notifications can arrive out of order, after a newer renewal.
    if (!sub.expiryDate || expiresAt >= sub.expiryDate) {
      if (sub.status === "Active") sub.status = "Expired";
      sub.autoRenew = false;
    }
  } else if (
    ["SUBSCRIBED", "DID_RENEW", "RENEWAL_EXTENDED", "OFFER_REDEEMED", "DID_CHANGE_RENEWAL_PREF"].includes(type) &&
    expiresAt > new Date() &&
    (!sub.expiryDate || expiresAt >= sub.expiryDate) &&
    sub.status !== "Superseded"
  ) {
    const plan = await SubscriptionPlan.findOne({ appStoreProductId: transaction.productId });
    if (plan) {
      sub.plan = plan._id;
      sub.planName = plan.name;
      sub.amountCents = plan.priceCents;
      sub.billing = plan.billingCycle;
    }
    sub.expiryDate = expiresAt;
    sub.status = "Active";
    if (type !== "DID_CHANGE_RENEWAL_PREF") {
      sub.autoRenew = true;
      sub.cancelAtPeriodEnd = false;
    }

    if (type === "DID_RENEW") {
      await stripeService.recordSubscriptionPayment({
        userId: sub.user.toString(),
        amountCents: sub.amountCents,
        transactionId: String(transaction.transactionId),
        method: "IAP (Apple)",
        description: `${sub.planName} auto-renewal`,
      });
    }
  }

  await sub.save();
  return { received: true };
}

/**
 * Google Play Real-Time Developer Notifications, pushed by Pub/Sub. The message
 * only says which purchase to look at; its state is always read from Google.
 */
export async function handleGoogleServerNotification(payload: any) {
  let message = payload;
  if (typeof payload?.message?.data === "string") {
    try {
      message = JSON.parse(Buffer.from(payload.message.data, "base64").toString("utf8"));
    } catch {
      throw httpError("Unreadable message", 400);
    }
  }

  const purchaseToken = message?.subscriptionNotification?.purchaseToken;
  if (typeof purchaseToken !== "string" || !purchaseToken) return { received: true };

  const sub = await UserSubscription.findOne({
    provider: "google",
    providerSubscriptionId: purchaseToken,
  }).populate("plan");
  const productId = (sub?.plan as any)?.googlePlayProductId;
  if (!sub || !productId || sub.status === "Superseded") return { received: true };

  const state = await verifyGoogleSubscription(productId, purchaseToken);
  // Google gave no usable answer, so nothing is known about the subscription.
  if (!state.expiresAt) return { received: true };

  const renewed = Boolean(
    state.valid && state.transactionId && state.transactionId !== sub.transactionId
  );

  sub.expiryDate = state.expiresAt;
  sub.autoRenew = Boolean(state.autoRenew);
  sub.cancelAtPeriodEnd = !sub.autoRenew;
  sub.status = state.valid ? "Active" : "Expired";
  if (renewed) sub.transactionId = state.transactionId!;
  await sub.save();

  if (renewed) {
    await stripeService.recordSubscriptionPayment({
      userId: sub.user.toString(),
      amountCents: sub.amountCents,
      transactionId: state.transactionId!,
      method: "IAP (Google)",
      description: `${sub.planName} auto-renewal`,
    });
  }

  return { received: true };
}
