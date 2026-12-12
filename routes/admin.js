const express = require("express");
const router = express.Router();
const controller = require("../controllers/adminController");
const { authMiddleware, requireRole } = require("../middlewares/auth");

router.use(authMiddleware, requireRole("super_admin", "admin", "support"));
router.get("/overview", requireRole("super_admin", "admin"), controller.overview);
router.get("/users", controller.listUsers);
router.get("/payments", requireRole("super_admin", "admin"), controller.listPayments);
router.get("/ai-usage", requireRole("super_admin", "admin"), controller.listAiUsage);
router.get("/audit-logs", requireRole("super_admin", "admin"), controller.listAuditLogs);
router.get("/learning", controller.learning);

// Les comptes support ont un accès en lecture seule.
router.patch("/users/:id/status", requireRole("super_admin", "admin"), controller.updateUserStatus);
router.patch("/users/:id/role", requireRole("super_admin"), controller.updateUserRole);

module.exports = router;
