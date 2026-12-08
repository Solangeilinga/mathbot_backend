const express = require("express");
const router = express.Router();
const billingController = require("../controllers/billingController");
const { authMiddleware } = require("../middlewares/auth");
const { authLimiter } = require("../middlewares/rateLimit");

router.get("/plans", billingController.getPlans);
router.post("/webhook", billingController.handleWebhook);
router.use(authMiddleware);
router.get("/me", billingController.getMySubscription);
router.post("/checkout", authLimiter, billingController.createCheckout);
router.post("/confirm", authLimiter, billingController.confirmCheckout);

module.exports = router;
