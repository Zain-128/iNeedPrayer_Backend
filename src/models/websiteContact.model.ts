import mongoose from "mongoose";

/** A message sent from the contact form on ineedprayer.world. */
const websiteContactSchema = new mongoose.Schema(
  {
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, default: "", trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, index: true },
    subject: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    /** Team mailbox this subject belongs to. */
    mailbox: { type: String, required: true },
  },
  { timestamps: true }
);

websiteContactSchema.index({ createdAt: -1 });

export const WebsiteContact = mongoose.model("WebsiteContact", websiteContactSchema);
