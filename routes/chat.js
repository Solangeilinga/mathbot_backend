const express = require("express");
const router = express.Router();
const chatController = require("../controllers/chatController");
const { authMiddleware } = require("../middlewares/auth");
const { chatLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");
const { MAX_CHAT_INPUT_CHARS } = require("../lib/chatContext");

router.use(authMiddleware);

router.get("/welcome", chatLimiter, chatController.welcome);
router.post("/message", chatLimiter, aiCreditsMiddleware({ feature: "chat_message", maxOutputTokens: 1600, maxInputChars: MAX_CHAT_INPUT_CHARS, additionalCredits: (req) => /\\b(exercice|exercices|qcm|annale|annales|sujet|entra[iî]nement|entra[iî]ne-moi)\\b/i.test(String(req.body?.message || "")) ? 10 : 0, inputText: (req) => req.body?.message || "" }), chatController.sendMessage);
router.get("/history/:chapitre", chatController.getHistory);
router.delete("/history/:chapitre", chatController.clearHistory);

module.exports = router;
