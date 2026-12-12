// controllers/chatController.js
const { query, queryOne, run } = require("../lib/db");
const { v4: uuidv4 } = require("uuid");
const { resolvePrenom } = require("../lib/user");
const { buildSystemPrompt } = require("../lib/prompts");
const { streamChatText, isRateLimitError } = require("../lib/ai");
const { usageRecorder } = require("../lib/aiUsage");
const { hasActiveSubscription } = require("../lib/subscription");
const { generateMemory } = require("../lib/memory");
const { retrieveRelevantExercises, formatRagContext, MAX_RAG_CONTEXT_CHARS } = require("../lib/rag");
const { fitChatContext, MAX_CHAT_INPUT_CHARS } = require("../lib/chatContext");

const CHAT_RAG_TRIGGER = /\b(exercice|exercices|qcm|annale|annales|sujet|entra[iî]nement|entra[iî]ne-moi)\b/i;

// Prépare une seule fois le contexte nécessaire au calcul de la réservation.
// La recherche RAG (appel IA) reste volontairement après la réservation.
async function prepareReservationContext(req) {
  const { message, chapitre } = req.body || {};
  if (typeof message !== "string" || !message.trim() || message.length > 10000 ||
      typeof chapitre !== "string" || !chapitre.trim() || chapitre.length > 100) {
    return 0;
  }

  const userId = req.user.id;
  const chapitreNormalise = chapitre.trim();
  const messageNormalise = message.trim();
  const [prenomData, historyRows, profilRow, premium] = await Promise.all([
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
    hasActiveSubscription(userId),
  ]);

  const prenom = prenomData?.prenom;
  let profil = null;
  try {
    profil = premium && profilRow?.profil_pedagogique ? JSON.parse(profilRow.profil_pedagogique) : null;
  } catch (err) {
    console.warn("[chat/message] profil pédagogique JSON invalide :", err.message);
  }

  const needsRag = CHAT_RAG_TRIGGER.test(messageNormalise);
  const systemPrompt = buildSystemPrompt(chapitreNormalise, profil, prenom);
  const baseLimit = MAX_CHAT_INPUT_CHARS - (needsRag ? MAX_RAG_CONTEXT_CHARS : 0);
  const boundedBase = fitChatContext({
    systemPrompt,
    messages: [
      ...historyRows.map((row) => ({ role: row.role, content: row.content })),
      { role: "user", content: messageNormalise },
    ],
    maxInputChars: baseLimit,
  });

  const reservationInputChars = boundedBase.inputChars + (needsRag ? MAX_RAG_CONTEXT_CHARS : 0);
  req.chatPreparedContext = {
    prenom,
    historyRows,
    profil,
    needsRag,
    systemPrompt,
    reservationInputChars,
  };
  return reservationInputChars;
}

// GET /api/chat/welcome?chapitre=... — message de bienvenue sans appel IA
async function welcome(req, res) {
  const chapitre = req.query.chapitre;
  const userId = req.user.id;
  if (!chapitre) return res.status(400).json({ error: "chapitre requis." });

  let prenom, histCount;
  try {
    [{ prenom }, histCount] = await Promise.all([
      resolvePrenom(userId, req.user),
      queryOne(
        "SELECT COUNT(*) as cnt FROM conversation_history WHERE user_id = ? AND chapitre = ?",
        [userId, chapitre]
      ),
    ]);
  } catch (err) {
    console.error("[chat/welcome] préparation:", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }

  const hasHistory = Number(histCount?.cnt || 0) > 2;
  const firstName = prenom ? ` ${prenom}` : "";
  const greetings = hasHistory
    ? [
        `Content de te retrouver${firstName} ! On reprend le chapitre « ${chapitre} » ? Tu peux revoir une notion, faire un exercice ou me poser une question.`,
        `Te revoilà${firstName} ! Prêt à continuer « ${chapitre} » ? Choisis une notion à revoir ou un exercice pour t'entraîner.`,
        `Bonjour${firstName} ! Ta prochaine séance sur « ${chapitre} » commence ici. On révise, on s'entraîne ou on reprend un point difficile ?`,
      ]
    : [
        `Bonjour${firstName} ! Bienvenue sur MathBot. Aujourd'hui, nous allons travailler « ${chapitre} ». Tu peux commencer par une explication ou passer directement à un exercice.`,
        `Salut${firstName} ! Je suis MathBot, ton compagnon pour les maths du BEPC. Pour « ${chapitre} », veux-tu revoir une notion ou essayer un exercice ?`,
        `Bienvenue${firstName} ! On va avancer pas à pas sur « ${chapitre} ». Tu peux me demander une explication ou commencer par un exercice.`,
      ];
  const fullText = greetings[Math.floor(Math.random() * greetings.length)];

  res.set({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  res.send(fullText);

  try {
    await run(
      "INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'assistant', ?)",
      [userId, chapitre, fullText]
    );
  } catch (err) {
    console.error("[chat/welcome] sauvegarde:", err.message);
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
  let prepared = req.chatPreparedContext;
  try {
    if (!prepared) {
      await prepareReservationContext(req);
      prepared = req.chatPreparedContext;
    }
    if (!prepared) throw new Error("Contexte du chat indisponible.");
  } catch (err) {
    console.error("[chat/message] préparation:", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }

  const { historyRows, needsRag, systemPrompt: baseSystemPrompt } = prepared;
  let ragChunks = [];
  if (needsRag) {
    try {
      ragChunks = await retrieveRelevantExercises({
        chapitre: chapitreNormalise,
        queryText: messageNormalise,
        topK: 3,
        signal: req.aiAbortSignal,
        onUsage: usageRecorder({ userId, feature: "rag_embedding", reservationId: req.aiCreditReservation?.id }),
      });
    } catch (err) {
      if (req.aiAbortSignal?.aborted || res.destroyed) return;
      throw err;
    }
  }
  if (req.aiAbortSignal?.aborted || res.destroyed) return;
  const systemPrompt = baseSystemPrompt + formatRagContext(ragChunks);
  const chatContext = fitChatContext({
    systemPrompt,
    messages: [
      ...historyRows.map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: messageNormalise },
    ],
  });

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
      systemPrompt: chatContext.systemPrompt,
      messages: chatContext.messages,
      maxTokens: 1600,
      temperature: 0.85,
      signal: req.aiAbortSignal,
      onUsage: usageRecorder({ userId, feature: "chat_message", reservationId: req.aiCreditReservation?.id }),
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

  // Ne pas incrémenter la progression ni lancer la mémoire si l'élève a quitté la page.
  if (req.aiAbortSignal?.aborted || res.destroyed) return;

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
    const premium = await hasActiveSubscription(req.user.id);
    const rows = premium
      ? await query(
          `SELECT role, content, created_at
           FROM conversation_history
           WHERE user_id = ? AND chapitre = ?
           ORDER BY created_at ASC, id ASC`,
          [req.user.id, chapitre]
        )
      : await query(
          `SELECT role, content, created_at
           FROM (
             SELECT id, role, content, created_at
             FROM conversation_history
             WHERE user_id = ? AND chapitre = ?
             ORDER BY created_at DESC, id DESC
             LIMIT 20
           ) recent
           ORDER BY created_at ASC, id ASC`,
          [req.user.id, chapitre]
        );
    return res.json({ history: rows, limited: !premium, visibleMessages: rows.length });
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

module.exports = { welcome, sendMessage, getHistory, clearHistory, prepareReservationContext };
