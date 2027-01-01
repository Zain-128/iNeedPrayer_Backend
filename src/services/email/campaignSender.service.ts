import crypto from "crypto";
import { JWT_SECRET, PUBLIC_BASE_URL } from "../../contants.js";
import { EmailCampaign } from "../../models/emailCampaign.model.js";
import { User } from "../../models/user.model.js";
import { audienceUserIds } from "../audience.service.js";
import { sendEmail } from "./mailer.js";
import { campaignEmail } from "./templates.js";

const BATCH_SIZE = 25;
const PAUSE_BETWEEN_BATCHES_MS = 1000;

function unsubscribeSecret() {
  return process.env.UNSUBSCRIBE_SECRET || JWT_SECRET;
}

export function unsubscribeToken(userId: string) {
  return crypto.createHmac("sha256", unsubscribeSecret()).update(userId).digest("hex");
}

export function isValidUnsubscribeToken(userId: string, token: string) {
  const expected = Buffer.from(unsubscribeToken(userId));
  const given = Buffer.from(token ?? "");
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

export function unsubscribeUrl(userId: string) {
  return `${PUBLIC_BASE_URL}/api/email/unsubscribe?u=${userId}&t=${unsubscribeToken(userId)}`;
}

/**
 * Takes a Draft or Scheduled campaign and marks it Sending. Only one caller can win,
 * so a campaign is never sent twice, even if the scheduler and an admin click at once.
 */
export async function claimEmailCampaign(id: string) {
  return EmailCampaign.findOneAndUpdate(
    { _id: id, status: { $in: ["Draft", "Scheduled"] } },
    { status: "Sending" },
    { new: true }
  );
}

/** Sends a claimed campaign in small batches and records the outcome. */
export async function deliverEmailCampaign(campaignId: string) {
  const campaign = await EmailCampaign.findById(campaignId);
  if (!campaign) return;

  try {
    const ids = await audienceUserIds(campaign.audience, { forEmail: true });
    const users = await User.find({ _id: { $in: ids } }).select("name email").lean();

    let sent = 0;
    for (let i = 0; i < users.length; i += BATCH_SIZE) {
      const batch = users.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map((u) => {
          const message = `${campaign.message ?? ""}\n\nTo stop these emails: ${unsubscribeUrl(String(u._id))}`;
          return sendEmail(
            u.email,
            campaignEmail({ name: u.name, subject: campaign.subject, message }),
            { bypassDedup: false }
          ).then(
            (ok) => (ok ? 1 : 0),
            () => 0
          );
        })
      );
      sent += results.reduce<number>((a, b) => a + b, 0);
      if (i + BATCH_SIZE < users.length) {
        await new Promise((r) => setTimeout(r, PAUSE_BETWEEN_BATCHES_MS));
      }
    }

    campaign.recipients = users.length;
    campaign.status = users.length === 0 || sent > 0 ? "Sent" : "Failed";
    campaign.sentAt = new Date();
    campaign.openRate = "-";
    campaign.clickRate = "-";
    await campaign.save();
  } catch (err) {
    console.error("[email campaign] delivery failed:", err);
    await EmailCampaign.updateOne({ _id: campaignId }, { status: "Failed" });
  }
}
