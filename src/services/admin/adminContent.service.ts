import mongoose from "mongoose";
import { Post } from "../../models/post.model.js";
import { Comment } from "../../models/comment.model.js";
import { Report } from "../../models/report.model.js";
import { LiveStreamSession } from "../../models/liveStreamSession.model.js";
import { endSessionAsAdmin } from "../liveStream.service.js";
import { deleteObjectFromB2 } from "../../utils/b2Storage.js";
import { AGORA_RECORDING_BUCKET, AGORA_RECORDING_PUBLIC_BASE_URL } from "../../contants.js";
import {
  escapeRegex,
  formatDisplayDate,
  httpError,
  listMeta,
  parsePageLimit,
} from "./admin.helpers.js";
import { postSource } from "./adminComments.service.js";

function contentTypeLabel(mode: string) {
  if (mode === "praise") return "Praise";
  return "Prayer Request";
}

type MediaPost = {
  image?: string;
  images?: string[];
  video?: string;
  videos?: string[];
  videoThumbnail?: string;
  media?: { type?: string; url?: string; thumbnail?: string }[];
};

/** All photos and videos of a post, without duplicates. */
export function postMedia(p: MediaPost) {
  const images = [...new Set([p.image, ...(p.images ?? [])].filter((u): u is string => !!u))];
  const videos = [...new Set([p.video, ...(p.videos ?? [])].filter((u): u is string => !!u))];
  const media = (p.media ?? [])
    .filter((m) => m.url)
    .map((m) => ({ type: m.type === "video" ? "video" : "image", url: m.url as string, thumbnail: m.thumbnail ?? "" }));
  if (media.length === 0) {
    for (const url of images) media.push({ type: "image", url, thumbnail: "" });
    for (const url of videos) media.push({ type: "video", url, thumbnail: p.videoThumbnail ?? "" });
  }
  const thumbnail = media.find((m) => m.thumbnail)?.thumbnail || images[0] || p.videoThumbnail || "";
  return {
    images,
    videos,
    videoThumbnail: p.videoThumbnail ?? "",
    media,
    thumbnail,
    mediaCount: media.length,
  };
}

export async function listContent(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter: Record<string, unknown> = {};

  if (query.type === "Praise") filter.mode = "praise";
  else if (query.type === "Prayer Request" || query.type === "Post") {
    filter.mode = "prayer";
  }

  if (typeof query.status === "string" && query.status) {
    filter.moderationStatus = query.status;
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.text = rx;
  }

  const [total, docs, statusRows] = await Promise.all([
    Post.countDocuments(filter),
    Post.find(filter)
      .populate("author", "name email avatar")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Post.aggregate([
      { $group: { _id: "$moderationStatus", count: { $sum: 1 } } },
    ]),
  ]);

  const stats = { total: 0, published: 0, reported: 0, hidden: 0 };
  for (const r of statusRows) {
    stats.total += r.count;
    if (r._id === "Published") stats.published = r.count;
    if (r._id === "Reported") stats.reported = r.count;
    if (r._id === "Hidden") stats.hidden = r.count;
  }

  const ids = docs.map((d) => d._id);
  const reportCounts = await Report.aggregate([
    { $match: { post: { $in: ids } } },
    { $group: { _id: "$post", count: { $sum: 1 } } },
  ]);
  const reportMap = new Map(reportCounts.map((r) => [String(r._id), r.count]));

  return {
    data: docs.map((p) => ({
      id: p._id.toString(),
      authorName: (p.author as { name?: string })?.name || "",
      authorEmail: (p.author as { email?: string })?.email || "",
      avatar: (p.author as { avatar?: string })?.avatar || "",
      type: contentTypeLabel(p.mode),
      content: p.text || "",
      comments: p.commentsCount ?? 0,
      praises: p.praisesCount ?? 0,
      prays: p.praysCount ?? 0,
      reports: reportMap.get(p._id.toString()) ?? 0,
      status: (p.moderationStatus as string) || "Published",
      thumbnail: postMedia(p).thumbnail,
      mediaCount: postMedia(p).mediaCount,
      createdAt: formatDisplayDate(p.createdAt),
    })),
    meta: listMeta(page, limit, total),
    stats,
  };
}

export async function getContent(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const p = await Post.findById(id)
    .populate("author", "name email avatar")
    .populate("church", "name")
    .populate("group", "name")
    .lean();
  if (!p) throw httpError("Content not found", 404);

  // Replies are included, so an admin sees everything people wrote.
  const comments = await Comment.find({ post: id })
    .populate("author", "name email avatar")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();

  const reports = await Report.countDocuments({ post: id });

  return {
    id: p._id.toString(),
    authorName: (p.author as { name?: string })?.name || "",
    authorEmail: (p.author as { email?: string })?.email || "",
    avatar: (p.author as { avatar?: string })?.avatar || "",
    type: contentTypeLabel(p.mode),
    content: p.text || "",
    image: p.image || "",
    ...postMedia(p),
    comments: p.commentsCount ?? 0,
    praises: p.praisesCount ?? 0,
    prays: p.praysCount ?? 0,
    reports,
    status: p.moderationStatus || "Published",
    ...postSource(p),
    createdAt: formatDisplayDate(p.createdAt),
    commentsList: comments.map((c) => ({
      id: c._id.toString(),
      userName: (c.author as { name?: string })?.name || "",
      userEmail: (c.author as { email?: string })?.email || "",
      avatar: (c.author as { avatar?: string })?.avatar || "",
      content: c.text,
      image: c.image || "",
      parentId: c.parentComment?.toString() ?? null,
      createdAt: formatDisplayDate(c.createdAt),
    })),
  };
}

export async function updateContentStatus(
  id: string,
  status: "Published" | "Reported" | "Hidden"
) {
  const p = await Post.findById(id);
  if (!p) throw httpError("Content not found", 404);
  p.moderationStatus = status;
  await p.save();
  return { id, status, message: "Content updated" };
}

export async function deleteContent(id: string) {
  const p = await Post.findById(id);
  if (!p) throw httpError("Content not found", 404);
  await Comment.deleteMany({ post: id });
  await p.deleteOne();
  return { message: "Content deleted", id };
}

export async function listPrayerRequests(query: Record<string, unknown>) {
  return listContent({ ...query, type: "Prayer Request" });
}

export async function listPraises(query: Record<string, unknown>) {
  return listContent({ ...query, type: "Praise" });
}

/** Reports about a live session: new ones link by id, older ones keep "session:<id>" in otherText. */
function liveReportFilter(id: mongoose.Types.ObjectId) {
  return { $or: [{ liveSession: id }, { otherText: `session:${id.toString()}` }] };
}

function liveFields(s: Record<string, any>, reports: number) {
  const host = s.hostUserId as { name?: string; email?: string; avatar?: string } | null;
  const church = s.churchId as { name?: string } | null;
  const group = s.groupId as { name?: string } | null;
  const end = s.endedAt ? new Date(s.endedAt).getTime() : Date.now();
  const mins = Math.max(0, Math.floor((end - new Date(s.startedAt).getTime()) / 60000));
  return {
    id: String(s._id),
    title: s.title,
    hostName: host?.name || "",
    hostEmail: host?.email || "",
    avatar: host?.avatar || "",
    type: "Video" as const,
    scope: s.churchId ? ("church" as const) : ("group" as const),
    churchName: church?.name || "—",
    groupName: group?.name || "",
    viewers: s.viewerCount ?? 0,
    peakViewers: s.peakViewerCount ?? 0,
    likes: s.likeCount ?? 0,
    duration: `${mins} min`,
    replayUrl: s.replayUrl || "",
    recordingStatus: s.recordingStatus || "none",
    reports,
    status: s.status === "live" ? "Live" : "Ended",
    scheduledAt: formatDisplayDate(s.startedAt),
  };
}

export async function listLiveStreams(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter: Record<string, unknown> = {};

  if (query.status === "Live") filter.status = "live";
  else if (query.status === "Ended") filter.status = "ended";

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.title = rx;
  }

  const [total, docs] = await Promise.all([
    LiveStreamSession.countDocuments(filter),
    LiveStreamSession.find(filter)
      .populate("hostUserId", "name email avatar")
      .populate("churchId", "name")
      .populate("groupId", "name")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);

  const reportCounts = await Promise.all(
    docs.map((s) => Report.countDocuments(liveReportFilter(s._id as mongoose.Types.ObjectId)))
  );

  return {
    data: docs.map((s, i) => liveFields(s as Record<string, any>, reportCounts[i])),
    meta: listMeta(page, limit, total),
  };
}

export async function getLiveStream(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const s = await LiveStreamSession.findById(id)
    .populate("hostUserId", "name email avatar")
    .populate("churchId", "name")
    .populate("groupId", "name")
    .lean();
  if (!s) throw httpError("Live stream not found", 404);
  const reports = await Report.countDocuments(liveReportFilter(s._id as mongoose.Types.ObjectId));
  return { ...liveFields(s as Record<string, any>, reports), participants: [] };
}

export async function endLiveStream(id: string, adminId: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const exists = await LiveStreamSession.exists({ _id: id });
  if (!exists) throw httpError("Live stream not found", 404);
  const { alreadyEnded } = await endSessionAsAdmin(id, adminId);
  if (alreadyEnded) return { id, status: "Ended", message: "Already ended" };
  return { id, status: "Ended", message: "Live stream ended" };
}

/**
 * Deletes a live stream's replay. The file is removed from the bucket only when its
 * address is under the recording's public base URL; otherwise just the link is cleared.
 */
export async function deleteLiveRecording(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const s = await LiveStreamSession.findById(id);
  if (!s) throw httpError("Live stream not found", 404);
  if (s.status === "live") throw httpError("End the live stream before deleting its recording", 409);
  if (!s.replayUrl && (!s.recordingStatus || s.recordingStatus === "none")) {
    throw httpError("This live stream has no recording", 404);
  }

  let storageDeleted = false;
  const base = AGORA_RECORDING_PUBLIC_BASE_URL;
  if (s.replayUrl && base && s.replayUrl.startsWith(`${base}/`) && AGORA_RECORDING_BUCKET) {
    const key = decodeURI(s.replayUrl.slice(base.length + 1).split("?")[0]);
    try {
      await deleteObjectFromB2(AGORA_RECORDING_BUCKET, key);
      storageDeleted = true;
    } catch (err) {
      // Keep the link so the delete can be tried again.
      console.error("[admin] deleting recording failed:", err);
      throw httpError("The recording could not be deleted from storage. Try again.", 502);
    }
  }

  s.replayUrl = null;
  s.recordingStatus = "none";
  s.recordingSid = null;
  s.recordingResourceId = null;
  await s.save();
  return { message: "Recording deleted", id, storageDeleted };
}
