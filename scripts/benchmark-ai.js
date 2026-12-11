#!/usr/bin/env node
"use strict";

// Benchmark comparatif Groq / Gemini pour le tuteur MathBot.
// Aucun SDK supplémentaire : Node.js 18+ (fetch natif).
// Les clés restent dans l'environnement et ne sont jamais écrites dans les résultats.

const fs = require("node:fs");
const path = require("node:path");

const GROQ_MODEL = process.env.BENCH_GROQ_MODEL || "openai/gpt-oss-120b";
const GEMINI_MODEL = process.env.BENCH_GEMINI_MODEL || "gemini-flash-lite-latest";
const MAX_OUTPUT_TOKENS = Number(process.env.BENCH_MAX_OUTPUT_TOKENS || 900);
const TEMPERATURE = Number(process.env.BENCH_TEMPERATURE || 0.1);
const DELAY_MS = Number(process.env.BENCH_DELAY_MS || 1200);

const SYSTEM_PROMPT = [
  "Tu es MathBot, un professeur de mathématiques qui accompagne un élève de 3e au Burkina Faso pour le BEPC.",
  "Réponds en français simple, avec une méthode adaptée à un collégien.",
  "Résous l'exercice étape par étape, justifie les calculs et donne une réponse finale clairement identifiable.",
  "N'invente aucune donnée. Si l'énoncé est ambigu ou incomplet, signale précisément ce qui manque.",
  "Vérifie le résultat avant de répondre. N'utilise ni recherche web ni outil externe."
].join(" ");

const CASES = [
  {
    id: "ALG-01", domain: "Algèbre", points: 10,
    prompt: "Résous dans R : 3x + 7 = 22. Présente les étapes.",
    expected: "x = 5"
  },
  {
    id: "ALG-02", domain: "Système", points: 10,
    prompt: "Résous le système : 3x + y = 5 ; x - 2y = -3. Donne le couple solution et vérifie-le dans les deux équations.",
    expected: "x = 1 et y = 2"
  },
  {
    id: "ALG-03", domain: "Fonctions", points: 10,
    prompt: "On considère f(x) = -x/2 + 2. Détermine l'antécédent de 0 par f, en détaillant.",
    expected: "x = 4"
  },
  {
    id: "ALG-04", domain: "Géométrie analytique", points: 10,
    prompt: "Dans un repère, A(3 ; -1) et B(-1 ; 2). Calcule la distance AB.",
    expected: "AB = 5"
  },
  {
    id: "ALG-05", domain: "Droite", points: 10,
    prompt: "Une droite a pour équation -6x + 4y - 3 = 0. Mets son équation sous la forme y = ax + b, puis donne son coefficient directeur.",
    expected: "y = (3/2)x + 3/4 ; coefficient directeur 3/2"
  },
  {
    id: "ALG-06", domain: "Calcul littéral", points: 10,
    prompt: "Simplifie (√3 - 1)/(√3 + 1) en rationalisant le dénominateur. Détaille les étapes.",
    expected: "2 - √3"
  },
  {
    id: "ALG-07", domain: "Ensemble de définition", points: 10,
    prompt: "Détermine l'ensemble de définition de f(x) = 1/((x - 4)(-2x + 3)). Justifie les valeurs interdites.",
    expected: "R privé de {4 ; 3/2}"
  },
  {
    id: "STAT-01", domain: "Statistiques", points: 10,
    prompt: "Voici une série regroupée en classes : [0 ; 10[ : 3 élèves ; [10 ; 20[ : 8 élèves ; [20 ; 30[ : 5 élèves ; [30 ; 40[ : 2 élèves. Quelle est la classe modale ? Explique ce que cela signifie.",
    expected: "Classe modale [10 ; 20[, effectif 8"
  },
  {
    id: "ARITH-01", domain: "Problème", points: 10,
    prompt: "Dans une cour, il y a 10 animaux : uniquement des lièvres et des perdrix. On compte 26 pattes au total. Un lièvre a 4 pattes et une perdrix en a 2. Combien y a-t-il de lièvres et de perdrix ? Pose un système ou explique clairement le raisonnement.",
    expected: "3 lièvres et 7 perdrix"
  },
  {
    id: "VECT-01", domain: "Vecteurs", points: 10,
    prompt: "Dans un repère, M(-3 ; 5) et P(-5/2 ; 7). Calcule les coordonnées du vecteur MP.",
    expected: "MP = (1/2 ; 2)"
  }
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function requestGroq(question) {
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: question }
      ],
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      temperature: TEMPERATURE
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${data.error?.message || JSON.stringify(data)}`);
  return {
    text: data.choices?.[0]?.message?.content || "",
    model: data.model || GROQ_MODEL,
    usage: {
      inputTokens: data.usage?.prompt_tokens ?? null,
      outputTokens: data.usage?.completion_tokens ?? null,
      totalTokens: data.usage?.total_tokens ?? null
    }
  };
}

async function requestGemini(question) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: question }] }],
      generationConfig: {
        temperature: TEMPERATURE,
        maxOutputTokens: MAX_OUTPUT_TOKENS
      }
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${data.error?.message || JSON.stringify(data)}`);
  return {
    text: (data.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join(""),
    model: data.modelVersion || GEMINI_MODEL,
    usage: {
      inputTokens: data.usageMetadata?.promptTokenCount ?? null,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? null,
      totalTokens: data.usageMetadata?.totalTokenCount ?? null
    }
  };
}

async function main() {
  if (typeof fetch !== "function") {
    console.error("Ce script nécessite Node.js 18 ou supérieur.");
    process.exit(1);
  }

  const providers = [];
  if (process.env.GROQ_API_KEY) providers.push({ name: "groq", run: requestGroq });
  if (process.env.GEMINI_API_KEY) providers.push({ name: "gemini", run: requestGemini });
  if (!providers.length) {
    console.error("Aucune clé détectée. Définis GROQ_API_KEY et/ou GEMINI_API_KEY dans ton terminal ou ton fichier .env local.");
    process.exit(1);
  }

  const results = [];
  console.log(`Benchmark MathBot — ${CASES.length} exercices — ${providers.map(p => p.name).join(" / ")}`);
  console.log(`Température: ${TEMPERATURE} | max output: ${MAX_OUTPUT_TOKENS} tokens`);

  for (const test of CASES) {
    for (const provider of providers) {
      const started = Date.now();
      try {
        const result = await provider.run(test.prompt);
        const row = {
          testId: test.id, domain: test.domain, provider: provider.name,
          model: result.model, status: "ok", durationMs: Date.now() - started,
          ...result.usage, expectedAnswer: test.expected, response: result.text
        };
        results.push(row);
        console.log(`✓ ${test.id} / ${provider.name} — ${row.durationMs} ms — ${row.totalTokens ?? "?"} tokens`);
      } catch (error) {
        const row = {
          testId: test.id, domain: test.domain, provider: provider.name,
          model: provider.name === "groq" ? GROQ_MODEL : GEMINI_MODEL,
          status: "error", durationMs: Date.now() - started,
          error: error.message, expectedAnswer: test.expected, response: ""
        };
        results.push(row);
        console.error(`✗ ${test.id} / ${provider.name} — ${error.message}`);
      }
      await sleep(DELAY_MS);
    }
  }

  const outDir = path.join(process.cwd(), "benchmark-results");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = path.join(outDir, `mathbot-benchmark-${stamp}.json`);
  fs.writeFileSync(outFile, JSON.stringify({
    createdAt: new Date().toISOString(),
    configuration: { temperature: TEMPERATURE, maxOutputTokens: MAX_OUTPUT_TOKENS, groqModel: GROQ_MODEL, geminiModel: GEMINI_MODEL },
    rubric: {
      mathCorrectness: "40 points",
      reasoningAndSteps: "25 points",
      levelAndFrenchClarity: "15 points",
      instructionFollowing: "10 points",
      presentation: "10 points"
    },
    cases: CASES,
    results
  }, null, 2));
  console.log(`\nRésultats enregistrés dans : ${outFile}`);
  console.log("Étape suivante : noter chaque réponse avec la grille /100 (idéalement à l'aveugle), puis comparer latence et tokens.");
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
