import emailUnsubscribeRoutes from "./routes/emailUnsubscribe.routes.js";
import { maintenanceMode } from "./middleware/maintenance.middleware.js";
import "dotenv/config";
import express from "express";
import authRoutes from "./routes/auth.routes.js";
import socialAuthRoutes from "./routes/socialAuth.js";
import testRoutes from "./routes/test.routes.js";
import postsRoutes from "./routes/posts.routes.js";
import commentsRoutes from "./routes/comments.routes.js";
import usersRoutes from "./routes/users.routes.js";
import churchesRoutes from "./routes/churches.routes.js";
import groupsRoutes from "./routes/groups.routes.js";
import conversationsRoutes from "./routes/conversations.routes.js";
import notificationsRoutes from "./routes/notifications.routes.js";
import paymentRoutes from "./routes/payment.routes.js";
import subscriptionRoutes from "./routes/subscription.routes.js";
import uploadRoutes from "./routes/upload.routes.js";
import friendsRoutes from "./routes/friends.routes.js";
import blockRoutes from "./routes/block.routes.js";
import socialRoutes from "./routes/social.routes.js";
import profileRoutes from "./routes/profile.routes.js";
import liveStreamRoutes from "./routes/liveStream.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import walletRoutes from "./routes/wallet.routes.js";
import websiteRoutes from "./routes/website.routes.js";
import searchRoutes from "./routes/search.routes.js";
import translateRoutes from "./routes/translate.routes.js";
import { dbConnect } from "./configs/db.connect.js";
import { ALLOWED_ORIGINS, UPLOAD_ROOT, STRIPE_WEBHOOK_SECRET } from "./contants.js";
import { ensureUploadDir } from "./utils/ensureUploadDir.js";
import * as stripeService from "./services/stripe.service.js";
import * as subscriptionService from "./services/subscription.service.js";
import type Stripe from "stripe";

const app = express();

void ensureUploadDir()
  .then(() => console.log(`Uploads dir ready: ${UPLOAD_ROOT}`))
  .catch((err) => console.error("Could not create uploads dir:", err));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS?.length) {
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    }
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, PATCH, DELETE, OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Stripe-Signature"
  );
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

/* ─── Stripe Webhook (raw body required — must be before express.json()) ─── */
if (STRIPE_WEBHOOK_SECRET) {
  const stripeWebhookHandler = async (req: express.Request, res: express.Response) => {
    try {
      const sig = req.headers["stripe-signature"] as string;
      const event = stripeService.constructWebhookEvent(
        req.body as Buffer,
        sig
      );

      switch (event.type) {
        case "checkout.session.completed":
          await stripeService.handleCheckoutCompleted(
            event.data.object as Stripe.Checkout.Session
          );
          break;
        case "invoice.payment_succeeded":
          await stripeService.handleInvoicePaymentSucceeded(
            event.data.object as Stripe.Invoice
          );
          break;
        case "customer.subscription.deleted":
          await stripeService.handleSubscriptionDeleted(
            event.data.object as Stripe.Subscription
          );
          break;
      }

      res.json({ received: true });
    } catch (err: any) {
      console.error("Stripe webhook error:", err.message);
      res.status(400).json({ error: `Webhook Error: ${err.message}` });
    }
  };

  const rawJsonParser = express.raw({ type: "application/json" });
  app.post("/api/webhook/stripe", rawJsonParser, stripeWebhookHandler);
  app.post("/api/stripe/webhook", rawJsonParser, stripeWebhookHandler);
  app.post("/api/webhooks/stripe", rawJsonParser, stripeWebhookHandler);
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Apple App Store Server Notifications V2 Webhook
app.post("/api/webhooks/apple", async (req, res) => {
  try {
    const result = await subscriptionService.handleAppleServerNotification(req.body);
    return res.json(result);
  } catch (err: any) {
    // Anything but 200 makes the store send the notification again.
    console.error("[AppleWebhook] Error:", err?.message);
    return res.status(err?.statusCode ?? 500).json({ received: false });
  }
});

// Google Play Real-Time Developer Notifications (RTDN) Webhook
app.post("/api/webhooks/google", async (req, res) => {
  try {
    const result = await subscriptionService.handleGoogleServerNotification(req.body);
    return res.json(result);
  } catch (err: any) {
    // Anything but 200 makes the store send the notification again.
    console.error("[GoogleWebhook] Error:", err?.message);
    return res.status(err?.statusCode ?? 500).json({ received: false });
  }
});
app.use(
  "/uploads",
  express.static(UPLOAD_ROOT, {
    fallthrough: true,
    maxAge: "7d",
    setHeaders(res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  })
);

// Ensure DB is connected (needed for Vercel serverless; no-op after first connect)
let dbConnected = false;
app.use(async (_req, _res, next) => {
  if (!dbConnected) {
    try {
      await dbConnect();
      dbConnected = true;
    } catch (err) {
      console.error("DB connect error:", err);
    }
  }
  next();
});

app.use(maintenanceMode);

app.use("/api/email", emailUnsubscribeRoutes);
app.use("/api/auth", authRoutes);
app.use("/auth", authRoutes);
app.use("/api/auth", socialAuthRoutes);
app.use("/auth", socialAuthRoutes);
app.use("/api/test", testRoutes);
app.use("/api/posts", postsRoutes);
app.use("/api/comments", commentsRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/churches", churchesRoutes);
app.use("/api/groups", groupsRoutes);
app.use("/api/conversations", conversationsRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/payment-methods", paymentRoutes);
app.use("/api/payment", paymentRoutes);
app.use("/api/subscription", subscriptionRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/friends", friendsRoutes);
app.use("/api/block", blockRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/live", liveStreamRoutes);
app.use("/api/live-stream", liveStreamRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/website", websiteRoutes);
app.use("/api/search", searchRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/translate", translateRoutes);
app.use("/translate", translateRoutes);
app.use("/api", translateRoutes);
app.use("/api", socialRoutes);

// Where Stripe sends the browser back to. The app checks the result by itself.
const sendReturnPage = (title: string) => (_req: express.Request, res: express.Response) => {
  res.type("html").send(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:sans-serif;text-align:center;padding:64px 24px"><h1>${title}</h1><p>You can close this page and return to the I Need Prayer app.</p></body>`
  );
};
app.get(["/coins/success", "/subscription/success"], sendReturnPage("Payment received"));
app.get("/payment-success", sendReturnPage("Card saved"));
app.get(["/coins/cancel", "/subscription/cancel", "/payment-cancel"], sendReturnPage("Payment cancelled"));

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

export default app;
