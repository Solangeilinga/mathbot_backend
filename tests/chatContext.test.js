const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_CHAT_INPUT_CHARS,
  MAX_CHAT_SYSTEM_PROMPT_CHARS,
  fitChatContext,
} = require("../lib/chatContext");

test("chat context never exceeds the reservation envelope", () => {
  const history = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: `message-${index}-` + "x".repeat(6000),
  }));
  const latest = { role: "user", content: "Question actuelle" };
  const fitted = fitChatContext({
    systemPrompt: "Instructions système " + "s".repeat(35000),
    messages: [...history, latest],
  });

  assert.ok(fitted.inputChars <= MAX_CHAT_INPUT_CHARS);
  assert.equal(fitted.inputChars, fitted.systemPrompt.length
    + fitted.messages.reduce((sum, message) => sum + message.content.length, 0));
  assert.equal(fitted.messages.at(-1).content, latest.content);
  assert.ok(fitted.systemPrompt.length <= MAX_CHAT_SYSTEM_PROMPT_CHARS);
});

test("chat context keeps recent history before older messages", () => {
  const messages = [
    { role: "user", content: "oldest-" + "a".repeat(50000) },
    { role: "assistant", content: "middle-" + "b".repeat(70000) },
    { role: "user", content: "recent question" },
    { role: "assistant", content: "recent answer" },
    { role: "user", content: "new question" },
  ];
  const fitted = fitChatContext({ systemPrompt: "system", messages });

  assert.equal(fitted.messages.at(-1).content, "new question");
  assert.ok(fitted.messages.some((message) => message.content.includes("recent answer")));
  assert.ok(!fitted.messages.some((message) => message.content.startsWith("oldest-")));
  assert.ok(fitted.inputChars <= MAX_CHAT_INPUT_CHARS);
});

test("chat context preserves short prompts and complete history unchanged", () => {
  const messages = [
    { role: "user", content: "Bonjour" },
    { role: "assistant", content: "Bonjour ! Comment puis-je aider ?" },
    { role: "user", content: "Explique-moi les fractions." },
  ];
  const fitted = fitChatContext({ systemPrompt: "Tu es MathBot.", messages });

  assert.equal(fitted.systemPrompt, "Tu es MathBot.");
  assert.deepEqual(fitted.messages, messages);
});

test("chat context respects a smaller request-specific reservation", () => {
  const fitted = fitChatContext({
    systemPrompt: "system-" + "s".repeat(300),
    messages: [
      { role: "assistant", content: "history-" + "h".repeat(500) },
      { role: "user", content: "current question" },
    ],
    maxInputChars: 200,
  });

  assert.ok(fitted.inputChars <= 200);
  assert.equal(fitted.messages.at(-1).content, "current question");
});
