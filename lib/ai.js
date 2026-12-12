// lib/ai.js — Groq prioritaire pour le texte, Gemini en secours et pour la vision.
const { randomUUID } = require("crypto");
let _groqClient = null;
let _geminiClient = null;
const GROQ_MODEL = "openai/gpt-oss-120b";
const GEMINI_TEXT_MODEL = "gemini-flash-lite-latest";
const GEMINI_VISION_MODELS = ["gemini-3.1-flash-lite", "gemini-flash-lite-latest"];

function getGroqClient() {
  if (!process.env.GROQ_API_KEY) return null;
  if (!_groqClient) {
    const Groq = require("groq-sdk");
    _groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY });
  }
  return _groqClient;
}
function getGeminiClient() {
  if (!process.env.GEMINI_API_KEY) return null;
  if (!_geminiClient) {
    const { GoogleGenerativeAI } = require("@google/generative-ai");
    _geminiClient = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  }
  return _geminiClient;
}
function isFallbackError(err) {
  const status = Number(err?.status || err?.statusCode || err?.response?.status || 0);
  if ([408, 409, 425, 429].includes(status) || status >= 500) return true;
  if ([400, 401, 403, 404, 422].includes(status)) return false;
  return /quota|rate[ _-]?limit|too many requests|overloaded|high demand|timeout|timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(String(err?.message || ""));
}
function getTextClient() {
  const groq = getGroqClient();
  if (groq) return { type: "groq", client: groq };
  const gemini = getGeminiClient();
  if (gemini) return { type: "gemini", client: gemini };
  throw new Error("Aucune clé API (GROQ_API_KEY ou GEMINI_API_KEY)");
}
function geminiHistory(messages) {
  return messages.slice(0, -1).map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
}
async function generateGeminiContent({ model, contents, systemPrompt, maxTokens, temperature, signal }) {
  if (signal?.aborted) throw signal.reason || new Error("Client disconnected");
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY manquant — fournisseur de secours indisponible.");
  const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, signal,
    body: JSON.stringify({
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      contents, generationConfig: { maxOutputTokens: maxTokens, temperature },
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error?.message || "Gemini API error (" + response.status + ")");
    error.status = response.status; error.code = payload.error?.status || "GEMINI_API_ERROR"; throw error;
  }
  const output = (payload.candidates?.[0]?.content?.parts || []).map(part => part.text || "").join("");
  if (!output) { const error = new Error("Gemini n'a retourné aucun contenu exploitable."); error.status = 502; throw error; }
  return { output, usage: payload.usageMetadata || {} };
}
async function completeWithGemini({ systemPrompt, messages, maxTokens, temperature, onUsage, startedAt, inputChars, signal }) {
  const usageEventId = randomUUID();
  let result;
  try {
    const contents = messages.map(message => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: String(message.content || "") }],
    }));
    result = await generateGeminiContent({ model: GEMINI_TEXT_MODEL, contents, systemPrompt, maxTokens, temperature, signal });
  } catch (err) {
    if (onUsage) {
      try { await onUsage({ usageEventId, provider: "gemini", model: GEMINI_TEXT_MODEL, inputChars, durationMs: Date.now() - startedAt, status: "error", errorCode: String(err?.status || err?.code || "PROVIDER_ERROR") }); }
      catch (usageError) { console.warn("[ai] impossible d'enregistrer l'échec Gemini :", usageError.message); }
    }
    throw err;
  }
  const output = result.output, usage = result.usage;
  if (onUsage) await onUsage({ usageEventId, provider: "gemini", model: GEMINI_TEXT_MODEL, inputTokens: usage.promptTokenCount ?? null, outputTokens: usage.candidatesTokenCount ?? null, totalTokens: usage.totalTokenCount ?? null, inputChars, outputChars: output.length, durationMs: Date.now() - startedAt });
  return output;
}
async function completeChat({ systemPrompt, messages, maxTokens = 600, temperature = 0.85, onUsage, signal }) {
  const startedAt = Date.now();
  const inputChars = (systemPrompt || "").length + (messages || []).reduce((n, m) => n + String(m.content || "").length, 0);
  const groq = getGroqClient();
  const groqUsageEventId = randomUUID();
  if (!groq) return completeWithGemini({ systemPrompt, messages, maxTokens, temperature, onUsage, startedAt, inputChars, signal });
  try {
    const completion = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      max_tokens: maxTokens, temperature,
    }, { signal });
    const usage = completion.usage || {};
    const output = completion.choices?.[0]?.message?.content || "";
    if (onUsage) await onUsage({
      usageEventId: groqUsageEventId, provider: "groq", model: GROQ_MODEL,
      inputTokens: usage.prompt_tokens ?? null,
      outputTokens: usage.completion_tokens ?? null,
      totalTokens: usage.total_tokens ?? null,
      inputChars, outputChars: output.length, durationMs: Date.now() - startedAt,
    });
    return output;
  } catch (groqError) {
    if (onUsage) {
      try {
        await onUsage({
          usageEventId: groqUsageEventId, provider: "groq", model: GROQ_MODEL,
          inputChars, durationMs: Date.now() - startedAt,
          status: "error", errorCode: String(groqError?.status || groqError?.code || "PROVIDER_ERROR"),
        });
      } catch (usageError) {
        console.warn("[ai] impossible d'enregistrer l'échec Groq :", usageError.message);
      }
    }
    if (signal?.aborted || !getGeminiClient() || !isFallbackError(groqError)) throw groqError;
    console.warn("[ai] Groq indisponible, bascule vers Gemini :", String(groqError.message).slice(0, 180));
    try {
      return await completeWithGemini({ systemPrompt, messages, maxTokens, temperature, onUsage, startedAt, inputChars, signal });
    } catch (geminiError) {
      geminiError.message = `Échec Groq puis Gemini. Groq: ${groqError.message}. Gemini: ${geminiError.message}`;
      throw geminiError;
    }
  }
}

/** Analyse d'image — Gemini uniquement. */
async function analyzeImage({ imageBase64, mimeType, prompt, onUsage, signal }) {
  const startedAt = Date.now();
  const gemini = getGeminiClient();
  if (!gemini) throw new Error("GEMINI_API_KEY manquant — nécessaire pour la reconnaissance d'image.");
  let lastErr;
  for (const name of GEMINI_VISION_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const usageEventId = randomUUID();
      try {
        const result = await generateGeminiContent({
          model: name,
          contents: [{ role: "user", parts: [
            { inlineData: { data: imageBase64, mimeType: mimeType || "image/jpeg" } },
            { text: prompt },
          ] }],
          maxTokens: 2600, temperature: 0.7, signal,
        });
        const usage = result.usage;
        const output = result.output;
        if (onUsage) {
          try {
            await onUsage({
              usageEventId, provider: "gemini", model: name,
              inputTokens: usage.promptTokenCount ?? null,
              outputTokens: usage.candidatesTokenCount ?? null,
              totalTokens: usage.totalTokenCount ?? null,
              imageCount: 1, inputChars: prompt.length, outputChars: output.length,
              durationMs: Date.now() - startedAt,
            });
          } catch (usageError) {
            // Une panne de journalisation ne doit jamais relancer une génération déjà facturable.
            console.warn("[ai] impossible d'enregistrer l'usage vision :", usageError.message);
          }
        }
        return output;
      } catch (err) {
        lastErr = err;
        if (onUsage) {
          try {
            await onUsage({
              usageEventId, provider: "gemini", model: name,
              imageCount: 1, inputChars: prompt.length,
              durationMs: Date.now() - startedAt,
              status: "error", errorCode: String(err?.status || err?.code || "VISION_PROVIDER_ERROR"),
              metadata: { attempt: attempt + 1 },
            });
          } catch (usageError) {
            console.warn("[ai] impossible d'enregistrer l'échec vision :", usageError.message);
          }
        }
        const status = Number(err?.status || err?.statusCode || err?.response?.status || 0);
        const retryable = isFallbackError(err);
        const modelUnavailable = status === 404 || /model[^.]*not found/i.test(String(err?.message || ""));
        console.warn(`[ai] vision ${name} (essai ${attempt + 1}) :`, String(err.message).slice(-160));
        // Une erreur de contenu/authentification ne doit pas déclencher plusieurs appels identiques.
        if (!retryable && !modelUnavailable) throw err;
        if (!retryable || attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    }
  }
  throw lastErr;
}
function isRateLimitError(err) {
  const status = Number(err?.status || err?.statusCode || err?.response?.status || 0);
  return status === 429 || /quota|rate[ _-]?limit|too many requests|\b429\b/i.test(err?.message || "");
}
async function* streamGemini({ systemPrompt, messages, maxTokens, temperature, onUsage, startedAt, inputChars, signal }) {
  const usageEventId = randomUUID();
  let outputChars = 0;
  let reader;
  try {
    if (signal?.aborted) throw signal.reason || new Error("Client disconnected");
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY manquant — fournisseur de secours indisponible.");
    const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(GEMINI_TEXT_MODEL) + ":streamGenerateContent?alt=sse";
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt || "" }] },
        contents: messages.map(message => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: String(message.content || "") }] })),
        generationConfig: { maxOutputTokens: maxTokens, temperature },
      }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      const error = new Error(payload.error?.message || "Gemini streaming API error (" + response.status + ")");
      error.status = response.status; error.code = payload.error?.status || "GEMINI_API_ERROR"; throw error;
    }
    if (!response.body?.getReader) throw new Error("Gemini streaming response body unavailable.");
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "", usage = {};
    const consumeEvent = (eventText) => {
      const data = eventText.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") return [];
      const payload = JSON.parse(data);
      if (payload.usageMetadata) usage = payload.usageMetadata;
      return (payload.candidates?.[0]?.content?.parts || []).map(part => part.text || "").filter(Boolean);
    };
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error("Client disconnected");
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      for (const eventText of events) {
        for (const piece of consumeEvent(eventText)) { outputChars += piece.length; yield piece; }
      }
      if (done) break;
    }
    if (buffer.trim()) {
      for (const piece of consumeEvent(buffer)) { outputChars += piece.length; yield piece; }
    }
    if (onUsage) await onUsage({ usageEventId, provider: "gemini", model: GEMINI_TEXT_MODEL, inputTokens: usage.promptTokenCount ?? null, outputTokens: usage.candidatesTokenCount ?? null, totalTokens: usage.totalTokenCount ?? null, inputChars, outputChars, durationMs: Date.now() - startedAt });
  } catch (err) {
    if (outputChars === 0 && onUsage) {
      try { await onUsage({ usageEventId, provider: "gemini", model: GEMINI_TEXT_MODEL, inputChars, outputChars: 0, durationMs: Date.now() - startedAt, status: "error", errorCode: String(err?.status || err?.code || "STREAM_FAILED") }); }
      catch (usageError) { console.warn("[ai] impossible d'enregistrer l'échec du flux Gemini :", usageError.message); }
    }
    if (outputChars > 0 && onUsage) {
      try {
        const inputTokens = Math.ceil(inputChars / 3.5), outputTokens = Math.ceil(outputChars / 3.5);
        await onUsage({ usageEventId, provider: "gemini", model: GEMINI_TEXT_MODEL, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, inputChars, outputChars, durationMs: Date.now() - startedAt, status: "partial", metadata: { usageSource: "character_estimate", partial: true }, errorCode: String(err?.status || err?.code || "STREAM_INTERRUPTED") });
      } catch (usageError) { console.warn("[ai] impossible d'enregistrer l'usage Gemini partiel :", usageError.message); }
    }
    throw err;
  } finally {
    if (reader) await reader.cancel().catch(() => {});
  }
}
async function* streamChatText({ systemPrompt, messages, maxTokens = 600, temperature = 0.85, onUsage, signal }) {
  const startedAt = Date.now();
  const inputChars = (systemPrompt || "").length + (messages || []).reduce((n, m) => n + String(m.content || "").length, 0);
  const groq = getGroqClient();
  if (!groq) {
    yield* streamGemini({ systemPrompt, messages, maxTokens, temperature, onUsage, startedAt, inputChars, signal });
    return;
  }
  const groqUsageEventId = randomUUID();
  let emitted = false;
  let outputChars = 0;
  try {
    const stream = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      max_tokens: maxTokens, temperature, stream: true,
      stream_options: { include_usage: true },
    }, { signal });
    let finalUsage = null;
    for await (const chunk of stream) {
      if (signal?.aborted) throw signal.reason || new Error("Client disconnected");
      if (chunk.usage) finalUsage = chunk.usage;
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) { emitted = true; outputChars += delta.length; yield delta; }
      if (chunk.choices?.[0]?.finish_reason === "length") console.warn("[ai] réponse tronquée (max_tokens atteint) :", maxTokens);
    }
    if (onUsage) await onUsage({
      usageEventId: groqUsageEventId, provider: "groq", model: GROQ_MODEL,
      inputTokens: finalUsage?.prompt_tokens ?? null,
      outputTokens: finalUsage?.completion_tokens ?? null,
      totalTokens: finalUsage?.total_tokens ?? null,
      inputChars, outputChars, durationMs: Date.now() - startedAt,
    });
  } catch (groqError) {
    // Après émission d'un morceau, on ne relance pas : cela dupliquerait le début de réponse.
    if (emitted) {
      if (onUsage) {
        try {
          const inputTokens = Math.ceil(inputChars / 3.5);
          const outputTokens = Math.ceil(outputChars / 3.5);
          await onUsage({
            usageEventId: groqUsageEventId, provider: "groq", model: GROQ_MODEL,
            inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
            inputChars, outputChars, durationMs: Date.now() - startedAt,
            status: "partial", metadata: { usageSource: "character_estimate", partial: true },
            errorCode: String(groqError?.status || groqError?.code || "STREAM_INTERRUPTED"),
          });
        } catch (usageError) {
          console.warn("[ai] impossible d'enregistrer l'usage Groq partiel :", usageError.message);
        }
      }
      throw groqError;
    }
    if (onUsage) {
      try {
        await onUsage({
          usageEventId: groqUsageEventId, provider: "groq", model: GROQ_MODEL,
          inputChars, outputChars: 0, durationMs: Date.now() - startedAt,
          status: "error", errorCode: String(groqError?.status || groqError?.code || "STREAM_FAILED"),
        });
      } catch (usageError) {
        console.warn("[ai] impossible d'enregistrer l'échec du flux Groq :", usageError.message);
      }
    }
    if (signal?.aborted || !getGeminiClient() || !isFallbackError(groqError)) throw groqError;
    console.warn("[ai] Streaming Groq indisponible avant réponse, bascule vers Gemini :", String(groqError.message).slice(0, 180));
    yield* streamGemini({ systemPrompt, messages, maxTokens, temperature, onUsage, startedAt, inputChars, signal });
  }
}
module.exports = { getGroqClient, getGeminiClient, getTextClient, completeChat, analyzeImage, streamChatText, isRateLimitError };
