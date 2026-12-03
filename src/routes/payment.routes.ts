import { Router } from "express";
import { protect } from "../middleware/auth.middleware.js";
import * as paymentController from "../controllers/payment.controller.js";

const router = Router();

router.get("/", protect, paymentController.listMethods);
router.get("/methods", protect, paymentController.listMethods);
router.post("/setup-intent", protect, paymentController.createSetupIntent);
router.post("/setup-session", protect, paymentController.createSetupSession);
router.post("/", protect, paymentController.addMethod);
router.post("/methods", protect, paymentController.addMethod);
router.put("/methods/:id", protect, paymentController.updateMethod);
router.post("/methods/:id/default", protect, paymentController.setDefaultMethod);
router.delete("/methods/:id", protect, paymentController.removeMethod);
router.delete("/:id", protect, paymentController.removeMethod);

export default router;
