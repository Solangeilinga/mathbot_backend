const express = require("express");
const router = express.Router();
const ttsController = require("../controllers/ttsController");
const { authMiddleware } = require("../middlewares/auth");
const { ttsLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

router.post("/", authMiddleware, ttsLimiter, aiCreditsMiddleware({ feature: "text_to_speech", maxOutputTokens: 0, maxInputChars: 900, inputText: (req) => String(req.body?.text || "").slice(0, 800) }), ttsController.synthesize);

module.exports = router;
