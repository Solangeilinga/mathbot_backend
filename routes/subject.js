const express = require("express");
const router = express.Router();
const subjectController = require("../controllers/subjectController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");

// Les routes fixes doivent précéder les routes à paramètres.
router.get("/sessions", subjectController.listSessions);
router.post("/correct", authMiddleware, aiLimiter, subjectController.correctSubject);
router.get("/:session/:chapitre", authMiddleware, subjectController.getSubject);
router.get("/:session", subjectController.listSubjectsBySession);

module.exports = router;
