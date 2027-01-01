import mongoose from "mongoose";
import { User } from "../../models/user.model.js";
import { Post } from "../../models/post.model.js";
import { GroupMember } from "../../models/groupMember.model.js";
import { ChurchFollow } from "../../models/churchFollow.model.js";
import { Comment } from "../../models/comment.model.js";
import { PostReaction } from "../../models/postReaction.model.js";
import { CommentReaction } from "../../models/commentReaction.model.js";
import { UserFollow } from "../../models/userFollow.model.js";
import { UserBlock } from "../../models/userBlock.model.js";
import { FriendRequest } from "../../models/friendRequest.model.js";
import { ChurchMember } from "../../models/churchMember.model.js";
import { Church } from "../../models/church.model.js";
import { Group } from "../../models/group.model.js";
import { UserSubscription, activeSubscriptionFilter } from "../../models/userSubscription.model.js";
import {
  escapeRegex,
  formatDisplayDate,
  httpError,
  listMeta,
  parsePageLimit,
} from "./admin.helpers.js";

/** Plan name of the active subscription of each user, for the users that have one. */
async function activePlans(userIds: mongoose.Types.ObjectId[]) {
  const subs = await UserSubscription.find({
    ...activeSubscriptionFilter(),
    user: { $in: userIds },
  })
    .sort({ createdAt: -1 })
    .select("user planName billing")
    .lean();
  const map = new Map<string, string>();
  for (const s of subs) {
    const key = String(s.user);
    if (!map.has(key)) map.set(key, s.planName || s.billing || "Premium");
  }
  return map;
}

/** Days in a row, up to today (or yesterday if nothing yet today), with a prayer request. */
async function prayerStreakOf(userId: string) {
  const since = new Date(Date.now() - 400 * 86_400_000);
  const rows = await Post.aggregate<{ _id: string }>([
    { $match: { author: new mongoose.Types.ObjectId(userId), mode: "prayer", createdAt: { $gte: since } } },
    { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } } } },
  ]);
  const days = new Set(rows.map((r) => r._id));
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const cursor = new Date();
  if (!days.has(day(cursor))) cursor.setUTCDate(cursor.getUTCDate() - 1);
  let streak = 0;
  while (days.has(day(cursor))) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}

export async function listUsers(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter: Record<string, unknown> = { role: { $ne: "admin" } };

  if (typeof query.status === "string" && query.status) {
    const s = query.status.toLowerCase();
    if (s === "active" || s === "inactive" || s === "blocked") {
      filter.status = s;
    }
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [{ name: rx }, { email: rx }, { country: rx }];
  }

  const [total, users, stats] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.aggregate([
      { $match: { role: { $ne: "admin" } } },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  const plans = await activePlans(users.map((u) => u._id as mongoose.Types.ObjectId));
  const premiumUsers = (await UserSubscription.distinct("user", activeSubscriptionFilter())).length;

  const statusCounts = { active: 0, inactive: 0, blocked: 0, total: 0 };
  for (const row of stats) {
    statusCounts.total += row.count;
    if (row._id === "active") statusCounts.active = row.count;
    if (row._id === "inactive") statusCounts.inactive = row.count;
    if (row._id === "blocked") statusCounts.blocked = row.count;
  }

  const data = users.map((u) => ({
    id: u._id.toString(),
    name: u.name,
    email: u.email,
    plan: plans.get(String(u._id)) ?? "Free",
    status:
      u.status === "blocked"
        ? ("Blocked" as const)
        : u.status === "inactive"
          ? ("Inactive" as const)
          : ("Active" as const),
    avatar: u.avatar ?? "",
    joinedAt: formatDisplayDate(u.createdAt),
    country: u.country || "—",
    prayers: u.postsCount ?? 0,
  }));

  return {
    data,
    meta: listMeta(page, limit, total),
    stats: {
      totalUsers: statusCounts.total,
      activeUsers: statusCounts.active,
      premiumUsers,
      blockedUsers: statusCounts.blocked,
    },
  };
}

export async function getUser(userId: string) {
  if (!mongoose.isValidObjectId(userId)) throw httpError("Invalid id", 400);
  const u = await User.findById(userId).lean();
  if (!u || u.role === "admin") throw httpError("User not found", 404);

  const [groupsJoined, churchesFollowed, recentPosts] = await Promise.all([
    GroupMember.countDocuments({ user: userId }),
    ChurchFollow.countDocuments({ user: userId }),
    Post.find({ author: userId })
      .sort({ createdAt: -1 })
      .limit(5)
      .select("text mode createdAt")
      .lean(),
  ]);

  const plan = (await activePlans([u._id as mongoose.Types.ObjectId])).get(userId) ?? "Free";
  const prayerStreak = await prayerStreakOf(userId);

  return {
    id: u._id.toString(),
    name: u.name,
    email: u.email,
    avatar: u.avatar ?? "",
    coverImage: u.coverImage ?? "",
    bio: u.bio ?? "",
    phone: "",
    location: [u.city, u.state, u.country].filter(Boolean).join(", ") || "—",
    city: u.city ?? "",
    state: u.state ?? "",
    country: u.country ?? "",
    role: "User",
    plan,
    status:
      u.status === "blocked"
        ? "Blocked"
        : u.status === "inactive"
          ? "Inactive"
          : "Active",
    userId: u._id.toString(),
    loginType: u.socialLoginProvider ? String(u.socialLoginProvider) : "email",
    subscription: plan,
    lastActive: formatDisplayDate(u.updatedAt),
    joinedDate: formatDisplayDate(u.createdAt),
    prayerStreak,
    counts: {
      prayerRequests: u.postsCount ?? 0,
      prayersGiven: 0,
      groupsJoined,
      churchesFollowed,
      followers: u.followersCount ?? 0,
      following: u.followingCount ?? 0,
    },
    recentActivity: recentPosts.map((p) => ({
      id: p._id.toString(),
      type: p.mode === "praise" ? "Praise" : "Prayer Request",
      text: p.text?.slice(0, 100) ?? "",
      date: formatDisplayDate(p.createdAt),
    })),
  };
}

export async function updateUser(
  userId: string,
  body: {
    name?: string;
    email?: string;
    status?: string;
    country?: string;
    city?: string;
    bio?: string;
  }
) {
  const u = await User.findById(userId);
  if (!u || u.role === "admin") throw httpError("User not found", 404);

  if (body.name !== undefined) u.name = body.name.trim();
  if (body.email !== undefined) u.email = body.email.toLowerCase().trim();
  if (body.country !== undefined) u.country = body.country.trim();
  if (body.city !== undefined) u.city = body.city.trim();
  if (body.bio !== undefined) u.bio = body.bio.trim();
  if (body.status !== undefined) {
    const s = body.status.toLowerCase();
    if (s === "active" || s === "inactive" || s === "blocked") u.status = s;
  }
  await u.save();
  return getUser(userId);
}

export async function blockUser(
  userId: string,
  reason?: string
) {
  const u = await User.findById(userId);
  if (!u || u.role === "admin") throw httpError("User not found", 404);
  u.status = "blocked";
  u.blockedReason = reason?.trim() || "Policy Violation";
  u.blockedAt = new Date();
  await u.save();
  return { message: "User blocked", id: userId, status: "Blocked" };
}

export async function unblockUser(userId: string) {
  const u = await User.findById(userId);
  if (!u || u.role === "admin") throw httpError("User not found", 404);
  u.status = "active";
  u.blockedReason = "";
  u.blockedAt = null;
  await u.save();
  return { message: "User unblocked", id: userId, status: "Active" };
}

export async function deleteUser(userId: string) {
  const u = await User.findById(userId);
  if (!u || u.role === "admin") throw httpError("User not found", 404);
  const uid = u._id;

  // The user's posts, and every comment and reply under them, go with the account.
  const postIds = await Post.find({ author: uid }).distinct("_id");
  let commentIds = await Comment.find({
    $or: [{ post: { $in: postIds } }, { author: uid }],
  }).distinct("_id");
  // Replies by other people to these comments go too.
  let frontier = commentIds;
  while (frontier.length) {
    frontier = await Comment.find({ parentComment: { $in: frontier } }).distinct("_id");
    commentIds = commentIds.concat(frontier);
  }
  const affectedPosts = await Comment.find({ _id: { $in: commentIds } }).distinct("post");

  await CommentReaction.deleteMany({ comment: { $in: commentIds } });
  await Comment.deleteMany({ _id: { $in: commentIds } });
  await PostReaction.deleteMany({ post: { $in: postIds } });
  await Post.deleteMany({ _id: { $in: postIds } });
  // Recount comments on the posts of other people that lost comments.
  for (const pid of affectedPosts) {
    const count = await Comment.countDocuments({ post: pid });
    await Post.updateOne({ _id: pid }, { commentsCount: count });
  }

  // Follows, blocks, friend requests and memberships.
  await UserFollow.deleteMany({ $or: [{ follower: uid }, { following: uid }] });
  await UserBlock.deleteMany({ $or: [{ blocker: uid }, { blocked: uid }] });
  await FriendRequest.deleteMany({ $or: [{ from: uid }, { to: uid }] });
  await PostReaction.deleteMany({ user: uid });
  await CommentReaction.deleteMany({ user: uid });
  await ChurchFollow.deleteMany({ user: uid });

  const churchMembers = await ChurchMember.find({ user: uid }).distinct("church");
  await ChurchMember.deleteMany({ user: uid });
  await Church.updateMany({ _id: { $in: churchMembers } }, { $inc: { memberCount: -1 } });

  const groupMembers = await GroupMember.find({ user: uid }).distinct("group");
  await GroupMember.deleteMany({ user: uid });
  await Group.updateMany({ _id: { $in: groupMembers } }, { $inc: { memberCount: -1 } });

  await u.deleteOne();
  return { message: "User deleted", id: userId, removedPosts: postIds.length };
}

export async function searchUsers(q: string, limit = 20) {
  const rx = new RegExp(escapeRegex(q.trim()), "i");
  const users = await User.find({
    role: { $ne: "admin" },
    status: { $ne: "blocked" },
    $or: [{ name: rx }, { email: rx }],
  })
    .select("name email avatar")
    .limit(limit)
    .lean();

  return users.map((u) => ({
    id: u._id.toString(),
    name: u.name,
    email: u.email,
    avatar: u.avatar ?? "",
  }));
}

export async function listBlockedUsers(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter: Record<string, unknown> = {
    role: { $ne: "admin" },
    status: "blocked",
  };
  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [{ name: rx }, { email: rx }];
  }

  const [total, users] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter).sort({ blockedAt: -1 }).skip(skip).limit(limit).lean(),
  ]);

  return {
    data: users.map((u) => ({
      id: u._id.toString(),
      name: u.name,
      email: u.email,
      avatar: u.avatar ?? "",
      reason: u.blockedReason || "Policy Violation",
      blockedBy: "Admin",
      reports: 0,
      blockedAt: formatDisplayDate(u.blockedAt ?? u.updatedAt),
      expiresAt: "Permanent",
      status: "Blocked" as const,
    })),
    meta: listMeta(page, limit, total),
  };
}
