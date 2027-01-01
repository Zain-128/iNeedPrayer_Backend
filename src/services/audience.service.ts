import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { ChurchMember } from "../models/churchMember.model.js";
import { GroupMember } from "../models/groupMember.model.js";
import { UserSubscription, activeSubscriptionFilter } from "../models/userSubscription.model.js";

export const AUDIENCES = [
  "All Users",
  "Subscribed Users",
  "Church Owners",
  "Church Members",
  "Group Members",
  "Inactive Users",
] as const;

export type Audience = (typeof AUDIENCES)[number];

/** Old names still used by some clients and dashboards. */
export function normalizeAudience(value?: string): Audience {
  if (!value) return "All Users";
  if (value === "Premium Users") return "Subscribed Users";
  return (AUDIENCES as readonly string[]).includes(value) ? (value as Audience) : "All Users";
}

const INACTIVE_AFTER_DAYS = 30;

/**
 * The user ids that an audience includes. Admins and blocked users are never included.
 * `forEmail` also leaves out people who opted out of campaign emails.
 */
export async function audienceUserIds(
  audience: string | undefined,
  opts: { forEmail?: boolean } = {}
): Promise<mongoose.Types.ObjectId[]> {
  const base: Record<string, unknown> = { role: { $ne: "admin" }, status: { $ne: "blocked" } };
  if (opts.forEmail) base.emailOptOut = { $ne: true };

  let ids: mongoose.Types.ObjectId[] | null = null;
  switch (normalizeAudience(audience)) {
    case "Subscribed Users":
      ids = await UserSubscription.find(activeSubscriptionFilter()).distinct("user");
      break;
    case "Church Owners":
      ids = await ChurchMember.find({ role: "owner" }).distinct("user");
      break;
    case "Church Members":
      ids = await ChurchMember.find({}).distinct("user");
      break;
    case "Group Members":
      ids = await GroupMember.find({}).distinct("user");
      break;
    case "Inactive Users": {
      const cutoff = new Date(Date.now() - INACTIVE_AFTER_DAYS * 86_400_000);
      // Last activity is approximated by the last profile update, as the app has no login log.
      return User.find({
        ...base,
        $or: [{ status: "inactive" }, { updatedAt: { $lt: cutoff } }],
      }).distinct("_id");
    }
    default:
      ids = null;
  }

  if (ids) {
    return User.find({ ...base, _id: { $in: ids } }).distinct("_id");
  }
  return User.find(base).distinct("_id");
}
