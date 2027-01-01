import fs from "fs";
import path from "path";
import crypto from "crypto";
import jwt from "jsonwebtoken";

function getAppleBundleId(): string {
  return (
    process.env.APPLE_BUNDLE_ID ||
    process.env.IOS_BUNDLE_ID ||
    "com.shawntorres.ineedprayer"
  );
}

export function loadApplePrivateKey(): string | null {
  const customPath = process.env.APPLE_PRIVATE_KEY_PATH;
  if (customPath) {
    const full = path.isAbsolute(customPath)
      ? customPath
      : path.join(process.cwd(), customPath);
    if (fs.existsSync(full)) {
      try {
        return fs.readFileSync(full, "utf8");
      } catch {
        return null;
      }
    }
  }

  const defaultPath = path.join(process.cwd(), "keys", "AuthKey_C8MH789N2T.p8");
  if (fs.existsSync(defaultPath)) {
    try {
      return fs.readFileSync(defaultPath, "utf8");
    } catch {
      return null;
    }
  }

  if (
    process.env.APPLE_PRIVATE_KEY &&
    process.env.APPLE_PRIVATE_KEY.includes("PRIVATE KEY")
  ) {
    return process.env.APPLE_PRIVATE_KEY;
  }

  return null;
}

function getGooglePlayPackageName(): string {
  return (
    process.env.GOOGLE_PLAY_PACKAGE_NAME ||
    process.env.GOOGLE_PACKAGE_NAME ||
    "com.ineedprayer"
  );
}

export function normalizeGooglePlayProductId(rawProductId: string): string {
  let s = (rawProductId || "").trim();
  // Strip package prefix if sent like "com.ineedprayer:coins100" or "com.ineedprayer.coins100"
  if (s.includes(":")) {
    s = s.split(":").pop() || s;
  }
  return s.trim();
}

export function computeReceiptHash(receiptOrToken: string): string {
  return crypto.createHash("sha256").update(receiptOrToken.trim()).digest("hex");
}

/** SHA-256 of "Apple Root CA - G3" (apple.com/certificateauthority). */
const APPLE_ROOT_FINGERPRINT =
  "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79";

// The marks Apple puts in the certificates it signs App Store data with
// (1.2.840.113635.100.6.11.1 and 1.2.840.113635.100.6.2.1), DER encoded.
const APPLE_LEAF_OID = Buffer.from("060a2a864886f76364060b01", "hex");
const APPLE_INTERMEDIATE_OID = Buffer.from("060a2a864886f76364060201", "hex");

/**
 * Returns the payload of data signed by the App Store. Throws unless its
 * certificates lead to Apple's root and the signature matches.
 */
export function verifyAppleJws(jws: string): any {
  const fail = (reason: string) => {
    const err = new Error(`Invalid Apple signature: ${reason}`);
    (err as Error & { statusCode?: number }).statusCode = 400;
    return err;
  };

  const decoded = jwt.decode(jws, { complete: true });
  const x5c = (decoded?.header as { x5c?: unknown } | undefined)?.x5c;

  if (!decoded || decoded.header.alg !== "ES256" || !Array.isArray(x5c) || x5c.length !== 3) {
    throw fail("unexpected format");
  }

  let certificates: crypto.X509Certificate[];
  try {
    certificates = x5c.map((item) => new crypto.X509Certificate(Buffer.from(String(item), "base64")));
  } catch {
    throw fail("unreadable certificates");
  }
  const [leaf, intermediate, root] = certificates;

  if (root.fingerprint256 !== APPLE_ROOT_FINGERPRINT) throw fail("unknown root");
  if (
    !intermediate.ca ||
    !intermediate.checkIssued(root) ||
    !intermediate.verify(root.publicKey) ||
    !leaf.checkIssued(intermediate) ||
    !leaf.verify(intermediate.publicKey)
  ) {
    throw fail("broken certificate chain");
  }
  if (!leaf.raw.includes(APPLE_LEAF_OID) || !intermediate.raw.includes(APPLE_INTERMEDIATE_OID)) {
    throw fail("certificate is not for the App Store");
  }

  let payload: any;
  try {
    payload = jwt.verify(jws, leaf.publicKey, { algorithms: ["ES256"] });
  } catch {
    throw fail("signature does not match");
  }

  // A purchase can be delivered long after it was signed.
  const signedAt = Number(payload?.signedDate) || Date.now();
  for (const certificate of certificates) {
    if (signedAt < Date.parse(certificate.validFrom) || signedAt > Date.parse(certificate.validTo)) {
      throw fail("certificate was not valid at the time");
    }
  }

  return payload;
}

/** A transaction signed by Apple that belongs to this app. */
export function verifyAppleTransaction(jws: string): any {
  const transaction = verifyAppleJws(jws);
  if (transaction?.bundleId !== getAppleBundleId()) {
    const err = new Error("Purchase belongs to another app");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }
  return transaction;
}

function looksLikeAppleJws(value: string): boolean {
  const s = String(value || "").trim();
  return s.startsWith("eyJ") && s.split(".").length >= 3;
}

export interface VerifyReceiptResult {
  valid: boolean;
  reason?: string;
  raw?: any;
  productId?: string;
  transactionId?: string;
}

export interface VerifySubscriptionResult extends VerifyReceiptResult {
  /** Stays the same for every renewal: Apple's original id, Google's token. */
  subscriptionId?: string;
  expiresAt?: Date;
  autoRenew?: boolean;
}

/**
 * Lets a developer try purchases without the stores. It has to be asked for, so
 * a server that merely forgot NODE_ENV or its keys never accepts a fake receipt.
 */
function allowUnverifiedPurchases(): boolean {
  return (
    process.env.IAP_ALLOW_UNVERIFIED === "true" &&
    process.env.NODE_ENV !== "production"
  );
}

/**
 * Verifies an Apple App Store receipt or StoreKit 2 JWS.
 */
export async function verifyAppleReceipt(
  receipt: string,
  expectedProductId?: string
): Promise<VerifyReceiptResult> {
  if (!receipt || typeof receipt !== "string") {
    return { valid: false, reason: "Missing receipt" };
  }
  const trimmed = receipt.trim();

  if (looksLikeAppleJws(trimmed)) {
    try {
      const transaction = verifyAppleTransaction(trimmed);

      if (!transaction.transactionId || !transaction.productId) {
        return { valid: false, reason: "Not a purchase" };
      }
      if (transaction.revocationDate) {
        return { valid: false, reason: "Purchase was refunded" };
      }
      if (expectedProductId && transaction.productId !== expectedProductId) {
        return {
          valid: false,
          reason: `productId mismatch: received=${transaction.productId}, expected=${expectedProductId}`,
        };
      }

      return {
        valid: true,
        productId: transaction.productId,
        transactionId: String(transaction.transactionId),
        raw: transaction,
      };
    } catch (err: any) {
      return { valid: false, reason: err?.message || "Invalid Apple JWS payload" };
    }
  }

  const sharedSecret = process.env.APPLE_SHARED_SECRET;
  if (!sharedSecret) {
    if (!allowUnverifiedPurchases()) {
      return { valid: false, reason: "APPLE_SHARED_SECRET is not configured" };
    }
    return {
      valid: true,
      reason: "verification-disabled-non-production",
      productId: expectedProductId,
    };
  }

  const body = JSON.stringify({
    "receipt-data": trimmed,
    password: sharedSecret,
    "exclude-old-transactions": true,
  });

  const tryVerify = async (url: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!res.ok) {
      throw new Error(`Apple verify HTTP ${res.status}`);
    }
    return res.json() as Promise<any>;
  };

  try {
    let data = await tryVerify("https://buy.itunes.apple.com/verifyReceipt");
    if (data?.status === 21007) {
      data = await tryVerify("https://sandbox.itunes.apple.com/verifyReceipt");
    }
    if (data?.status !== 0) {
      return { valid: false, reason: `Apple status=${data?.status}`, raw: data };
    }

    if (data?.receipt?.bundle_id !== getAppleBundleId()) {
      return { valid: false, reason: "Purchase belongs to another app" };
    }

    // One receipt lists every purchase, the newest of this product is meant.
    const purchases: any[] = [
      ...(data?.latest_receipt_info ?? []),
      ...(data?.receipt?.in_app ?? []),
    ]
      .filter((p) => !p.cancellation_date_ms)
      .filter((p) => !expectedProductId || p.product_id === expectedProductId)
      .sort((a, b) => Number(b.purchase_date_ms) - Number(a.purchase_date_ms));

    if (!purchases[0]?.transaction_id) {
      return { valid: false, reason: "productId mismatch in receipt" };
    }

    return {
      valid: true,
      raw: purchases[0],
      productId: purchases[0].product_id,
      transactionId: String(purchases[0].transaction_id),
    };
  } catch (err: any) {
    return { valid: false, reason: err?.message || "Apple verify failed" };
  }
}

export function loadGoogleServiceAccount(): any | null {
  const saPathEnv = process.env.GOOGLE_SERVICE_ACCOUNT_PATH;
  const saJsonEnv =
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.IN_APP_CREDENTIALS;

  if (saPathEnv && String(saPathEnv).trim()) {
    const full = path.isAbsolute(saPathEnv)
      ? saPathEnv
      : path.join(process.cwd(), saPathEnv);
    if (fs.existsSync(full)) {
      try {
        return JSON.parse(fs.readFileSync(full, "utf8"));
      } catch {
        return null;
      }
    }
  }

  // Check default path in keys folder
  const defaultKeysPath = path.join(process.cwd(), "keys", "google-service-account.json");
  if (fs.existsSync(defaultKeysPath)) {
    try {
      return JSON.parse(fs.readFileSync(defaultKeysPath, "utf8"));
    } catch {
      return null;
    }
  }

  // Check for any .json file in keys folder that has client_email
  const keysDir = path.join(process.cwd(), "keys");
  if (fs.existsSync(keysDir)) {
    try {
      const files = fs.readdirSync(keysDir).filter((f) => f.endsWith(".json"));
      for (const file of files) {
        try {
          const content = JSON.parse(fs.readFileSync(path.join(keysDir, file), "utf8"));
          if (content?.client_email && content?.private_key) {
            return content;
          }
        } catch {}
      }
    } catch {}
  }

  if (saJsonEnv && String(saJsonEnv).trim()) {
    const trimmed = String(saJsonEnv).trim();
    if (trimmed.startsWith("{")) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return null;
      }
    }
    const asFile = path.isAbsolute(trimmed)
      ? trimmed
      : path.join(process.cwd(), trimmed);
    if (fs.existsSync(asFile)) {
      try {
        return JSON.parse(fs.readFileSync(asFile, "utf8"));
      } catch {
        return null;
      }
    }
  }

  return null;
}

async function getGoogleAccessToken(sa: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };

  const b64url = (obj: any) =>
    Buffer.from(JSON.stringify(obj))
      .toString("base64")
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");

  const unsigned = `${b64url(header)}.${b64url(payload)}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer
    .sign(sa.private_key)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const jwt = `${unsigned}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  const data = (await res.json()) as any;
  if (!res.ok || !data.access_token) {
    throw new Error(
      `Google OAuth failed: ${data?.error_description || data?.error || res.status}`
    );
  }
  return data.access_token;
}

/**
 * Verifies a Google Play purchase via Google Play Developer API.
 */
export async function verifyGooglePurchase(
  productId: string,
  purchaseToken: string
): Promise<VerifyReceiptResult> {
  if (!productId || !purchaseToken) {
    return { valid: false, reason: "Missing productId or purchaseToken" };
  }

  const cleanProductId = normalizeGooglePlayProductId(productId);
  const packageName = getGooglePlayPackageName();
  const serviceAccount = loadGoogleServiceAccount();

  if (!serviceAccount) {
    if (!allowUnverifiedPurchases()) {
      return { valid: false, reason: "Google Play service account is not configured" };
    }
    return {
      valid: true,
      reason: "verification-disabled-non-production",
      productId: cleanProductId,
    };
  }

  try {
    const accessToken = await getGoogleAccessToken(serviceAccount);
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      packageName
    )}/purchases/products/${encodeURIComponent(cleanProductId)}/tokens/${encodeURIComponent(
      purchaseToken
    )}`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = (await res.json()) as any;

    if (!res.ok) {
      return {
        valid: false,
        reason: `Google HTTP ${res.status}: ${data?.error?.message || ""}`,
        raw: data,
      };
    }

    if (data?.purchaseState !== 0) {
      return {
        valid: false,
        reason: `purchaseState=${data?.purchaseState}`,
        raw: data,
      };
    }

    return {
      valid: true,
      raw: data,
      productId,
      transactionId: data?.orderId || purchaseToken,
    };
  } catch (err: any) {
    return { valid: false, reason: err?.message || "Google verify failed" };
  }
}

/** Verifies a StoreKit 2 subscription purchase. */
export async function verifyAppleSubscription(
  jws: string,
  expectedProductId: string
): Promise<VerifySubscriptionResult> {
  if (!looksLikeAppleJws(jws)) {
    if (allowUnverifiedPurchases()) return unverifiedSubscription(jws, expectedProductId);
    return { valid: false, reason: "A signed StoreKit 2 transaction is required" };
  }

  const result = await verifyAppleReceipt(jws, expectedProductId);
  if (!result.valid) return result;

  const expiresAt = new Date(Number(result.raw?.expiresDate));
  if (Number.isNaN(expiresAt.getTime())) return { valid: false, reason: "Not a subscription" };
  if (expiresAt <= new Date()) return { valid: false, reason: "Subscription has expired" };

  return {
    ...result,
    subscriptionId: String(result.raw.originalTransactionId ?? result.transactionId),
    expiresAt,
    autoRenew: true,
  };
}

const GOOGLE_ENTITLED_STATES = [
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
  // Cancelled, but paid until the expiry date.
  "SUBSCRIPTION_STATE_CANCELED",
];

/** Asks Google Play for the current state of a subscription. */
export async function verifyGoogleSubscription(
  expectedProductId: string,
  purchaseToken: string
): Promise<VerifySubscriptionResult> {
  const serviceAccount = loadGoogleServiceAccount();
  if (!serviceAccount) {
    if (allowUnverifiedPurchases()) {
      return unverifiedSubscription(purchaseToken, expectedProductId);
    }
    return { valid: false, reason: "Google Play service account is not configured" };
  }

  const accessToken = await getGoogleAccessToken(serviceAccount);
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      getGooglePlayPackageName()
    )}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = (await res.json()) as any;

  if (!res.ok) {
    // Not an answer about the subscription, so a webhook should try again.
    if (res.status >= 500 || res.status === 401 || res.status === 403 || res.status === 429) {
      throw new Error(`Google Play is unavailable (HTTP ${res.status})`);
    }
    return { valid: false, reason: `Google HTTP ${res.status}: ${data?.error?.message || ""}` };
  }

  const item = (data?.lineItems ?? []).find((line: any) => line.productId === expectedProductId);
  if (!item) return { valid: false, reason: "productId mismatch", raw: data };

  const expiresAt = new Date(item.expiryTime);
  const result = {
    raw: data,
    productId: item.productId as string,
    transactionId: String(data.latestOrderId ?? item.latestSuccessfulOrderId ?? purchaseToken),
    subscriptionId: purchaseToken,
    expiresAt,
    autoRenew: Boolean(item.autoRenewingPlan?.autoRenewEnabled),
  };

  if (!GOOGLE_ENTITLED_STATES.includes(data.subscriptionState) || !(expiresAt > new Date())) {
    return { ...result, valid: false, reason: `state=${data.subscriptionState}` };
  }
  return { ...result, valid: true };
}

function unverifiedSubscription(token: string, productId: string): VerifySubscriptionResult {
  return {
    valid: true,
    reason: "verification-disabled-non-production",
    productId,
    transactionId: computeReceiptHash(token),
    subscriptionId: computeReceiptHash(token),
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    autoRenew: true,
  };
}

/**
 * Consumes a Google Play product after crediting the user.
 */
export async function consumeGoogleProductServer(
  productId: string,
  purchaseToken: string
): Promise<{ ok: boolean; reason?: string }> {
  if (!productId || !purchaseToken) {
    return { ok: false, reason: "Missing productId or purchaseToken" };
  }

  const cleanProductId = normalizeGooglePlayProductId(productId);
  const packageName = getGooglePlayPackageName();
  const serviceAccount = loadGoogleServiceAccount();
  if (!serviceAccount) {
    return { ok: true };
  }

  try {
    const accessToken = await getGoogleAccessToken(serviceAccount);
    const consumeUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      packageName
    )}/purchases/products/${encodeURIComponent(cleanProductId)}/tokens/${encodeURIComponent(
      purchaseToken
    )}:consume`;

    const res = await fetch(consumeUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const cErr = (await res.json().catch(() => ({}))) as any;
      return { ok: false, reason: cErr?.error?.message || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, reason: err?.message || "Google consume failed" };
  }
}
