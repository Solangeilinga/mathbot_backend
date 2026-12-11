// controllers/memoryController.js
const { queryOne } = require("../lib/db");
const { generateMemory } = require("../lib/memory");
const { hasActiveSubscription } = require("../lib/subscription");

async function getMemory(req, res) {
  try {
    if (!(await hasActiveSubscription(req.user.id))) {
      return res.json({
        profil: null,
        locked: true,
        message: "Le profil pédagogique personnalisé est réservé aux abonnés Premium.",
      });
    }
    const user = await queryOne(
      "SELECT profil_pedagogique, profil_updated_at FROM users WHERE id = ?",
      [req.user.id]
    );
    if (!user?.profil_pedagogique) {
      return res.json({ profil: null, message: "Pas encore de profil — continue tes sessions !" });
    }

    let profil;
    try {
      profil = JSON.parse(user.profil_pedagogique);
    } catch (err) {
      console.warn("[memory/get] profil pédagogique JSON invalide :", err.message);
      return res.status(500).json({ error: "Le profil pédagogique est illisible. Il pourra être régénéré." });
    }

    return res.json({ profil, updated_at: user.profil_updated_at });
  } catch (err) {
    console.error("[memory/get]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function updateMemory(req, res) {
  const { chapitre } = req.body;
  if (typeof chapitre !== "string" || !chapitre.trim() || chapitre.trim().length > 100) {
    return res.status(400).json({ error: "Un chapitre valide est requis." });
  }

  try {
    if (!(await hasActiveSubscription(req.user.id))) {
      return res.status(403).json({ error: "Le profil pédagogique personnalisé est réservé aux abonnés Premium." });
    }
    const profil = await generateMemory(req.user.id, chapitre.trim(), req.aiCreditReservation?.id || null);
    if (!profil) {
      return res.json({ message: "Profil récemment actualisé ou pas assez d'échanges pour le générer.", profil: null });
    }
    return res.json({ message: "Profil mis à jour !", profil });
  } catch (err) {
    console.error("[memory/update]", err.message);
    return res.status(500).json({ error: "Erreur lors de la mise à jour du profil." });
  }
}

module.exports = { getMemory, updateMemory };
