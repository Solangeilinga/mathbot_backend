// controllers/chatController.js
const { query, queryOne, run } = require("../lib/db");
const { v4: uuidv4 } = require("uuid");
const { resolvePrenom } = require("../lib/user");
const { buildSystemPrompt, buildWelcomeInstruction } = require("../lib/prompts");
const { streamChatText, isRateLimitError } = require("../lib/ai");
const { generateMemory } = require("../lib/memory");
const { retrieveRelevantExercises, formatRagContext } = require("../lib/rag");

// GET /api/chat/welcome?chapitre=... — message de bienvenue en streaming
async function welcome(req, res) {
  const chapitre = req.query.chapitre;
  const userId = req.user.id;
  if (!chapitre) return res.status(400).json({ error: "chapitre requis." });

  let prenom, histCount, profilRow;
  try {
    [{ prenom }, histCount, profilRow] = await Promise.all([
      resolvePrenom(userId, req.user),
      queryOne(
        "SELECT COUNT(*) as cnt FROM conversation_history WHERE user_id = ? AND chapitre = ?",
        [userId, chapitre]
      ),
      queryOne("SELECT profil_pedagogique FROM users WHERE id = ?", [userId]),
    ]);
  } catch (err) {
    console.error("[chat/welcome] préparation:", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }

  let profil = null;
  try {
    profil = profilRow?.profil_pedagogique ? JSON.parse(profilRow.profil_pedagogique) : null;
  } catch (err) {
    console.warn("[chat/welcome] profil pédagogique JSON invalide :", err.message);
  }

  const hasHistory = Number(histCount?.cnt || 0) > 2;
  const instruction = buildWelcomeInstruction(prenom, chapitre, profil, hasHistory);
  const systemPrompt = buildSystemPrompt(chapitre, profil, prenom);

  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });

  let fullText = "";
  try {
    for await (const piece of streamChatText({
      systemPrompt,
      messages: [{ role: "user", content: instruction }],
      maxTokens: 700,
      temperature: 0.92,
    })) {
      if (res.destroyed) break;
      fullText += piece;
      res.write(piece);
    }
  } catch (err) {
    console.error("[chat/welcome] stream:", err.message);
    if (!res.destroyed) {
      const fallback = prenom
        ? `Bonjour ${prenom} ! Je suis MathBot, prêt à travailler "${chapitre}" avec toi 😊`
        : `Bonjour ! Prêt à travailler "${chapitre}" ensemble 😊`;
      res.write(fallback);
      fullText = fallback;
    }
  }

  if (!res.destroyed) res.end();

  try {
    if (fullText.trim()) {
      await run(
        "INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'assistant', ?)",
        [userId, chapitre, fullText]
      );
    }
  } catch (err) {
    console.error("[chat/welcome] post-traitement:", err.message);
  }
}

// POST /api/chat/message — envoi d'un message, réponse en streaming + RAG
async function sendMessage(req, res) {
  const { message, chapitre } = req.body;
  const userId = req.user.id;
  if (typeof message !== "string" || !message.trim() || message.length > 10000 ||
      typeof chapitre !== "string" || !chapitre.trim() || chapitre.length > 100) {
    return res.status(400).json({ error: "Un message (10 000 caractères max.) et un chapitre valides sont requis." });
  }

  const messageNormalise = message.trim();
  const chapitreNormalise = chapitre.trim();
  let prenom, historyRows, profilRow, ragChunks;
  try {
    [{ prenom }, historyRows, profilRow, ragChunks] = await Promise.all([
      resolvePrenom(userId, req.user),
      query(
        `SELECT role, content
         FROM (
           SELECT id, role, content, created_at
           FROM conversation_history
           WHERE user_id = ? AND chapitre = ?
           ORDER BY created_at DESC, id DESC
           LIMIT 20
         ) recent
         ORDER BY created_at ASC, id ASC`,
        [userId, chapitreNormalise]
      ),
      queryOne("SELECT profil_pedagogique FROM users WHERE id = ?", [userId]),
      retrieveRelevantExercises({ chapitre: chapitreNormalise, queryText: messageNormalise, topK: 3 }),
    ]);
  } catch (err) {
    console.error("[chat/message] préparation:", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }

  let profil = null;
  try {
    profil = profilRow?.profil_pedagogique ? JSON.parse(profilRow.profil_pedagogique) : null;
  } catch (err) {
    console.warn("[chat/message] profil pédagogique JSON invalide :", err.message);
  }
  const systemPrompt = buildSystemPrompt(chapitreNormalise, profil, prenom) + formatRagContext(ragChunks);

  try {
    await run(
      "INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'user', ?)",
      [userId, chapitreNormalise, messageNormalise]
    );
  } catch (err) {
    console.error("[chat/message] sauvegarde du message:", err.message);
    return res.status(500).json({ error: "Impossible d'enregistrer le message." });
  }

  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });

  let fullText = "";
  try {
    for await (const piece of streamChatText({
      systemPrompt,
      messages: [...historyRows.map((m) => ({ role: m.role, content: m.content })),
        { role: "user", content: messageNormalise }],
      maxTokens: 1600,
      temperature: 0.85,
    })) {
      if (res.destroyed) break;
      fullText += piece;
      res.write(piece);
    }
  } catch (err) {
    console.error("[chat/message] stream:", err.message);
    if (!res.destroyed) {
      const friendly = isRateLimitError(err)
        ? "\n\n⏱️ Limite API atteinte, réessaie dans quelques secondes."
        : "\n\n⚠️ MathBot a rencontré une erreur pendant la réponse.";
      res.write(friendly);
      fullText += friendly;
    }
  }

  if (!res.destroyed) res.end();

  // Post-traitement une fois le flux terminé : sauvegarde + progression + mémoire
  try {
    if (fullText.trim()) {
      await run(
        "INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'assistant', ?)",
        [userId, chapitreNormalise, fullText]
      );
    }
    await run(
      `INSERT INTO progression (id, user_id, chapitre, sessions)
       VALUES (?, ?, ?, 1)
       ON CONFLICT (user_id, chapitre)
       DO UPDATE SET sessions = progression.sessions + 1`,
      [uuidv4(), userId, chapitreNormalise]
    );

    const count = await queryOne(
      "SELECT COUNT(*) as cnt FROM conversation_history WHERE user_id = ? AND chapitre = ? AND role = 'assistant'",
      [userId, chapitreNormalise]
    );
    const cnt = Number(count?.cnt || 0);
    if (cnt > 0 && cnt % 10 === 0) {
      generateMemory(userId, chapitreNormalise).catch((e) => console.warn("[memory bg]", e.message));
    }
  } catch (err) {
    console.error("[chat/message] post-traitement:", err.message);
  }
}

// GET /api/chat/history/:chapitre
async function getHistory(req, res) {
  const chapitre = decodeURIComponent(req.params.chapitre);
  try {
    const rows = await query(
      `SELECT role, content, created_at
       FROM (
         SELECT id, role, content, created_at
         FROM conversation_history
         WHERE user_id = ? AND chapitre = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 50
       ) recent
       ORDER BY created_at ASC, id ASC`,
      [req.user.id, chapitre]
    );
    return res.json({ history: rows });
  } catch (err) {
    console.error("[chat/history]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

// DELETE /api/chat/history/:chapitre
async function clearHistory(req, res) {
  const chapitre = decodeURIComponent(req.params.chapitre);
  try {
    await run("DELETE FROM conversation_history WHERE user_id = ? AND chapitre = ?", [
      req.user.id,
      chapitre,
    ]);
    return res.json({ message: "Historique effacé." });
  } catch (err) {
    console.error("[chat/clearHistory]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

module.exports = { welcome, sendMessage, getHistory, clearHistory };
