import { Router } from "express";
import * as website from "../controllers/website.controller.js";
import { websiteFormRateLimiter } from "../middleware/websiteRateLimit.middleware.js";

/** Public forms on ineedprayer.world. */
const router = Router();

router.post("/contact", websiteFormRateLimiter, website.contact);
router.post("/newsletter", websiteFormRateLimiter, website.newsletter);

export default router;
