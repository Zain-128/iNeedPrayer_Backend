import mongoose from "mongoose";

/** A phone's push token. One row per token; a phone that changes user is re-linked. */
const deviceTokenSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    token: { type: String, required: true, unique: true, trim: true },
    platform: { type: String, enum: ["ios", "android"], required: true },
  },
  { timestamps: true }
);

export const DeviceToken = mongoose.model("DeviceToken", deviceTokenSchema);
