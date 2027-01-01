import mongoose from "mongoose";
import { Comment } from "../models/comment.model.js";
import { CommentReaction } from "../models/commentReaction.model.js";
import { Post } from "../models/post.model.js";
import { User } from "../models/user.model.js";
import { mapCommentTree, type CommentLean } from "../utils/mappers.js";
import { createNotification } from "./notifications.service.js";

function httpError(message: string, statusCode: number) {
  const err = new Error(message);
  (err as Error & { statusCode?: number }).statusCode = statusCode;
  return err;
}

async function commentReactionFlags(
  userId: string | undefined,
  commentIds: string[]
) {
  if (!userId || !commentIds.length) {
    return new Map<string, { pray: boolean; praise: boolean }>();
  }
  const uid = new mongoose.Types.ObjectId(userId);
  const rows = await CommentReaction.find({
    user: uid,
    comment: { $in: commentIds.map((id) => new mongoose.Types.ObjectId(id)) },
  }).lean();
  const m = new Map<string, { pray: boolean; praise: boolean }>();
  for (const id of commentIds) {
    m.set(id, { pray: false, praise: false });
  }
  for (const r of rows) {
    const cid = String(r.comment);
    const cur = m.get(cid) ?? { pray: false, praise: false };
    if (r.type === "pray") cur.pray = true;
    if (r.type === "praise") cur.praise = true;
    m.set(cid, cur);
  }
  return m;
}

export async function listCommentsForPost(postId: string, viewerId?: string) {
  const post = await Post.findById(postId).lean();
  if (!post) throw httpError("Post not found", 404);
  if (post.moderationStatus === "Hidden") throw httpError("Post not found", 404);

  const all = await Comment.find({ post: postId, hidden: { $ne: true } })
    .sort({ createdAt: 1 })
    .populate("author", "name avatar")
    .lean();

  const typed = all as unknown as CommentLean[];
  const flags = await commentReactionFlags(
    viewerId,
    typed.map((c) => c._id.toString())
  );
  const top = typed.filter((c) => !c.parentComment);
  const replyMap = new Map<string, CommentLean[]>();
  for (const c of typed) {
    if (c.parentComment) {
      const pid = String(c.parentComment);
      const arr = replyMap.get(pid) ?? [];
      arr.push(c);
      replyMap.set(pid, arr);
    }
  }
  return top.map((c) => mapCommentTree(c, replyMap, flags, viewerId));
}

export async function addComment(
  postId: string,
  authorId: string,
  text?: string,
  parentCommentId?: string,
  image?: string
) {
  const post = await Post.findById(postId);
  if (!post) throw httpError("Post not found", 404);
  if (post.moderationStatus === "Hidden") throw httpError("Post not found", 404);

  const trimmedText = typeof text === "string" ? text.trim() : "";
  const imageUrl = typeof image === "string" ? image.trim() : "";
  if (!trimmedText && !imageUrl) {
    throw httpError("Comment must have text or an image", 400);
  }

  let parentComment: mongoose.Types.ObjectId | null = null;
  if (parentCommentId) {
    const parent = await Comment.findOne({
      _id: parentCommentId,
      post: postId,
    });
    if (!parent) throw httpError("Parent comment not found", 400);
    parentComment = parent._id;
  }

  await Comment.create({
    post: postId,
    author: authorId,
    text: trimmedText,
    image: imageUrl,
    parentComment,
  });
  post.commentsCount += 1;
  await post.save();

  const actor = await User.findById(authorId).select("name").lean();
  const actorName = actor?.name?.trim() || "Someone";
  const snippet = trimmedText.slice(0, 100) || (imageUrl ? "shared an image" : "");

  await createNotification({
    userId: post.author.toString(),
    actorId: authorId,
    title: "New comment",
    body: `${actorName} commented: ${snippet}`,
    kind: "comment",
    refType: "post",
    refId: postId,
    category: "postActivity",
  });

  const { recordAdminActivity } = await import(
    "./admin/adminActivity.service.js"
  );
  void recordAdminActivity({
    type: "comment_created",
    title: "User commented on a post",
    message: `${actorName}: ${snippet}`,
    refType: "post",
    refId: postId,
    actorId: authorId,
  });

  if (parentComment) {
    const parent = await Comment.findById(parentComment).select("author").lean();
    if (parent?.author) {
      await createNotification({
        userId: parent.author.toString(),
        actorId: authorId,
        title: "New reply",
        body: `${actorName} replied: ${snippet}`,
        kind: "comment_reply",
        refType: "post",
        refId: postId,
        category: "postActivity",
      });
    }
  }

  return listCommentsForPost(postId, authorId);
}

export type EditCommentInput =
  | string
  | {
      text?: string;
      image?: string | null;
      removeImage?: boolean;
    };

export async function editComment(
  commentId: string,
  userId: string,
  input: EditCommentInput
) {
  const comment = await Comment.findById(commentId).populate(
    "author",
    "name avatar"
  );
  if (!comment) throw httpError("Comment not found", 404);
  if (comment.author._id.toString() !== userId) {
    throw httpError("Not allowed", 403);
  }

  const updates = typeof input === "string" ? { text: input } : (input ?? {});

  let nextText = comment.text ?? "";
  if (updates.text !== undefined) {
    nextText = typeof updates.text === "string" ? updates.text.trim() : "";
  }

  let nextImage = (comment as any).image ?? "";
  if (updates.removeImage === true || updates.image === null || updates.image === "") {
    nextImage = "";
  } else if (typeof updates.image === "string") {
    nextImage = updates.image.trim();
  }

  if (!nextText && !nextImage) {
    throw httpError("Comment must have text or an image", 400);
  }

  comment.text = nextText;
  (comment as any).image = nextImage;
  await comment.save();

  const flags = await commentReactionFlags(userId, [commentId]);
  const lean = comment.toObject() as unknown as CommentLean;
  return mapCommentTree(lean, new Map(), flags, userId);
}

async function deleteSubtree(commentId: mongoose.Types.ObjectId): Promise<number> {
  const kids = await Comment.find({ parentComment: commentId }).select("_id");
  let n = 1;
  for (const k of kids) {
    n += await deleteSubtree(k._id);
  }
  await CommentReaction.deleteMany({ comment: commentId });
  await Comment.deleteOne({ _id: commentId });
  return n;
}

export async function deleteComment(commentId: string, userId: string) {
  const c = await Comment.findById(commentId);
  if (!c) throw httpError("Comment not found", 404);
  if (c.author.toString() !== userId) throw httpError("Not allowed", 403);

  await removeComment(commentId);
}

/** Deletes a comment with its replies. The caller checks who may do this. */
export async function removeComment(commentId: string) {
  const c = await Comment.findById(commentId);
  if (!c) throw httpError("Comment not found", 404);

  const post = await Post.findById(c.post);
  const removed = await deleteSubtree(c._id);
  if (post) {
    post.commentsCount = Math.max(0, post.commentsCount - removed);
    await post.save();
  }
  return removed;
}

export async function togglePray(commentId: string, userId: string) {
  const comment = await Comment.findById(commentId);
  if (!comment) throw httpError("Comment not found", 404);

  const existing = await CommentReaction.findOne({
    comment: commentId,
    user: userId,
    type: "pray",
  });
  if (existing) {
    await existing.deleteOne();
    comment.praysCount = Math.max(0, comment.praysCount - 1);
    await comment.save();
    return { active: false, praysCount: comment.praysCount };
  }

  await CommentReaction.create({
    comment: commentId,
    user: userId,
    type: "pray",
  });
  comment.praysCount += 1;
  await comment.save();
  return { active: true, praysCount: comment.praysCount };
}

export async function togglePraise(commentId: string, userId: string) {
  const comment = await Comment.findById(commentId);
  if (!comment) throw httpError("Comment not found", 404);

  const existing = await CommentReaction.findOne({
    comment: commentId,
    user: userId,
    type: "praise",
  });
  if (existing) {
    await existing.deleteOne();
    comment.praisesCount = Math.max(0, comment.praisesCount - 1);
    await comment.save();
    return { active: false, praisesCount: comment.praisesCount };
  }

  await CommentReaction.create({
    comment: commentId,
    user: userId,
    type: "praise",
  });
  comment.praisesCount += 1;
  await comment.save();
  return { active: true, praisesCount: comment.praisesCount };
}
