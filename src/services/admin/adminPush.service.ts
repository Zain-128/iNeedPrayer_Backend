import mongoose from "mongoose";
import { audienceUserIds } from "../audience.service.js";
import { sendPushToUsers } from "../push.service.js";
import { getNotificationSettings } from "./adminSettings.service.js";
import { PushNotification } from "../../models/pushNotification.model.js";
import {
  parsePageLimit,
  listMeta,
  escapeRegex,
  httpError,
  formatDisplayDate,
} from "./admin.helpers.js";

function mapPush(p: {
  _id: { toString(): string };
  title: string;
  message?: string;
  audience?: string;
  status?: string;
  recipients?: number;
  opened?: number;
  clicked?: number;
  deepLink?: string;
  scheduledAt?: Date | null;
  sentAt?: Date | null;
  sentByName?: string;
  createdAt?: Date;
  updatedAt?: Date;
}) {
  return {
    id: p._id.toString(),
    title: p.title,
    message: p.message ?? "",
    audience: p.audience ?? "All Users",
    status: p.status ?? "Draft",
    recipients: p.recipients ?? 0,
    opened: p.opened ?? 0,
    clicked: p.clicked ?? 0,
    deepLink: p.deepLink ?? "",
    scheduledAt: p.scheduledAt?.toISOString() ?? "",
    sentAt: p.sentAt?.toISOString() ?? "",
    sentBy: p.sentByName ?? "Admin",
    createdAt: formatDisplayDate(p.createdAt),
    updatedAt: formatDisplayDate(p.updatedAt),
  };
}

export async function listPushNotifications(q: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(q);
  const filter: Record<string, unknown> = {};

  if (typeof q.search === "string" && q.search.trim()) {
    const re = new RegExp(escapeRegex(q.search.trim()), "i");
    filter.$or = [{ title: re }, { message: re }];
  }

  if (typeof q.status === "string" && q.status.trim()) {
    filter.status = q.status.trim();
  }

  if (typeof q.audience === "string" && q.audience.trim()) {
    filter.audience = q.audience.trim();
  }

  const [rows, total] = await Promise.all([
    PushNotification.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PushNotification.countDocuments(filter),
  ]);

  return {
    data: rows.map(mapPush),
    meta: listMeta(page, limit, total),
  };
}

export async function getPushNotification(id: string) {
  const doc = await PushNotification.findById(id).lean();
  if (!doc) throw httpError("Push notification not found", 404);
  return mapPush(doc);
}

export async function createPushNotification(input: {
  title: string;
  message?: string;
  audience?: string;
  scheduledAt?: string;
  deepLink?: string;
}) {
  if (!input.title?.trim()) {
    throw httpError("title is required", 400);
  }
  const doc = await PushNotification.create({
    title: input.title.trim(),
    message: input.message ?? "",
    audience: input.audience ?? "All Users",
    status: input.scheduledAt ? "Scheduled" : "Draft",
    scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
    deepLink: input.deepLink ?? "",
  });
  return mapPush(doc);
}

export async function updatePushNotification(
  id: string,
  data: Record<string, unknown>
) {
  const doc = await PushNotification.findByIdAndUpdate(id, data, {
    new: true,
    runValidators: true,
  }).lean();
  if (!doc) throw httpError("Push notification not found", 404);
  return mapPush(doc);
}

export async function deletePushNotification(id: string) {
  const doc = await PushNotification.findByIdAndDelete(id).lean();
  if (!doc) throw httpError("Push notification not found", 404);
  return { message: "Push notification deleted", id };
}

/** Quiet hours are in UTC, e.g. 22:00 to 07:00. Scheduled pushes wait until they end. */
export function inQuietHours(now: Date, start?: unknown, end?: unknown) {
  const re = /^([01]\d|2[0-3]):([0-5]\d)$/;
  if (typeof start !== "string" || typeof end !== "string" || !re.test(start) || !re.test(end)) return false;
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const cur = now.getUTCHours() * 60 + now.getUTCMinutes();
  const from = minutes(start);
  const to = minutes(end);
  if (from === to) return false;
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

/**
 * Sends one push notification to its audience. Claimed first, so it goes out once.
 * Respects the notification settings: pushEnabled, and quiet hours for scheduled sends.
 */
export async function dispatchPushNotification(id: string, opts: { scheduled?: boolean } = {}) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const settings = await getNotificationSettings();
  if (settings.pushEnabled === false) {
    throw httpError("Push notifications are turned off in the notification settings", 409);
  }
  if (opts.scheduled && inQuietHours(new Date(), settings.quietHoursStart, settings.quietHoursEnd)) {
    return null; // try again on the next minute
  }

  const claimed = await PushNotification.findOneAndUpdate(
    { _id: id, status: { $in: ["Draft", "Scheduled"] } },
    { status: "Sending" },
    { new: true }
  );
  if (!claimed) {
    const exists = await PushNotification.exists({ _id: id });
    if (!exists) throw httpError("Push notification not found", 404);
    throw httpError("This push notification was already sent or is being sent", 409);
  }

  try {
    const ids = await audienceUserIds(claimed.audience);
    const result = await sendPushToUsers(ids, {
      title: claimed.title,
      body: claimed.message ?? "",
      data: claimed.deepLink ? { deepLink: claimed.deepLink } : {},
    });
    if (!result.configured) {
      claimed.status = "Failed";
      await claimed.save();
      throw httpError("Push is not configured on the server: the Google service account is missing", 503);
    }
    claimed.recipients = result.sent;
    // Devices that could not be reached count as failures; no registered devices is not a failure.
    claimed.status = result.failed > 0 && result.sent === 0 ? "Failed" : "Sent";
    claimed.sentAt = new Date();
    await claimed.save();
    return { ...mapPush(claimed.toObject()), delivered: result.sent, failedDevices: result.failed };
  } catch (err) {
    if (claimed.status === "Sending") {
      claimed.status = "Failed";
      await claimed.save();
    }
    throw err;
  }
}

export async function sendPushNotification(id: string) {
  return dispatchPushNotification(id);
}
