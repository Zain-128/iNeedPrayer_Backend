import { Router } from "express";
import * as authController from "../controllers/auth.controller.js";
import { protect } from "../middleware/auth.middleware.js";
import { forgotPasswordRateLimiter } from "../middleware/emailRateLimit.middleware.js";

const router = Router();

router.post("/register", authController.register);
router.post("/login", authController.login);
router.post("/forgot-password", forgotPasswordRateLimiter, authController.forgotPassword);
router.post("/verify-reset-code", authController.verifyResetCode);
router.post("/reset-password", authController.resetPassword);
router.post("/delete-account", protect, authController.deleteAccount);
router.get("/me", protect, authController.getMe);

export default router;
