import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { DeviceToken } from "../models/deviceToken.model.js";
import { loadGoogleServiceAccount } from "./iapVerify.service.js";
import { httpError } from "./admin/admin.helpers.js";

export interface PushResult {
  sent: number;
  failed: number;
  configured: boolean;
}

export async function registerDeviceToken(userId: string, token: string, platform: "ios" | "android") {
  if (!token?.trim()) throw httpError("token is required", 400);
  if (platform !== "ios" && platform !== "android") throw httpError("platform must be ios or android", 400);
  await DeviceToken.findOneAndUpdate(
    { token: token.trim() },
    { user: new mongoose.Types.ObjectId(userId), platform },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return { message: "Device registered" };
}

export async function removeDeviceToken(userId: string, token: string) {
  if (!token?.trim()) throw httpError("token is required", 400);
  await DeviceToken.deleteOne({ token: token.trim(), user: userId });
  return { message: "Device removed" };
}

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
let cachedAccess: { token: string; expiresAt: number; projectId: string } | null = null;

/** Access token for Firebase Cloud Messaging, from the same Google service account the app uses. */
async function fcmAccess(): Promise<{ token: string; projectId: string } | null> {
  const sa = loadGoogleServiceAccount();
  if (!sa?.client_email || !sa?.private_key) return null;
  const projectId = process.env.FIREBASE_PROJECT_ID || sa.project_id;
  if (!projectId) return null;
  if (cachedAccess && cachedAccess.expiresAt > Date.now() + 60_000) return cachedAccess;

  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: sa.client_email, scope: FCM_SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 },
    sa.private_key,
    { algorithm: "RS256" }
  );
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const data = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`FCM OAuth failed: ${data.error_description ?? res.status}`);
  }
  cachedAccess = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    projectId,
  };
  return cachedAccess;
}

/** Sends one notification to every device of the given users. Dead tokens are removed. */
export async function sendPushToUsers(
  userIds: mongoose.Types.ObjectId[],
  payload: { title: string; body: string; data?: Record<string, string> }
): Promise<PushResult> {
  const tokens = await DeviceToken.find({ user: { $in: userIds } }).select("token").lean();
  if (tokens.length === 0) return { sent: 0, failed: 0, configured: true };

  const access = await fcmAccess();
  if (!access) return { sent: 0, failed: tokens.length, configured: false };

  const url = `https://fcm.googleapis.com/v1/projects/${access.projectId}/messages:send`;
  let sent = 0;
  let failed = 0;
  const dead: string[] = [];

  for (let i = 0; i < tokens.length; i += 20) {
    const batch = tokens.slice(i, i + 20);
    await Promise.all(
      batch.map(async (t) => {
        try {
          const res = await fetch(url, {
            method: "POST",
            headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              message: {
                token: t.token,
                notification: { title: payload.title, body: payload.body },
                data: payload.data ?? {},
                android: { priority: "high" },
                apns: { payload: { aps: { sound: "default" } } },
              },
            }),
          });
          if (res.ok) {
            sent++;
            return;
          }
          const err = (await res.json().catch(() => ({}))) as { error?: { details?: Array<{ errorCode?: string }> } };
          const code = err.error?.details?.find((d) => d.errorCode)?.errorCode;
          if (code === "UNREGISTERED" || code === "INVALID_ARGUMENT" || res.status === 404) dead.push(t.token);
          failed++;
        } catch {
          failed++;
        }
      })
    );
  }

  if (dead.length) await DeviceToken.deleteMany({ token: { $in: dead } });
  return { sent, failed, configured: true };
}
