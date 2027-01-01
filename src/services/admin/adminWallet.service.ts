import mongoose from "mongoose";
import { EntityWallet, type WalletOwnerType } from "../../models/entityWallet.model.js";
import { Withdrawal } from "../../models/withdrawal.model.js";
import { ChurchMember } from "../../models/churchMember.model.js";
import { Church } from "../../models/church.model.js";
import { Group } from "../../models/group.model.js";
import { httpError } from "./admin.helpers.js";

/** Balance and totals of a church or group wallet, for the dashboard. */
export async function entityWalletSummary(ownerType: WalletOwnerType, ownerId: string) {
  if (!mongoose.isValidObjectId(ownerId)) throw httpError("Invalid id", 400);
  const oid = new mongoose.Types.ObjectId(ownerId);
  const [wallet, pending] = await Promise.all([
    EntityWallet.findOne({ ownerType, ownerId: oid }).lean(),
    Withdrawal.aggregate<{ _id: null; coins: number }>([
      { $match: { ownerType, ownerId, status: "Pending" } },
      { $group: { _id: null, coins: { $sum: "$coins" } } },
    ]),
  ]);
  return {
    balanceCoins: wallet?.balanceCoins ?? 0,
    totalReceived: wallet?.totalEarnedCoins ?? 0,
    totalWithdrawn: wallet?.totalWithdrawnCoins ?? 0,
    pendingWithdrawal: pending[0]?.coins ?? 0,
  };
}

export async function churchWallet(churchId: string) {
  if (!mongoose.isValidObjectId(churchId)) throw httpError("Invalid id", 400);
  const exists = await Church.exists({ _id: churchId });
  if (!exists) throw httpError("Church not found", 404);
  return entityWalletSummary("church", churchId);
}

export async function groupWallet(groupId: string) {
  if (!mongoose.isValidObjectId(groupId)) throw httpError("Invalid id", 400);
  const exists = await Group.exists({ _id: groupId });
  if (!exists) throw httpError("Group not found", 404);
  return entityWalletSummary("group", groupId);
}

/** Owners, admins and editors of a church. */
export async function churchStaff(churchId: string) {
  if (!mongoose.isValidObjectId(churchId)) throw httpError("Invalid id", 400);
  const exists = await Church.exists({ _id: churchId });
  if (!exists) throw httpError("Church not found", 404);
  const members = await ChurchMember.find({
    church: churchId,
    role: { $in: ["owner", "admin", "editor"] },
  })
    .populate("user", "name email avatar")
    .sort({ createdAt: 1 })
    .lean();
  return {
    data: members
      .filter((m) => m.user != null)
      .map((m) => {
        const u = m.user as unknown as { _id: mongoose.Types.ObjectId; name?: string; email?: string; avatar?: string };
        return {
          userId: String(u._id),
          name: u.name ?? "",
          email: u.email ?? "",
          avatar: u.avatar ?? "",
          role: m.role,
        };
      }),
  };
}
