// controllers/progressionController.js
const { query, queryOne, run, withTransaction } = require("../lib/db");
const { v4: uuidv4 } = require("uuid");

async function getProgression(req, res) {
  const userId = req.user.id;
  try {
    const user = await queryOne("SELECT xp, niveau FROM users WHERE id = ?", [userId]);
    const chapitres = await query(
      "SELECT chapitre, score, sessions, exercices, reussites FROM progression WHERE user_id = ?",
      [userId]
    );
    return res.json({ xp: user?.xp ?? 0, niveau: user?.niveau ?? 1, chapitres });
  } catch (err) {
    console.error("[progression/get]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function logExercice(req, res) {
  const { chapitre, correct } = req.body || {};
  if (typeof chapitre !== "string" || !chapitre.trim() || chapitre.trim().length > 100 ||
      typeof correct !== "boolean") {
    return res.status(400).json({ error: "Les informations de l'exercice sont invalides." });
  }

  // La réponse correcte est actuellement déterminée dans le navigateur à partir
  // du contenu pédagogique. Elle ne constitue pas une preuve exploitable pour
  // attribuer des XP ou modifier les statistiques officielles.
  try {
    const user = await queryOne("SELECT xp, niveau FROM users WHERE id = ?", [req.user.id]);
    return res.status(202).json({
      xpGagne: 0,
      xp: user?.xp ?? 0,
      niveau: user?.niveau ?? 1,
      verified: false,
      message: "Réponse prise en compte. Les XP des exercices seront attribués lorsque la correction sera validée par le serveur.",
    });
  } catch (err) {
    console.error("[progression/logExercice]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function leaderboard(req, res) {
  try {
    const top = await query("SELECT id, prenom, nom, xp, niveau FROM users ORDER BY xp DESC LIMIT 10");
    return res.json({ leaderboard: top });
  } catch (err) {
    console.error("[progression/leaderboard]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

module.exports = { getProgression, logExercice, leaderboard };
