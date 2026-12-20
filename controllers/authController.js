// controllers/authController.js
const bcrypt = require("bcryptjs");
const { v4: uuidv4 } = require("uuid");
const { queryOne, withTransaction } = require("../lib/db");
const { signToken } = require("../middlewares/auth");

const CHAPITRES = ["Algèbre", "Fonctions", "Géométrie", "Trigonométrie", "Statistiques"];

async function register(req, res) {
  const nom = typeof req.body.nom === "string" ? req.body.nom.trim() : "";
  const prenom = typeof req.body.prenom === "string" ? req.body.prenom.trim() : "";
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = req.body.password;

  if (!nom || !prenom || !email || typeof password !== "string") {
    return res.status(400).json({ error: "Tous les champs sont requis." });
  }
  if (nom.length > 100 || prenom.length > 100 || email.length > 255 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Vérifie le nom, le prénom et l'adresse e-mail." });
  }
  if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({ error: "Le mot de passe doit contenir au moins 8 caractères et ne pas dépasser 72 octets." });
  }

  try {
    const existing = await queryOne("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [email]);
    if (existing) return res.status(409).json({ error: "Cet email est déjà utilisé." });

    const hash = await bcrypt.hash(password, 12);
    const userId = uuidv4();

    // Crée le token avant la transaction : une configuration JWT absente
    // ne doit pas laisser un compte créé sans réponse exploitable.
    const token = signToken({ id: userId });

    // Le compte et ses cinq lignes de progression forment une seule opération.
    // En cas d'échec, PostgreSQL annule l'ensemble et évite un compte incomplet.
    await withTransaction(async (client, toPgSql) => {
      await client.query(
        toPgSql("INSERT INTO users (id, nom, prenom, email, password) VALUES (?, ?, ?, ?, ?)"),
        [userId, nom, prenom, email, hash]
      );

      for (const ch of CHAPITRES) {
        await client.query(
          toPgSql("INSERT INTO progression (id, user_id, chapitre) VALUES (?, ?, ?) ON CONFLICT (user_id, chapitre) DO NOTHING"),
          [uuidv4(), userId, ch]
        );
      }
    });
    return res.status(201).json({
      message: "Compte créé !",
      token,
      user: { id: userId, nom, prenom, email, xp: 0, niveau: 1, role: "student", account_status: "active" },
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Cet email est déjà utilisé." });
    }
    console.error("[auth/register]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function login(req, res) {
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = req.body.password;
  if (!email || typeof password !== "string" || !password) {
    return res.status(400).json({ error: "Email et mot de passe requis." });
  }

  try {
    const user = await queryOne("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", [email]);
    if (!user) return res.status(401).json({ error: "Email ou mot de passe incorrect." });

    if (user.account_status && user.account_status !== "active") return res.status(403).json({ error: "Ce compte est suspendu." });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ error: "Email ou mot de passe incorrect." });

    const token = signToken({ id: user.id });
    return res.json({
      message: "Connexion réussie !",
      token,
      user: {
        id: user.id,
        nom: user.nom,
        prenom: user.prenom,
        email: user.email,
        xp: user.xp,
        niveau: user.niveau,
        role: user.role || "student",
        account_status: user.account_status || "active",
      },
    });
  } catch (err) {
    console.error("[auth/login]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function me(req, res) {
  try {
    const user = await queryOne("SELECT id, nom, prenom, email, xp, niveau, role, account_status FROM users WHERE id = ?", [
      req.user.id,
    ]);
    if (!user) return res.status(404).json({ error: "Utilisateur introuvable." });
    return res.json({ user });
  } catch (err) {
    console.error("[auth/me]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

module.exports = { register, login, me };
