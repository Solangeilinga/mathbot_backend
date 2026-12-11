// controllers/subjectController.js
const { query, queryOne } = require("../lib/db");
const { completeChat, isRateLimitError } = require("../lib/ai");
const { CORRECTION_SYSTEM_PROMPT } = require("../lib/prompts");
const { usageRecorder } = require("../lib/aiUsage");
const { hasActiveSubscription } = require("../lib/subscription");


const { sortSessionsNewestFirst } = require("../lib/sessionUtils");

async function getLatestSession() {
  const rows = await query("SELECT DISTINCT session FROM exam_subjects");
  return sortSessionsNewestFirst(rows.map((row) => row.session))[0] || null;
}

async function listSessions(req, res) {
  try {
    const sessions = await query("SELECT DISTINCT session FROM exam_subjects ORDER BY session DESC");
    const premium = await hasActiveSubscription(req.user.id);
    const latestSession = await getLatestSession();
    const visibleSessions = premium ? sessions : sessions.filter((s) => s.session === latestSession);
    return res.json({ sessions: visibleSessions.map((s) => s.session), latestSession, isPremium: premium });
  } catch (err) {
    console.error("[subject/listSessions]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function listSubjectsBySession(req, res) {
  const session = decodeURIComponent(req.params.session);
  try {
    const premium = await hasActiveSubscription(req.user.id);
    const latestSession = await getLatestSession();
    if (!premium && session !== latestSession) {
      return res.status(403).json({ error: "Les annales des sessions précédentes sont réservées à Premium.", code: "PREMIUM_REQUIRED" });
    }
    const subjects = await query(
      "SELECT id, session, chapitre FROM exam_subjects WHERE session = ? ORDER BY chapitre",
      [session]
    );
    return res.json({ subjects });
  } catch (err) {
    console.error("[subject/listBySession]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function getSubject(req, res) {
  const session = decodeURIComponent(req.params.session);
  const chapitre = decodeURIComponent(req.params.chapitre);
  try {
    const premium = await hasActiveSubscription(req.user.id);
    const latestSession = await getLatestSession();
    if (!premium && session !== latestSession) {
      return res.status(403).json({ error: "Les annales des sessions précédentes sont réservées à Premium.", code: "PREMIUM_REQUIRED" });
    }
    const subject = await queryOne(
      "SELECT id, session, chapitre, sujet FROM exam_subjects WHERE session = ? AND chapitre = ?",
      [session, chapitre]
    );
    if (!subject) {
      return res.status(404).json({ error: `Sujet introuvable (session: ${session}, chapitre: ${chapitre})` });
    }
    return res.json(subject);
  } catch (err) {
    console.error("[subject/get]", err.message);
    return res.status(500).json({ error: "Erreur serveur." });
  }
}

async function correctSubject(req, res) {
  const { sujet, reponses } = req.body;
  if (typeof sujet !== "string" || !sujet.trim() || sujet.length > 20000 ||
      typeof reponses !== "string" || !reponses.trim() || reponses.length > 20000) {
    return res.status(400).json({ error: "Le sujet et les réponses sont requis (20 000 caractères max. chacun)." });
  }

  try {
    // Ne jamais laisser le client choisir librement le contenu d'une ancienne annale.
    // Le texte doit correspondre à un sujet réellement stocké dans la base.
    const storedSubject = await queryOne(
      "SELECT id, session, chapitre FROM exam_subjects WHERE BTRIM(sujet) = ?",
      [sujet.trim()]
    );
    if (!storedSubject) {
      return res.status(404).json({
        error: "Ce sujet ne correspond pas à une annale disponible dans MathBot.",
        code: "SUBJECT_NOT_FOUND",
      });
    }
    const premium = await hasActiveSubscription(req.user.id);
    const latestSession = await getLatestSession();
    if (!premium && storedSubject.session !== latestSession) {
      return res.status(403).json({
        error: "La correction des anciennes annales est réservée à Premium.",
        code: "PREMIUM_REQUIRED",
      });
    }

    const userMsg = `SUJET :\n${sujet.trim()}\n\nRÉPONSES DE L'ÉLÈVE :\n${reponses.trim()}\n\nCorrige et note ce travail.`;
    const correction = await completeChat({
      systemPrompt: CORRECTION_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userMsg }],
      maxTokens: 2600,
      temperature: 0.7,
      onUsage: usageRecorder({ userId: req.user.id, feature: "annales_correction", reservationId: req.aiCreditReservation?.id }),
    });

    const noteMatch = correction.match(/(\d+(?:[.,]\d+)?)\s*\/\s*20/);
    if (!noteMatch) {
      console.error("[subject/correct] aucune note /20 trouvée dans la correction");
      return res.status(502).json({ error: "Correction incomplète, réessaie." });
    }
    const note = Math.min(20, Math.max(0, parseFloat(noteMatch[1].replace(",", "."))));

    return res.json({ note, correction, percentage: Math.round((note / 20) * 100) });
  } catch (err) {
    console.error("[subject/correct]", err.message);
    if (isRateLimitError(err)) {
      return res.status(429).json({ error: "Limite API atteinte, réessaie dans quelques secondes." });
    }
    return res.status(502).json({ error: "Erreur IA lors de la correction" });
  }
}

module.exports = { listSessions, listSubjectsBySession, getSubject, correctSubject, getLatestSession };
