// lib/rag.js — Recherche vectorielle (RAG) sur les annales BEPC réelles indexées.
//
// Objectif : quand MathBot génère un exercice, on lui fournit en contexte des
// exercices RÉELLEMENT tirés des annales BEPC (indexés via scripts/indexAnnales.js)
// plutôt que de le laisser inventer librement. Il s'en inspire pour le style et
// le niveau, ce qui rend les exercices générés beaucoup plus fidèles au BEPC réel.
//
// ⚠️ Fonctionnalité dégradable : si l'extension PostgreSQL "pgvector" n'est pas
// installée, ou si GEMINI_API_KEY est absent, cette fonction échoue silencieusement
// (retourne []) et MathBot continue de fonctionner normalement, sans grounding RAG.

const { query } = require("./db");
const { randomUUID } = require("crypto");
const { getGeminiClient } = require("./ai");

// Le SDK @google/generative-ai (0.21.x) ne supporte pas ce modèle ni le
// paramètre outputDimensionality : appel REST direct, comme dans les scripts
// d'indexation (scripts/indexAnnales.js, scripts/indexRealAnnales.js), qui
// doivent rester alignés sur ce même modèle/dimension pour que les embeddings
// de requête et d'index soient comparables.
const EMBEDDING_MODEL = "gemini-embedding-001";
const EMBEDDING_DIM = 768; // doit correspondre à annales_chunks.embedding vector(768)

async function embedText(text, { onUsage, signal } = {}) {
  const startedAt = Date.now();
  const usageEventId = randomUUID();
  if (!getGeminiClient()) throw new Error("GEMINI_API_KEY requis pour les embeddings (RAG).");
  let res;
  let data;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("Embedding timeout")), 15000);
  const abortUpstream = () => controller.abort(signal?.reason || new Error("Client disconnected"));
  if (signal?.aborted) abortUpstream();
  else signal?.addEventListener("abort", abortUpstream, { once: true });
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${EMBEDDING_MODEL}:embedContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          model: `models/${EMBEDDING_MODEL}`,
          content: { parts: [{ text }] },
          outputDimensionality: EMBEDDING_DIM,
        }),
        signal: controller.signal,
      }
    );
    data = await res.json();
    if (!res.ok || data.error) {
      const error = new Error(data?.error?.message || `Gemini embedding HTTP ${res.status}`);
      error.status = res.status;
      throw error;
    }
  } catch (err) {
    if (onUsage) {
      try {
        await onUsage({
          usageEventId, provider: "gemini", model: EMBEDDING_MODEL,
          inputChars: text.length, durationMs: Date.now() - startedAt,
          status: "error", errorCode: String(err?.status || err?.code || "EMBEDDING_FAILED"),
        });
      } catch (usageError) {
        console.warn("[rag] impossible d'enregistrer l'échec embedding :", usageError.message);
      }
    }
    throw err;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortUpstream);
  }
  const usage = data.usageMetadata || {};
  if (onUsage) await onUsage({
    usageEventId, provider: "gemini",
    model: EMBEDDING_MODEL,
    inputTokens: usage.promptTokenCount ?? null,
    outputTokens: 0,
    totalTokens: usage.promptTokenCount ?? null,
    inputChars: text.length,
    durationMs: Date.now() - startedAt,
  });
  return data.embedding.values;
}

/**
 * Recherche les exercices d'annales les plus proches sémantiquement du
 * chapitre / message courant.
 * @returns {Promise<Array<{content:string, session:string, chapitre:string}>>}
 */
async function retrieveRelevantExercises({ chapitre, queryText, topK = 2, onUsage, signal }) {
  try {
    const vec = await embedText(queryText || chapitre || "exercice de mathématiques BEPC", { onUsage, signal });
    const vecLiteral = `[${vec.join(",")}]`;

    const rows = chapitre
      ? await query(
          `SELECT content, session, chapitre FROM annales_chunks
           WHERE chapitre = ? OR chapitre = 'Mixte'
           ORDER BY embedding <=> ?::vector LIMIT ?`,
          [chapitre, vecLiteral, topK]
        )
      : await query(
          `SELECT content, session, chapitre FROM annales_chunks
           ORDER BY embedding <=> ?::vector LIMIT ?`,
          [vecLiteral, topK]
        );

    return rows;
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError") throw err;
    // Table absente (pgvector non installé), pas de clé Gemini, corpus vide, etc.
    console.warn("[rag] recherche indisponible :", err.message);
    return [];
  }
}

/** Formatte les extraits récupérés pour les injecter dans le prompt système. */
const MAX_RAG_CONTEXT_CHARS = 12000;

/** Formatte les extraits récupérés avec une borne compatible avec le budget du chat. */
function formatRagContext(chunks) {
  if (!chunks?.length) return "";
  const header = `\n\n═══ EXERCICES RÉELS DES ANNALES BEPC ═══
Inspire-toi du STYLE, du NIVEAU DE DIFFICULTÉ et du VOCABULAIRE de ces vrais exercices d'annales pour générer les tiens. Ne les recopie jamais mot pour mot — adapte les nombres et le contexte.
`;
  const items = chunks
    .map((c) => `[Extrait réel — session ${c.session}, chapitre ${c.chapitre}]\n${c.content}`)
    .join("\n\n");
  const context = header + items;
  if (context.length <= MAX_RAG_CONTEXT_CHARS) return context;
  const marker = "\n[… extraits d'annales limités pour respecter le budget de contexte …]";
  return context.slice(0, MAX_RAG_CONTEXT_CHARS - marker.length) + marker;
}

module.exports = { embedText, retrieveRelevantExercises, formatRagContext, MAX_RAG_CONTEXT_CHARS };
