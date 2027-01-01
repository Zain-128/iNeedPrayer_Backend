import type { Request, Response } from "express";
import * as website from "../services/website.service.js";

function handle(submit: (body: Record<string, unknown>) => Promise<void>, message: string) {
  return async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      // Bots get the same answer as people, and nothing is saved or sent.
      if (!website.isBot(body)) await submit(body);
      return res.status(201).json({ success: true, message });
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      if (e.statusCode) {
        return res.status(e.statusCode).json({ success: false, message: e.message });
      }
      console.error("[website] Form error:", e.message);
      return res
        .status(500)
        .json({ success: false, message: "Something went wrong. Please try again." });
    }
  };
}

export const contact = handle(website.submitContact, "Your message has been sent.");
export const newsletter = handle(website.subscribe, "You're on the list.");
