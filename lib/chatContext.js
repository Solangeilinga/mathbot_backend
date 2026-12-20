// lib/chatContext.js — borne stricte du contexte envoyé au tuteur IA.
const MAX_CHAT_INPUT_CHARS = 80000;
const MAX_CHAT_SYSTEM_PROMPT_CHARS = 30000;
const TRUNCATION_MARKER = "\n[… contenu ancien tronqué pour respecter la limite de contexte …]\n";

function truncateMiddle(value, limit) {
  const text = String(value || "");
  if (text.length <= limit) return text;
  if (limit <= TRUNCATION_MARKER.length) return text.slice(0, limit);
  const available = limit - TRUNCATION_MARKER.length;
  const headLength = Math.ceil(available * 0.7);
  const tailLength = available - headLength;
  return text.slice(0, headLength) + TRUNCATION_MARKER + (tailLength ? text.slice(-tailLength) : "");
}

function fitChatContext({ systemPrompt, messages, maxInputChars = MAX_CHAT_INPUT_CHARS }) {
  if (!Number.isSafeInteger(maxInputChars) || maxInputChars <= 0) {
    throw new TypeError("La limite de contexte doit être un entier positif.");
  }
  const normalizedMessages = Array.isArray(messages)
    ? messages.map((message) => ({
        role: message?.role === "assistant" ? "assistant" : "user",
        content: String(message?.content || ""),
      }))
    : [];
  const latestMessage = normalizedMessages.pop() || { role: "user", content: "" };
  if (latestMessage.content.length > maxInputChars) {
    throw new RangeError("Le dernier message dépasse la limite totale du contexte.");
  }

  const systemLimit = Math.min(
    MAX_CHAT_SYSTEM_PROMPT_CHARS,
    maxInputChars - latestMessage.content.length
  );
  const boundedSystemPrompt = truncateMiddle(systemPrompt, systemLimit);
  let remaining = maxInputChars - boundedSystemPrompt.length - latestMessage.content.length;
  const retainedHistory = [];

  // Conserver en priorité les échanges les plus récents, sans changer leur ordre.
  for (let index = normalizedMessages.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const message = normalizedMessages[index];
    if (message.content.length <= remaining) {
      retainedHistory.push(message);
      remaining -= message.content.length;
      continue;
    }
    if (remaining > TRUNCATION_MARKER.length) {
      const contentLimit = remaining - TRUNCATION_MARKER.length;
      retainedHistory.push({
        ...message,
        content: TRUNCATION_MARKER + message.content.slice(-contentLimit),
      });
      remaining = 0;
    }
    break;
  }

  retainedHistory.reverse();
  const boundedMessages = [...retainedHistory, latestMessage];
  const inputChars = boundedSystemPrompt.length
    + boundedMessages.reduce((total, message) => total + message.content.length, 0);

  return {
    systemPrompt: boundedSystemPrompt,
    messages: boundedMessages,
    inputChars,
  };
}

module.exports = {
  MAX_CHAT_INPUT_CHARS,
  MAX_CHAT_SYSTEM_PROMPT_CHARS,
  fitChatContext,
};
