const express = require("express");
const router = express.Router();
const memoryController = require("../controllers/memoryController");
const { authMiddleware } = require("../middlewares/auth");
const { aiLimiter } = require("../middlewares/rateLimit");

router.use(authMiddleware);

router.get("/", memoryController.getMemory);
router.post("/update", aiLimiter, memoryController.updateMemory);

module.exports = router;
