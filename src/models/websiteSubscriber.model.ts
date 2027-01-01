import mongoose from "mongoose";

/** Someone who asked for launch updates on ineedprayer.world. */
const websiteSubscriberSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    /** The form they used, e.g. "OfficialAnnouncementPopup". */
    source: { type: String, default: "website", trim: true },
  },
  { timestamps: true }
);

websiteSubscriberSchema.index({ createdAt: -1 });

export const WebsiteSubscriber = mongoose.model("WebsiteSubscriber", websiteSubscriberSchema);
