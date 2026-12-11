// controllers/examController.js
const { v4: uuidv4 } = require("uuid");
const { query, queryOne, run, withTransaction } = require("../lib/db");
const { hasActiveSubscription } = require("../lib/subscription");
const { getLatestSession } = require("./subjectController");


async function startDemo(req, res) {
  const userId = req.user.id;
  const { session } = req.body || {};
  if (typeof session !== "string" || !session.trim() || session.length > 50) {
    return res.status(400).json({ error: "Session d'examen invalide." });
  }
  try {
    if (await hasActiveSubscription(userId)) {
      return res.json({ allowed: true, isPremium: true });
    }
    const latestSession = await getLatestSession();
    if (session !== latestSession) {
      return res.status(403).json({ error: "La démonstration gratuite doit utiliser la session la plus récente.", code: "PREMIUM_REQUIRED" });
    }
    await query(
      `INSERT INTO free_exam_demo_uses (user_id, exam_session)
       VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING`,
      [userId, session]
    );
    const existing = await queryOne(
      "SELECT exam_session, completed_at FROM free_exam_demo_uses WHERE user_id = ?",
      [userId]
    );
    if (!existing || existing.completed_at) {
      return res.status(403).json({ error: "Tu as déjà utilisé ta démonstration gratuite. Passe à Premium pour accéder aux simulations complètes.", code: "FREE_DEMO_ALREADY_USED" });
    }
    if (existing.exam_session !== session) {
      return res.status(403).json({ error: "Ta démonstration gratuite est déjà associée à une autre session.", code: "FREE_DEMO_ALREADY_USED" });
    }
    return res.json({ allowed: true, isPremium: false, demo: "started" });
  } catch (err) {
    console.error("[exam/demo/start]", err.message);
    return res.status(500).json({ error: "Impossible de démarrer la démonstration pour le moment." });
  }
}


async function completeDemo(req, res) {
  const userId = req.user.id;
  const { session } = req.body || {};
  if (typeof session !== "string" || !session.trim() || session.length > 50) {
    return res.status(400).json({ error: "Session d'examen invalide." });
  }
  try {
    if (await hasActiveSubscription(userId)) return res.json({ completed: true, isPremium: true });
    const result = await query(
      `UPDATE free_exam_demo_uses
       SET completed_at = NOW()
       WHERE user_id = ? AND exam_session = ? AND completed_at IS NULL
       RETURNING user_id`,
      [userId, session]
    );
    if (!result.length) {
      return res.status(403).json({ error: "La démonstration gratuite est déjà terminée ou n'a pas été démarrée.", code: "FREE_DEMO_ALREADY_USED" });
    }
    return res.json({ completed: true, isPremium: false });
  } catch (err) {
    console.error("[exam/demo/complete]", err.message);
    return res.status(500).json({ error: "Impossible de finaliser la démonstration." });
  }
}

async function saveResults(req, res) {
  const { chapitre, score, total, temps, mode = "annale", session } = req.body;
  const userId = req.user.id;

  if (typeof chapitre !== "string" || !chapitre.trim() || chapitre.trim().length > 100) {
    return res.status(400).json({ error: "Un chapitre valide est requis." });
  }
  if (!Number.isInteger(score) || !Number.isInteger(total) || total <= 0 || score < 0 || score > total) {
    return res.status(400).json({ error: "Le score et le total de l'examen sont invalides." });
  }
  const tempsRestant = temps === undefined ? 0 : temps;
  if (!Number.isInteger(tempsRestant) || tempsRestant < 0) {
    return res.status(400).json({ error: "Le temps restant est invalide." });
  }

  if (!["annale", "demo"].includes(mode) || typeof session !== "string" || !session.trim()) {
    return res.status(400).json({ error: "Le mode et la session de l'examen sont requis." });
  }

  const chapitreNormalise = chapitre.trim();
  const percentage = Math.round((score / total) * 100);

  try {
    const premium = await hasActiveSubscription(userId);
    if (!premium && mode === "annale" && session !== await getLatestSession()) {
      return res.status(403).json({ error: "Les résultats des anciennes annales sont réservés à Premium.", code: "PREMIUM_REQUIRED" });
    }
    const result = await withTransaction(async (client, toPgSql) => {
      if (!premium && mode === "demo") {
        const claimed = await client.query(
          toPgSql("UPDATE free_exam_demo_uses SET completed_at = NOW() WHERE user_id = ? AND exam_session = ? AND completed_at IS NULL RETURNING user_id"),
          [userId, session]
        );
        if (claimed.rowCount !== 1) {
          const err = new Error("La démonstration gratuite a déjà été utilisée.");
          err.code = "FREE_DEMO_ALREADY_USED";
          throw err;
        }
      }
      // Sérialise les tentatives du même élève et du même chapitre :
      // deux examens envoyés simultanément ne peuvent pas tous deux être "premiers".
      await client.query(
        toPgSql("SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))"),
        [userId, chapitreNormalise]
      );

      const priorAttempts = await client.query(
        toPgSql("SELECT COUNT(*) AS cnt FROM exam_results WHERE user_id = ? AND chapitre = ?"),
        [userId, chapitreNormalise]
      );
      const isFirstAttempt = Number(priorAttempts.rows[0]?.cnt || 0) === 0;

      await client.query(
        toPgSql(`INSERT INTO exam_results
         (user_id, chapitre, score, total, percentage, temps_restant, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NOW())`),
        [userId, chapitreNormalise, score, total, percentage, tempsRestant]
      );

      // Alimente aussi la progression, y compris pour le chapitre "Mixte".
      await client.query(
        toPgSql(`INSERT INTO progression
         (id, user_id, chapitre, score, exercices, reussites, sessions)
         VALUES (?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT (user_id, chapitre) DO UPDATE SET
           exercices = progression.exercices + EXCLUDED.exercices,
           reussites = progression.reussites + EXCLUDED.reussites,
           score = ROUND(
             (progression.reussites + EXCLUDED.reussites) * 100.0
             / NULLIF(progression.exercices + EXCLUDED.exercices, 0)
           ),
           sessions = progression.sessions + 1,
           updated_at = NOW()`),
        [uuidv4(), userId, chapitreNormalise, percentage, total, score]
      );

      const isGoodScore = percentage >= 60;
      // Le plein XP est réservé à la première tentative de ce chapitre.
      const xpGagne = isFirstAttempt ? (isGoodScore ? 50 : 25) : (isGoodScore ? 10 : 5);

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
        throw new Error("Utilisateur introuvable pendant l'enregistrement de l'examen.");
      }

      return { xpGagne, user: userResult.rows[0] };
    });

    return res.json({
      message: `Examen terminé : ${percentage}% 🎉`,
      score: percentage,
      xpGagne: result.xpGagne,
      totalXP: result.user.xp,
      niveau: result.user.niveau,
      verdict:
        percentage >= 80 ? "Excellent travail !" : percentage >= 60 ? "Bon effort, continue !" : "À retravailler",
    });
  } catch (err) {
    if (err.code === "FREE_DEMO_ALREADY_USED") {
      return res.status(403).json({ error: "Ta démonstration gratuite est terminée. Passe à Premium pour continuer.", code: err.code });
    }
    console.error("[exam/results]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function getHistory(req, res) {
  try {
    const results = await query(
      `SELECT chapitre, score, total, percentage, temps_restant, created_at
       FROM exam_results WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
      [req.user.id]
    );
    return res.json({ history: results });
  } catch (err) {
    console.error("[exam/history]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function getHistoryByChapitre(req, res) {
  const chapitre = decodeURIComponent(req.params.chapitre);
  try {
    const results = await query(
      `SELECT chapitre, score, total, percentage, temps_restant, created_at
       FROM exam_results WHERE user_id = ? AND chapitre = ? ORDER BY created_at DESC LIMIT 20`,
      [req.user.id, chapitre]
    );
    return res.json({ history: results });
  } catch (err) {
    console.error("[exam/historyByChapitre]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function getStats(req, res) {
  const chapitre = decodeURIComponent(req.params.chapitre);
  try {
    const stats = await queryOne(
      `SELECT
         COUNT(*) as attempts,
         AVG(percentage) as "avgScore",
         MAX(percentage) as "bestScore",
         MIN(percentage) as "worstScore"
       FROM exam_results WHERE user_id = ? AND chapitre = ?`,
      [req.user.id, chapitre]
    );

    return res.json({
      chapter: chapitre,
      attempts: Number(stats?.attempts || 0),
      average: stats?.avgScore ? Math.round(stats.avgScore) : 0,
      best: stats?.bestScore || 0,
      worst: stats?.worstScore || 0,
    });
  } catch (err) {
    console.error("[exam/stats]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

module.exports = { startDemo, completeDemo, saveResults, getHistory, getHistoryByChapitre, getStats };
