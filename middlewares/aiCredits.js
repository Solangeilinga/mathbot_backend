// middlewares/aiCredits.js — Réserve le budget avant tout appel IA.
const {
  estimateReservationCredits,
  reserveAiCredits,
  finalizeAiReservation,
  renewAiReservationLease,
} = require("../lib/aiCredits");
const { hasActiveSubscription } = require("../lib/subscription");

function aiCreditsMiddleware({ feature, maxOutputTokens = 1200, inputText, maxInputChars = null, imageCount = 0, additionalCredits = 0, premiumOnly = false }) {
  return async function reserveCredits(req, res, next) {
    try {
      const requiresPremium = typeof premiumOnly === "function" ? premiumOnly(req) : premiumOnly;
      if (requiresPremium && !(await hasActiveSubscription(req.user.id))) {
        return res.status(403).json({ error: "Cette fonctionnalité est réservée à l’abonnement Premium.", code: "PREMIUM_REQUIRED" });
      }
      const text = typeof inputText === "function" ? inputText(req) : (inputText || "");
      const measuredChars = typeof text === "string" ? text.length : 0;
      // Réserve aussi une enveloppe pour le contexte serveur (historique/prompt),
      // lorsqu'une route connaît une borne prudente supérieure à l'entrée client.
      const configuredMaxInputChars = typeof maxInputChars === "function"
        ? await maxInputChars(req)
        : maxInputChars;
      const chars = Number.isSafeInteger(configuredMaxInputChars) && configuredMaxInputChars > 0
        ? Math.max(measuredChars, configuredMaxInputChars)
        : measuredChars;
      const images = typeof imageCount === "function" ? imageCount(req) : imageCount;
      const extra = typeof additionalCredits === "function"
        ? await additionalCredits(req)
        : additionalCredits;
      const credits = estimateReservationCredits({
        feature,
        inputChars: chars,
        maxOutputTokens,
        imageCount: Number(images) || 0,
        additionalCredits: Number.isSafeInteger(extra) ? Math.max(0, extra) : 0,
      });
      const reservation = await reserveAiCredits({
        userId: req.user.id,
        feature,
        credits,
      });
      req.aiCreditReservation = reservation;

      // Propagate la déconnexion HTTP aux opérations IA qui savent être annulées.
      const abortController = new AbortController();
      req.aiAbortController = abortController;
      req.aiAbortSignal = abortController.signal;
      const abortRequest = () => {
        if (!abortController.signal.aborted) {
          abortController.abort(new Error("Client disconnected"));
        }
      };
      if (req.aborted) abortRequest();
      else req.once("aborted", abortRequest);
      res.once("close", () => {
        if (!res.writableFinished) abortRequest();
      });

      let finalizePromise = null;
      const finalize = async (aborted = false) => {
        if (finalizePromise) return finalizePromise;
        finalizePromise = (async () => {
          // Une transaction échouée laisse la réservation pending : une seconde
          // tentative immédiate est sûre, finalizeAiReservation étant idempotente.
          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              await finalizeAiReservation(reservation.id, { chargeReservedOnAbort: aborted });
              return true;
            } catch (err) {
              console.error(`[ai-credits] finalisation impossible (tentative ${attempt}/2) :`, err.message);
              if (attempt === 2) throw err;
            }
          }
        })();
        try {
          await finalizePromise;
        } catch (_) {
          finalizePromise = null;
        }
      };
      const leaseHeartbeat = setInterval(() => {
        renewAiReservationLease(reservation.id).then((active) => {
          if (!active) clearInterval(leaseHeartbeat);
        }).catch((err) => {
          console.error("[ai-credits] renouvellement du bail impossible :", err.message);
        });
      }, 60 * 1000);
      leaseHeartbeat.unref?.();

      res.once("finish", () => {
        clearInterval(leaseHeartbeat);
        void finalize(false);
      });
      res.once("close", () => {
        clearInterval(leaseHeartbeat);
        if (!res.writableFinished) void finalize(true);
      });

      // Si la connexion est déjà fermée, aucun fournisseur n'a encore été appelé :
      // libérer la réservation au lieu de facturer l'enveloppe d'interruption.
      if (abortController.signal.aborted || res.destroyed) {
        abortRequest();
        await finalize(false);
        return;
      }
      return next();
    } catch (err) {
      if (err.code === "AI_CREDITS_EXHAUSTED") {
        return res.status(402).json({
          error: "Ton budget IA mensuel est épuisé. Tu pourras de nouveau utiliser le tuteur à son renouvellement.",
          code: err.code,
          credits: err.balance,
        });
      }
      console.error("[ai-credits] réservation impossible :", err.message);
      return res.status(503).json({ error: "Le budget IA est momentanément indisponible. Réessaie plus tard." });
    }
  };
}

module.exports = { aiCreditsMiddleware };
