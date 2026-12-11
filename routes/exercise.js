const express = require("express");
const router = express.Router();
const exerciseController = require("../controllers/exerciseController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

router.post("/analyze", authMiddleware, aiLimiter, aiCreditsMiddleware({ feature: "exercise_analysis", maxOutputTokens: 2600, maxInputChars: 15000, inputText: (req) => req.body?.exerciseText || "", imageCount: (req) => req.body?.imageBase64 ? 1 : 0, premiumOnly: (req) => Boolean(req.body?.imageBase64) }), exerciseController.analyze);

module.exports = router;
