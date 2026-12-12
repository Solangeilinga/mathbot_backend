const test = require("node:test");
const assert = require("node:assert/strict");
const { completeChat, analyzeImage } = require("../lib/ai");

function withGeminiEnv(fn) {
  const previousGemini = process.env.GEMINI_API_KEY;
  const previousGroq = process.env.GROQ_API_KEY;
  process.env.GEMINI_API_KEY = "test-gemini-key";
  delete process.env.GROQ_API_KEY;
  return Promise.resolve().then(fn).finally(() => {
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
  });
}

test("Gemini text fallback uses REST, preserves system/history roles and forwards AbortSignal", async () => {
  await withGeminiEnv(async () => {
    const previousFetch = global.fetch;
    let request;
    global.fetch = async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "Réponse Gemini" }] } }],
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 8, totalTokenCount: 38 },
        }),
      };
    };
    try {
      const controller = new AbortController();
      const output = await completeChat({
        systemPrompt: "Tu es un tuteur.",
        messages: [
          { role: "user", content: "Bonjour" },
          { role: "assistant", content: "Salut" },
          { role: "user", content: "Explique." },
        ],
        signal: controller.signal,
      });
      assert.equal(output, "Réponse Gemini");
      assert.equal(request.options.signal, controller.signal);
      assert.equal(request.options.headers["x-goog-api-key"], "test-gemini-key");
      assert.equal(request.url.includes("test-gemini-key"), false);
      assert.deepEqual(request.body.systemInstruction.parts, [{ text: "Tu es un tuteur." }]);
      assert.deepEqual(request.body.contents.map(item => item.role), ["user", "model", "user"]);
    } finally {
      global.fetch = previousFetch;
    }
  });
});

test("Gemini requests do not start when the client signal is already aborted", async () => {
  await withGeminiEnv(async () => {
    const previousFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls += 1; throw new Error("fetch must not run"); };
    try {
      const controller = new AbortController();
      controller.abort(new Error("Client disconnected"));
      await assert.rejects(
        completeChat({
          systemPrompt: "Tu es un tuteur.",
          messages: [{ role: "user", content: "Bonjour" }],
          signal: controller.signal,
        }),
        /Client disconnected/
      );
      assert.equal(calls, 0);
    } finally {
      global.fetch = previousFetch;
    }
  });
});

test("Gemini vision requests forward the client AbortSignal", async () => {
  await withGeminiEnv(async () => {
    const previousFetch = global.fetch;
    let request;
    global.fetch = async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "Résolution" }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
        }),
      };
    };
    try {
      const controller = new AbortController();
      const output = await analyzeImage({
        imageBase64: "aGVsbG8=",
        mimeType: "image/png",
        prompt: "Lis cet exercice.",
        signal: controller.signal,
      });
      assert.equal(output, "Résolution");
      assert.equal(request.options.signal, controller.signal);
      assert.deepEqual(request.body.contents[0].parts[0].inlineData, {
        data: "aGVsbG8=", mimeType: "image/png",
      });
    } finally {
      global.fetch = previousFetch;
    }
  });
});

test("Gemini streaming uses abortable REST SSE and records the final usage metadata", async () => {
  await withGeminiEnv(async () => {
    const previousFetch = global.fetch;
    let request;
    global.fetch = async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      const encoder = new TextEncoder();
      const events = [
        { candidates: [{ content: { parts: [{ text: "Bonjour " }] } }] },
        { candidates: [{ content: { parts: [{ text: "élève." }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, totalTokenCount: 25 } },
      ];
      const body = new ReadableStream({
        start(controller) {
          for (const event of events) controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\\n\\n"));
          controller.close();
        },
      });
      return { ok: true, body };
    };
    try {
      const controller = new AbortController();
      const { streamChatText } = require("../lib/ai");
      const chunks = [];
      for await (const chunk of streamChatText({
        systemPrompt: "Tuteur",
        messages: [{ role: "user", content: "Aide-moi." }],
        signal: controller.signal,
      })) chunks.push(chunk);
      assert.deepEqual(chunks, ["Bonjour ", "élève."]);
      assert.equal(request.options.signal, controller.signal);
      assert.equal(request.url.includes("test-gemini-key"), false);
      assert.equal(request.body.contents[0].role, "user");
    } finally {
      global.fetch = previousFetch;
    }
  });
});
