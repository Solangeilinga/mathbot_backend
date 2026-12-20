// middlewares/auth.js — JWT + état et rôle relus depuis PostgreSQL à chaque requête protégée.
const jwt = require("jsonwebtoken");
const { queryOne } = require("../lib/db");

function signToken(payload) {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET manquant dans la configuration du serveur.");
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "7d",
  });
}

async function authMiddleware(req, res, next) {
  if (!process.env.JWT_SECRET) return res.status(503).json({ error: "Service d'authentification indisponible." });
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Token manquant." });
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    if (!claims || typeof claims.id !== "string") return res.status(401).json({ error: "Token invalide." });
    const user = await queryOne(
      "SELECT id, email, nom, prenom, role, account_status FROM users WHERE id = ?",
      [claims.id]
    );
    if (!user) return res.status(401).json({ error: "Session utilisateur invalide." });
    if (user.account_status !== "active") return res.status(403).json({ error: "Ce compte est suspendu." });
    // Le rôle vient exclusivement de la base, jamais du JWT ou du navigateur.
    req.user = { ...claims, ...user };
    return next();
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ error: "Token invalide ou expiré." });
    }
    console.error("[auth/middleware]", err.message);
    return res.status(503).json({ error: "Authentification temporairement indisponible." });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: "Accès administrateur non autorisé." });
    }
    return next();
  };
}

module.exports = { authMiddleware, requireRole, signToken };
