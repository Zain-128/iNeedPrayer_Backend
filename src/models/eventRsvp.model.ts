import mongoose from "mongoose";

export const EVENT_RSVP_STATUSES = ["going", "interested"] as const;
export type EventRsvpStatus = (typeof EVENT_RSVP_STATUSES)[number];

/** One answer per person and event. No answer means no document. */
const eventRsvpSchema = new mongoose.Schema(
  {
    event: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ChurchEvent",
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: { type: String, enum: EVENT_RSVP_STATUSES, required: true },
  },
  { timestamps: true }
);

eventRsvpSchema.index({ event: 1, user: 1 }, { unique: true });

export const EventRsvp = mongoose.model("EventRsvp", eventRsvpSchema);
