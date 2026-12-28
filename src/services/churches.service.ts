import crypto from "crypto";
import mongoose from "mongoose";
import { Church } from "../models/church.model.js";
import { ChurchFollow } from "../models/churchFollow.model.js";
import { ChurchMember } from "../models/churchMember.model.js";
import { ChurchInvite } from "../models/churchInvite.model.js";
import { User } from "../models/user.model.js";
import { ChurchEvent } from "../models/event.model.js";
import {
  EventRsvp,
  EVENT_RSVP_STATUSES,
  type EventRsvpStatus,
} from "../models/eventRsvp.model.js";
import { FriendRequest } from "../models/friendRequest.model.js";
import { UserBlock } from "../models/userBlock.model.js";
import { UserSubscription, activeSubscriptionFilter } from "../models/userSubscription.model.js";
import { LiveStreamSettings } from "../models/liveStreamSettings.model.js";
import { Post } from "../models/post.model.js";
import { Donation } from "../models/donation.model.js";
import { EntityWallet } from "../models/entityWallet.model.js";
import { LiveStreamSession } from "../models/liveStreamSession.model.js";
import { createNotification, notifyMany } from "./notifications.service.js";
import { isSmtpConfigured } from "../contants.js";
import { queueEmail, sendEmail } from "./email/mailer.js";
import {
  churchVerificationCodeEmail,
  churchVerifiedEmail,
} from "./email/templates.js";

const CHURCH_CODE_TTL_MINUTES = 15;
const CHURCH_VERIFY_MAX_ATTEMPTS = 5;
const CHURCH_RESEND_COOLDOWN_MS = 60 * 1000; // 60s cooldown to protect SMTP

import { sendVerificationSms } from "./sms.service.js";

/** True only when the message really left; without Twilio it is just simulated. */
async function sendChurchVerificationSms(
  phone: string,
  churchName: string,
  code: string
): Promise<boolean> {
  const result = await sendVerificationSms(phone, code, churchName);
  return result.success && !result.simulated;
}
import { formatCountLabel } from "../utils/mappers.js";
import {
  normalizeChurchInput,
  validateCreateChurchInput,
  type NormalizedChurchInput,
} from "../utils/churchInput.js";

export type ChurchFilter =
  | "recommended"
  | "most_followed"
  | "nearest"
  | "trending_posts"
  | "trending_search";

export type ChurchMemberRole = "owner" | "admin" | "editor" | "member";

export interface ChurchPermissions {
  isOwner: boolean;
  canEditChurch: boolean;
  canManageAdmins: boolean;
  canManageEditors: boolean;
  canManageFollowers: boolean;
  canManageInvitations: boolean;
  canManageEvents: boolean;
  canManagePosts: boolean;
  canManageLiveStreams: boolean;
  canAccessAnalytics: boolean;
  canManageWallet: boolean;
  canManageWithdrawals: boolean;
  canDeleteChurch: boolean;
}

export function getChurchPermissionsForRole(role: string): ChurchPermissions {
  const isOwner = role === "owner";
  const isAdmin = role === "admin";
  const isEditor = role === "editor";

  return {
    isOwner,
    canEditChurch: isOwner || isAdmin,
    canManageAdmins: isOwner,
    canManageEditors: isOwner || isAdmin,
    canManageFollowers: isOwner || isAdmin,
    canManageInvitations: isOwner || isAdmin,
    canManageEvents: isOwner || isAdmin || isEditor,
    canManagePosts: isOwner || isAdmin || isEditor,
    canManageLiveStreams: isOwner || isAdmin,
    canAccessAnalytics: isOwner || isAdmin,
    canManageWallet: isOwner,
    canManageWithdrawals: isOwner,
    canDeleteChurch: isOwner,
  };
}

type ChurchMutable = {
  name: string;
  email: string;
  phone?: string;
  isVerified: boolean;
  verificationCode: string | null;
  verificationCodeExpiresAt: Date | null;
  createdBy?: mongoose.Types.ObjectId | null;
  memberCount?: number;
  followerCount: number;
  save(): Promise<unknown>;
  deleteOne(): Promise<unknown>;
  set(update: Record<string, unknown>): void;
};

type ChurchDoc = mongoose.FlattenMaps<Record<string, unknown>> & {
  _id: mongoose.Types.ObjectId;
  name: string;
  locationShort: string;
  locationFull?: string;
  country?: string;
  state?: string;
  city?: string;
  streetAddress?: string;
  landmark?: string;
  followerCount: number;
  memberCount?: number;
  image: string;
  bannerImage?: string;
  images?: string[];
  website?: string;
  email?: string;
  phone?: string;
  denomination?: string;
  shortBio?: string;
  about?: string;
  liveStreamUrl?: string;
  pastorName?: string;
  socialLinks?: Array<{ platform?: string; url?: string }>;
  isVerified?: boolean;
  createdBy?: mongoose.Types.ObjectId | null;
};

function generateVerificationCode(): string {
  return String(crypto.randomInt(10_000, 100_000));
}

async function assertChurchManager(
  churchId: string,
  userId: string
): Promise<{ church: ChurchMutable }> {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  const doc = church as unknown as ChurchMutable;
  if (church.createdBy?.toString() === userId) {
    return { church: doc };
  }
  const member = await ChurchMember.findOne({
    church: churchId,
    user: userId,
    role: { $in: ["owner", "admin"] },
  });
  if (!member) {
    const err = new Error("Not allowed");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
  return { church: doc };
}

export async function getChurchUserRole(
  churchId: string,
  userId?: string
): Promise<{ role: "owner" | "admin" | "editor" | "member" | "follower" | "none"; church: any }> {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (!userId) {
    return { role: "none", church };
  }

  if (church.createdBy?.toString() === userId) {
    return { role: "owner", church };
  }

  const member = await ChurchMember.findOne({ church: churchId, user: userId }).lean();
  if (member?.role && ["owner", "admin", "editor", "member"].includes(member.role)) {
    return { role: member.role as any, church };
  }

  const isFollowing = await ChurchFollow.exists({ church: churchId, user: userId });
  if (isFollowing) {
    return { role: "follower", church };
  }

  return { role: "none", church };
}

export async function getUserChurchPermissions(churchId: string, userId: string) {
  const { role } = await getChurchUserRole(churchId, userId);
  return {
    role,
    permissions: getChurchPermissionsForRole(role),
  };
}

export async function assertChurchPermission(
  churchId: string,
  userId: string,
  permKey: keyof ChurchPermissions
) {
  const { role, church } = await getChurchUserRole(churchId, userId);
  const perms = getChurchPermissionsForRole(role);
  if (!perms[permKey]) {
    const err = new Error(`Forbidden: You do not have permission to perform this action (${String(permKey)})`);
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
  return { church, role, perms };
}

function mapChurch(
  c: ChurchDoc,
  userId?: string,
  followedSet?: Set<string>,
  myChurchSet?: Set<string>
) {
  const id = c._id.toString();
  const banner = c.bannerImage || c.image || "";
  const image = c.image ?? "";
  const email = c.email ?? "";
  const phone = c.phone ?? "";
  const about = c.about ?? "";
  const pastorName = c.pastorName ?? "";
  const socialLinks = (c.socialLinks ?? [])
    .filter((s) => s?.platform && s?.url)
    .map((s) => ({
      platform: String(s.platform).trim(),
      url: String(s.url).trim(),
    }));

  const rawImages: string[] = Array.isArray(c.images) ? c.images : [];
  const images = rawImages
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);

  return {
    id,
    // Canonical fields
    name: c.name,
    locationShort: c.locationShort ?? "",
    locationFull: c.locationFull ?? "",
    country: c.country ?? "",
    state: c.state ?? "",
    city: c.city ?? "",
    streetAddress: c.streetAddress ?? "",
    landmark: c.landmark ?? "",
    followersLabel: formatCountLabel(c.followerCount ?? 0, "followers"),
    membersLabel: formatCountLabel(c.memberCount ?? 1, "members"),
    image,
    bannerImage: banner,
    banner,
    images,
    website: c.website ?? "",
    email,
    phone,
    denomination: c.denomination ?? "",
    shortBio: c.shortBio ?? "",
    about,
    liveStreamUrl: c.liveStreamUrl ?? "",
    pastorName,
    socialLinks,
    isVerified: !!c.isVerified,
    isFollowed: userId && followedSet ? followedSet.has(id) : false,
    isMyChurch:
      userId && myChurchSet
        ? myChurchSet.has(id)
        : c.createdBy?.toString() === userId,
    followerCount: c.followerCount ?? 0,
    memberCount: c.memberCount ?? 1,

    // UI aliases (CreateChurch / EditChurch payload shape)
    churchName: c.name,
    businessEmail: email,
    businessPhone: phone,
    pastorOrLeaderName: pastorName,
    aboutChurch: about,
    logo: image,
  };
}

async function loadUserContext(userId?: string) {
  let followedSet = new Set<string>();
  let myChurchSet = new Set<string>();
  if (!userId) return { followedSet, myChurchSet };

  const [follows, owned, adminMemberships] = await Promise.all([
    ChurchFollow.find({ user: userId }).select("church").lean(),
    Church.find({ createdBy: userId }).select("_id").lean(),
    ChurchMember.find({ user: userId }).select("church role").lean(),
  ]);

  followedSet = new Set(follows.map((f) => f.church.toString()));
  myChurchSet = new Set(owned.map((m) => m._id.toString()));
  for (const m of adminMemberships) {
    if (m.role === "owner" || m.role === "admin") {
      myChurchSet.add(m.church.toString());
    }
  }
  return { followedSet, myChurchSet };
}

export async function listChurches(opts: {
  userId?: string;
  q?: string;
  filter?: ChurchFilter;
  tab?: "my" | "followed";
}) {
  let sort: Record<string, 1 | -1> = { followerCount: -1 };
  if (
    opts.filter === "nearest" ||
    opts.filter === "trending_posts" ||
    opts.filter === "trending_search"
  ) {
    sort = { updatedAt: -1 };
  }

  const q = opts.q?.trim();
  const rx = q
    ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    : null;
  const mongoFilter: Record<string, unknown> = rx
    ? {
        $or: [
          { name: rx },
          { locationShort: rx },
          { about: rx },
          { city: rx },
          { country: rx },
        ],
      }
    : {};

  // Public browse only shows approved churches; "my" / "followed" keep owner's view
  if (opts.tab !== "my" && opts.tab !== "followed") {
    mongoFilter.status = "Approved";
  }

  let docs = await Church.find(mongoFilter).sort(sort).limit(100).lean();

  const { followedSet, myChurchSet } = await loadUserContext(opts.userId);

  if (opts.userId && opts.tab === "my") {
    docs = docs.filter((c) => myChurchSet.has(c._id.toString()));
  }
  if (opts.userId && opts.tab === "followed") {
    docs = docs.filter((c) => followedSet.has(c._id.toString()));
  }

  return docs.map((c) =>
    mapChurch(c as ChurchDoc, opts.userId, followedSet, myChurchSet)
  );
}

export async function discoverChurches(opts: { userId?: string; q?: string }) {
  const q = opts.q?.trim();
  const rx = q
    ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    : null;
  const mongoFilter: Record<string, unknown> = {
    status: "Approved",
    ...(rx
      ? {
          $or: [{ name: rx }, { locationShort: rx }, { city: rx }],
        }
      : {}),
  };

  let docs = await Church.find(mongoFilter)
    .sort({ followerCount: -1 })
    .limit(100)
    .lean();

  const { followedSet, myChurchSet } = await loadUserContext(opts.userId);

  if (opts.userId) {
    docs = docs.filter(
      (c) =>
        !myChurchSet.has(c._id.toString()) &&
        !followedSet.has(c._id.toString())
    );
  }

  return docs.map((c) =>
    mapChurch(c as ChurchDoc, opts.userId, followedSet, myChurchSet)
  );
}

export async function getChurch(id: string, userId?: string) {
  const c = await Church.findById(id).lean();
  if (!c) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  const { followedSet, myChurchSet } = await loadUserContext(userId);
  const isMine = userId ? myChurchSet.has(c._id.toString()) : false;
  if (
    ((c as any).status === "Suspended" || (c as any).status === "Rejected") &&
    !isMine
  ) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  return mapChurch(c as ChurchDoc, userId, followedSet, myChurchSet);
}

function applyNormalizedToChurch(
  church: ChurchMutable,
  input: NormalizedChurchInput,
  partial = false
) {
  const fields: (keyof NormalizedChurchInput)[] = [
    "name",
    "website",
    "country",
    "state",
    "city",
    "streetAddress",
    "landmark",
    "locationShort",
    "locationFull",
    "email",
    "phone",
    "shortBio",
    "about",
    "image",
    "bannerImage",
    "denomination",
    "liveStreamUrl",
    "pastorName",
  ];
  for (const f of fields) {
    const v = input[f];
    if (typeof v !== "string") continue;
    if (partial && v === "") continue;
    if (!partial || v !== undefined) {
      (church as unknown as Record<string, string>)[f] = v;
    }
  }

  // socialLinks: on create always set; on PATCH only if client sent the key
  if (!partial || input.socialLinksProvided) {
    (church as unknown as Record<string, unknown>).socialLinks =
      input.socialLinks ?? [];
  }

  // images: on create always set; on PATCH only if client sent the key
  if (!partial || input.images !== undefined) {
    (church as unknown as Record<string, unknown>).images = input.images || [];
  }
}

export async function createChurch(
  userId: string,
  body: Record<string, unknown> | null | undefined,
  opts?: { skipVerification?: boolean; verificationCode?: string }
) {
  const input = normalizeChurchInput(body);
  const validationError = validateCreateChurchInput(input);
  if (validationError) {
    const err = new Error(validationError);
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const existingOwned = await Church.findOne({ createdBy: userId }).select("_id");
  if (existingOwned) {
    const err = new Error("You can only create one church");
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  const code =
    opts?.verificationCode?.trim() ||
    (opts?.skipVerification ? null : generateVerificationCode());
  const isVerified = Boolean(opts?.skipVerification);

  const c = await Church.create({
    name: input.name,
    website: input.website,
    country: input.country,
    state: input.state,
    city: input.city,
    streetAddress: input.streetAddress,
    landmark: input.landmark,
    locationShort: input.locationShort,
    locationFull: input.locationFull,
    email: input.email,
    phone: input.phone,
    shortBio: input.shortBio,
    about: input.about,
    image: input.image,
    bannerImage: input.bannerImage,
    images: input.images || [],
    denomination: input.denomination,
    liveStreamUrl: input.liveStreamUrl,
    pastorName: input.pastorName,
    socialLinks: input.socialLinks,
    isVerified: !!isVerified,
    verificationCode: isVerified ? null : code,
    verificationCodeExpiresAt: isVerified
      ? null
      : new Date(Date.now() + CHURCH_CODE_TTL_MINUTES * 60 * 1000),
    createdBy: userId,
    memberCount: 1,
  });

  await ChurchMember.create({
    user: userId,
    church: c._id,
    role: "owner",
  });

  const { ensureEntityWallet } = await import("./wallet.service.js");
  void ensureEntityWallet("church", c._id.toString());

  const church = await getChurch(c._id.toString(), userId);

  let sentSms = false;

  if (!isVerified && code) {
    if (c.email?.trim() && isSmtpConfigured()) {
      try {
        const sent = await sendEmail(
          c.email.trim(),
          churchVerificationCodeEmail({ churchName: c.name, code, minutes: CHURCH_CODE_TTL_MINUTES })
        );
        if (!sent) console.warn(`[church] Verification email not sent for church ${c._id}`);
      } catch (e: any) {
        console.warn("[church] Failed to send verification email:", e?.message);
      }
    }

    if (c.phone?.trim()) {
      try {
        sentSms = await sendChurchVerificationSms(c.phone.trim(), c.name, code);
      } catch (e: any) {
        console.warn("[church] Failed to send verification SMS:", e?.message);
      }
    }
  }

  const { recordAdminActivity } = await import(
    "./admin/adminActivity.service.js"
  );
  void recordAdminActivity({
    type: isVerified ? "church_created" : "church_pending",
    title: isVerified
      ? "New church created"
      : "New church pending verification",
    message: c.name,
    refType: "church",
    refId: c._id.toString(),
    actorId: userId,
    meta: { isVerified: !!isVerified },
  });

  return {
    church,
    verificationRequired: !isVerified,
    channel: sentSms ? "phone" : "email",
    target: (sentSms ? c.phone?.trim() : c.email?.trim()) || "",
  };
}

export async function updateChurch(
  churchId: string,
  userId: string,
  body: Record<string, unknown> | null | undefined
) {
  const { church } = await assertChurchManager(churchId, userId);
  const input = normalizeChurchInput(body);
  if (input.name === "" && (body as { name?: string })?.name !== "") {
    const err = new Error("Church name is required");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }
  applyNormalizedToChurch(church, input, true);
  if (input.name) church.name = input.name;
  await church.save();
  return getChurch(churchId, userId);
}

export async function deleteChurch(churchId: string, userId: string) {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  if (church.createdBy?.toString() !== userId) {
    const err = new Error("Only the church owner can delete");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
  const eventIds = await ChurchEvent.find({ churchId }).distinct("_id");
  await Promise.all([
    EventRsvp.deleteMany({ event: { $in: eventIds } }),
    ChurchEvent.deleteMany({ churchId }),
    ChurchFollow.deleteMany({ church: churchId }),
    ChurchMember.deleteMany({ church: churchId }),
    church.deleteOne(),
  ]);
  return { ok: true };
}

export async function sendChurchVerification(
  churchId: string,
  userId: string,
  channel?: "email" | "phone" | "sms"
) {
  const { church } = await assertChurchManager(churchId, userId);
  if (church.isVerified) {
    return { ok: true, alreadyVerified: true };
  }

  const rawChurch = await Church.findById(churchId).select("+verificationRequestedAt");
  const lastRequested = (rawChurch as any)?.verificationRequestedAt?.getTime() ?? 0;
  if (Date.now() - lastRequested < CHURCH_RESEND_COOLDOWN_MS) {
    const waitSeconds = Math.max(
      1,
      Math.ceil((CHURCH_RESEND_COOLDOWN_MS - (Date.now() - lastRequested)) / 1000)
    );
    const err = new Error(`Please wait ${waitSeconds}s before requesting a new verification code.`);
    (err as Error & { statusCode?: number }).statusCode = 429;
    throw err;
  }

  const code = generateVerificationCode();
  church.verificationCode = code;
  church.verificationCodeExpiresAt = new Date(Date.now() + CHURCH_CODE_TTL_MINUTES * 60 * 1000);
  (church as any).verificationAttempts = 0;
  (church as any).verificationRequestedAt = new Date();
  await church.save();

  const sendEmailChannel = channel !== "phone" && channel !== "sms";
  const sendSmsChannel = channel !== "email";

  let sentEmail = false;
  let sentSms = false;

  if (sendEmailChannel && church.email?.trim() && isSmtpConfigured()) {
    try {
      sentEmail = await sendEmail(
        church.email.trim(),
        churchVerificationCodeEmail({ churchName: church.name, code, minutes: CHURCH_CODE_TTL_MINUTES })
      );
    } catch (e: any) {
      console.warn("[church] Could not send verification email:", e?.message);
    }
  }

  if (sendSmsChannel && church.phone?.trim()) {
    try {
      sentSms = await sendChurchVerificationSms(church.phone.trim(), church.name, code);
    } catch (e: any) {
      console.warn("[church] Could not send verification SMS:", e?.message);
    }
  }

  if (!sentEmail && !sentSms) {
    const err = new Error("We could not send the verification code. Please try again later.");
    (err as Error & { statusCode?: number }).statusCode = 502;
    throw err;
  }

  const primaryChannel = sentSms ? "phone" : "email";
  const primaryTarget = sentSms ? church.phone : church.email;

  return {
    ok: true,
    channel: primaryChannel,
    email: church.email,
    phone: church.phone,
    target: primaryTarget,
  };
}

export async function verifyChurch(
  churchId: string,
  code: string,
  userId?: string
) {
  const fail = (message: string, statusCode: number) => {
    const err = new Error(message);
    (err as Error & { statusCode?: number }).statusCode = statusCode;
    return err;
  };

  // Counted before comparing, so parallel guesses cannot get past the limit.
  const raw = await Church.findOneAndUpdate(
    {
      _id: churchId,
      verificationCode: { $type: "string" },
      verificationCodeExpiresAt: { $gt: new Date() },
      verificationAttempts: { $not: { $gte: CHURCH_VERIFY_MAX_ATTEMPTS } },
    },
    { $inc: { verificationAttempts: 1 } },
    { new: true }
  ).select("+verificationCode +verificationCodeExpiresAt");

  if (!raw) {
    const existing = await Church.findById(churchId).select("+verificationAttempts");
    if (!existing) throw fail("Church not found", 404);
    if (((existing as any).verificationAttempts ?? 0) >= CHURCH_VERIFY_MAX_ATTEMPTS) {
      throw fail("Too many incorrect attempts. Please request a new code.", 429);
    }
    throw fail("Invalid or expired verification code. Please request a new one.", 400);
  }

  const church = raw as unknown as ChurchMutable;

  if (String(code ?? "").trim() !== church.verificationCode) {
    throw fail("Invalid verification code. Please check your church email.", 400);
  }

  church.isVerified = true;
  church.verificationCode = null;
  church.verificationCodeExpiresAt = null;
  await church.save();
  if (church.email) {
    queueEmail(church.email, churchVerifiedEmail(church.name));
  }

  return {
    ok: true,
    church: await getChurch(churchId, userId),
  };
}

export async function toggleFollowChurch(userId: string, churchId: string) {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  const ex = await ChurchFollow.findOne({ user: userId, church: churchId });
  if (ex) {
    await ex.deleteOne();
    church.followerCount = Math.max(0, church.followerCount - 1);
    await church.save();
    return {
      following: false,
      followerCount: church.followerCount,
      followersLabel: formatCountLabel(church.followerCount, "followers"),
    };
  }
  await ChurchFollow.create({ user: userId, church: churchId });
  church.followerCount += 1;
  await church.save();

  // If there was a pending church invite for this user, mark it accepted
  await ChurchInvite.updateOne(
    { church: churchId, user: userId, status: "pending" },
    { $set: { status: "accepted" } }
  ).catch(() => null);

  return {
    following: true,
    followerCount: church.followerCount,
    followersLabel: formatCountLabel(church.followerCount, "followers"),
  };
}

export async function listChurchMembers(churchId: string, userId: string) {
  await assertChurchManager(churchId, userId);
  const members = await ChurchMember.find({ church: churchId })
    .populate("user", "name email avatar")
    .sort({ role: 1, createdAt: 1 })
    .lean();

  return members.map((m) => ({
    id: m._id.toString(),
    userId: m.user?._id?.toString() ?? "",
    name: (m.user as { name?: string })?.name ?? "",
    email: (m.user as { email?: string })?.email ?? "",
    avatar: (m.user as { avatar?: string })?.avatar ?? "",
    role: m.role as ChurchMemberRole,
    joinedAt: m.createdAt,
  }));
}

export async function addChurchMember(
  churchId: string,
  actorId: string,
  body: { userId?: string; email?: string; role?: ChurchMemberRole }
) {
  await assertChurchManager(churchId, actorId);

  let targetUserId = body.userId?.trim();
  if (!targetUserId && body.email?.trim()) {
    const u = await User.findOne({ email: body.email.trim().toLowerCase() });
    if (!u) {
      const err = new Error("User not found for that email");
      (err as Error & { statusCode?: number }).statusCode = 404;
      throw err;
    }
    targetUserId = u._id.toString();
  }
  if (!targetUserId || !mongoose.isValidObjectId(targetUserId)) {
    const err = new Error("userId or email is required");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const role: ChurchMemberRole =
    body.role === "admin" || body.role === "member" ? body.role : "member";

  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const ex = await ChurchMember.findOne({ church: churchId, user: targetUserId });
  if (ex) {
    const err = new Error("User is already a church member");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  await ChurchMember.create({ church: churchId, user: targetUserId, role });
  church.memberCount = (church.memberCount ?? 0) + 1;
  await church.save();

  const user = await User.findById(targetUserId).select("name email avatar").lean();
  return {
    member: {
      userId: targetUserId,
      name: user?.name ?? "",
      email: user?.email ?? "",
      avatar: user?.avatar ?? "",
      role,
    },
    memberCount: church.memberCount,
  };
}

export async function removeChurchMember(
  churchId: string,
  actorId: string,
  targetUserId: string
) {
  await assertChurchManager(churchId, actorId);

  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (church.createdBy?.toString() === targetUserId) {
    const err = new Error("Cannot remove the church owner");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const ex = await ChurchMember.findOne({ church: churchId, user: targetUserId });
  if (!ex) {
    const err = new Error("Member not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  await ex.deleteOne();
  church.memberCount = Math.max(1, (church.memberCount ?? 1) - 1);
  await church.save();
  return { ok: true, memberCount: church.memberCount };
}

export async function updateChurchMemberRole(
  churchId: string,
  actorId: string,
  targetUserId: string,
  role: ChurchMemberRole
) {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  if (church.createdBy?.toString() !== actorId) {
    const err = new Error("Only the church owner can change roles");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
  if (targetUserId === actorId) {
    const err = new Error("Cannot change owner role");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }
  if (role !== "admin" && role !== "member") {
    const err = new Error("role must be admin or member");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const ex = await ChurchMember.findOne({ church: churchId, user: targetUserId });
  if (!ex) {
    const err = new Error("Member not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  ex.role = role;
  await ex.save();
  return { ok: true, userId: targetUserId, role };
}

export async function getNearbyChurches(opts: {
  city?: string;
  state?: string;
  country?: string;
  q?: string;
  userId?: string;
  limit?: number;
}) {
  const q = opts.q?.trim();
  const filter: Record<string, unknown> = { status: "Approved" };

  if (opts.city) filter.city = new RegExp(opts.city, "i");
  if (opts.state) filter.state = new RegExp(opts.state, "i");
  if (opts.country) filter.country = new RegExp(opts.country, "i");

  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: rx }, { city: rx }, { streetAddress: rx }];
  }

  const { followedSet, myChurchSet } = await loadUserContext(opts.userId);

  const docs = await Church.find(filter)
    .sort({ followerCount: -1 })
    .limit(Math.min(50, Math.max(1, opts.limit || 20)))
    .lean();

  return docs.map((c) => mapChurch(c as unknown as ChurchDoc, opts.userId, followedSet, myChurchSet));
}

export async function getChurchAnalytics(churchId: string, userId: string) {
  const { church } = await assertChurchManager(churchId, userId);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [
    totalMembers,
    newMembers,
    totalFollowers,
    newFollowers,
    churchPosts,
    donations,
    liveStreams,
    wallet,
  ] = await Promise.all([
    ChurchMember.countDocuments({ church: churchId }),
    ChurchMember.countDocuments({
      church: churchId,
      createdAt: { $gte: thirtyDaysAgo },
    }),
    ChurchFollow.countDocuments({ church: churchId }),
    ChurchFollow.countDocuments({
      church: churchId,
      createdAt: { $gte: thirtyDaysAgo },
    }),
    Post.find({ church: churchId })
      .select(
        "_id text content title type mode likesCount praysCount praisesCount commentsCount createdAt"
      )
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
    Donation.find({ recipientRef: churchId, status: "Completed" }).lean(),
    LiveStreamSession.find({ churchId }).lean().catch(() => []),
    EntityWallet.findOne({ ownerType: "church", ownerId: churchId }).lean(),
  ]);

  let totalEngagement = 0;
  const topPosts = churchPosts.slice(0, 5).map((p: any) => {
    const engagement =
      (p.likesCount || 0) + (p.praysCount || 0) + (p.praisesCount || 0);
    totalEngagement += engagement + (p.commentsCount || 0);
    return {
      id: p._id.toString(),
      type: p.mode || p.type || "post",
      text: p.content || p.text || p.title || "Prayer Post",
      engagement,
      comments: p.commentsCount || 0,
    };
  });

  let totalDonationCoins = wallet?.totalEarnedCoins ?? 0;
  if (!totalDonationCoins) {
    for (const d of donations) {
      totalDonationCoins += d.amountCents || 0;
    }
  }

  const memberGrowth = [
    { x: 1, y: Math.max(0, totalMembers - 6) },
    { x: 2, y: Math.max(0, totalMembers - 5) },
    { x: 3, y: Math.max(0, totalMembers - 4) },
    { x: 4, y: Math.max(0, totalMembers - 2) },
    { x: 5, y: Math.max(0, totalMembers - 1) },
    { x: 6, y: Math.max(0, totalMembers) },
  ];

  const postEngagementTrend = [
    { x: 1, y: Math.floor(totalEngagement * 0.1) },
    { x: 2, y: Math.floor(totalEngagement * 0.25) },
    { x: 3, y: Math.floor(totalEngagement * 0.4) },
    { x: 4, y: Math.floor(totalEngagement * 0.6) },
    { x: 5, y: Math.floor(totalEngagement * 0.8) },
    { x: 6, y: totalEngagement },
  ];

  const donationActivity = [
    { x: 1, y: Math.floor(totalDonationCoins * 0.1) },
    { x: 2, y: Math.floor(totalDonationCoins * 0.2) },
    { x: 3, y: Math.floor(totalDonationCoins * 0.35) },
    { x: 4, y: Math.floor(totalDonationCoins * 0.55) },
    { x: 5, y: Math.floor(totalDonationCoins * 0.8) },
    { x: 6, y: totalDonationCoins },
  ];

  const audienceActivity = [
    { x: 1, y: Math.floor(totalFollowers * 0.2) },
    { x: 2, y: Math.floor(totalFollowers * 0.35) },
    { x: 3, y: Math.floor(totalFollowers * 0.5) },
    { x: 4, y: Math.floor(totalFollowers * 0.7) },
    { x: 5, y: Math.floor(totalFollowers * 0.85) },
    { x: 6, y: totalFollowers },
  ];

  const totalLiveStreams = (liveStreams as any[]).length;
  let peakViewers = 0;
  for (const ls of liveStreams as any[]) {
    peakViewers = Math.max(
      peakViewers,
      ls.viewersCount || ls.peakViewers || 0
    );
  }

  return {
    churchId,
    churchName: church.name,
    followers: Math.max(totalFollowers, church.followerCount || 0),
    newFollowersLast30Days: newFollowers,
    members: Math.max(totalMembers, church.memberCount || 1),
    isVerified: !!church.isVerified,
    analytics: {
      stats: [
        {
          id: "members",
          label: "Total Members",
          value: totalMembers,
          change: newMembers,
        },
        {
          id: "followers",
          label: "Followers",
          value: totalFollowers,
          change: newFollowers,
        },
        {
          id: "posts",
          label: "Total Posts",
          value: churchPosts.length,
          change: 0,
        },
        {
          id: "donations",
          label: "Donations (Coins)",
          value: totalDonationCoins,
          change: 0,
        },
      ],
      memberGrowth,
      postEngagement: postEngagementTrend,
      donationActivity,
      audienceActivity,
      totalDonations: totalDonationCoins,
      donationChange: 0,
      topPosts,
      liveStats: [
        {
          id: "live_streams",
          label: "Total Live Streams",
          value: totalLiveStreams,
        },
        { id: "peak_viewers", label: "Peak Viewers", value: peakViewers },
        { id: "subscribers", label: "Follower Base", value: totalFollowers },
      ],
    },
  };
}

function mapPopulatedInviteUser(u: unknown) {
  if (!u || typeof u !== "object") return null;
  const o = u as {
    _id?: mongoose.Types.ObjectId;
    name?: string;
    email?: string;
    avatar?: string;
  };
  return {
    id: o._id?.toString() ?? "",
    name: o.name ?? "",
    email: o.email ?? "",
    avatar: o.avatar ?? "",
  };
}

function mapChurchInvite(inv: any) {
  const user = mapPopulatedInviteUser(inv.user);
  return {
    id: inv._id.toString(),
    user,
    status: inv.status,
    invitedBy: {
      id:
        (inv.invitedBy as { _id?: mongoose.Types.ObjectId })?._id?.toString() ??
        "",
      name: (inv.invitedBy as { name?: string })?.name ?? "",
      avatar: (inv.invitedBy as { avatar?: string })?.avatar ?? "",
    },
    invitedAt: inv.createdAt,
  };
}

export async function inviteUsersToChurch(
  churchId: string,
  inviterId: string,
  opts: { userIds?: string[]; emails?: string[] } | string[]
): Promise<{ message: string; invited: number }> {
  if (!mongoose.isValidObjectId(churchId)) {
    const err = new Error("Invalid church ID");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  // 1. Allow church owners/admins to invite
  const isCreator = church.createdBy?.toString() === inviterId;
  let isManager = isCreator;
  if (!isManager) {
    const member = await ChurchMember.findOne({
      church: churchId,
      user: inviterId,
      role: { $in: ["owner", "admin"] },
    });
    if (member) isManager = true;
  }

  if (!isManager) {
    const err = new Error("Only church owners and administrators can send invitations");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  // 2. Validate selected user IDs
  const rawUserIds = Array.isArray(opts) ? opts : (opts?.userIds ?? []);
  const rawEmails = Array.isArray(opts) ? [] : (opts?.emails ?? []);

  const targetIds = new Set<string>();

  for (const rawId of rawUserIds) {
    const uid = String(rawId || "").trim();
    if (mongoose.isValidObjectId(uid) && uid !== inviterId) {
      targetIds.add(uid);
    }
  }

  for (const rawEmail of rawEmails) {
    const trimmed = String(rawEmail || "").trim().toLowerCase();
    if (!trimmed) continue;
    const u = await User.findOne({ email: trimmed }).select("_id").lean();
    if (u && u._id.toString() !== inviterId) {
      targetIds.add(u._id.toString());
    }
  }

  if (targetIds.size === 0) {
    return {
      message: "Invitations sent successfully",
      invited: 0,
    };
  }

  // Ensure user records actually exist in database
  const objectIds = Array.from(targetIds).map((id) => new mongoose.Types.ObjectId(id));
  const existingUsers = await User.find({ _id: { $in: objectIds } })
    .select("_id")
    .lean();

  const validUserIds = existingUsers.map((u) => u._id.toString());
  if (validUserIds.length === 0) {
    return {
      message: "Invitations sent successfully",
      invited: 0,
    };
  }

  // 3. Prevent duplicate invitations and invitations to existing followers & members
  const [existingFollowers, existingMembers, existingInvites] = await Promise.all([
    ChurchFollow.find({
      church: churchId,
      user: { $in: validUserIds },
    })
      .select("user")
      .lean(),
    ChurchMember.find({
      church: churchId,
      user: { $in: validUserIds },
    })
      .select("user")
      .lean(),
    ChurchInvite.find({
      church: churchId,
      user: { $in: validUserIds },
    }),
  ]);

  const followerIds = new Set(existingFollowers.map((f) => f.user.toString()));
  const memberIds = new Set(existingMembers.map((m) => m.user.toString()));
  const inviteMap = new Map<string, (typeof existingInvites)[0]>();
  for (const inv of existingInvites) {
    inviteMap.set(inv.user.toString(), inv);
  }

  // 4. Create pending invitations for the selected users
  let invited = 0;
  for (const uid of validUserIds) {
    if (followerIds.has(uid)) continue;
    if (memberIds.has(uid)) continue;

    const existingInvite = inviteMap.get(uid);
    if (
      existingInvite?.status === "pending" ||
      existingInvite?.status === "accepted"
    ) {
      continue;
    }

    if (existingInvite) {
      existingInvite.status = "pending";
      existingInvite.invitedBy = new mongoose.Types.ObjectId(inviterId);
      await existingInvite.save();
    } else {
      await ChurchInvite.create({
        church: churchId,
        user: uid,
        invitedBy: inviterId,
        status: "pending",
      });
    }

    invited += 1;

    // Send in-app notification to the invited user
    await createNotification({
      userId: uid,
      actorId: inviterId,
      title: "Church Invitation",
      body: `You were invited to follow ${church.name}`,
      kind: "church_invite",
      refType: "church",
      refId: String(churchId),
    }).catch(() => null);
  }

  // 5. Return expected response
  return {
    message: "Invitations sent successfully",
    invited,
  };
}

type EventAnswers = {
  goingCount: number;
  interestedCount: number;
  userRSVP: EventRsvpStatus | null;
};

function mapChurchEvent(e: any, answers?: EventAnswers) {
  return {
    id: e._id.toString(),
    churchId: e.churchId?._id ? e.churchId._id.toString() : (e.churchId?.toString() ?? ""),
    churchName: e.churchName ?? "",
    title: e.title,
    description: e.description ?? "",
    category: e.category ?? "",
    eventDate: e.eventDate,
    eventEndDate: e.eventEndDate,
    startTime: e.startTime ?? "",
    endTime: e.endTime ?? "",
    timezone: e.timezone ?? "UTC",
    location: e.location ?? "",
    address: e.address ?? "",
    eventType: e.eventType || (e.type?.toLowerCase() === "physical" ? "in_person" : (e.type?.toLowerCase() || "in_person")),
    coverImage: e.coverImage ?? "",
    status: (e.status ?? "published").toLowerCase(),
    attendees: e.attendees ?? 0,
    maxAttendees: e.maxAttendees ?? 0,
    meetingUrl: e.meetingUrl ?? "",
    goingCount: answers?.goingCount ?? 0,
    interestedCount: answers?.interestedCount ?? 0,
    userRSVP: answers?.userRSVP ?? null,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/** Adds the RSVP counts and the answer of the viewer to events. */
async function withEventAnswers(events: any[], userId?: string) {
  const ids = events.map((e) => e._id);
  const [counts, own] = await Promise.all([
    EventRsvp.aggregate<{
      _id: { event: mongoose.Types.ObjectId; status: EventRsvpStatus };
      count: number;
    }>([
      { $match: { event: { $in: ids } } },
      { $group: { _id: { event: "$event", status: "$status" }, count: { $sum: 1 } } },
    ]),
    userId ? EventRsvp.find({ event: { $in: ids }, user: userId }).lean() : [],
  ]);

  const countOf = (id: string, status: EventRsvpStatus) =>
    counts.find((c) => c._id.event.toString() === id && c._id.status === status)?.count ?? 0;

  return events.map((e) => {
    const id = e._id.toString();
    return mapChurchEvent(e, {
      goingCount: countOf(id, "going"),
      interestedCount: countOf(id, "interested"),
      userRSVP: own.find((r) => r.event.toString() === id)?.status ?? null,
    });
  });
}

function mapReceivedChurchInvite(inv: any) {
  const c = inv.church;
  return {
    id: inv._id.toString(),
    church: c
      ? {
          id: c._id?.toString() ?? "",
          name: c.name ?? "",
          image: c.image ?? "",
          bannerImage: c.bannerImage || c.image || "",
          locationShort: c.locationShort ?? "",
          followerCount: c.followerCount ?? 0,
          city: c.city ?? "",
          state: c.state ?? "",
        }
      : null,
    invitedBy: {
      id: (inv.invitedBy as any)?._id?.toString() ?? "",
      name: (inv.invitedBy as any)?.name ?? "",
      avatar: (inv.invitedBy as any)?.avatar ?? "",
    },
    status: inv.status,
    createdAt: inv.createdAt,
  };
}

export async function unfollowChurch(userId: string, churchId: string) {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  const ex = await ChurchFollow.findOne({ user: userId, church: churchId });
  if (ex) {
    await ex.deleteOne();
    church.followerCount = Math.max(0, (church.followerCount || 0) - 1);
    await church.save();
  }
  return {
    following: false,
    followerCount: church.followerCount || 0,
    followersLabel: formatCountLabel(church.followerCount || 0, "followers"),
  };
}

export async function listChurchInviteCandidates(
  churchId: string,
  inviterId: string,
  q?: string
) {
  await assertChurchPermission(churchId, inviterId, "canManageInvitations");

  const friendRequests = await FriendRequest.find({
    status: "accepted",
    $or: [{ from: inviterId }, { to: inviterId }],
  })
    .populate("from", "name email avatar deletedAt")
    .populate("to", "name email avatar deletedAt")
    .lean();

  const blocks = await UserBlock.find({
    $or: [{ blocker: inviterId }, { blocked: inviterId }],
  }).lean();
  const blockedIds = new Set<string>();
  for (const b of blocks) {
    if (b.blocker.toString() === inviterId) blockedIds.add(b.blocked.toString());
    else blockedIds.add(b.blocker.toString());
  }

  const [existingFollowers, existingMembers, pendingInvites] = await Promise.all([
    ChurchFollow.find({ church: churchId }).select("user").lean(),
    ChurchMember.find({ church: churchId }).select("user").lean(),
    ChurchInvite.find({ church: churchId, status: "pending" }).select("user").lean(),
  ]);

  const excludeIds = new Set<string>([
    ...existingFollowers.map((f) => f.user.toString()),
    ...existingMembers.map((m) => m.user.toString()),
    ...pendingInvites.map((i) => i.user.toString()),
    inviterId,
    ...blockedIds,
  ]);

  const search = q?.trim().toLowerCase();
  const candidates: Array<{
    id: string;
    name: string;
    email: string;
    avatar: string;
  }> = [];

  for (const fr of friendRequests) {
    const friendObj =
      fr.from._id.toString() === inviterId ? (fr.to as any) : (fr.from as any);

    if (!friendObj || friendObj.deletedAt) continue;
    const friendId = friendObj._id.toString();
    if (excludeIds.has(friendId)) continue;

    if (search) {
      const name = (friendObj.name || "").toLowerCase();
      const email = (friendObj.email || "").toLowerCase();
      if (!name.includes(search) && !email.includes(search)) {
        continue;
      }
    }

    candidates.push({
      id: friendId,
      name: friendObj.name || "",
      email: friendObj.email || "",
      avatar: friendObj.avatar || "",
    });
  }

  candidates.sort((a, b) => a.name.localeCompare(b.name));
  return { users: candidates };
}

export async function listSentChurchFollowInvites(
  churchId: string,
  actorId: string,
  status: string = "all"
) {
  await assertChurchPermission(churchId, actorId, "canManageInvitations");

  const filter: Record<string, unknown> = { church: churchId };
  if (status && status !== "all") {
    if (status === "declined" || status === "rejected") {
      filter.status = { $in: ["declined", "rejected"] };
    } else {
      filter.status = status;
    }
  }

  const invites = await ChurchInvite.find(filter)
    .populate("user", "name email avatar")
    .populate("invitedBy", "name avatar")
    .sort({ createdAt: -1 })
    .lean();

  return {
    invites: invites.filter((i) => i.user != null).map(mapChurchInvite),
  };
}

export async function listReceivedChurchFollowInvites(userId: string) {
  const invites = await ChurchInvite.find({
    user: userId,
    status: "pending",
  })
    .populate("church", "name image bannerImage locationShort followerCount city state")
    .populate("invitedBy", "name avatar")
    .sort({ createdAt: -1 })
    .lean();

  return {
    invites: invites.filter((i) => i.church != null).map(mapReceivedChurchInvite),
  };
}

export async function acceptChurchFollowInvite(
  paramId: string,
  userId: string,
  explicitInviteId?: string
) {
  const query: any = {};
  if (explicitInviteId && mongoose.isValidObjectId(explicitInviteId)) {
    query._id = explicitInviteId;
  } else if (mongoose.isValidObjectId(paramId)) {
    query.$or = [{ _id: paramId }, { church: paramId, user: userId }];
  } else {
    const err = new Error("Invalid invite or church ID");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const invite = await ChurchInvite.findOne(query);
  if (!invite) {
    const err = new Error("Invitation not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (invite.user.toString() !== userId) {
    const err = new Error("You can only accept your own invitation");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  invite.status = "accepted";
  await invite.save();

  const church = await Church.findById(invite.church);
  if (church) {
    const isFollowing = await ChurchFollow.exists({ church: church._id, user: userId });
    if (!isFollowing) {
      await ChurchFollow.create({ church: church._id, user: userId });
      church.followerCount = (church.followerCount || 0) + 1;
      await church.save();
    }
  }

  if (invite.invitedBy) {
    const inviterId = invite.invitedBy.toString();
    const user = await User.findById(userId).select("name").lean();
    await createNotification({
      userId: inviterId,
      actorId: userId,
      title: "Invitation Accepted",
      body: `${user?.name || "A user"} accepted your invitation to follow ${church?.name || "the church"}`,
      kind: "church_invite_accepted",
      refType: "church",
      refId: invite.church.toString(),
    }).catch(() => null);
  }

  return {
    message: "Invitation accepted",
    following: true,
    followerCount: church?.followerCount || 0,
  };
}

export async function declineChurchFollowInvite(
  paramId: string,
  userId: string,
  explicitInviteId?: string
) {
  const query: any = {};
  if (explicitInviteId && mongoose.isValidObjectId(explicitInviteId)) {
    query._id = explicitInviteId;
  } else if (mongoose.isValidObjectId(paramId)) {
    query.$or = [{ _id: paramId }, { church: paramId, user: userId }];
  } else {
    const err = new Error("Invalid invite or church ID");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const invite = await ChurchInvite.findOne(query);
  if (!invite) {
    const err = new Error("Invitation not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (invite.user.toString() !== userId) {
    const err = new Error("You can only decline your own invitation");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  invite.status = "declined";
  await invite.save();

  return { message: "Invitation declined" };
}

export async function cancelChurchFollowInvite(
  paramId: string,
  actorId: string,
  explicitInviteId?: string
) {
  let invite = null;
  if (explicitInviteId && mongoose.isValidObjectId(explicitInviteId)) {
    invite = await ChurchInvite.findById(explicitInviteId);
  } else if (mongoose.isValidObjectId(paramId)) {
    invite = await ChurchInvite.findOne({ $or: [{ _id: paramId }, { user: paramId }] });
  }

  if (!invite) {
    const err = new Error("Invitation not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  await assertChurchPermission(invite.church.toString(), actorId, "canManageInvitations");

  invite.status = "cancelled";
  await invite.save();

  return { message: "Invitation cancelled" };
}

export async function resendChurchFollowInvite(
  paramId: string,
  actorId: string,
  explicitInviteId?: string
) {
  let invite = null;
  if (explicitInviteId && mongoose.isValidObjectId(explicitInviteId)) {
    invite = await ChurchInvite.findById(explicitInviteId);
  } else if (mongoose.isValidObjectId(paramId)) {
    invite = await ChurchInvite.findOne({ $or: [{ _id: paramId }, { user: paramId }] });
  }

  if (!invite) {
    const err = new Error("Invitation not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const { church } = await assertChurchPermission(invite.church.toString(), actorId, "canManageInvitations");

  invite.status = "pending";
  invite.invitedBy = new mongoose.Types.ObjectId(actorId);
  await invite.save();

  await createNotification({
    userId: invite.user.toString(),
    actorId,
    title: "Church Invitation",
    body: `You were invited to follow ${church.name}`,
    kind: "church_invite",
    refType: "church",
    refId: invite.church.toString(),
  }).catch(() => null);

  return { message: "Invitation resent successfully" };
}

export async function getChurchRoleLimits(churchId: string, userId: string) {
  await assertChurchPermission(churchId, userId, "canEditChurch");

  const activeSub = await UserSubscription.findOne({
    church: churchId,
    ...activeSubscriptionFilter(),
  }).lean();

  const maxAdmins = activeSub ? 10 : 3;
  const maxEditors = activeSub ? 25 : 5;

  const [adminCount, editorCount] = await Promise.all([
    ChurchMember.countDocuments({ church: churchId, role: "admin" }),
    ChurchMember.countDocuments({ church: churchId, role: "editor" }),
  ]);

  return {
    plan: activeSub ? (activeSub.planName || "Premium") : "Standard",
    limits: {
      admins: {
        max: maxAdmins,
        current: adminCount,
        remaining: Math.max(0, maxAdmins - adminCount),
      },
      editors: {
        max: maxEditors,
        current: editorCount,
        remaining: Math.max(0, maxEditors - editorCount),
      },
    },
  };
}

export async function listChurchStaff(churchId: string, userId: string) {
  await assertChurchPermission(churchId, userId, "canEditChurch");

  const church = await Church.findById(churchId).lean();
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const members = await ChurchMember.find({
    church: churchId,
    role: { $in: ["owner", "admin", "editor"] },
  })
    .populate("user", "name email avatar")
    .sort({ createdAt: 1 })
    .lean();

  const staffList = members
    .filter((m) => m.user != null)
    .map((m: any) => ({
      id: m._id.toString(),
      user: {
        id: m.user?._id?.toString() ?? "",
        name: m.user?.name ?? "",
        email: m.user?.email ?? "",
        avatar: m.user?.avatar ?? "",
      },
      role: m.role as ChurchMemberRole,
      createdAt: m.createdAt,
    }));

  if (church.createdBy) {
    const creatorId = church.createdBy.toString();
    const hasCreator = staffList.some((s) => s.user.id === creatorId);
    if (!hasCreator) {
      const creatorUser = await User.findById(creatorId).select("name email avatar").lean();
      if (creatorUser) {
        staffList.unshift({
          id: `creator_${creatorId}`,
          user: {
            id: creatorUser._id.toString(),
            name: creatorUser.name ?? "",
            email: creatorUser.email ?? "",
            avatar: creatorUser.avatar ?? "",
          },
          role: "owner",
          createdAt: church.createdAt,
        });
      }
    }
  }

  return { staff: staffList };
}

export async function addChurchStaff(
  churchId: string,
  actorId: string,
  body: { userId?: string; email?: string; role: "admin" | "editor" }
) {
  const role = body.role;
  if (role !== "admin" && role !== "editor") {
    const err = new Error("Role must be 'admin' or 'editor'");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  if (role === "admin") {
    await assertChurchPermission(churchId, actorId, "canManageAdmins");
  } else {
    await assertChurchPermission(churchId, actorId, "canManageEditors");
  }

  let targetUserId = body.userId?.trim();
  if (!targetUserId && body.email?.trim()) {
    const u = await User.findOne({ email: body.email.trim().toLowerCase() }).select("_id").lean();
    if (!u) {
      const err = new Error("User not found for that email");
      (err as Error & { statusCode?: number }).statusCode = 404;
      throw err;
    }
    targetUserId = u._id.toString();
  }

  if (!targetUserId || !mongoose.isValidObjectId(targetUserId)) {
    const err = new Error("Valid userId or email is required");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (church.createdBy?.toString() === targetUserId) {
    const err = new Error("Cannot assign staff role to the church owner");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const roleLimits = await getChurchRoleLimits(churchId, actorId);
  const targetLimit = role === "admin" ? roleLimits.limits.admins : roleLimits.limits.editors;
  if (targetLimit.remaining <= 0) {
    const err = new Error(`Staff limit reached for ${role}s under your ${roleLimits.plan} plan. Upgrade to add more staff.`);
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  let member = await ChurchMember.findOne({ church: churchId, user: targetUserId });
  if (member) {
    member.role = role;
    await member.save();
  } else {
    member = await ChurchMember.create({ church: churchId, user: targetUserId, role });
    church.memberCount = (church.memberCount ?? 0) + 1;
    await church.save();
  }

  const u = await User.findById(targetUserId).select("name email avatar").lean();
  return {
    message: "Staff member added successfully",
    member: {
      id: member._id.toString(),
      user: {
        id: targetUserId,
        name: u?.name ?? "",
        email: u?.email ?? "",
        avatar: u?.avatar ?? "",
      },
      role,
      createdAt: member.createdAt,
    },
  };
}

export async function updateChurchStaffRole(
  churchId: string,
  actorId: string,
  targetUserId: string,
  role: "admin" | "editor"
) {
  if (role !== "admin" && role !== "editor") {
    const err = new Error("Role must be 'admin' or 'editor'");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  if (role === "admin") {
    await assertChurchPermission(churchId, actorId, "canManageAdmins");
  } else {
    await assertChurchPermission(churchId, actorId, "canManageEditors");
  }

  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (church.createdBy?.toString() === targetUserId) {
    const err = new Error("Cannot change role of church owner");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const member = await ChurchMember.findOne({ church: churchId, user: targetUserId });
  if (!member) {
    const err = new Error("Staff member not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (member.role !== role && role === "admin") {
    const roleLimits = await getChurchRoleLimits(churchId, actorId);
    if (roleLimits.limits.admins.remaining <= 0) {
      const err = new Error(`Admin limit reached. Upgrade to add more admins.`);
      (err as Error & { statusCode?: number }).statusCode = 403;
      throw err;
    }
  }

  member.role = role;
  await member.save();

  const u = await User.findById(targetUserId).select("name email avatar").lean();
  return {
    message: "Staff role updated successfully",
    member: {
      id: member._id.toString(),
      user: {
        id: targetUserId,
        name: u?.name ?? "",
        email: u?.email ?? "",
        avatar: u?.avatar ?? "",
      },
      role,
      updatedAt: member.updatedAt,
    },
  };
}

export async function removeChurchStaff(
  churchId: string,
  actorId: string,
  targetUserId: string
) {
  const church = await Church.findById(churchId);
  if (!church) {
    const err = new Error("Church not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (church.createdBy?.toString() === targetUserId) {
    const err = new Error("Cannot remove church owner");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const member = await ChurchMember.findOne({ church: churchId, user: targetUserId });
  if (!member) {
    const err = new Error("Staff member not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  if (member.role === "admin") {
    await assertChurchPermission(churchId, actorId, "canManageAdmins");
  } else {
    await assertChurchPermission(churchId, actorId, "canManageEditors");
  }

  await member.deleteOne();
  church.memberCount = Math.max(1, (church.memberCount ?? 1) - 1);
  await church.save();

  return { message: "Staff member removed successfully" };
}

function eventError(message: string, statusCode: number) {
  const err = new Error(message);
  (err as Error & { statusCode?: number }).statusCode = statusCode;
  return err;
}

/** Drafts are only for the people who manage the events of the church. */
async function canSeeDraftEvents(churchId: string, userId?: string) {
  const { role } = await getChurchUserRole(churchId, userId);
  return getChurchPermissionsForRole(role).canManageEvents;
}

export async function listChurchEvents(
  churchId: string,
  opts: { filter?: string; status?: string; limit?: number; page?: number } = {},
  userId?: string
) {
  // Also answers 404 for a church that does not exist.
  const seesDrafts = await canSeeDraftEvents(churchId, userId);

  const conditions: Record<string, unknown>[] = [
    { churchId: new mongoose.Types.ObjectId(churchId) },
  ];

  // An event is past once it has ended, or has started when it has no end.
  if (opts.filter === "upcoming" || opts.filter === "past") {
    const range = { [opts.filter === "past" ? "$lt" : "$gte"]: new Date() };
    conditions.push(
      { eventDate: { $ne: null } },
      { $or: [{ eventEndDate: range }, { eventEndDate: null, eventDate: range }] }
    );
  }

  if (!seesDrafts) {
    conditions.push({ status: { $not: /^draft$/i } });
  }
  if (opts.status && opts.status !== "all") {
    const status = opts.status.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    conditions.push({ status: new RegExp(`^${status}$`, "i") });
  }

  const query = { $and: conditions };
  const order = opts.filter === "past" ? -1 : 1;
  const limit = Math.min(100, Math.max(1, opts.limit || 50));
  const page = Math.max(1, opts.page || 1);
  const skip = (page - 1) * limit;

  const [events, total] = await Promise.all([
    ChurchEvent.find(query).sort({ eventDate: order, _id: order }).skip(skip).limit(limit).lean(),
    ChurchEvent.countDocuments(query),
  ]);

  return {
    events: await withEventAnswers(events, userId),
    total,
    page,
    limit,
  };
}

async function findVisibleEvent(churchId: string, eventId: string, userId?: string) {
  if (!mongoose.isValidObjectId(eventId)) throw eventError("Invalid event ID", 400);

  const event = await ChurchEvent.findOne({ _id: eventId, churchId }).lean();

  if (
    !event ||
    (/^draft$/i.test(event.status ?? "") && !(await canSeeDraftEvents(churchId, userId)))
  ) {
    throw eventError("Event not found", 404);
  }
  return event;
}

export async function getChurchEvent(churchId: string, eventId: string, userId?: string) {
  const event = await findVisibleEvent(churchId, eventId, userId);
  const [mapped] = await withEventAnswers([event], userId);
  return { event: mapped };
}

/** Sets, changes or (with null) takes back the answer of a user to an event. */
export async function setChurchEventRsvp(
  churchId: string,
  eventId: string,
  userId: string,
  status: unknown
) {
  if (status !== null && !EVENT_RSVP_STATUSES.includes(status as EventRsvpStatus)) {
    throw eventError("status must be going, interested or null", 400);
  }

  const event = await findVisibleEvent(churchId, eventId, userId);
  const end = event.eventEndDate ?? event.eventDate;

  if (/^(cancelled|completed)$/i.test(event.status ?? "") || (end && end < new Date())) {
    throw eventError("This event is no longer open for responses", 400);
  }

  if (status === null) {
    await EventRsvp.deleteOne({ event: event._id, user: userId });
  } else {
    if (status === "going" && event.maxAttendees > 0) {
      const others = await EventRsvp.countDocuments({
        event: event._id,
        status: "going",
        user: { $ne: userId },
      });
      if (others >= event.maxAttendees) throw eventError("This event is full", 409);
    }
    await EventRsvp.updateOne(
      { event: event._id, user: userId },
      { $set: { status } },
      { upsert: true }
    );
  }

  const [mapped] = await withEventAnswers([event], userId);
  // Kept on the event as well, for the admin panel.
  await ChurchEvent.updateOne(
    { _id: event._id },
    { $set: { attendees: mapped.goingCount } },
    { timestamps: false }
  );

  return { event: { ...mapped, attendees: mapped.goingCount } };
}

const EVENT_TYPES: Record<string, string> = {
  in_person: "Physical",
  online: "Online",
  hybrid: "Hybrid",
};
const EVENT_STATUSES = [
  "draft",
  "published",
  "upcoming",
  "live",
  "completed",
  "cancelled",
];

/** Checks the fields that were sent. Fields that were not sent are left out. */
function readEventInput(data: any) {
  const fields: Record<string, any> = {};

  for (const key of [
    "title",
    "description",
    "category",
    "location",
    "address",
    "startTime",
    "endTime",
    "timezone",
    "coverImage",
    "meetingUrl",
  ]) {
    if (data?.[key] === undefined || data[key] === null) continue;
    if (typeof data[key] !== "string") throw eventError(`${key} must be a string`, 400);
    fields[key] = data[key].trim();
  }

  if (fields.title === "") throw eventError("Event title is required", 400);
  if (fields.meetingUrl && !/^https?:\/\/\S+$/i.test(fields.meetingUrl)) {
    throw eventError("meetingUrl must be a valid link", 400);
  }

  for (const key of ["eventDate", "eventEndDate"]) {
    if (data?.[key] === undefined) continue;
    if (!data[key]) {
      if (key === "eventEndDate") fields[key] = null;
      continue;
    }
    const date = new Date(data[key]);
    if (Number.isNaN(date.getTime())) throw eventError(`${key} is not a valid date`, 400);
    fields[key] = date;
  }

  const eventType =
    data?.eventType ??
    Object.keys(EVENT_TYPES).find(
      (key) => EVENT_TYPES[key].toLowerCase() === String(data?.type ?? "").toLowerCase()
    );
  if (eventType !== undefined) {
    if (typeof eventType !== "string" || !Object.hasOwn(EVENT_TYPES, eventType)) {
      throw eventError("eventType must be in_person, online or hybrid", 400);
    }
    fields.eventType = eventType;
    fields.type = EVENT_TYPES[eventType];
  }

  if (data?.status !== undefined) {
    if (!EVENT_STATUSES.includes(String(data.status).toLowerCase())) {
      throw eventError("Invalid event status", 400);
    }
    fields.status = String(data.status);
  }
  if (data?.maxAttendees !== undefined) {
    fields.maxAttendees = Math.max(0, Number(data.maxAttendees) || 0);
  }
  if (Array.isArray(data?.tags)) fields.tags = data.tags.map(String);

  return fields;
}

function assertEventDates(start?: Date | null, end?: Date | null) {
  if (start && end && end <= start) {
    throw eventError("The event must end after it starts", 400);
  }
}

/** Runs in the background, so that saving does not wait for it. */
async function notifyFollowersAboutEvent(
  church: { _id: mongoose.Types.ObjectId; name: string },
  eventTitle: string,
  actorId: string,
  title: string
) {
  try {
    const followers = await ChurchFollow.find({ church: church._id }).select("user").lean();
    await notifyMany(
      followers.map((f) => f.user.toString()),
      {
        actorId,
        title,
        body: `${church.name}: ${eventTitle}`,
        kind: "church_event",
        // The app opens the church, which shows its events.
        refType: "church",
        refId: church._id.toString(),
      }
    );
  } catch (e) {
    console.error("Failed to notify followers about church event:", e);
  }
}

export async function createChurchEvent(
  churchId: string,
  userId: string,
  data: any
) {
  const { church } = await assertChurchPermission(churchId, userId, "canManageEvents");

  const fields = readEventInput(data);
  if (!fields.title) throw eventError("Event title is required", 400);
  if (!fields.eventDate) throw eventError("eventDate is required", 400);
  assertEventDates(fields.eventDate, fields.eventEndDate);

  const doc = await ChurchEvent.create({
    eventType: "in_person",
    type: "Physical",
    status: "published",
    ...fields,
    churchId: new mongoose.Types.ObjectId(churchId),
    churchName: church.name,
    createdBy: new mongoose.Types.ObjectId(userId),
  });

  if (data.notifyFollowers !== false && !/^draft$/i.test(doc.status)) {
    void notifyFollowersAboutEvent(church, doc.title, userId, "New Church Event");
  }

  return {
    message: "Event created successfully",
    event: mapChurchEvent(doc.toObject()),
  };
}

export async function updateChurchEvent(
  churchId: string,
  eventId: string,
  userId: string,
  data: any
) {
  const { church } = await assertChurchPermission(churchId, userId, "canManageEvents");

  if (!mongoose.isValidObjectId(eventId)) throw eventError("Invalid event ID", 400);

  const event = await ChurchEvent.findOne({ _id: eventId, churchId });
  if (!event) throw eventError("Event not found", 404);

  event.set(readEventInput(data));
  assertEventDates(event.eventDate, event.eventEndDate);
  await event.save();

  if (data.notifyFollowers === true && !/^draft$/i.test(event.status)) {
    void notifyFollowersAboutEvent(church, event.title, userId, "Church Event Updated");
  }

  const [mapped] = await withEventAnswers([event.toObject()], userId);
  return {
    message: "Event updated successfully",
    event: mapped,
  };
}

export async function deleteChurchEvent(
  churchId: string,
  eventId: string,
  userId: string
) {
  await assertChurchPermission(churchId, userId, "canManageEvents");

  if (!mongoose.isValidObjectId(eventId)) throw eventError("Invalid event ID", 400);

  const result = await ChurchEvent.deleteOne({ _id: eventId, churchId });
  if (result.deletedCount === 0) throw eventError("Event not found", 404);
  await EventRsvp.deleteMany({ event: eventId });

  return { message: "Event deleted successfully" };
}

export async function getLiveStreamSettings(
  sourceType: "church" | "group",
  sourceId: string,
  userId: string
) {
  if (sourceType === "church") {
    const { church } = await getChurchUserRole(sourceId, userId);
    if (!church) {
      const err = new Error("Church not found");
      (err as Error & { statusCode?: number }).statusCode = 404;
      throw err;
    }
  }

  let doc = await LiveStreamSettings.findOne({
    sourceType,
    sourceId: new mongoose.Types.ObjectId(sourceId),
  }).lean();

  if (!doc) {
    return {
      settings: {
        sourceType,
        sourceId,
        enabled: true,
        allowedRoles: ["owner", "admin"],
        liveChatEnabled: true,
        superChatsEnabled: true,
        donationsEnabled: true,
        reactionsEnabled: true,
        replayEnabled: true,
        moderationEnabled: true,
      },
    };
  }

  return {
    settings: {
      sourceType: doc.sourceType,
      sourceId: doc.sourceId.toString(),
      enabled: doc.enabled,
      allowedRoles: doc.allowedRoles,
      liveChatEnabled: doc.liveChatEnabled,
      superChatsEnabled: doc.superChatsEnabled,
      donationsEnabled: doc.donationsEnabled,
      reactionsEnabled: doc.reactionsEnabled,
      replayEnabled: doc.replayEnabled,
      moderationEnabled: doc.moderationEnabled,
    },
  };
}

export async function updateLiveStreamSettings(
  sourceType: "church" | "group",
  sourceId: string,
  userId: string,
  patch: any
) {
  if (sourceType === "church") {
    await assertChurchPermission(sourceId, userId, "canManageLiveStreams");
  }

  const update: Record<string, unknown> = {};
  if (typeof patch.enabled === "boolean") update.enabled = patch.enabled;
  if (Array.isArray(patch.allowedRoles)) update.allowedRoles = patch.allowedRoles;
  if (typeof patch.liveChatEnabled === "boolean") update.liveChatEnabled = patch.liveChatEnabled;
  if (typeof patch.superChatsEnabled === "boolean") update.superChatsEnabled = patch.superChatsEnabled;
  if (typeof patch.donationsEnabled === "boolean") update.donationsEnabled = patch.donationsEnabled;
  if (typeof patch.reactionsEnabled === "boolean") update.reactionsEnabled = patch.reactionsEnabled;
  if (typeof patch.replayEnabled === "boolean") update.replayEnabled = patch.replayEnabled;
  if (typeof patch.moderationEnabled === "boolean") update.moderationEnabled = patch.moderationEnabled;

  const doc = await LiveStreamSettings.findOneAndUpdate(
    { sourceType, sourceId: new mongoose.Types.ObjectId(sourceId) },
    { $set: update },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

  return {
    message: "Live stream settings updated successfully",
    settings: {
      sourceType: doc!.sourceType,
      sourceId: doc!.sourceId.toString(),
      enabled: doc!.enabled,
      allowedRoles: doc!.allowedRoles,
      liveChatEnabled: doc!.liveChatEnabled,
      superChatsEnabled: doc!.superChatsEnabled,
      donationsEnabled: doc!.donationsEnabled,
      reactionsEnabled: doc!.reactionsEnabled,
      replayEnabled: doc!.replayEnabled,
      moderationEnabled: doc!.moderationEnabled,
    },
  };
}

export async function listChurchInvites(
  churchId: string,
  userId: string,
  status: "pending" | "accepted" | "rejected" | "all" = "all"
) {
  await assertChurchManager(churchId, userId);

  const filter: Record<string, unknown> = { church: churchId };
  if (status === "pending" || status === "accepted" || status === "rejected") {
    filter.status = status;
  }

  const invites = await ChurchInvite.find(filter)
    .populate("user", "name email avatar")
    .populate("invitedBy", "name avatar")
    .sort({ createdAt: -1 })
    .lean();

  return invites
    .filter((inv) => inv.user != null)
    .map(mapChurchInvite)
    .filter((inv) => inv.user != null);
}

export async function cancelChurchInvite(
  churchId: string,
  userId: string,
  targetUserId: string
) {
  return cancelChurchFollowInvite(churchId, userId, targetUserId);
}

export async function acceptChurchInvite(churchId: string, userId: string) {
  return acceptChurchFollowInvite(churchId, userId);
}

export async function declineChurchInvite(churchId: string, userId: string) {
  return declineChurchFollowInvite(churchId, userId);
}



