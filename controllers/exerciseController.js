// controllers/exerciseController.js
const { queryOne, run } = require("../lib/db");
const { buildExercisePrompt } = require("../lib/prompts");
const { completeChat, analyzeImage, getGeminiClient, isRateLimitError } = require("../lib/ai");
const { retrieveRelevantExercises, formatRagContext } = require("../lib/rag");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_EXERCISE_LENGTH = 12000;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function hasMatchingImageSignature(buffer, mimeType) {
  if (mimeType === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mimeType === "image/webp") {
    return buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

async function analyze(req, res) {
  const { imageBase64, imageType, exerciseText, chapitre } = req.body || {};
  const userId = req.user.id;

  if (typeof exerciseText === "string" && exerciseText.length > MAX_EXERCISE_LENGTH) {
    return res.status(413).json({ error: "L'exercice est trop long (12 000 caractères maximum)." });
  }
  if (chapitre !== undefined && (typeof chapitre !== "string" || chapitre.length > 100)) {
    return res.status(400).json({ error: "Chapitre invalide." });
  }
  if (!imageBase64 && !(typeof exerciseText === "string" && exerciseText.trim())) {
    return res.status(400).json({ error: "Image ou texte requis." });
  }
  if (imageBase64) {
    if (typeof imageBase64 !== "string" || !ALLOWED_IMAGE_TYPES.has(imageType)) {
      return res.status(400).json({ error: "Format d'image non pris en charge." });
    }
    // Vérifie la taille décodée avant d'appeler le fournisseur IA.
    const estimatedBytes = Math.floor((imageBase64.length * 3) / 4);
    if (estimatedBytes > MAX_IMAGE_BYTES) {
      return res.status(413).json({ error: "Image trop lourde (5 Mo maximum)." });
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64) || imageBase64.length % 4 !== 0) {
      return res.status(400).json({ error: "Image invalide. Renvoie une photo au format JPG, PNG ou WEBP." });
    }
  }

  try {
    const userRow = await queryOne("SELECT prenom, profil_pedagogique FROM users WHERE id = ?", [userId]);
    const prenom = userRow?.prenom && userRow.prenom !== "undefined" ? userRow.prenom : "toi";
    let profil = null;
    if (userRow?.profil_pedagogique) {
      try {
        profil = JSON.parse(userRow.profil_pedagogique);
      } catch {
        console.warn("[exercise/analyze] profil pédagogique illisible pour l'utilisateur", userId);
      }
    }

    const ragChunks = await retrieveRelevantExercises({
      chapitre,
      queryText: exerciseText || chapitre,
      topK: 3,
    });
    const systemPrompt = buildExercisePrompt(prenom, chapitre, profil) + formatRagContext(ragChunks);
    let reply = "";

    if (imageBase64) {
      if (!getGeminiClient()) {
        return res.status(500).json({ error: "GEMINI_API_KEY manquant — nécessaire pour la reconnaissance d'image." });
      }
      reply = await analyzeImage({
        imageBase64,
        mimeType: imageType,
        prompt: systemPrompt + "\n\nAnalyse l'exercice visible sur cette image et suis le format demandé.",
      });
    } else {
      const userMessage = `Voici l'exercice à analyser :\n\n${exerciseText.trim()}\n\nAnalyse-le et suis le format demandé.`;
      reply = await completeChat({
        systemPrompt,
        messages: [{ role: "user", content: userMessage }],
        maxTokens: 2600,
        temperature: 0.7,
      });
    }

    if (chapitre) {
      const userMsg = imageBase64
        ? "[Exercice envoyé en image]"
        : `[Exercice soumis] : ${exerciseText.trim().slice(0, 200)}`;
      await run(
        "INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'user', ?)",
        [userId, chapitre, userMsg]
      );
      await run(
        "INSERT INTO conversation_history (user_id, chapitre, role, content) VALUES (?, ?, 'assistant', ?)",
        [userId, chapitre, reply]
      );
    }

    return res.json({ reply, hasImage: !!imageBase64 });
  } catch (err) {
    console.error("[exercise/analyze]", err.message);
    let status = 502;
    let msg = "Erreur IA — réessaie dans quelques secondes.";
    if (isRateLimitError(err)) {
      status = 429;
      msg = "Limite API atteinte, réessaie dans quelques secondes.";
    } else if (err.message?.includes("GEMINI_API_KEY")) {
      status = 500;
      msg = err.message;
    } else if (err.message?.includes("image") || err.message?.includes("vision")) {
      msg = "Impossible de lire l'image. Vérifie que c'est bien une photo claire d'exercice.";
    }
    return res.status(status).json({ error: msg });
  }
}

module.exports = { analyze };
