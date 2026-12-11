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
  const { chapitre, correct } = req.body;
  const userId = req.user.id;
  if (typeof chapitre !== "string" || !chapitre.trim() || chapitre.trim().length > 100) {
    return res.status(400).json({ error: "Un chapitre valide est requis." });
  }
  if (typeof correct !== "boolean") {
    return res.status(400).json({ error: "Le champ correct doit être un booléen." });
  }

  const chapitreNormalise = chapitre.trim();
  const xpGagne = correct ? 20 : 5;

  try {
    const result = await withTransaction(async (client, toPgSql) => {
      // Garantit l'existence de la ligne avant de mettre à jour les statistiques.
      await client.query(
        toPgSql("INSERT INTO progression (id, user_id, chapitre) VALUES (?, ?, ?) ON CONFLICT (user_id, chapitre) DO NOTHING"),
        [uuidv4(), userId, chapitreNormalise]
      );

      await client.query(
        toPgSql("INSERT INTO exercices_log (user_id, chapitre, correct, xp_gagne) VALUES (?, ?, ?, ?)"),
        [userId, chapitreNormalise, correct, xpGagne]
      );

      const progressionResult = await client.query(
        toPgSql(`UPDATE progression
         SET exercices = exercices + 1,
             reussites = reussites + CASE WHEN ? THEN 1 ELSE 0 END,
             score = ROUND(
               100.0 * (reussites + CASE WHEN ? THEN 1 ELSE 0 END)
               / (exercices + 1)
             )::integer,
             updated_at = NOW()
         WHERE user_id = ? AND chapitre = ?
         RETURNING exercices, reussites, score`),
        [correct, correct, userId, chapitreNormalise]
      );

      const userResult = await client.query(
        toPgSql(`UPDATE users
         SET xp = xp + ?,
             niveau = GREATEST(1, FLOOR((xp + ?) / 100.0)::integer + 1),
             updated_at = NOW()
         WHERE id = ?
         RETURNING xp, niveau`),
        [xpGagne, xpGagne, userId]
      );

      if (!userResult.rows[0]) {
        throw new Error("Utilisateur introuvable pendant l'enregistrement de la progression.");
      }

      return { user: userResult.rows[0], progression: progressionResult.rows[0] };
    });

    return res.json({
      xpGagne,
      xp: result.user.xp,
      niveau: result.user.niveau,
      progression: result.progression,
      message: correct ? "Bonne réponse ! +20 XP 🎉" : "Bonne tentative ! +5 XP 💪",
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
