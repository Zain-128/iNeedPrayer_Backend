import mongoose from "mongoose";
import { WebsiteContact } from "../models/websiteContact.model.js";
import { WebsiteSubscriber } from "../models/websiteSubscriber.model.js";
import { escapeRegex, httpError, listMeta, parsePageLimit } from "./admin/admin.helpers.js";
import { queueEmail } from "./email/mailer.js";
import {
  websiteContactReceivedEmail,
  websiteContactTeamEmail,
  websiteSubscribedEmail,
} from "./email/templates.js";

/** The subjects offered on the contact form, and the mailbox that answers each. */
export const CONTACT_MAILBOXES: Record<string, string> = {
  "General Questions": "contact@ineedprayer.world",
  "Church and Community Interest": "churches@ineedprayer.world",
  "Media and Press": "press@ineedprayer.world",
  "Partnership and Collaboration": "partners@ineedprayer.world",
  "Support and Feedback": "support@ineedprayer.world",
  "Report a Concern": "support@ineedprayer.world",
};

const EMAIL_PATTERN = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]{2,}$/;

/** Single-line text: no line breaks, so it is safe in an email subject. */
function readLine(value: unknown, label: string, max: number): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) throw httpError(`${label} is required`, 400);
  if (text.length > max) throw httpError(`${label} is too long`, 400);
  return text;
}

function readEmail(value: unknown): string {
  const email = readLine(value, "Email", 254).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw httpError("Enter a valid email address", 400);
  return email;
}

/** People never see the "company" field. Only bots fill it in. */
export function isBot(body: Record<string, unknown>): boolean {
  return typeof body.company === "string" && body.company.trim() !== "";
}

export async function submitContact(body: Record<string, unknown>) {
  const firstName = readLine(body.firstName, "First name", 80);
  const lastName = readLine(body.lastName, "Last name", 80);
  const email = readEmail(body.email);
  const subject = readLine(body.subject, "Subject", 80);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) throw httpError("Message is required", 400);
  if (message.length > 5000) throw httpError("Message is too long", 400);
  if (!Object.hasOwn(CONTACT_MAILBOXES, subject)) throw httpError("Unknown subject", 400);
  const mailbox = CONTACT_MAILBOXES[subject];

  // Saved first, so a mail problem never loses a message.
  const saved = await WebsiteContact.create({
    firstName,
    lastName,
    email,
    subject,
    message,
    mailbox,
  });

  const name = `${firstName} ${lastName}`;
  queueEmail(
    mailbox,
    websiteContactTeamEmail({ id: saved.id, name, email, subject, message }),
    2,
    email
  );
  queueEmail(email, websiteContactReceivedEmail({ name: firstName, subject }), 2, mailbox);
}

export async function subscribe(body: Record<string, unknown>) {
  const email = readEmail(body.email);
  const source =
    typeof body.source === "string" && body.source.trim()
      ? body.source.trim().slice(0, 60)
      : "website";

  const result = await WebsiteSubscriber.updateOne(
    { email },
    { $setOnInsert: { email, source } },
    { upsert: true }
  );

  // Signing up again changes nothing and sends nothing.
  if (result.upsertedCount) queueEmail(email, websiteSubscribedEmail());
}

/* ─── Admin lists ─── */

function searchFilter(query: Record<string, unknown>, fields: string[]) {
  if (typeof query.search !== "string" || !query.search.trim()) return {};
  const rx = new RegExp(escapeRegex(query.search.trim()), "i");
  return { $or: fields.map((field) => ({ [field]: rx })) };
}

export async function listContacts(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter = searchFilter(query, ["firstName", "lastName", "email", "subject", "message"]);
  const [total, docs] = await Promise.all([
    WebsiteContact.countDocuments(filter),
    WebsiteContact.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
  ]);

  return {
    data: docs.map((doc) => ({
      id: doc._id.toString(),
      name: `${doc.firstName} ${doc.lastName}`.trim(),
      email: doc.email,
      subject: doc.subject,
      message: doc.message,
      mailbox: doc.mailbox,
      createdAt: doc.createdAt.toISOString(),
    })),
    meta: listMeta(page, limit, total),
  };
}

export async function listSubscribers(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePageLimit(query);
  const filter = searchFilter(query, ["email", "source"]);
  const [total, docs] = await Promise.all([
    WebsiteSubscriber.countDocuments(filter),
    WebsiteSubscriber.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
  ]);

  return {
    data: docs.map((doc) => ({
      id: doc._id.toString(),
      email: doc.email,
      source: doc.source,
      createdAt: doc.createdAt.toISOString(),
    })),
    meta: listMeta(page, limit, total),
  };
}

export async function removeSubscriber(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Invalid id", 400);
  const result = await WebsiteSubscriber.deleteOne({ _id: id });
  if (!result.deletedCount) throw httpError("Subscriber not found", 404);
  return { message: "Deleted", id };
}
