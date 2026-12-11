# Mesure de consommation IA MathBot

Cette version enregistre les métriques techniques, estime les coûts tarifés et applique un budget de crédits IA mensuel côté serveur. Les crédits sont réservés avant l'appel, puis régularisés à partir des tokens renvoyés par le fournisseur. Les opérations non tarifées (notamment TTS et embeddings) utilisent une petite consommation forfaitaire provisoire, explicitement à revoir après rapprochement avec les factures.

## Mise en place

Après fusion de la branche et avant d'utiliser la nouvelle télémétrie, appliquer le schéma :

```bash
npm run db:init
```

Cela crée les tables `ai_usage_logs`, `ai_credit_accounts` et `ai_credit_reservations`. Aucun prompt, message d'élève, réponse générée, image ou contenu personnel n'est copié dans ces tables.

## Opérations suivies

- `chat_message` : conversation MathBot en streaming.
- `exercise_text_correction` : correction d'un exercice envoyé en texte.
- `exercise_photo_analysis` : analyse d'une photo avec Gemini Vision.
- `annales_correction` : correction d'une annale complète.
- `pedagogical_profile` : génération du profil pédagogique Premium.
- `rag_embedding` : embedding Gemini utilisé pour rechercher des exercices similaires.
- `text_to_speech` : synthèse vocale ElevenLabs ou Gemini, mesurée en caractères et taille audio.

Les messages de bienvenue sont désormais construits à partir de modèles de texte locaux : ils ne déclenchent plus d'appel IA. La recherche RAG n'est lancée dans le chat que lorsque le message concerne explicitement un exercice, un QCM, une annale ou un entraînement.

Le profil pédagogique est réservé aux abonnés disposant d'un abonnement actif et sa génération est limitée à une fois tous les sept jours. Les anciens profils ne sont plus injectés dans les réponses des comptes gratuits.

## Consulter les volumes

Consommation par fonctionnalité et modèle :

```sql
SELECT
  feature,
  provider,
  model,
  COUNT(*) AS calls,
  SUM(input_tokens) AS input_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(total_tokens) AS total_tokens,
  SUM(image_count) AS images,
  SUM(input_chars) AS input_characters,
  ROUND(AVG(duration_ms)) AS average_duration_ms
FROM ai_usage_logs
WHERE status = 'success'
GROUP BY feature, provider, model
ORDER BY feature, provider, model;
```

Consommation quotidienne :

```sql
SELECT
  DATE(created_at) AS day,
  provider,
  model,
  COUNT(*) AS calls,
  SUM(total_tokens) AS tokens,
  SUM(image_count) AS images,
  SUM(input_chars) AS input_characters
FROM ai_usage_logs
WHERE status = 'success'
GROUP BY DATE(created_at), provider, model
ORDER BY day DESC, provider, model;
```

Consommation par utilisateur :

```sql
SELECT
  user_id,
  COUNT(*) AS calls,
  SUM(total_tokens) AS tokens,
  SUM(image_count) AS images,
  SUM(input_chars) AS input_characters
FROM ai_usage_logs
WHERE status = 'success'
GROUP BY user_id
ORDER BY tokens DESC NULLS LAST;
```

## Estimation des coûts

La télémétrie enregistre désormais `estimated_cost_usd` lorsque le fournisseur renvoie les tokens et qu'un tarif est défini dans `lib/aiPricing.js`.

Tarifs de référence utilisés pour cette estimation (USD / million de tokens) :

| Fournisseur / modèle | Entrée | Sortie |
|---|---:|---:|
| Groq `openai/gpt-oss-120b` | 0,33 $ | 0,71 $ |
| Gemini `gemini-flash-lite-latest` | 0,25 $ | 1,50 $ |
| Gemini `gemini-3.1-flash-lite` | 0,25 $ | 1,50 $ |

Pour Gemini, le tarif du palier payant est utilisé par prudence. Le palier gratuit éventuel dépend du compte, des quotas et des conditions du fournisseur ; il ne doit pas être considéré comme un coût nul garanti. Les tarifs sont versionnés dans les métadonnées de chaque ligne.

Les embeddings et la synthèse vocale restent sans estimation monétaire tant que leur tarification exacte et leur unité de facturation ne sont pas confirmées. Les lignes concernées conservent donc `estimated_cost_usd = NULL` : aucun coût n'est inventé. Il s'agit d'une estimation, pas d'une facture fournisseur.

Coût estimé par fonctionnalité et par mois :

```sql
SELECT
  DATE_TRUNC('month', created_at) AS month,
  feature,
  provider,
  model,
  COUNT(*) AS calls,
  SUM(estimated_cost_usd) AS estimated_cost_usd,
  COUNT(*) FILTER (WHERE estimated_cost_usd IS NULL) AS unpriced_calls
FROM ai_usage_logs
WHERE status = 'success'
GROUP BY 1, 2, 3, 4
ORDER BY 1 DESC, estimated_cost_usd DESC NULLS LAST;
```

## Crédits mensuels Free / Premium

Un crédit représente par défaut 0,00001 USD d'estimation de coût. Les valeurs de départ sont volontairement prudentes et configurables par variables d'environnement :

| Paramètre | Valeur par défaut | Équivalent indicatif |
|---|---:|---:|
| `AI_CREDIT_USD` | 0,00001 $ / crédit | 100 000 crédits = 1 $ |
| `AI_FREE_MONTHLY_CREDITS` | 3 000 | 0,03 $ / mois |
| `AI_PREMIUM_MONTHLY_CREDITS` | 25 000 | 0,25 $ / mois |

Ces plafonds sont des paramètres de lancement, pas une validation de marge définitive. Ils doivent être rapprochés des factures réelles, des frais SebPay, de l'hébergement et des autres coûts avant ouverture publique. Ils peuvent être ajustés sans modifier le code.

Le mois de consommation est calculé en UTC. Les crédits non utilisés ne sont pas reportés. Le budget Premium s'applique aussi aux abonnements trimestriels et se renouvelle chaque mois. Les requêtes IA réservent une enveloppe avant exécution ; à la fin, les tokens disponibles régularisent la consommation. En cas d'interruption de la connexion, la réservation est débitée pour éviter les abus par annulation.

Les routes de chat, correction d'exercice, correction d'annale, profil pédagogique et TTS sont protégées par le middleware de crédits. L'analyse de photo et le profil pédagogique restent réservés au Premium côté serveur. Le solde est exposé dans `GET /api/billing/me`, propriété `credits`.

Consulter les soldes du mois courant :

```sql
SELECT user_id, period_start, allowance_credits, spent_credits, reserved_credits,
       GREATEST(0, allowance_credits - spent_credits - reserved_credits) AS remaining_credits
FROM ai_credit_accounts
WHERE period_start = DATE_TRUNC('month', NOW() AT TIME ZONE 'UTC')::date
ORDER BY spent_credits DESC;
```

Suivre les réservations encore ouvertes :

```sql
SELECT id, user_id, feature, reserved_credits, actual_credits, created_at
FROM ai_credit_reservations
WHERE status = 'pending'
ORDER BY created_at;
```

Aucun crédit n'est débité pour les fonctionnalités purement pédagogiques qui n'appellent pas l'IA (cours, lecture des annales, historique et progression).

## Limites connues de cette première version

- Les réponses Groq et Gemini enregistrent les tokens lorsque le fournisseur renvoie les métadonnées d'utilisation. Pour Groq en streaming, le flux demande explicitement le bloc final d'utilisation.
- Les appels d'embedding enregistrent les tokens si l'API Gemini fournit cette information dans sa réponse.
- Les appels TTS sont suivis en caractères et en octets audio, car leur facturation ne se résume pas aux tokens texte habituels.
- Les appels échoués ne sont pas encore tous enregistrés. Les coûts unitaires doivent être ajoutés après vérification des tarifs officiels des modèles réellement utilisés.
- Les plafonds de crédits sont des budgets en équivalent USD, pas encore des quotas validés par une période d'exploitation réelle.
- Les coûts de TTS et d'embeddings ne sont pas connus précisément : les crédits forfaitaires provisoires évitent de les laisser gratuits, mais ne remplacent pas une tarification officielle.
- Les opérations RAG et génération de profil déclenchées en arrière-plan doivent rester surveillées ; les réservations sont agrégées à l'opération concernée.
- La migration doit être appliquée sur la base cible avant le déploiement des routes qui débitent les crédits.

La prochaine étape sera d'exporter quelques jours d'utilisation réelle, de rapprocher les volumes des factures fournisseurs, puis de calculer le coût moyen par fonctionnalité et les budgets de crédits.
