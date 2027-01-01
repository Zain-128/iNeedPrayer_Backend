import type { NextFunction, Request, Response } from "express";
import { AdminSettings } from "../models/adminSettings.model.js";

// The setting is read from the database at most once every 15 seconds.
const CACHE_MS = 15_000;
let cached: { value: boolean; at: number } | null = null;

async function isMaintenanceOn(): Promise<boolean> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const doc = await AdminSettings.findOne({ key: "maintenanceMode" }).lean();
  const value = doc?.value === true;
  cached = { value, at: Date.now() };
  return value;
}

/** Paths that keep working during maintenance: admin dashboard, login, health check. */
function isExempt(path: string) {
  return (
    path.startsWith("/api/admin") ||
    path.startsWith("/api/auth") ||
    path.startsWith("/auth") ||
    path === "/health" ||
    path === "/api/health"
  );
}

/** Returns 503 to the app while maintenance mode is on in the admin settings. */
export async function maintenanceMode(req: Request, res: Response, next: NextFunction) {
  if (isExempt(req.path)) return next();
  try {
    if (await isMaintenanceOn()) {
      return res.status(503).json({ message: "The app is under maintenance. Please try again later." });
    }
  } catch (err) {
    // If the setting cannot be read, let the request through rather than block the app.
    console.error("maintenance check failed:", err);
  }
  next();
}

/** For tests and after an admin changes the setting. */
export function clearMaintenanceCache() {
  cached = null;
}
