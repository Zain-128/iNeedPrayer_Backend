import mongoose from "mongoose";
import { Report } from "../../models/report.model.js";
import { Post } from "../../models/post.model.js";
import { Group } from "../../models/group.model.js";
import { Comment } from "../../models/comment.model.js";
import { User } from "../../models/user.model.js";
import { Church } from "../../models/church.model.js";
import { LiveStreamSession } from "../../models/liveStreamSession.model.js";
import {
  escapeRegex,
  formatDisplayDate,
  httpError,
  listMeta,
  parsePageLimit,
} from "./admin.helpers.js";

const TYPE_LABEL: Record<string, string> = {
  post: "Post",
  comment: "Comment",
  group: "Group",
  user: "User",
  church: "Church",
  prayer: "Prayer Request",
  praise: "Praise",
  live: "Live Stream",
};

/** The one field that names what a report is about. */
const TARGET_FIELDS = ["post", "comment", "reportedUser", "church", "liveSession", "group"] as const;

/** The report's target as a string id (post, comment, user, church, live session or group). */
function targetOf(r: Record<string, unknown>): string {
  for (const f of TARGET_FIELDS) {
    const v = r[f] as { _id?: { toString(): string } } | { toString(): string } | null | undefined;
    if (v) return String((v as { _id?: unknown })._id ?? v);
  }
  return "";
}

/** Live reports saved before liveSession existed keep the id in otherText as "session:<id>". */
function liveIdFromText(text?: string) {
  const m = /^session:([0-9a-fA-F]{24})$/.exec(text ?? "");
  return m ? m[1] : null;
}

const POPULATE = [
  { path: "reporter", select: "name email avatar" },
  { path: "post", select: "text author", populate: { path: "author", select: "name email" } },
  { path: "comment", select: "text author", populate: { path: "author", select: "name email" } },
  { path: "group", select: "name" },
  { path: "church", select: "name pastorName" },
  { path: "reportedUser", select: "name email avatar" },
  { path: "liveSession", select: "title hostUserId status", populate: { path: "hostUserId", select: "name email" } },
  { path: "actionHistory.performedBy", select: "name" },
];

async function mapReport(
  r: Record<string, any>,
  reportsCount: number
) {
  const post = r.post as { text?: string; author?: { name?: string; email?: string } } | null;
  const comment = r.comment as { text?: string; author?: { name?: string; email?: string } } | null;
  const group = r.group as { name?: string } | null;
  const church = r.church as { name?: string; pastorName?: string } | null;
  const reportedUser = r.reportedUser as { name?: string; email?: string; avatar?: string } | null;
  const live = r.liveSession as { title?: string; hostUserId?: { name?: string; email?: string } } | null;

  let itemTitle = TYPE_LABEL[r.targetType] || "Item";
  let owner: { name?: string; email?: string } = {};
  switch (r.targetType) {
    case "post":
    case "prayer":
    case "praise":
      itemTitle = post?.text?.slice(0, 80) || itemTitle;
      owner = post?.author ?? {};
      break;
    case "comment":
      itemTitle = comment?.text?.slice(0, 80) || itemTitle;
      owner = comment?.author ?? {};
      break;
    case "group":
      itemTitle = group?.name || itemTitle;
      break;
    case "church":
      itemTitle = church?.name || itemTitle;
      owner = { name: church?.pastorName ?? "" };
      break;
    case "user":
      itemTitle = reportedUser?.name || itemTitle;
      break;
    case "live":
      itemTitle = live?.title || itemTitle;
      owner = live?.hostUserId ?? {};
      break;
  }

  return {
    id: String(r._id),
    reportId: `RPT-${String(r._id).slice(-4).toUpperCase()}`,
    type: TYPE_LABEL[r.targetType] || r.targetType,
    targetType: r.targetType,
    targetId: targetOf(r) || liveIdFromText(r.otherText) || "",
    itemTitle,
    reason: r.reasonKey || r.reason || "",
    description: r.otherText && !liveIdFromText(r.otherText) ? r.otherText : "",
    reportedBy: (r.reporter as { name?: string })?.name || "",
    reportedByEmail: (r.reporter as { email?: string })?.email || "",
    ownerName: owner.name || "",
    ownerEmail: owner.email || "",
    avatar: (r.reporter as { avatar?: string })?.avatar || "",
    reportsCount,
    status: r.status,
    createdAt: formatDisplayDate(r.createdAt),
    actionHistory: ((r.actionHistory as Array<Record<string, any>>) || []).map((a) => ({
      id: String(a._id),
      action: a.action,
      performedBy: (a.performedBy as { name?: string })?.name || "Admin",
      date: formatDisplayDate(a.date),
      note: a.note || "",
    })),
  };
}

/** How many reports each target has, keyed by target id. */
async function reportCountsByTarget() {
  // Coalesce the target fields in order: the first one set is the target.
  let expr: unknown = "$group";
  for (const f of [...TARGET_FIELDS].reverse()) {
    expr = { $ifNull: [`$${f}`, expr] };
  }
  const rows = await Report.aggregate<{ _id: mongoose.Types.ObjectId | string; count: number }>([
    { $group: { _id: expr, count: { $sum: 1 } } },
  ]);
  return new Map(rows.filter((r) => r._id).map((r) => [String(r._id), r.count]));
}

export async function listReports(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter: Record<string, unknown> = {};

  if (typeof query.status === "string" && query.status) {
    filter.status = query.status;
  }

  if (typeof query.type === "string" && query.type) {
    const entry = Object.entries(TYPE_LABEL).find(
      ([, label]) => label.toLowerCase() === query.type!.toString().toLowerCase()
    );
    if (entry) filter.targetType = entry[0];
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [{ reasonKey: rx }, { otherText: rx }];
  }

  const [total, docs, statusRows, targetCounts] = await Promise.all([
    Report.countDocuments(filter),
    Report.find(filter)
      .populate(POPULATE as never)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Report.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    reportCountsByTarget(),
  ]);

  const stats = { total: 0, pending: 0, resolved: 0, critical: 0 };
  for (const r of statusRows) {
    stats.total += r.count;
    if (r._id === "Pending" || r._id === "Under Review") stats.pending += r.count;
    if (r._id === "Resolved") stats.resolved = r.count;
  }
  // A target is critical when more than 5 people reported it.
  stats.critical = [...targetCounts.values()].filter((c) => c > 5).length;

  const data = docs.map((d) => mapReport(d as Record<string, any>, targetCounts.get(targetOf(d as never)) ?? 1));

  return {
    data: await Promise.all(data),
    meta: listMeta(page, limit, total),
    stats,
  };
}

export async function getReport(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const r = await Report.findById(id).populate(POPULATE as never).lean();
  if (!r) throw httpError("Report not found", 404);
  const count = await Report.countDocuments(
    { $or: TARGET_FIELDS.map((f) => ({ [f]: (r as Record<string, unknown>)[f] })).filter((c) => Object.values(c)[0]) }
  );
  return mapReport(r as Record<string, any>, count);
}

async function addAction(
  reportId: string,
  adminId: string,
  action: string,
  note?: string,
  status?: "Pending" | "Under Review" | "Resolved" | "Dismissed"
) {
  const r = await Report.findById(reportId);
  if (!r) throw httpError("Report not found", 404);

  r.actionHistory.push({
    action,
    performedBy: new mongoose.Types.ObjectId(adminId),
    note: note || "",
    date: new Date(),
  } as never);

  if (status) {
    r.status = status;
    if (status === "Resolved" || status === "Dismissed") {
      r.resolvedBy = new mongoose.Types.ObjectId(adminId);
      r.resolvedAt = new Date();
    }
  }

  await r.save();
  return getReport(reportId);
}

export async function resolveReport(id: string, adminId: string, note?: string) {
  return addAction(id, adminId, "Resolved", note, "Resolved");
}

export async function dismissReport(id: string, adminId: string, note?: string) {
  return addAction(id, adminId, "Dismissed", note, "Dismissed");
}

export async function suspendReportedContent(
  id: string,
  adminId: string,
  note?: string
) {
  const r = await Report.findById(id);
  if (!r) throw httpError("Report not found", 404);

  switch (r.targetType) {
    case "post":
    case "prayer":
    case "praise":
      if (!r.post) throw httpError("This report has no post", 400);
      await Post.findByIdAndUpdate(r.post, { moderationStatus: "Hidden" });
      break;
    case "comment":
      if (!r.comment) throw httpError("This report has no comment", 400);
      await Comment.findByIdAndUpdate(r.comment, { hidden: true });
      break;
    case "group":
      if (!r.group) throw httpError("This report has no group", 400);
      await Group.findByIdAndUpdate(r.group, { status: "Suspended" });
      break;
    case "user":
      if (!r.reportedUser) throw httpError("This report has no user", 400);
      await User.findByIdAndUpdate(r.reportedUser, { status: "blocked" });
      break;
    case "church":
      if (!r.church) throw httpError("This report has no church", 400);
      await Church.findByIdAndUpdate(r.church, { status: "Suspended" });
      break;
    case "live": {
      const sessionId = r.liveSession ?? liveIdFromText(r.otherText);
      if (!sessionId) throw httpError("This report has no live stream", 400);
      await LiveStreamSession.findByIdAndUpdate(sessionId, { status: "ended", endedAt: new Date() });
      break;
    }
    default:
      throw httpError("This kind of report cannot be suspended", 400);
  }

  return addAction(id, adminId, "Suspended content", note, "Under Review");
}
