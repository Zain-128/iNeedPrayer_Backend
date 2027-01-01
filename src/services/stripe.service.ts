import Stripe from "stripe";
import {
  STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET,
  PUBLIC_BASE_URL,
} from "../contants.js";
import { User } from "../models/user.model.js";
import { loadCoinPackages } from "./coinPackages.service.js";
import { UserCoins, CoinPurchase } from "../models/coins.model.js";
import {
  UserSubscription,
  activeSubscriptionFilter,
  type SubscriptionProvider,
  type SubscriptionTarget,
} from "../models/userSubscription.model.js";
import { SubscriptionPlan } from "../models/subscriptionPlan.model.js";
import { PlatformTransaction } from "../models/platformTransaction.model.js";
import { queueEmail } from "./email/mailer.js";
import {
  coinsPurchasedEmail,
  subscriptionActivatedEmail,
  subscriptionCancelledEmail,
} from "./email/templates.js";

let _stripe: Stripe | null = null;

export function getStripe(): Stripe {
  if (
    !STRIPE_SECRET_KEY ||
    STRIPE_SECRET_KEY.includes("placeholder") ||
    STRIPE_SECRET_KEY.includes("****")
  ) {
    const err = new Error(
      "Stripe API Key is not configured properly on the backend. Please set a valid STRIPE_SECRET_KEY (sk_test_... or sk_live_...) in your server environment/.env file."
    );
    (err as any).statusCode = 400;
    throw err;
  }
  if (!_stripe) {
    _stripe = new Stripe(STRIPE_SECRET_KEY, {
      apiVersion: "2025-07-30.basil" as Stripe.LatestApiVersion,
    });
  }
  return _stripe;
}

export function constructWebhookEvent(body: Buffer, sig: string): Stripe.Event {
  if (!STRIPE_WEBHOOK_SECRET) {
    throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
  }
  return getStripe().webhooks.constructEvent(body, sig, STRIPE_WEBHOOK_SECRET);
}

/* ─── Subscription Checkout ─── */

export async function createSubscriptionCheckout(
  userId: string,
  planId: string,
  owner: { churchId?: string; communityId?: string } = {}
) {
  const user = await User.findById(userId);
  if (!user) {
    const err = new Error("User not found");
    (err as any).statusCode = 404;
    throw err;
  }

  const plan = await SubscriptionPlan.findById(planId);
  if (!plan || !plan.isActive) {
    const err = new Error("Plan not found or inactive");
    (err as any).statusCode = 404;
    throw err;
  }

  const stripe = getStripe();
  const baseUrl = PUBLIC_BASE_URL || "http://localhost:3004";

  // Find or create Stripe customer
  let customerId = (user as any).stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: user.name,
      metadata: { userId: user._id.toString() },
    });
    customerId = customer.id;
    await User.findByIdAndUpdate(userId, { stripeCustomerId: customerId });
  }

  // Determine Stripe Price ID from plan
  const priceAmount = plan.priceCents;
  const interval: Stripe.SubscriptionCreateParams.Item.PriceData.Recurring.Interval =
    plan.billingCycle === "Yearly" ? "year" : "month";

  // Also kept on the subscription, for the events that only carry that.
  const metadata = {
    userId,
    planId: plan._id.toString(),
    planName: plan.name,
    billingCycle: plan.billingCycle,
    target: plan.target || "individual",
    churchId: owner.churchId ?? "",
    communityId: owner.communityId ?? "",
  };

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: "subscription",
    payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "usd",
          product_data: {
            name: plan.name,
            description: plan.description || `${plan.name} subscription`,
            metadata: { planId: plan._id.toString() },
          },
          unit_amount: priceAmount,
          recurring: { interval },
        },
        quantity: 1,
      },
    ],
    success_url: `${baseUrl}/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/subscription/cancel`,
    metadata,
    subscription_data: { metadata },
  });

  return { sessionId: session.id, url: session.url };
}

/* ─── Coins Checkout ─── */

export async function createCoinsCheckout(userId: string, packageSelector: number | string) {
  const packages = await loadCoinPackages({ activeOnly: true });
  let pkg: (typeof packages)[number] | undefined;
  if (typeof packageSelector === "number") {
    pkg = packages.find((p) => p.index === packageSelector);
  } else {
    pkg = packages.find(
      (p) =>
        p.stripePriceId === packageSelector ||
        p.stripeProductId === packageSelector
    );
  }

  if (!pkg) {
    const err = new Error("Invalid coins package");
    (err as any).statusCode = 400;
    throw err;
  }

  const user = await User.findById(userId);
  if (!user) {
    const err = new Error("User not found");
    (err as any).statusCode = 404;
    throw err;
  }

  const stripe = getStripe();
  const baseUrl = PUBLIC_BASE_URL || "http://localhost:3004";

  let customerId = (user as any).stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: user.name,
      metadata: { userId: user._id.toString() },
    });
    customerId = customer.id;
    await User.findByIdAndUpdate(userId, { stripeCustomerId: customerId });
  }

  // Create pending purchase
  const purchase = await CoinPurchase.create({
    user: userId,
    coins: pkg.coins,
    amountCents: pkg.priceCents,
    packageLabel: pkg.label,
    status: "Pending",
  });

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = pkg.stripePriceId
    ? [
        {
          price: pkg.stripePriceId,
          quantity: 1,
        },
      ]
    : [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: pkg.label,
              description: `Purchase ${pkg.coins} coins`,
            },
            unit_amount: pkg.priceCents,
          },
          quantity: 1,
        },
      ];

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: "payment",
    payment_method_types: ["card"],
    line_items: lineItems,
    success_url: `${baseUrl}/coins/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/coins/cancel`,
    metadata: {
      userId: userId,
      coins: pkg.coins.toString(),
      purchaseId: purchase._id.toString(),
      packageLabel: pkg.label,
      stripeProductId: pkg.stripeProductId || "",
      stripePriceId: pkg.stripePriceId || "",
    },
  });

  await CoinPurchase.findByIdAndUpdate(purchase._id, {
    stripeSessionId: session.id,
  });

  return { sessionId: session.id, url: session.url };
}

/* ─── Webhook Handlers ─── */

export async function handleCheckoutCompleted(session: Stripe.Checkout.Session) {
  const metadata = session.metadata;
  if (!metadata || session.payment_status === "unpaid") return;

  // Subscription checkout
  if (metadata.planId && metadata.userId) {
    const subscriptionId = idOf(session.subscription);
    if (!subscriptionId) return;

    const known = await UserSubscription.exists({
      provider: "stripe",
      providerSubscriptionId: subscriptionId,
    });
    if (known) return;

    const [plan, subscription] = await Promise.all([
      SubscriptionPlan.findById(metadata.planId),
      getStripe().subscriptions.retrieve(subscriptionId),
    ]);
    if (!plan) throw new Error(`Plan ${metadata.planId} of a paid subscription is missing`);

    const sub = await activateSubscription({
      userId: metadata.userId,
      plan,
      target: (metadata.target as SubscriptionTarget) || "individual",
      churchId: metadata.churchId || undefined,
      communityId: metadata.communityId || undefined,
      provider: "stripe",
      providerSubscriptionId: subscriptionId,
      transactionId: idOf(session.invoice) || session.id,
      amountCents: session.amount_total ?? plan.priceCents,
      expiryDate: getPeriodEnd(subscription) ?? addCycle(new Date(), plan.billingCycle),
      autoRenew: !subscription.cancel_at_period_end,
      method: "Card",
    });

    const user = await User.findById(metadata.userId).select("name email").lean();
    queueEmail(
      user?.email,
      subscriptionActivatedEmail({
        name: user?.name ?? "",
        planName: plan.name,
        amountCents: session.amount_total ?? 0,
        billing: plan.billingCycle,
        renewsOn: sub.expiryDate ?? undefined,
        transactionId: sub.transactionId || undefined,
      })
    );
  }

  // Coins purchase
  if (metadata.coins && metadata.userId && metadata.purchaseId) {
    const coins = parseInt(metadata.coins, 10);
    if (isNaN(coins) || coins <= 0) return;

    // Stripe can send the same event twice at once; only one may add the coins.
    const purchase = await CoinPurchase.findOneAndUpdate(
      { _id: metadata.purchaseId, status: { $ne: "Completed" } },
      {
        status: "Completed",
        stripePaymentIntentId: session.payment_intent as string,
      }
    );
    if (!purchase) return;

    // Credit coins
    await UserCoins.findOneAndUpdate(
      { user: metadata.userId },
      {
        $inc: { balance: coins, totalPurchased: coins },
        $setOnInsert: { user: metadata.userId },
      },
      { upsert: true }
    );

    const { WalletLedger } = await import("../models/walletLedger.model.js");
    await WalletLedger.create({
      kind: "purchase",
      toOwnerType: "user",
      toOwnerId: metadata.userId,
      coins,
      feeCoins: 0,
      netCoins: coins,
      message: metadata.packageLabel || `${coins} coins purchased`,
      actorUserId: metadata.userId,
      metadata: { purchaseId: metadata.purchaseId },
    });

    // Record transaction
    const user = await User.findById(metadata.userId).lean();
    await PlatformTransaction.create({
      user: metadata.userId,
      userName: user?.name ?? "",
      email: user?.email ?? "",
      type: "Coins Purchase",
      amountCents: session.amount_total ?? 0,
      coins,
      transactionId: session.payment_intent as string,
      status: "Completed",
      description: metadata.packageLabel || `${coins} coins`,
    });

    queueEmail(
      user?.email,
      coinsPurchasedEmail({
        name: user?.name ?? "",
        coins,
        amountCents: session.amount_total ?? 0,
        label: metadata.packageLabel,
        transactionId: (session.payment_intent as string) ?? undefined,
      })
    );
  }
}

export async function handleSubscriptionDeleted(subscription: Stripe.Subscription) {
  const userSub = await findStripeSubscription(subscription.id, idOf(subscription.customer));
  if (!userSub || userSub.status !== "Active") return;

  userSub.status = "Cancelled";
  userSub.autoRenew = false;
  await userSub.save();

  if (userSub.plan) await changeSubscriberCount(userSub.plan, -1);

  const user = await User.findById(userSub.user).select("name email").lean();
  queueEmail(
    user?.email,
    subscriptionCancelledEmail({ name: user?.name ?? "", planName: userSub.planName ?? "Premium" })
  );
}

export async function handleInvoicePaymentSucceeded(invoice: Stripe.Invoice) {
  const inv = invoice as any;

  // The first payment is handled with the checkout.
  if (inv.billing_reason === "subscription_create") return;

  // Newer API versions moved the subscription into `parent`.
  const subId = idOf(inv.subscription ?? inv.parent?.subscription_details?.subscription);
  if (!subId) return;

  const userSub = await findStripeSubscription(subId, idOf(inv.customer));
  if (!userSub || userSub.status === "Superseded") return;

  const periodEnd = getPeriodEnd(await getStripe().subscriptions.retrieve(subId));
  if (!periodEnd) throw new Error(`Stripe subscription ${subId} has no period end`);

  // Set, not added to, so that a repeated event changes nothing.
  userSub.expiryDate = periodEnd;
  userSub.paymentStatus = "Paid";
  userSub.status = "Active";
  userSub.autoRenew = !userSub.cancelAtPeriodEnd;
  await userSub.save();

  await recordSubscriptionPayment({
    userId: userSub.user.toString(),
    amountCents: invoice.amount_paid ?? 0,
    transactionId: String(invoice.id),
    method: "Card",
    description: `${userSub.planName || "Subscription"} auto-renewal`,
  });
}

/* ─── Subscriptions, whoever bills for them ─── */

/** Stripe sends either an id or the whole object. */
const idOf = (value: unknown): string =>
  typeof value === "string" ? value : String((value as { id?: string } | null)?.id ?? "");

function getPeriodEnd(subscription: Stripe.Subscription): Date | null {
  const raw = subscription as any;
  const seconds = raw.items?.data?.[0]?.current_period_end ?? raw.current_period_end;
  return seconds ? new Date(seconds * 1000) : null;
}

function addCycle(from: Date, billingCycle?: string | null): Date {
  const date = new Date(from);
  if (billingCycle === "Yearly") date.setFullYear(date.getFullYear() + 1);
  else date.setMonth(date.getMonth() + 1);
  return date;
}

async function findStripeSubscription(subscriptionId: string, customerId: string) {
  const known = await UserSubscription.findOne({
    $or: [
      { provider: "stripe", providerSubscriptionId: subscriptionId },
      { transactionId: subscriptionId },
    ],
  });
  if (known || !customerId) return known;

  // Subscriptions bought before the Stripe id was saved had no transaction id.
  const user = await User.findOne({ stripeCustomerId: customerId }).select("_id").lean();
  if (!user) return null;

  return UserSubscription.findOneAndUpdate(
    {
      user: user._id,
      status: "Active",
      provider: { $in: ["", null] },
      transactionId: { $in: ["", null] },
    },
    { provider: "stripe", providerSubscriptionId: subscriptionId },
    { new: true, sort: { createdAt: -1 } }
  );
}

async function changeSubscriberCount(planId: unknown, by: 1 | -1) {
  await SubscriptionPlan.updateOne(
    { _id: planId, ...(by < 0 ? { subscribersCount: { $gt: 0 } } : {}) } as any,
    { $inc: { subscribersCount: by } }
  );
}

/** Lets a Stripe subscription run out instead of renewing. */
export async function stopRenewal(subscriptionId: string) {
  await getStripe().subscriptions.update(subscriptionId, { cancel_at_period_end: true });
}

/** Adds a payment to the platform ledger, once per transaction. */
export async function recordSubscriptionPayment(opts: {
  userId: string;
  amountCents: number;
  transactionId: string;
  method: string;
  description: string;
}) {
  const { userId, ...payment } = opts;
  const user = await User.findById(userId).select("name email avatar").lean();

  await PlatformTransaction.updateOne(
    { type: "Subscription", transactionId: payment.transactionId },
    {
      $setOnInsert: {
        ...payment,
        user: userId,
        userName: user?.name ?? "",
        email: user?.email ?? "",
        avatar: user?.avatar ?? "",
        status: "Completed",
        occurredAt: new Date(),
      },
    },
    { upsert: true }
  );
}

/**
 * Turns a payment that was already verified into an active plan, and ends the
 * plan it replaces. Safe to repeat for the same purchase.
 */
export async function activateSubscription(opts: {
  userId: string;
  plan: { _id: unknown; name: string; billingCycle?: string | null };
  target: SubscriptionTarget;
  churchId?: string;
  communityId?: string;
  provider: Exclude<SubscriptionProvider, "">;
  providerSubscriptionId: string;
  transactionId: string;
  amountCents: number;
  expiryDate: Date;
  autoRenew: boolean;
  method: string;
}) {
  const { userId, plan, target, provider, providerSubscriptionId } = opts;
  const church = target === "church" ? opts.churchId ?? null : null;
  const community = target === "community" ? opts.communityId ?? null : null;
  const purchase = { provider, providerSubscriptionId };

  const known = await UserSubscription.findOne(purchase);
  if (
    known &&
    (known.user.toString() !== userId ||
      known.target !== target ||
      (known.church?.toString() ?? null) !== church ||
      (known.community?.toString() ?? null) !== community)
  ) {
    const err = new Error("This purchase is already used for another subscription");
    (err as any).statusCode = 409;
    throw err;
  }

  const wasActive = known?.status === "Active";
  const previousPlan = known?.plan?.toString();

  const sub = await UserSubscription.findOneAndUpdate(
    // The owner is part of the search, so a race with another account fails on
    // the unique index instead of taking the purchase over.
    { ...purchase, user: userId },
    {
      $set: {
        target,
        church,
        community,
        plan: plan._id,
        planName: plan.name,
        amountCents: opts.amountCents,
        billing: plan.billingCycle || "Monthly",
        expiryDate: opts.expiryDate,
        autoRenew: opts.autoRenew,
        cancelAtPeriodEnd: !opts.autoRenew,
        paymentStatus: "Paid",
        status: "Active",
        transactionId: opts.transactionId,
      },
      $setOnInsert: { startDate: new Date() },
    } as any,
    { upsert: true, new: true }
  );

  if (!wasActive) {
    await changeSubscriberCount(plan._id, 1);
  } else if (previousPlan && previousPlan !== String(plan._id)) {
    await changeSubscriberCount(previousPlan, -1);
    await changeSubscriberCount(plan._id, 1);
  }

  const replaced = await UserSubscription.find({
    _id: { $ne: sub._id },
    status: "Active",
    target,
    ...(church ? { church } : community ? { community } : { user: userId }),
  });

  for (const old of replaced) {
    // Otherwise both plans would keep being charged.
    if (old.provider === "stripe" && old.providerSubscriptionId) {
      try {
        await getStripe().subscriptions.cancel(old.providerSubscriptionId);
      } catch (err: any) {
        console.error(
          `[stripe] Could not cancel replaced subscription ${old.providerSubscriptionId}:`,
          err?.message
        );
      }
    }
    old.status = "Superseded";
    old.autoRenew = false;
    await old.save();
    if (old.plan) await changeSubscriberCount(old.plan, -1);
  }

  await recordSubscriptionPayment({
    userId,
    amountCents: opts.amountCents,
    transactionId: opts.transactionId,
    method: opts.method,
    description: `${plan.name} subscription`,
  });

  return sub;
}

/* ─── User Queries ─── */

export async function getUserSubscription(userId: string) {
  return UserSubscription.findOne({ user: userId, ...activeSubscriptionFilter() })
    .populate("plan")
    .sort({ createdAt: -1 })
    .lean();
}

export async function getUserCoins(userId: string) {
  const coins = await UserCoins.findOne({ user: userId }).lean();
  return { balance: coins?.balance ?? 0, totalPurchased: coins?.totalPurchased ?? 0 };
}

export async function createCustomCoinsCheckout(userId: string, coinsRaw: number) {
  const { priceCustomCoins } = await import("./wallet.service.js");
  const pkg = priceCustomCoins(Math.floor(coinsRaw));

  const user = await User.findById(userId);
  if (!user) {
    const err = new Error("User not found");
    (err as any).statusCode = 404;
    throw err;
  }

  const stripe = getStripe();
  const baseUrl = PUBLIC_BASE_URL || "http://localhost:3004";

  let customerId = (user as any).stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: user.name,
      metadata: { userId: user._id.toString() },
    });
    customerId = customer.id;
    await User.findByIdAndUpdate(userId, { stripeCustomerId: customerId });
  }

  const purchase = await CoinPurchase.create({
    user: userId,
    coins: pkg.coins,
    amountCents: pkg.priceCents,
    packageLabel: pkg.label,
    status: "Pending",
  });

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: "payment",
    payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "usd",
          product_data: {
            name: pkg.label,
            description: `Purchase ${pkg.coins} coins`,
          },
          unit_amount: pkg.priceCents,
        },
        quantity: 1,
      },
    ],
    success_url: `${baseUrl}/coins/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/coins/cancel`,
    metadata: {
      userId: userId,
      coins: pkg.coins.toString(),
      purchaseId: purchase._id.toString(),
      packageLabel: pkg.label,
    },
  });

  await CoinPurchase.findByIdAndUpdate(purchase._id, {
    stripeSessionId: session.id,
  });

  return { sessionId: session.id, url: session.url };
}

export async function getCoinsPackages() {
  const packages = await loadCoinPackages({ activeOnly: true });
  return packages.map((p) => ({
    index: p.index,
    name: p.name ?? p.label,
    coins: p.coins,
    baseCoins: p.baseCoins ?? p.coins,
    bonusCoins: p.bonusCoins ?? 0,
    priceCents: p.priceCents,
    label: p.label,
    tag: p.tag ?? "",
    positioning: p.positioning ?? "",
    bonusText: p.bonusText ?? "",
    priceDisplay: `$${(p.priceCents / 100).toFixed(2)}`,
    appStoreProductId: p.appStoreProductId,
    googlePlayProductId: p.googlePlayProductId,
    stripeProductId: p.stripeProductId,
    stripePriceId: p.stripePriceId,
  }));
}
