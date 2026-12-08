// lib/memory.js — Génération du profil pédagogique de l'élève à partir de l'historique
const { query, queryOne, run } = require("./db");
const { completeChat } = require("./ai");
const { buildMemoryPrompt } = require("./prompts");
const { hasActiveSubscription } = require("./subscription");
const { usageRecorder } = require("./aiUsage");

async function generateMemory(userId, chapitre) {
  // Le profil IA est une fonctionnalité Premium et ne se régénère pas à chaque session.
  if (!(await hasActiveSubscription(userId))) return null;

  const user = await queryOne(
    "SELECT profil_pedagogique, profil_updated_at FROM users WHERE id = ?",
    [userId]
  );
  if (user?.profil_updated_at) {
    const lastUpdate = new Date(user.profil_updated_at).getTime();
    if (Number.isFinite(lastUpdate) && Date.now() - lastUpdate < 7 * 24 * 60 * 60 * 1000) {
      return null;
    }
  }

  const history = await query(
    `SELECT role, content FROM conversation_history
     WHERE user_id = ? AND chapitre = ?
     ORDER BY created_at DESC, id DESC LIMIT 30`,
    [userId, chapitre]
  );

  // Il faut au moins 4 échanges réels pour générer un profil pertinent
  if (history.length < 4) return null;

  const profilActuel = user?.profil_pedagogique || "";

  const conversationText = history
    .slice()
    .reverse()
    .map((m) => `${m.role === "user" ? "Élève" : "MathBot"}: ${m.content}`)
    .join("\n");

  const prompt = buildMemoryPrompt(chapitre, conversationText, profilActuel);

  try {
    const result = await completeChat({
      systemPrompt: "Tu es un assistant pédagogique rigoureux.",
      messages: [{ role: "user", content: prompt }],
      maxTokens: 400,
      temperature: 0.3,
      onUsage: usageRecorder({ userId, feature: "pedagogical_profile" }),
    });

    const jsonMatch = result.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const profil = JSON.parse(jsonMatch[0]);

    await run("UPDATE users SET profil_pedagogique = ?, profil_updated_at = NOW() WHERE id = ?", [
      JSON.stringify(profil),
      userId,
    ]);

    return profil;
  } catch (err) {
    console.error("[memory/generate]", err.message);
    return null;
  }
}

module.exports = { generateMemory };
