import mongoose from "mongoose";
import { UserSubscription, activeSubscriptionFilter, } from "../models/userSubscription.model.js";
import { SubscriptionPlan } from "../models/subscriptionPlan.model.js";
import * as stripeService from "./stripe.service.js";
import { assertEntityManager } from "./wallet.service.js";
import { verifyAppleJws, verifyAppleSubscription, verifyAppleTransaction, verifyGoogleSubscription, } from "./iapVerify.service.js";
function httpError(message, statusCode) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}
/** The church or group a plan is for. Only its managers may change its plan. */
async function resolveOwner(userId, target, opts) {
    if (target === "individual")
        return {};
    const id = String((target === "church" ? opts.churchId : opts.communityId) ?? "");
    if (!mongoose.isValidObjectId(id)) {
        throw httpError(`${target === "church" ? "churchId" : "communityId"} is required`, 400);
    }
    await assertEntityManager(target === "church" ? "church" : "group", id, userId);
    return target === "church" ? { churchId: id } : { communityId: id };
}
export function normalizeTarget(raw) {
    const lower = String(raw ?? "").trim().toLowerCase();
    if (lower === "church" || lower === "churches")
        return "church";
    if (lower === "community" || lower === "communities" || lower === "group" || lower === "groups") {
        return "community";
    }
    return "individual";
}
const DEFAULT_PLANS = [
    // ── INDIVIDUAL PLANS ──
    {
        name: "Monthly Supporter",
        description: "Priority prayer requests, supporter badge, and ad-free experience for individuals.",
        target: "individual",
        tier: "starter",
        badge: "Popular",
        priceCents: 499,
        billingCycle: "Monthly",
        features: [
            "Ad-free prayer experience",
            "Priority prayer request placement",
            "Supporter badge on profile and comments",
            "Unlimited prayer bookmarks",
        ],
        limits: { maxPrayerRequests: 0, liveStreamEnabled: false, analyticsEnabled: false, prioritySupport: false },
        isActive: true,
        trialPeriodDays: 7,
        appStoreProductId: "com.ineedprayer.sub.individual.monthly",
        googlePlayProductId: "com.ineedprayer.sub.individual.monthly",
    },
    {
        name: "Yearly Patron",
        description: "Best annual value for individual supporters with 2 months free and VIP Patron icon.",
        target: "individual",
        tier: "standard",
        badge: "Best Value",
        priceCents: 4999,
        billingCycle: "Yearly",
        features: [
            "All Monthly Supporter features",
            "2 Months Free (Save 16%)",
            "Exclusive VIP Patron Gold Badge",
            "Direct church & community donation tools",
            "Early access to new features",
        ],
        limits: { maxPrayerRequests: 0, liveStreamEnabled: false, analyticsEnabled: false, prioritySupport: true },
        isActive: true,
        trialPeriodDays: 14,
        appStoreProductId: "com.ineedprayer.sub.individual.yearly",
        googlePlayProductId: "com.ineedprayer.sub.individual.yearly",
    },
    // ── COMMUNITY / GROUP PLANS ──
    {
        name: "Community Basic",
        description: "Essential tools to lead, grow, and manage your prayer group or fellowship community.",
        target: "community",
        tier: "starter",
        badge: "Starter",
        priceCents: 999,
        billingCycle: "Monthly",
        features: [
            "Up to 500 active community members",
            "Group prayer wall & praise reports",
            "Community media & audio sharing",
            "Group admin & moderation roles",
        ],
        limits: { maxMembers: 500, maxPrayerRequests: 0, liveStreamEnabled: false, analyticsEnabled: false, prioritySupport: false },
        isActive: true,
        trialPeriodDays: 7,
        appStoreProductId: "com.ineedprayer.sub.community.basic",
        googlePlayProductId: "com.ineedprayer.sub.community.basic",
    },
    {
        name: "Community Pro",
        description: "Empower growing ministries and large prayer groups with unlimited members and audio rooms.",
        target: "community",
        tier: "standard",
        badge: "Most Popular",
        priceCents: 1999,
        billingCycle: "Monthly",
        features: [
            "Unlimited community members",
            "Live audio prayer rooms & fellowship",
            "Pinned group announcements & banners",
            "Community engagement analytics",
            "Priority group support",
        ],
        limits: { maxMembers: 0, maxPrayerRequests: 0, liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
        isActive: true,
        trialPeriodDays: 14,
        appStoreProductId: "com.ineedprayer.sub.community.pro",
        googlePlayProductId: "com.ineedprayer.sub.community.pro",
    },
    {
        name: "Community Annual",
        description: "Full year of Community Pro with 2 months free and featured group placement in discover.",
        target: "community",
        tier: "premium",
        badge: "Save 16%",
        priceCents: 19999,
        billingCycle: "Yearly",
        features: [
            "All Community Pro features",
            "2 Months Free annual savings",
            "Featured placement in Community Search",
            "Custom community header & badges",
            "Dedicated ministry onboarding support",
        ],
        limits: { maxMembers: 0, maxPrayerRequests: 0, liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
        isActive: true,
        trialPeriodDays: 14,
        appStoreProductId: "com.ineedprayer.sub.community.annual",
        googlePlayProductId: "com.ineedprayer.sub.community.annual",
    },
    // ── CHURCH PLANS ──
    {
        name: "Church Starter",
        description: "Official presence, verified badge, and digital prayer wall for your church or parish.",
        target: "church",
        tier: "starter",
        badge: "Verified Church",
        priceCents: 2999,
        billingCycle: "Monthly",
        features: [
            "Official Verified Church Blue Badge",
            "Church member directory & staff roles",
            "Church prayer wall & sermon updates",
            "Digital tithes & donation button",
        ],
        limits: { maxMembers: 1000, maxPrayerRequests: 0, liveStreamEnabled: false, analyticsEnabled: true, prioritySupport: false },
        isActive: true,
        trialPeriodDays: 14,
        appStoreProductId: "com.ineedprayer.sub.church.starter",
        googlePlayProductId: "com.ineedprayer.sub.church.starter",
    },
    {
        name: "Church Growth & Live",
        description: "Complete church ministry suite with HD live streaming, unlimited congregation, and podcast feeds.",
        target: "church",
        tier: "standard",
        badge: "Most Popular",
        priceCents: 4999,
        billingCycle: "Monthly",
        features: [
            "All Church Starter features",
            "HD Sunday Live Stream via Agora",
            "Unlimited church congregation members",
            "Multi-pastor & ministry leader accounts",
            "Sermon podcast & video archives",
            "Congregation giving & tithing analytics",
        ],
        limits: { maxMembers: 0, maxPrayerRequests: 0, liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
        isActive: true,
        trialPeriodDays: 14,
        appStoreProductId: "com.ineedprayer.sub.church.growth",
        googlePlayProductId: "com.ineedprayer.sub.church.growth",
    },
    {
        name: "Church Sanctuary Annual",
        description: "Annual church plan for established ministries with maximum reach, savings, and VIP support.",
        target: "church",
        tier: "premium",
        badge: "Best Value",
        priceCents: 49999,
        billingCycle: "Yearly",
        features: [
            "All Church Growth & Live features",
            "2 Months Free (Save $100/year)",
            "Top featured placement in Church Finder",
            "Priority 24/7 dedicated church support",
            "Custom branded prayer cards for congregation",
            "Full financial audit reports & export",
        ],
        limits: { maxMembers: 0, maxPrayerRequests: 0, liveStreamEnabled: true, analyticsEnabled: true, prioritySupport: true },
        isActive: true,
        trialPeriodDays: 14,
        appStoreProductId: "com.ineedprayer.sub.church.sanctuary",
        googlePlayProductId: "com.ineedprayer.sub.church.sanctuary",
    },
];
export async function ensureSubscriptionPlansSeed() {
    const [indivCount, commCount, churchCount] = await Promise.all([
        SubscriptionPlan.countDocuments({ target: "individual" }),
        SubscriptionPlan.countDocuments({ target: "community" }),
        SubscriptionPlan.countDocuments({ target: "church" }),
    ]);
    const toInsert = [];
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
}
export function formatPlan(p) {
    const target = p.target || "individual";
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
        appStoreProductId: p.appStoreProductId ||
            `com.ineedprayer.sub.${target}.${String(p.billingCycle).toLowerCase()}`,
        googlePlayProductId: p.googlePlayProductId ||
            `com.ineedprayer.sub.${target}.${String(p.billingCycle).toLowerCase()}`,
    };
}
export async function getActiveSubscriptionPlans(rawTarget) {
    await ensureSubscriptionPlansSeed();
    const query = { isActive: true };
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
export async function getSubscriptionStatus(userId, opts) {
    const target = opts?.target ? normalizeTarget(opts.target) : "individual";
    const filter = activeSubscriptionFilter();
    if (target === "church" && opts?.churchId) {
        filter.target = "church";
        filter.church = opts.churchId;
    }
    else if (target === "community" && opts?.communityId) {
        filter.target = "community";
        filter.community = opts.communityId;
    }
    else {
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
        const plan = activeSub.plan;
        return {
            active: true,
            target: activeSub.target || target,
            plan: plan?.name || activeSub.planName,
            planId: plan?._id?.toString() || null,
            tier: plan?.tier || "starter",
            badge: plan?.badge || "",
            billingCycle: activeSub.billing,
            amountCents: activeSub.amountCents,
            expiryDate: activeSub.expiryDate,
            autoRenew: activeSub.autoRenew,
            startDate: activeSub.startDate,
            church: activeSub.church
                ? { id: activeSub.church._id?.toString(), name: activeSub.church.name }
                : null,
            community: activeSub.community
                ? { id: activeSub.community._id?.toString(), name: activeSub.community.name }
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
export async function createOrCheckoutSubscription(userId, opts) {
    const plan = await SubscriptionPlan.findById(opts.planId);
    if (!plan) {
        const err = new Error("Subscription plan not found");
        err.statusCode = 404;
        throw err;
    }
    if (plan.priceCents <= 0)
        throw httpError("The free plan does not need a subscription", 400);
    const target = plan.target || normalizeTarget(opts.target);
    const owner = await resolveOwner(userId, target, opts);
    // Nothing is active until Stripe reports the payment (see handleCheckoutCompleted).
    return stripeService.createSubscriptionCheckout(userId, plan._id.toString(), owner);
}
export async function cancelSubscription(userId, opts) {
    const filter = activeSubscriptionFilter();
    if (opts?.subscriptionId && mongoose.isValidObjectId(opts.subscriptionId)) {
        filter._id = opts.subscriptionId;
    }
    else if (opts?.target === "church" || opts?.target === "community") {
        const owner = await resolveOwner(userId, opts.target, opts);
        filter.target = opts.target;
        if (owner.churchId)
            filter.church = owner.churchId;
        if (owner.communityId)
            filter.community = owner.communityId;
    }
    else {
        filter.user = userId;
        filter.target = "individual";
    }
    const sub = await UserSubscription.findOne(filter).sort({ createdAt: -1 });
    if (!sub)
        throw httpError("Active subscription not found to cancel", 404);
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
        throw httpError(`This plan is billed by ${sub.provider === "apple" ? "the App Store" : "Google Play"}. Please cancel it in your store subscription settings.`, 409);
    }
    if (sub.provider === "stripe") {
        await stripeService.stopRenewal(sub.providerSubscriptionId);
    }
    // What was paid for stays usable until it runs out.
    const keepsAccess = Boolean(sub.expiryDate && sub.expiryDate > new Date());
    if (!keepsAccess)
        sub.status = "Cancelled";
    sub.autoRenew = false;
    sub.cancelAtPeriodEnd = true;
    await sub.save();
    if (!keepsAccess && sub.plan) {
        await SubscriptionPlan.updateOne({ _id: sub.plan, subscribersCount: { $gt: 0 } }, { $inc: { subscribersCount: -1 } });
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
export async function verifyAndProcessIapSubscription(opts) {
    const { userId, platform, productId } = opts;
    const receiptOrToken = platform === "ios"
        ? opts.receipt || opts.purchaseToken || ""
        : opts.purchaseToken || opts.receipt || "";
    if (!receiptOrToken.trim()) {
        const err = new Error(`Receipt or purchaseToken is required for ${platform}`);
        err.statusCode = 400;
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
        plan = allPlans.find((p) => (p.appStoreProductId && cleanSku.endsWith(p.appStoreProductId.toLowerCase())) ||
            (p.googlePlayProductId && cleanSku.endsWith(p.googlePlayProductId.toLowerCase())) ||
            cleanSku.includes(p.name.toLowerCase().replace(/\s+/g, ""))) || null;
    }
    if (!plan) {
        const err = new Error(`Unrecognized subscription productId: ${productId}`);
        err.statusCode = 400;
        throw err;
    }
    // Verify with Apple / Google Play
    const verified = platform === "ios"
        ? await verifyAppleSubscription(receiptOrToken.trim(), plan.appStoreProductId || productId)
        : await verifyGoogleSubscription(plan.googlePlayProductId || productId, receiptOrToken.trim());
    if (!verified.valid || !verified.subscriptionId || !verified.expiresAt) {
        throw httpError(`Subscription verification failed: ${verified.reason || "Invalid receipt"}`, 400);
    }
    const target = plan.target || normalizeTarget(opts.target);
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
export async function handleAppleServerNotification(payload) {
    if (typeof payload?.signedPayload !== "string")
        throw httpError("signedPayload is required", 400);
    const notification = verifyAppleJws(payload.signedPayload);
    const type = String(notification?.notificationType ?? "");
    const signedTransaction = notification?.data?.signedTransactionInfo;
    if (!signedTransaction)
        return { received: true };
    const transaction = verifyAppleTransaction(signedTransaction);
    const sub = await UserSubscription.findOne({
        provider: "apple",
        providerSubscriptionId: String(transaction.originalTransactionId ?? ""),
    });
    // Coins, or a purchase the app has not reported yet.
    if (!sub)
        return { received: true };
    const expiresAt = new Date(Number(transaction.expiresDate));
    if (Number.isNaN(expiresAt.getTime()))
        return { received: true };
    if (type === "REFUND" || type === "REVOKE") {
        // A refund of an old period does not end the current one.
        if (!sub.expiryDate || expiresAt >= sub.expiryDate) {
            sub.status = "Cancelled";
            sub.autoRenew = false;
        }
    }
    else if (type === "DID_CHANGE_RENEWAL_STATUS") {
        sub.autoRenew = notification.subtype === "AUTO_RENEW_ENABLED";
        sub.cancelAtPeriodEnd = !sub.autoRenew;
    }
    else if (type === "EXPIRED" || type === "GRACE_PERIOD_EXPIRED") {
        // Notifications can arrive out of order, after a newer renewal.
        if (!sub.expiryDate || expiresAt >= sub.expiryDate) {
            if (sub.status === "Active")
                sub.status = "Expired";
            sub.autoRenew = false;
        }
    }
    else if (["SUBSCRIBED", "DID_RENEW", "RENEWAL_EXTENDED", "OFFER_REDEEMED", "DID_CHANGE_RENEWAL_PREF"].includes(type) &&
        expiresAt > new Date() &&
        (!sub.expiryDate || expiresAt >= sub.expiryDate) &&
        sub.status !== "Superseded") {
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
export async function handleGoogleServerNotification(payload) {
    let message = payload;
    if (typeof payload?.message?.data === "string") {
        try {
            message = JSON.parse(Buffer.from(payload.message.data, "base64").toString("utf8"));
        }
        catch {
            throw httpError("Unreadable message", 400);
        }
    }
    const purchaseToken = message?.subscriptionNotification?.purchaseToken;
    if (typeof purchaseToken !== "string" || !purchaseToken)
        return { received: true };
    const sub = await UserSubscription.findOne({
        provider: "google",
        providerSubscriptionId: purchaseToken,
    }).populate("plan");
    const productId = sub?.plan?.googlePlayProductId;
    if (!sub || !productId || sub.status === "Superseded")
        return { received: true };
    const state = await verifyGoogleSubscription(productId, purchaseToken);
    // Google gave no usable answer, so nothing is known about the subscription.
    if (!state.expiresAt)
        return { received: true };
    const renewed = Boolean(state.valid && state.transactionId && state.transactionId !== sub.transactionId);
    sub.expiryDate = state.expiresAt;
    sub.autoRenew = Boolean(state.autoRenew);
    sub.cancelAtPeriodEnd = !sub.autoRenew;
    sub.status = state.valid ? "Active" : "Expired";
    if (renewed)
        sub.transactionId = state.transactionId;
    await sub.save();
    if (renewed) {
        await stripeService.recordSubscriptionPayment({
            userId: sub.user.toString(),
            amountCents: sub.amountCents,
            transactionId: state.transactionId,
            method: "IAP (Google)",
            description: `${sub.planName} auto-renewal`,
        });
    }
    return { received: true };
}
