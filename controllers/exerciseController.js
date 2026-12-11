// controllers/exerciseController.js
const { queryOne, run } = require("../lib/db");
const { buildExercisePrompt } = require("../lib/prompts");
const { completeChat, analyzeImage, getGeminiClient, isRateLimitError } = require("../lib/ai");
const { retrieveRelevantExercises, formatRagContext } = require("../lib/rag");
const { usageRecorder } = require("../lib/aiUsage");
const { hasActiveSubscription } = require("../lib/subscription");
const { fitChatContext } = require("../lib/chatContext");

async function analyze(req, res) {
  const { imageBase64, imageType, exerciseText, chapitre } = req.body;
  const userId = req.user.id;
  const hasImage = typeof imageBase64 === "string" && imageBase64.length > 0;
  const hasText = typeof exerciseText === "string" && exerciseText.trim().length > 0;

  if (!hasImage && !hasText) return res.status(400).json({ error: "Image ou texte requis." });
  if (hasText && exerciseText.length > 10000) return res.status(400).json({ error: "Le texte de l'exercice est trop long (10 000 caractères max.)." });
  if (chapitre !== undefined && (typeof chapitre !== "string" || chapitre.length > 100)) {
    return res.status(400).json({ error: "Le chapitre est invalide." });
  }
  if (hasImage) {
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    if (imageBase64.length > 7_100_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
      return res.status(400).json({ error: "Image invalide ou trop volumineuse (5 Mo max.)." });
    }
    if (imageType && !allowedTypes.includes(imageType)) {
      return res.status(400).json({ error: "Format d'image non pris en charge. Utilise JPG, PNG ou WEBP." });
    }
  }

  try {
    const [userRow, premium] = await Promise.all([
      queryOne("SELECT prenom, profil_pedagogique FROM users WHERE id = ?", [userId]),
      hasActiveSubscription(userId),
    ]);

    // Fonction Premium : refuser côté serveur avant tout appel coûteux.
    if (hasImage && !premium) {
      return res.status(403).json({
        error: "L'analyse d'une photo d'exercice est réservée à l'abonnement Premium.",
        code: "PREMIUM_REQUIRED",
      });
    }

    const prenom = userRow?.prenom && userRow.prenom !== "undefined" ? userRow.prenom : "toi";
    let profil = null;
    try {
      profil = premium && userRow?.profil_pedagogique ? JSON.parse(userRow.profil_pedagogique) : null;
    } catch (err) {
      console.warn("[exercise/analyze] profil pédagogique JSON invalide :", err.message);
    }

    const chapitreNormalise = typeof chapitre === "string" ? chapitre.trim() : "";
    // Pas d'embedding si l'élève n'a envoyé qu'une image : le texte n'est pas disponible.
    const ragChunks = hasText
      ? await retrieveRelevantExercises({
          chapitre: chapitreNormalise,
          queryText: exerciseText.trim(),
          topK: 3,
          onUsage: usageRecorder({ userId, feature: "rag_embedding", reservationId: req.aiCreditReservation?.id }),
        })
      : [];
    const systemPrompt = buildExercisePrompt(prenom, chapitreNormalise, profil) + formatRagContext(ragChunks);
    let reply = "";

    if (hasImage) {
      if (!getGeminiClient()) {
        return res.status(503).json({ error: "GEMINI_API_KEY manquant — nécessaire pour la reconnaissance d'image." });
      }
      const imagePrompt = systemPrompt
        + "\n\nAnalyse l'exercice visible sur cette image et suis le format demandé."
        + (hasText
          ? "\n\nInformations complémentaires fournies par l'élève :\n" + exerciseText.trim()
          : "");
      const imageContext = fitChatContext({
        systemPrompt: imagePrompt,
        messages: [{ role: "user", content: "" }],
        maxInputChars: (hasText ? 17000 + exerciseText.length : 15000),
      });
      reply = await analyzeImage({
        imageBase64, mimeType: imageType || "image/jpeg",
        prompt: imageContext.systemPrompt,
        onUsage: usageRecorder({ userId, feature: "exercise_photo_analysis", reservationId: req.aiCreditReservation?.id }),
      });
    } else {
      const userMessage = `Voici l'exercice à analyser :\n\n${exerciseText.trim()}\n\nAnalyse-le et suis le format demandé.`;
      const exerciseContext = fitChatContext({
        systemPrompt,
        messages: [{ role: "user", content: userMessage }],
        maxInputChars: 16000 + exerciseText.length,
      });
      reply = await completeChat({
        systemPrompt: exerciseContext.systemPrompt,
        messages: exerciseContext.messages,
        maxTokens: 2600, temperature: 0.7,
        onUsage: usageRecorder({ userId, feature: "exercise_text_correction", reservationId: req.aiCreditReservation?.id }),
      });
    }

    if (chapitreNormalise) {
      const userMsg = hasImage ? "[Exercice envoyé en image]" : `[Exercice soumis] : ${exerciseText.slice(0, 200)}`;
      await run("INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'user', ?)", [userId, chapitreNormalise, userMsg]);
      await run("INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'assistant', ?)", [userId, chapitreNormalise, reply]);
    }
    return res.json({ reply, hasImage });
  } catch (err) {
    console.error("[exercise/analyze]", err.message);
    let status = 502;
    let msg = "Erreur IA — réessaie dans quelques secondes.";
    if (isRateLimitError(err)) {
      status = 429;
      msg = "Limite API atteinte, réessaie dans quelques secondes.";
    } else if (err.message.includes("GEMINI_API_KEY")) {
      status = 503;
      msg = err.message;
    } else if (err.message.includes("image") || err.message.includes("vision")) {
      msg = "Impossible de lire l'image. Vérifie que c'est bien une photo claire d'exercice.";
    }
    return res.status(status).json({ error: msg });
  }
}

module.exports = { analyze };
