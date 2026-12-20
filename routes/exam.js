const express = require("express");
const router = express.Router();
const examController = require("../controllers/examController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

router.use(authMiddleware);

router.post("/attempts", examController.startAttempt);
router.post(
  "/attempts/:attemptId/submit",
  aiLimiter,
  examController.loadAttempt,
  aiCreditsMiddleware({
    feature: "verified_exam_correction",
    maxOutputTokens: 2600,
    maxInputChars: (req) => String(req.examAttempt?.sujet_snapshot || "").length + String(req.body?.answers || "").length + 4000,
    inputText: (req) => req.body?.answers || "",
  }),
  examController.submitAttempt
);

router.post("/demo/start", examController.startDemo);
router.post("/demo/complete", examController.completeDemo);
router.post("/results", examController.saveResults);
router.get("/history", examController.getHistory);
router.get("/history/:chapitre", examController.getHistoryByChapitre);
router.get("/stats/:chapitre", examController.getStats);

module.exports = router;
