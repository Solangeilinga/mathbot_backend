const express = require("express");
const router = express.Router();
const exerciseController = require("../controllers/exerciseController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");

router.post("/analyze", authMiddleware, aiLimiter, exerciseController.analyze);

module.exports = router;
