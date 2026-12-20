const express = require("express");
const router = express.Router();
const subjectController = require("../controllers/subjectController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");
const { aiCreditsMiddleware } = require("../middlewares/aiCredits");

// Les routes fixes doivent précéder les routes à paramètres.
router.get("/sessions", authMiddleware, subjectController.listSessions);
router.post("/correct", authMiddleware, aiLimiter, aiCreditsMiddleware({ feature: "annales_correction", maxOutputTokens: 2600, maxInputChars: (req) => String(req.body?.sujet || "").length + String(req.body?.reponses || "").length + 2500, inputText: (req) => (req.body?.sujet || "") + (req.body?.reponses || "") }), subjectController.correctSubject);
router.get("/:session/:chapitre", authMiddleware, subjectController.getSubject);
router.get("/:session", authMiddleware, subjectController.listSubjectsBySession);

module.exports = router;
