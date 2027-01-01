import { Router } from "express";
import { protect } from "../middleware/auth.middleware.js";
import { uploadSizeLimit } from "../middleware/maintenance.middleware.js";
import {
  uploadImageFields,
  uploadVideoFields,
  uploadMediaFields,
} from "../middleware/upload.middleware.js";
import * as uploadController from "../controllers/upload.controller.js";

const router = Router();

router.post("/image", protect, uploadSizeLimit, uploadImageFields, uploadController.uploadImage);
router.post("/video", protect, uploadSizeLimit, uploadVideoFields, uploadController.uploadVideo);
router.post("/media", protect, uploadSizeLimit, uploadMediaFields, uploadController.uploadMedia);
router.get("/status", uploadController.getUploadStatus);

export default router;
