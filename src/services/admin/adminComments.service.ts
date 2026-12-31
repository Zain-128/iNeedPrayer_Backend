import mongoose from "mongoose";
import { Comment } from "../../models/comment.model.js";
import { Post } from "../../models/post.model.js";
import { Report } from "../../models/report.model.js";
import { User } from "../../models/user.model.js";
import { removeComment } from "../comments.service.js";
import {
  escapeRegex,
  formatDisplayDate,
  httpError,
  listMeta,
  parsePageLimit,
} from "./admin.helpers.js";

type Person = { name?: string; email?: string; avatar?: string } | null;
type Named = { name?: string } | null;

/** Where a post was shared: on a church page, in a group or in the main feed. */
export function postSource(post?: { church?: unknown; group?: unknown } | null) {
  const church = post?.church as Named | undefined;
  const group = post?.group as Named | undefined;
  if (church) return { source: "Church" as const, sourceName: church.name || "" };
  if (group) return { source: "Group" as const, sourceName: group.name || "" };
  return { source: "Feed" as const, sourceName: "" };
}

const SOURCE_FILTERS: Record<string, Record<string, unknown>> = {
  Church: { church: { $ne: null } },
  Group: { church: null, group: { $ne: null } },
  Feed: { church: null, group: null },
};

/** Comments and replies of every post, newest first. */
export async function listComments(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter: Record<string, unknown> = {};

  const sourceFilter = SOURCE_FILTERS[String(query.source ?? "")];
  if (sourceFilter) {
    filter.post = { $in: await Post.find(sourceFilter).distinct("_id") };
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    const authors = await User.find({ $or: [{ name: rx }, { email: rx }] }).distinct("_id");
    filter.$or = [{ text: rx }, { author: { $in: authors } }];
  }

  const [total, comments] = await Promise.all([
    Comment.countDocuments(filter),
    Comment.find(filter)
      .populate("author", "name email avatar")
      .populate({
        path: "post",
        select: "text church group",
        populate: [
          { path: "church", select: "name" },
          { path: "group", select: "name" },
        ],
      })
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);

  const reports = await Report.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
    { $match: { comment: { $in: comments.map((c) => c._id) } } },
    { $group: { _id: "$comment", count: { $sum: 1 } } },
  ]);
  const reportCounts = new Map(reports.map((r) => [String(r._id), r.count]));

  return {
    data: comments.map((c) => {
      const author = c.author as unknown as Person;
      const post = c.post as unknown as {
        _id: mongoose.Types.ObjectId;
        text?: string;
        church?: unknown;
        group?: unknown;
      } | null;
      return {
        id: c._id.toString(),
        userName: author?.name || "",
        userEmail: author?.email || "",
        avatar: author?.avatar || "",
        content: c.text || "",
        image: c.image || "",
        isReply: Boolean(c.parentComment),
        reports: reportCounts.get(c._id.toString()) ?? 0,
        postId: post?._id.toString() ?? "",
        postText: post?.text?.slice(0, 160) ?? "",
        ...postSource(post),
        createdAt: formatDisplayDate(c.createdAt),
      };
    }),
    meta: listMeta(page, limit, total),
  };
}

/** Removes a comment of any user together with its replies. */
export async function deleteComment(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const removed = await removeComment(id);
  return { message: "Comment deleted", id, removed };
}
