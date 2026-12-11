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

  try {
    // "correct" vient du navigateur : il n'est pas une preuve de bonne réponse.
    // Tant que les exercices ne sont pas générés et corrigés côté serveur avec
    // un identifiant de tentative, on enregistre seulement une tentative neutre.
    const result = await withTransaction(async (client, toPgSql) => {
      await client.query(
        toPgSql("INSERT INTO progression (id, user_id, chapitre) VALUES (?, ?, ?) ON CONFLICT (user_id, chapitre) DO NOTHING"),
        [uuidv4(), userId, chapitreNormalise]
      );

      await client.query(
        toPgSql("INSERT INTO exercices_log (user_id, chapitre, correct, xp_gagne, verified) VALUES (?, ?, FALSE, 0, FALSE)"),
        [userId, chapitreNormalise]
      );

      const progressionResult = await client.query(
        toPgSql(`UPDATE progression
         SET exercices = exercices + 1,
             updated_at = NOW()
         WHERE user_id = ? AND chapitre = ?
         RETURNING exercices, reussites, score`),
        [userId, chapitreNormalise]
      );

      const userResult = await client.query(
        toPgSql("SELECT xp, niveau FROM users WHERE id = ?"),
        [userId]
      );
      if (!userResult.rows[0]) throw new Error("Utilisateur introuvable.");

      return { user: userResult.rows[0], progression: progressionResult.rows[0] };
    });

    return res.json({
      xpGagne: 0,
      xp: result.user.xp,
      niveau: result.user.niveau,
      progression: result.progression,
      verified: false,
      message: "Tentative enregistrée. Les points et la réussite seront validés lorsque l'exercice sera corrigé par le serveur.",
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
