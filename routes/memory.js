const express = require("express");
const router = express.Router();
const memoryController = require("../controllers/memoryController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

router.use(authMiddleware);

router.get("/", memoryController.getMemory);
router.post("/update", aiLimiter, aiCreditsMiddleware({ feature: "pedagogical_profile", maxOutputTokens: 400, inputText: (req) => req.body?.chapitre || "", premiumOnly: true }), memoryController.updateMemory);

module.exports = router;
