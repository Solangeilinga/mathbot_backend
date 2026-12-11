const express = require("express");
const router = express.Router();
const chatController = require("../controllers/chatController");
const { authMiddleware } = require("../middlewares/auth");
const { chatLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

router.use(authMiddleware);

router.get("/welcome", chatLimiter, chatController.welcome);
router.post("/message", chatLimiter, aiCreditsMiddleware({ feature: "chat_message", maxOutputTokens: 1600, maxInputChars: (req) => chatController.prepareReservationContext(req), additionalCredits: (req) => req.chatPreparedContext?.needsRag ? 10 : 0, inputText: (req) => req.body?.message || "" }), chatController.sendMessage);
router.get("/history/:chapitre", chatController.getHistory);
router.delete("/history/:chapitre", chatController.clearHistory);

module.exports = router;
