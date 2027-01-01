import { Router } from "express";
import { protect } from "../middleware/auth.middleware.js";
import * as notificationsController from "../controllers/notifications.controller.js";

const router = Router();

import type { NextFunction, Request, Response } from "express";
import type { AuthRequest } from "../middleware/auth.middleware.js";
import * as pushService from "../services/push.service.js";

/** Runs a push service call and turns its errors into the right HTTP status. */
function pushRoute(fn: (req: AuthRequest) => Promise<unknown>) {
  return async (req: Request, res: Response, _next: NextFunction) => {
    try {
      return res.json(await fn(req as AuthRequest));
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      return res.status(e.statusCode ?? 500).json({ message: e.message });
    }
  };
}

// Push tokens of the phone, for the admin's push notifications.
router.post(
  "/device-token",
  protect,
  pushRoute((req) => {
    const { token, platform } = req.body ?? {};
    return pushService.registerDeviceToken(String(req.userId), String(token ?? ""), platform);
  })
);
router.delete(
  "/device-token",
  protect,
  pushRoute((req) => pushService.removeDeviceToken(String(req.userId), String(req.body?.token ?? "")))
);

router.get("/unread-count", protect, notificationsController.getUnreadCount);
router.get("/settings", protect, notificationsController.getSettings);
router.patch("/settings", protect, notificationsController.updateSettings);
router.post("/mute", protect, notificationsController.muteNotifications);
router.post("/clear-all", protect, notificationsController.clearAllNotifications);
router.post("/read-all", protect, notificationsController.markAllRead);
router.get("/", protect, notificationsController.listNotifications);
router.delete("/:id", protect, notificationsController.deleteNotification);
router.patch("/:id/read", protect, notificationsController.markRead);
router.patch("/:id/unread", protect, notificationsController.markUnread);

export default router;
