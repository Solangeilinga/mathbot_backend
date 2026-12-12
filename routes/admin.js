const express = require("express");
const router = express.Router();
const controller = require("../controllers/adminController");
const { authMiddleware, requireRole } = require("../middlewares/auth");

router.use(authMiddleware, requireRole("super_admin", "admin", "support"));
router.get("/overview", controller.overview);
router.get("/users", controller.listUsers);
router.get("/payments", controller.listPayments);
router.get("/ai-usage", controller.listAiUsage);
router.get("/audit-logs", controller.listAuditLogs);\nrouter.get("/learning", controller.learning);

// Les comptes support ont un accès en lecture seule.
router.patch("/users/:id/status", requireRole("super_admin", "admin"), controller.updateUserStatus);
router.patch("/users/:id/role", requireRole("super_admin"), controller.updateUserRole);

module.exports = router;
