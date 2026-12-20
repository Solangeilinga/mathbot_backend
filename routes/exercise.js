const express = require("express");
const router = express.Router();
const exerciseController = require("../controllers/exerciseController");
const practiceController = require("../controllers/practiceController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

router.post("/analyze", authMiddleware, aiLimiter, aiCreditsMiddleware({ feature: "exercise_analysis", maxOutputTokens: 2600, maxInputChars: (req) => (req.body?.imageBase64 ? (req.body?.exerciseText ? 17000 : 15000) : 16000) + (typeof req.body?.exerciseText === "string" ? req.body.exerciseText.length : 0), inputText: (req) => req.body?.exerciseText || "", additionalCredits: (req) => typeof req.body?.exerciseText === "string" && req.body.exerciseText.trim() ? 10 : 0, imageCount: (req) => req.body?.imageBase64 ? 1 : 0, premiumOnly: (req) => Boolean(req.body?.imageBase64) }), exerciseController.analyze);
router.post("/quiz", authMiddleware, aiLimiter, aiCreditsMiddleware({ feature: "verified_practice_generation", maxOutputTokens: 900, maxInputChars: (req) => 2000 + String(req.body?.chapitre || "").length + (typeof req.body?.exerciseText === "string" ? req.body.exerciseText.length : 0), inputText: (req) => req.body?.exerciseText || "" }), practiceController.createPracticeQuiz);
router.post("/quiz/:quizId/answer", authMiddleware, practiceController.answerPracticeQuiz);

module.exports = router;
