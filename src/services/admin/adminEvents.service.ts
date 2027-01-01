import mongoose from "mongoose";
import { ChurchEvent } from "../../models/event.model.js";
import { EventRsvp, EVENT_RSVP_STATUSES } from "../../models/eventRsvp.model.js";
import {
  parsePageLimit,
  listMeta,
  escapeRegex,
  httpError,
  formatDisplayDate,
} from "./admin.helpers.js";

/** Statuses the dashboard shows. Cancelled and Draft are stored; the rest come from the dates. */
export type AdminEventStatus = "Draft" | "Upcoming" | "Live" | "Completed" | "Cancelled";

const ALLOWED_UPDATE_FIELDS = [
  "title", "description", "type", "hostName", "hostEmail", "avatar", "churchId",
  "churchName", "location", "eventDate", "eventEndDate", "maxAttendees",
  "meetingUrl", "coverImage", "tags", "status",
] as const;

/** Works out the status from the dates, unless it is stored as Draft or Cancelled. */
export function deriveStatus(
  stored: string | undefined,
  eventDate: Date | null | undefined,
  eventEndDate: Date | null | undefined,
  now = new Date()
): AdminEventStatus {
  if (stored === "Cancelled") return "Cancelled";
  if (stored === "Draft") return "Draft";
  if (!eventDate) return "Upcoming";
  const end = eventEndDate ?? eventDate;
  if (now < eventDate) return "Upcoming";
  if (now <= end) return "Live";
  return "Completed";
}

function mapEvent(e: {
  _id: { toString(): string };
  title: string;
  description?: string;
  type?: string;
  status?: string;
  hostName?: string;
  hostEmail?: string;
  avatar?: string;
  churchId?: { toString(): string } | null;
  churchName?: string;
  location?: string;
  eventDate?: Date | null;
  eventEndDate?: Date | null;
  attendees?: number;
  registrations?: number;
  maxAttendees?: number;
  meetingUrl?: string;
  coverImage?: string;
  tags?: string[];
  createdAt?: Date;
  updatedAt?: Date;
}) {
  return {
    id: e._id.toString(),
    title: e.title,
    description: e.description ?? "",
    type: e.type ?? "Online",
    status: deriveStatus(e.status, e.eventDate, e.eventEndDate),
    hostName: e.hostName ?? "Admin",
    hostEmail: e.hostEmail ?? "",
    avatar: e.avatar ?? "",
    churchId: e.churchId?.toString() ?? null,
    churchName: e.churchName ?? "",
    location: e.location ?? "",
    eventDate: e.eventDate?.toISOString() ?? "",
    eventEndDate: e.eventEndDate?.toISOString() ?? "",
    attendees: e.attendees ?? 0,
    registrations: e.registrations ?? 0,
    maxAttendees: e.maxAttendees ?? 0,
    meetingUrl: e.meetingUrl ?? "",
    coverImage: e.coverImage ?? "",
    tags: e.tags ?? [],
    createdAt: formatDisplayDate(e.createdAt),
    updatedAt: formatDisplayDate(e.updatedAt),
  };
}

/** Adds a condition without overwriting the search's $or. */
function andFilter(filter: Record<string, unknown>, cond: Record<string, unknown>) {
  filter.$and = [...((filter.$and as Record<string, unknown>[]) ?? []), cond];
}

/** Going and interested counts for a list of events. */
async function rsvpCounts(eventIds: mongoose.Types.ObjectId[]) {
  const rows = await EventRsvp.aggregate<{ _id: { event: mongoose.Types.ObjectId; status: string }; count: number }>([
    { $match: { event: { $in: eventIds } } },
    { $group: { _id: { event: "$event", status: "$status" }, count: { $sum: 1 } } },
  ]);
  const map = new Map<string, { going: number; interested: number }>();
  for (const r of rows) {
    const key = String(r._id.event);
    const entry = map.get(key) ?? { going: 0, interested: 0 };
    if (r._id.status === "going") entry.going = r.count;
    if (r._id.status === "interested") entry.interested = r.count;
    map.set(key, entry);
  }
  return map;
}

export async function listEvents(q: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(q);
  const filter: Record<string, unknown> = {};

  if (typeof q.search === "string" && q.search.trim()) {
    const re = new RegExp(escapeRegex(q.search.trim()), "i");
    filter.$or = [{ title: re }, { hostName: re }, { churchName: re }];
  }

  if (typeof q.status === "string" && q.status.trim()) {
    const now = new Date();
    const wanted = q.status.trim();
    if (wanted === "Cancelled" || wanted === "Draft") {
      filter.status = wanted;
    } else if (wanted === "Upcoming") {
      filter.status = { $nin: ["Cancelled", "Draft"] };
      filter.eventDate = { $gt: now };
    } else if (wanted === "Live") {
      filter.status = { $nin: ["Cancelled", "Draft"] };
      filter.eventDate = { $lte: now };
      andFilter(filter, { $or: [{ eventEndDate: { $gte: now } }, { eventEndDate: null, eventDate: { $gte: now } }] });
    } else if (wanted === "Completed") {
      filter.status = { $nin: ["Cancelled", "Draft"] };
      andFilter(filter, {
        $or: [
          { eventEndDate: { $lt: now } },
          { eventEndDate: null, eventDate: { $lt: now } },
        ],
      });
    }
  }

  if (typeof q.type === "string" && q.type.trim()) {
    filter.type = q.type.trim();
  }

  const [rows, total] = await Promise.all([
    ChurchEvent.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ChurchEvent.countDocuments(filter),
  ]);

  const counts = await rsvpCounts(rows.map((r) => r._id as mongoose.Types.ObjectId));
  return {
    data: rows.map((r) => {
      const c = counts.get(String(r._id)) ?? { going: 0, interested: 0 };
      return { ...mapEvent(r), goingCount: c.going, interestedCount: c.interested };
    }),
    meta: listMeta(page, limit, total),
  };
}

/** Who answered going or interested for one event. */
export async function listEventRsvps(id: string, q: Record<string, unknown>) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const event = await ChurchEvent.exists({ _id: id });
  if (!event) throw httpError("Event not found", 404);

  const { page, limit, skip } = parsePageLimit(q);
  const eventOid = new mongoose.Types.ObjectId(id);
  const filter: Record<string, unknown> = { event: eventOid };
  const status = typeof q.status === "string" ? q.status.trim() : "";
  if ((EVENT_RSVP_STATUSES as readonly string[]).includes(status)) filter.status = status;

  const [rows, total, stats] = await Promise.all([
    EventRsvp.find(filter)
      .populate("user", "name avatar")
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    EventRsvp.countDocuments(filter),
    EventRsvp.aggregate<{ _id: string; count: number }>([
      { $match: { event: eventOid } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const counts = { going: 0, interested: 0 };
  for (const r of stats) {
    if (r._id === "going") counts.going = r.count;
    if (r._id === "interested") counts.interested = r.count;
  }

  return {
    data: rows.map((r) => {
      const user = r.user as unknown as { _id: mongoose.Types.ObjectId; name?: string; avatar?: string } | null;
      return {
        id: user?._id?.toString() ?? String(r.user),
        name: user?.name ?? "Deleted user",
        avatar: user?.avatar ?? "",
        status: r.status,
        answeredAt: r.updatedAt,
      };
    }),
    meta: listMeta(page, limit, total),
    stats: counts,
  };
}

export async function getEvent(id: string) {
  const doc = await ChurchEvent.findById(id).lean();
  if (!doc) throw httpError("Event not found", 404);
  return mapEvent(doc);
}

export async function createEvent(input: {
  title: string;
  description?: string;
  type?: string;
  hostName?: string;
  hostEmail?: string;
  avatar?: string;
  churchId?: string;
  churchName?: string;
  location?: string;
  eventDate?: string;
  eventEndDate?: string;
  maxAttendees?: number;
  meetingUrl?: string;
  coverImage?: string;
  tags?: string[];
}) {
  if (!input.title?.trim()) {
    throw httpError("title is required", 400);
  }
  // The app only shows events that belong to a church.
  if (!input.churchId || !mongoose.isValidObjectId(input.churchId)) {
    throw httpError("churchId is required", 400);
  }
  const doc = await ChurchEvent.create({
    title: input.title.trim(),
    description: input.description ?? "",
    type: input.type ?? "Online",
    hostName: input.hostName ?? "Admin",
    hostEmail: input.hostEmail ?? "",
    avatar: input.avatar ?? "",
    churchId: input.churchId || null,
    churchName: input.churchName ?? "",
    location: input.location ?? "",
    eventDate: input.eventDate ? new Date(input.eventDate) : null,
    eventEndDate: input.eventEndDate ? new Date(input.eventEndDate) : null,
    maxAttendees: input.maxAttendees ?? 0,
    meetingUrl: input.meetingUrl ?? "",
    coverImage: input.coverImage ?? "",
    tags: input.tags ?? [],
  });
  return mapEvent(doc);
}

export async function updateEvent(
  id: string,
  data: Record<string, unknown>
) {
  const update: Record<string, unknown> = {};
  for (const key of ALLOWED_UPDATE_FIELDS) {
    if (data[key] !== undefined) update[key] = data[key];
  }
  if (update.churchId === "" || update.churchId === null) {
    throw httpError("churchId is required", 400);
  }
  // Keep the app's eventType in step with the dashboard type.
  if (typeof update.type === "string") update.eventType = update.type;
  if (Object.keys(update).length === 0) throw httpError("Nothing to update", 400);

  const doc = await ChurchEvent.findByIdAndUpdate(id, update, {
    new: true,
    runValidators: true,
  }).lean();
  if (!doc) throw httpError("Event not found", 404);
  return mapEvent(doc);
}

export async function deleteEvent(id: string) {
  const doc = await ChurchEvent.findByIdAndDelete(id).lean();
  if (!doc) throw httpError("Event not found", 404);
  return { message: "Event deleted", id };
}

export async function cancelEvent(id: string) {
  const doc = await ChurchEvent.findByIdAndUpdate(
    id,
    { status: "Cancelled" },
    { new: true }
  ).lean();
  if (!doc) throw httpError("Event not found", 404);
  return mapEvent(doc);
}
