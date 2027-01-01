import { EmailCampaign } from "../models/emailCampaign.model.js";
import { PushNotification } from "../models/pushNotification.model.js";
import { publishDueAnnouncements } from "../services/admin/adminAnnouncements.service.js";
import { dispatchPushNotification } from "../services/admin/adminPush.service.js";
import { claimEmailCampaign, deliverEmailCampaign } from "../services/email/campaignSender.service.js";

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** Sends what is scheduled for now: announcements, push notifications and email campaigns. */
async function tick() {
  if (running) return; // a slow email batch must not overlap the next minute
  running = true;
  try {
    const now = new Date();

    await publishDueAnnouncements(now);

    const pushes = await PushNotification.find({ status: "Scheduled", scheduledAt: { $lte: now } })
      .select("_id")
      .lean();
    for (const p of pushes) {
      try {
        await dispatchPushNotification(String(p._id), { scheduled: true });
      } catch (err) {
        console.error("[scheduler] push failed:", err);
      }
    }

    const emails = await EmailCampaign.find({ status: "Scheduled", scheduledAt: { $lte: now } })
      .select("_id")
      .lean();
    for (const e of emails) {
      const claimed = await claimEmailCampaign(String(e._id));
      if (claimed) await deliverEmailCampaign(String(e._id));
    }
  } catch (err) {
    console.error("[scheduler] tick failed:", err);
  } finally {
    running = false;
  }
}

/** Runs every minute. Each item is claimed before it is sent, so nothing goes out twice. */
export function startScheduledSendJob(intervalMs = 60_000) {
  if (timer) return;
  timer = setInterval(tick, intervalMs);
}
