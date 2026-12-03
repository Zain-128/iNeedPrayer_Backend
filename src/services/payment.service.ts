import mongoose from "mongoose";
import { PaymentMethod } from "../models/paymentMethod.model.js";
import { User } from "../models/user.model.js";
import { getStripe } from "./stripe.service.js";
import { STRIPE_PUBLISHABLE_KEY, PUBLIC_BASE_URL } from "../contants.js";

/** Ensure user has a stripeCustomerId on their user record */
async function getOrCreateStripeCustomer(userId: string): Promise<string | null> {
  try {
    const stripe = getStripe();
    const user = await User.findById(userId);
    if (!user) return null;

    if ((user as any).stripeCustomerId) {
      return (user as any).stripeCustomerId;
    }

    const customer = await stripe.customers.create({
      email: user.email,
      name: user.name,
      metadata: { userId: user._id.toString() },
    });

    await User.findByIdAndUpdate(userId, { stripeCustomerId: customer.id });
    return customer.id;
  } catch (err: any) {
    console.warn("[PaymentService] Stripe customer lookup skipped/fallback:", err?.message);
    return null;
  }
}

/** Create a Stripe SetupIntent for adding a card via Stripe SDK / Elements */
export async function createSetupIntent(userId: string) {
  const customerId = await getOrCreateStripeCustomer(userId);
  try {
    const stripe = getStripe();
    const params: any = {
      payment_method_types: ["card"],
      metadata: { userId },
    };
    if (customerId) {
      params.customer = customerId;
    }

    const setupIntent = await stripe.setupIntents.create(params);
    return {
      clientSecret: setupIntent.client_secret,
      customerId,
      publishableKey: STRIPE_PUBLISHABLE_KEY,
    };
  } catch (err: any) {
    // Dev stub fallback
    return {
      clientSecret: `seti_dummy_${Date.now()}_secret_${Math.random().toString(36).slice(2)}`,
      customerId: customerId || `cus_dummy_${Date.now()}`,
      publishableKey: STRIPE_PUBLISHABLE_KEY || "pk_test_placeholder",
      isDevStub: true,
    };
  }
}

/** Create a hosted Stripe Checkout Setup session for adding cards, Apple Pay, Google Pay */
export async function createSetupCheckoutSession(userId: string) {
  const customerId = await getOrCreateStripeCustomer(userId);
  const baseUrl = PUBLIC_BASE_URL || "https://media.ineedprayer.world";

  try {
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: "setup",
      customer: customerId || undefined,
      payment_method_types: ["card"],
      success_url: `${baseUrl}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/payment-cancel`,
      metadata: { userId },
    });

    return {
      url: session.url,
      sessionId: session.id,
    };
  } catch (err: any) {
    const fallbackUrl = `${baseUrl}/payment-setup-complete?user=${userId}`;
    return {
      url: fallbackUrl,
      sessionId: `cs_stub_${Date.now()}`,
      isDevStub: true,
    };
  }
}

/** List saved payment methods for a user */
export async function listPaymentMethods(userId: string) {
  // Sync with Stripe if customer exists
  try {
    const user = await User.findById(userId).select("stripeCustomerId").lean();
    if (user && (user as any).stripeCustomerId) {
      const stripe = getStripe();
      const stripeMethods = await stripe.paymentMethods.list({
        customer: (user as any).stripeCustomerId,
        type: "card",
      });

      for (const sm of stripeMethods.data) {
        const card = sm.card;
        if (!card) continue;
        const exists = await PaymentMethod.findOne({
          user: userId,
          stripePaymentMethodId: sm.id,
        });

        if (!exists) {
          const count = await PaymentMethod.countDocuments({ user: userId });
          const expiryMonth = String(card.exp_month).padStart(2, "0");
          const expiryYear = String(card.exp_year).slice(-2);

          await PaymentMethod.create({
            user: userId,
            brand: card.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1) : "Card",
            last4: card.last4,
            holderName: sm.billing_details?.name || "",
            expiry: `${expiryMonth}/${expiryYear}`,
            isDefault: count === 0,
            stripePaymentMethodId: sm.id,
            type: "card",
          });
        }
      }
    }
  } catch {
    // Non-fatal if Stripe query fails
  }

  const rows = await PaymentMethod.find({ user: userId }).sort({ isDefault: -1, createdAt: -1 }).lean();

  return rows.map((p) => ({
    id: p._id.toString(),
    brand: p.brand || "Visa",
    last4: p.last4,
    holder: p.holderName || "",
    holderName: p.holderName || "",
    expiry: p.expiry || "",
    isDefault: Boolean(p.isDefault),
    stripePaymentMethodId: p.stripePaymentMethodId || "",
    type: p.type || "card",
  }));
}

/** Add a new payment method */
export async function addPaymentMethod(
  userId: string,
  body: {
    brand?: string;
    last4?: string;
    holderName?: string;
    expiry?: string;
    isDefault?: boolean;
    stripePaymentMethodId?: string;
    token?: string;
  }
) {
  const existingCount = await PaymentMethod.countDocuments({ user: userId });
  const shouldBeDefault = body.isDefault || existingCount === 0;

  if (shouldBeDefault) {
    await PaymentMethod.updateMany({ user: userId }, { isDefault: false });
  }

  let brand = body.brand || "Visa";
  let last4 = body.last4 ? body.last4.slice(-4) : "4242";
  let holderName = body.holderName?.trim() ?? "";
  let expiry = body.expiry?.trim() ?? "";

  // If a Stripe payment method ID is passed, retrieve exact card details
  if (body.stripePaymentMethodId && body.stripePaymentMethodId.startsWith("pm_")) {
    try {
      const stripe = getStripe();
      const customerId = await getOrCreateStripeCustomer(userId);
      if (customerId) {
        // Attach to customer if not attached
        try {
          await stripe.paymentMethods.attach(body.stripePaymentMethodId, {
            customer: customerId,
          });
        } catch {
          // Already attached
        }
        if (shouldBeDefault) {
          await stripe.customers.update(customerId, {
            invoice_settings: { default_payment_method: body.stripePaymentMethodId },
          });
        }
      }

      const sm = await stripe.paymentMethods.retrieve(body.stripePaymentMethodId);
      if (sm.card) {
        brand = sm.card.brand ? sm.card.brand.charAt(0).toUpperCase() + sm.card.brand.slice(1) : brand;
        last4 = sm.card.last4;
        expiry = `${String(sm.card.exp_month).padStart(2, "0")}/${String(sm.card.exp_year).slice(-2)}`;
        if (sm.billing_details?.name) holderName = sm.billing_details.name;
      }
    } catch (err: any) {
      console.warn("[PaymentService] Stripe PM attach notice:", err?.message);
    }
  }

  const p = await PaymentMethod.create({
    user: userId,
    brand,
    last4,
    holderName,
    expiry,
    isDefault: shouldBeDefault,
    stripePaymentMethodId: body.stripePaymentMethodId || "",
    token: body.token?.trim() ?? "",
  });

  return {
    id: p._id.toString(),
    brand: p.brand,
    last4: p.last4,
    holder: p.holderName,
    holderName: p.holderName,
    expiry: p.expiry,
    isDefault: p.isDefault,
    stripePaymentMethodId: p.stripePaymentMethodId,
  };
}

/** Update an existing payment method */
export async function updatePaymentMethod(
  userId: string,
  id: string,
  body: {
    holderName?: string;
    expiry?: string;
    isDefault?: boolean;
  }
) {
  const method = await PaymentMethod.findOne({ _id: id, user: userId });
  if (!method) {
    const err = new Error("Payment method not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (body.isDefault) {
    await PaymentMethod.updateMany({ user: userId }, { isDefault: false });
    method.isDefault = true;

    if (method.stripePaymentMethodId) {
      try {
        const user = await User.findById(userId).select("stripeCustomerId").lean();
        if (user && (user as any).stripeCustomerId) {
          const stripe = getStripe();
          await stripe.customers.update((user as any).stripeCustomerId, {
            invoice_settings: { default_payment_method: method.stripePaymentMethodId },
          });
        }
      } catch {
        // Non-fatal
      }
    }
  }

  if (typeof body.holderName === "string") {
    method.holderName = body.holderName.trim();
  }
  if (typeof body.expiry === "string") {
    method.expiry = body.expiry.trim();
  }

  await method.save();

  return {
    id: method._id.toString(),
    brand: method.brand,
    last4: method.last4,
    holder: method.holderName,
    holderName: method.holderName,
    expiry: method.expiry,
    isDefault: method.isDefault,
  };
}

/** Set a payment method as default */
export async function setDefaultPaymentMethod(userId: string, id: string) {
  const method = await PaymentMethod.findOne({ _id: id, user: userId });
  if (!method) {
    const err = new Error("Payment method not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  await PaymentMethod.updateMany({ user: userId }, { isDefault: false });
  method.isDefault = true;
  await method.save();

  if (method.stripePaymentMethodId) {
    try {
      const user = await User.findById(userId).select("stripeCustomerId").lean();
      if (user && (user as any).stripeCustomerId) {
        const stripe = getStripe();
        await stripe.customers.update((user as any).stripeCustomerId, {
          invoice_settings: { default_payment_method: method.stripePaymentMethodId },
        });
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    success: true,
    id: method._id.toString(),
    isDefault: true,
  };
}

/** Remove a payment method */
export async function removePaymentMethod(userId: string, id: string) {
  const method = await PaymentMethod.findOne({ _id: id, user: userId });
  if (!method) {
    const err = new Error("Payment method not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (method.stripePaymentMethodId) {
    try {
      const stripe = getStripe();
      await stripe.paymentMethods.detach(method.stripePaymentMethodId);
    } catch {
      // Ignore if already detached
    }
  }

  const wasDefault = method.isDefault;
  await PaymentMethod.deleteOne({ _id: id, user: userId });

  // If deleted method was default, make the newest one default
  if (wasDefault) {
    const remaining = await PaymentMethod.findOne({ user: userId }).sort({ createdAt: -1 });
    if (remaining) {
      remaining.isDefault = true;
      await remaining.save();
    }
  }
}
