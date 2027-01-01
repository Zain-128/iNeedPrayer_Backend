import { Router } from "express";
import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { isValidUnsubscribeToken } from "../services/email/campaignSender.service.js";

const router = Router();

function page(title: string, text: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title></head><body style="font-family:Arial,sans-serif;max-width:480px;margin:60px auto;padding:0 20px;color:#222">
<h2>${title}</h2><p>${text}</p></body></html>`;
}

/** Link in every campaign email. Stops campaign emails to that user. */
router.get("/unsubscribe", async (req, res) => {
  const userId = String(req.query.u ?? "");
  const token = String(req.query.t ?? "");
  if (!mongoose.isValidObjectId(userId) || !isValidUnsubscribeToken(userId, token)) {
    return res.status(400).type("html").send(page("Link not valid", "This unsubscribe link is not valid."));
  }
  await User.updateOne({ _id: userId }, { emailOptOut: true });
  return res.type("html").send(page("You are unsubscribed", "You will no longer get campaign emails from I Need Prayer."));
});

export default router;
