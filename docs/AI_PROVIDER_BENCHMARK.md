# Benchmark IA MathBot — BEPC

## Objectif

Comparer les modèles texte actuellement configurés dans MathBot, sans modifier l'architecture :
- Groq : `openai/gpt-oss-120b` (modèle déclaré dans `lib/ai.js`)
- Gemini : `gemini-flash-lite-latest` (modèle déclaré dans `lib/ai.js`)

Le test utilise exactement les mêmes 10 énoncés, le même prompt pédagogique, une température basse et une limite de sortie identique. Il n'utilise ni RAG, ni historique, ni image : cette première phase isole la qualité du modèle texte.

## Lancer le benchmark

Prérequis : Node.js 18 ou supérieur.

Depuis la racine du backend, configure localement les clés (ne les colle jamais dans GitHub ou dans une conversation) :

```bash
export GROQ_API_KEY="ta-cle-groq"
export GEMINI_API_KEY="ta-cle-gemini"
node scripts/benchmark-ai.js
```

Tu peux tester un seul fournisseur en ne définissant que sa clé. Le script ne lit pas automatiquement le fichier `.env` : si tu utilises déjà dotenv dans ton terminal, charge-le avant la commande, ou exporte les variables comme ci-dessus.

Options facultatives :

```bash
BENCH_GROQ_MODEL="openai/gpt-oss-120b" \
BENCH_GEMINI_MODEL="gemini-flash-lite-latest" \
BENCH_TEMPERATURE=0.1 \
BENCH_MAX_OUTPUT_TOKENS=900 \
node scripts/benchmark-ai.js
```

Le script appelle les API directement avec `fetch`, conserve les réponses complètes, les erreurs, la latence et les tokens déclarés par chaque fournisseur. Les clés ne sont jamais enregistrées dans le fichier de résultats. Les résultats sont créés dans `benchmark-results/` (à ne pas committer).

## Grille de notation manuelle (/100)

| Critère | Points | Ce qu'on vérifie |
|---|---:|---|
| Exactitude mathématique | 40 | Résultat juste, calculs sans erreur |
| Raisonnement | 25 | Étapes cohérentes, justification et vérification |
| Niveau BEPC et clarté | 15 | Français simple, explication compréhensible en 3e |
| Respect de la consigne | 10 | Toutes les demandes de l'énoncé sont traitées |
| Présentation | 10 | Réponse structurée, résultat final visible |

Pour éviter le biais, masquer le nom du fournisseur pendant la correction si possible. Noter chaque réponse indépendamment, puis calculer la moyenne par modèle. Ne pas laisser le modèle s'auto-noter.

## Exercices couverts

Algèbre, système, fonctions, géométrie analytique, équation de droite, rationalisation, ensemble de définition, statistiques, problème à mise en équation et vecteurs.

## Limites

- Ce benchmark ne mesure pas l'analyse de photos, le RAG, le streaming ni la qualité des réponses avec l'historique MathBot.
- Les appels API réels ne sont pas exécutés depuis l'environnement ChatGPT : ils doivent être lancés dans l'environnement où les clés sont configurées.
- Les tarifs doivent être calculés à partir des modèles réellement retournés et des grilles tarifaires en vigueur au moment du test. Les tokens seuls ne suffisent pas à comparer le coût.
- Une réponse correcte sur ces 10 exercices ne garantit pas l'absence d'erreurs sur l'ensemble des annales. Ajouter ensuite des exercices réels vérifiés du corpus BEPC.
