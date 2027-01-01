import mongoose from "mongoose";
import { User } from "../../models/user.model.js";
import { Church } from "../../models/church.model.js";
import { Group } from "../../models/group.model.js";
import { Post } from "../../models/post.model.js";
import { Report } from "../../models/report.model.js";
import { PlatformTransaction } from "../../models/platformTransaction.model.js";
import { LiveStreamSession } from "../../models/liveStreamSession.model.js";
import {
  UserSubscription,
  activeSubscriptionFilter,
} from "../../models/userSubscription.model.js";
import { formatDisplayDate } from "./admin.helpers.js";

function pctChange(current: number, previous: number) {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function metric(value: number, previous: number) {
  const change = pctChange(value, previous);
  return {
    value,
    change: `${change >= 0 ? "+" : ""}${change}%`,
    changePercent: change,
    trend: change >= 0 ? ("up" as const) : ("down" as const),
  };
}

export async function getDashboardMetrics() {
  const now = new Date();
  const startThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [
    totalUsers,
    usersThisMonth,
    totalChurches,
    churchesThisMonth,
    prayerRequests,
    prayersThisMonth,
    activeSubscriptions,
    subscriptionsThisMonth,
  ] = await Promise.all([
    User.countDocuments({ role: { $ne: "admin" } }),
    User.countDocuments({
      role: { $ne: "admin" },
      createdAt: { $gte: startThisMonth },
    }),
    Church.countDocuments(),
    Church.countDocuments({ createdAt: { $gte: startThisMonth } }),
    Post.countDocuments({ mode: "prayer" }),
    Post.countDocuments({
      mode: "prayer",
      createdAt: { $gte: startThisMonth },
    }),
    UserSubscription.countDocuments(activeSubscriptionFilter()),
    UserSubscription.countDocuments({
      ...activeSubscriptionFilter(),
      createdAt: { $gte: startThisMonth },
    }),
  ]);

  return {
    // Previous total = current total minus what was added this month.
    totalUsers: metric(totalUsers, totalUsers - usersThisMonth),
    totalChurches: metric(totalChurches, totalChurches - churchesThisMonth),
    prayerRequests: metric(prayerRequests, prayerRequests - prayersThisMonth),
    activeSubscriptions: metric(
      activeSubscriptions,
      activeSubscriptions - subscriptionsThisMonth
    ),
  };
}

export async function getPrayerActivity(year?: number) {
  const y = year ?? new Date().getFullYear();
  const start = new Date(y, 0, 1);
  const end = new Date(y + 1, 0, 1);

  const rows = await Post.aggregate([
    { $match: { createdAt: { $gte: start, $lt: end } } },
    {
      $group: {
        _id: { month: { $month: "$createdAt" }, mode: "$mode" },
        count: { $sum: 1 },
      },
    },
  ]);

  const prayerRequests = Array(12).fill(0);
  const praises = Array(12).fill(0);
  for (const r of rows) {
    const idx = r._id.month - 1;
    if (r._id.mode === "praise") praises[idx] = r.count;
    else prayerRequests[idx] = r.count;
  }

  return {
    categories: [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ],
    prayerRequests,
    praises,
  };
}

export async function getDemographics() {
  const rows = await User.aggregate([
    { $match: { role: { $ne: "admin" }, country: { $ne: "" } } },
    { $group: { _id: "$country", users: { $sum: 1 } } },
    { $sort: { users: -1 } },
    { $limit: 10 },
  ]);
  const total = rows.reduce((s, r) => s + r.users, 0) || 1;
  return {
    countries: rows.map((r) => ({
      country: r._id || "Unknown",
      users: r.users,
      percentage: Math.round((r.users / total) * 100),
    })),
  };
}

/** Money that counts as revenue: completed sales, donations and coin purchases. Refunds and withdrawals do not. */
const REVENUE_TYPES = ["Subscription", "Donation", "Coins Purchase"] as const;

async function revenueCents(from: Date, to: Date) {
  const rows = await PlatformTransaction.aggregate<{ _id: null; total: number }>([
    {
      $match: {
        type: { $in: REVENUE_TYPES },
        status: "Completed",
        occurredAt: { $gte: from, $lt: to },
      },
    },
    { $group: { _id: null, total: { $sum: "$amountCents" } } },
  ]);
  return rows[0]?.total ?? 0;
}

function money(dollars: number) {
  return `$${dollars >= 1000 ? `${(dollars / 1000).toFixed(1)}K` : dollars.toFixed(0)}`;
}

/** Monthly Revenue Target card: revenue this month against the target set in the environment. */
export async function getRevenueTarget() {
  const target = Number(process.env.ADMIN_MONTHLY_REVENUE_TARGET || 20000);
  const now = new Date();
  const startThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(startToday.getTime() + 86_400_000);

  const [thisMonthCents, lastMonthCents, todayCents] = await Promise.all([
    revenueCents(startThisMonth, new Date(now.getFullYear(), now.getMonth() + 1, 1)),
    revenueCents(startLastMonth, startThisMonth),
    revenueCents(startToday, tomorrow),
  ]);

  const revenue = thisMonthCents / 100;
  const previous = lastMonthCents / 100;
  const changePercent = pctChange(revenue, previous);
  const progressPercent =
    target > 0 ? Math.min(100, Math.round((revenue / target) * 10000) / 100) : 0;

  return {
    progressPercent,
    change: `${changePercent >= 0 ? "+" : ""}${changePercent}%`,
    changePercent,
    target: money(target),
    targetRaw: target,
    revenue: money(revenue),
    revenueRaw: revenue,
    today: money(todayCents / 100),
    todayRaw: todayCents / 100,
  };
}

/** Statistics chart: sales (completed payments) and revenue (dollars) per month of the year. */
export async function getStatistics(year?: number) {
  const y = year ?? new Date().getFullYear();
  const start = new Date(y, 0, 1);
  const end = new Date(y + 1, 0, 1);

  const rows = await PlatformTransaction.aggregate<{
    _id: { month: number };
    sales: number;
    cents: number;
  }>([
    {
      $match: {
        type: { $in: REVENUE_TYPES },
        status: "Completed",
        occurredAt: { $gte: start, $lt: end },
      },
    },
    {
      $group: {
        _id: { month: { $month: "$occurredAt" } },
        sales: { $sum: 1 },
        cents: { $sum: "$amountCents" },
      },
    },
  ]);

  const sales = Array(12).fill(0);
  const revenue = Array(12).fill(0);
  for (const r of rows) {
    sales[r._id.month - 1] = r.sales;
    revenue[r._id.month - 1] = Math.round(r.cents) / 100;
  }

  return {
    categories: ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"],
    sales,
    revenue,
    series: [
      { name: "Sales", data: sales },
      { name: "Revenue", data: revenue },
    ],
  };
}

function billingLabel(billing?: string): "Monthly" | "Yearly" | "Lifetime" {
  const b = (billing ?? "").toLowerCase();
  if (b.includes("life")) return "Lifetime";
  if (b.includes("year") || b.includes("annual")) return "Yearly";
  return "Monthly";
}

/** Newest subscriptions, for the dashboard table. */
export async function getRecentSubscriptions(opts: {
  status?: string;
  plan?: string;
  limit?: number;
}) {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 10));
  const filter: Record<string, unknown> = {};
  if (opts.status === "Active") filter.status = "Active";
  if (opts.plan) filter.billing = new RegExp(opts.plan, "i");

  const [total, docs] = await Promise.all([
    UserSubscription.countDocuments(filter),
    UserSubscription.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate("user", "name email avatar")
      .lean(),
  ]);

  const data = docs.map((d) => {
    const user = d.user as unknown as { _id?: unknown; name?: string; email?: string; avatar?: string } | null;
    const status: "Active" | "Pending" | "Failed" =
      d.status === "Active" ? "Active" : d.paymentStatus === "Failed" ? "Failed" : "Pending";
    return {
      id: String(d._id),
      userName: user?.name ?? "",
      userEmail: user?.email ?? "",
      plan: billingLabel(d.billing),
      amount: `$${((d.amountCents ?? 0) / 100).toFixed(2)}`,
      status,
      avatar: user?.avatar ?? "",
      purchasedAt: formatDisplayDate(d.startDate),
    };
  });

  return {
    data,
    meta: { total, limit },
  };
}

/** Single payload for dashboard home page (all widgets). */
export async function getHomeDashboard(year?: number) {
  const [metrics, prayerActivity, revenueTarget, statistics, demographics, recentSubscriptions] =
    await Promise.all([
      getDashboardMetrics(),
      getPrayerActivity(year),
      getRevenueTarget(),
      getStatistics(year),
      getDemographics(),
      getRecentSubscriptions({ limit: 10 }),
    ]);

  return {
    metrics,
    prayerActivity,
    revenueTarget,
    statistics,
    demographics,
    recentSubscriptions,
  };
}

export async function getRecentActivity(limit = 10) {
  const [users, posts, reports, streams] = await Promise.all([
    User.find({ role: { $ne: "admin" } })
      .sort({ createdAt: -1 })
      .limit(limit)
      .select("name email avatar createdAt")
      .lean(),
    Post.find()
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate("author", "name email avatar")
      .lean(),
    Report.find()
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate("reporter", "name email")
      .lean(),
    LiveStreamSession.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .populate("hostUserId", "name email avatar")
      .lean(),
  ]);

  return {
    recentUsers: users.map((u) => ({
      id: u._id.toString(),
      name: u.name,
      email: u.email,
      avatar: u.avatar ?? "",
      joinedAt: formatDisplayDate(u.createdAt),
    })),
    recentPosts: posts.map((p) => ({
      id: p._id.toString(),
      authorName: (p.author as { name?: string })?.name ?? "",
      authorEmail: (p.author as { email?: string })?.email ?? "",
      avatar: (p.author as { avatar?: string })?.avatar ?? "",
      type: p.mode === "praise" ? "Praise" : "Prayer Request",
      content: p.text?.slice(0, 120) ?? "",
      createdAt: formatDisplayDate(p.createdAt),
    })),
    recentReports: reports.map((r) => ({
      id: r._id.toString(),
      reportId: `RPT-${r._id.toString().slice(-4).toUpperCase()}`,
      type: r.targetType,
      reason: (r as { reasonKey?: string; reason?: string }).reasonKey ||
        (r as { reason?: string }).reason ||
        "",
      reportedBy: (r.reporter as { name?: string })?.name ?? "",
      status: r.status,
      createdAt: formatDisplayDate(r.createdAt),
    })),
    recentStreams: streams.map((s) => ({
      id: s._id.toString(),
      title: s.title,
      hostName: (s.hostUserId as { name?: string })?.name ?? "",
      status: s.status === "live" ? "Live" : "Ended",
      viewers: s.viewerCount ?? 0,
      scheduledAt: formatDisplayDate(s.startedAt),
    })),
  };
}

export async function getAnalyticsOverview(range: "week" | "month" = "month") {
  const now = new Date();
  const days = range === "week" ? 7 : 30;
  const start = new Date(now);
  start.setDate(start.getDate() - days);

  const [totalUsers, totalPrayerRequests, totalChurches, activeChurches, newUsers] =
    await Promise.all([
      User.countDocuments({ role: { $ne: "admin" } }),
      Post.countDocuments({ mode: "prayer" }),
      Church.countDocuments(),
      Church.countDocuments({ status: "Approved" }),
      User.countDocuments({
        role: { $ne: "admin" },
        createdAt: { $gte: start },
      }),
    ]);

  const daily = await Post.aggregate([
    { $match: { createdAt: { $gte: start } } },
    {
      $group: {
        _id: {
          d: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          mode: "$mode",
        },
        count: { $sum: 1 },
      },
    },
    { $sort: { "_id.d": 1 } },
  ]);

  const byDay = new Map<string, { prayers: number; praises: number }>();
  for (const row of daily) {
    const key = row._id.d as string;
    const cur = byDay.get(key) ?? { prayers: 0, praises: 0 };
    if (row._id.mode === "praise") cur.praises = row.count;
    else cur.prayers = row.count;
    byDay.set(key, cur);
  }

  const [donationRows, dailyDonations, dailyUsers] = await Promise.all([
    PlatformTransaction.aggregate<{ _id: null; cents: number }>([
      { $match: { type: "Donation", status: "Completed" } },
      { $group: { _id: null, cents: { $sum: "$amountCents" } } },
    ]),
    PlatformTransaction.aggregate<{ _id: string; cents: number }>([
      { $match: { type: "Donation", status: "Completed", occurredAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$occurredAt" } }, cents: { $sum: "$amountCents" } } },
    ]),
    User.aggregate<{ _id: string; count: number }>([
      { $match: { role: { $ne: "admin" }, createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
  ]);
  const donationsByDay = new Map(dailyDonations.map((r) => [r._id, r.cents / 100]));
  const usersByDay = new Map(dailyUsers.map((r) => [r._id, r.count]));
  const totalDonations = (donationRows[0]?.cents ?? 0) / 100;

  const allDays = new Set([...byDay.keys(), ...donationsByDay.keys(), ...usersByDay.keys()]);
  const series = [...allDays].sort().map((date) => {
    const v = byDay.get(date) ?? { prayers: 0, praises: 0 };
    return {
      name: date,
      prayers: v.prayers,
      praises: v.praises,
      users: usersByDay.get(date) ?? 0,
      donations: donationsByDay.get(date) ?? 0,
    };
  });

  return {
    stats: {
      totalUsers,
      totalPrayerRequests,
      totalDonations,
      activeChurches,
      newUsersInRange: newUsers,
      totalChurches,
    },
    series,
  };
}
