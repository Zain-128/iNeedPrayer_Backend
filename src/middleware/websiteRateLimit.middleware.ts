import type { NextFunction, Request, Response } from "express";

const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_IP = 8;
/** Across all visitors, so a botnet cannot use the forms to flood the mailbox. */
const MAX_TOTAL = 120;

const hitsByIp = new Map<string, number[]>();
let allHits: number[] = [];

const recent = (hits: number[], now: number) => hits.filter((t) => now - t < WINDOW_MS);

setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of hitsByIp) {
    if (recent(hits, now).length === 0) hitsByIp.delete(ip);
  }
}, WINDOW_MS).unref();

function clientIp(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  return typeof forwarded === "string"
    ? forwarded.split(",")[0].trim()
    : req.socket.remoteAddress || "unknown";
}

/** The public website forms send email, so each visitor gets a few tries only. */
export function websiteFormRateLimiter(req: Request, res: Response, next: NextFunction) {
  const now = Date.now();
  const ip = clientIp(req);
  const hits = recent(hitsByIp.get(ip) ?? [], now);
  allHits = recent(allHits, now);

  if (hits.length >= MAX_PER_IP || allHits.length >= MAX_TOTAL) {
    res.setHeader("Retry-After", String(WINDOW_MS / 1000));
    return res
      .status(429)
      .json({ success: false, message: "Too many tries. Please wait a few minutes." });
  }

  hits.push(now);
  hitsByIp.set(ip, hits);
  allHits.push(now);
  return next();
}
