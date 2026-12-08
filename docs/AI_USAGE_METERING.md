# Mesure de consommation IA MathBot

Cette première version enregistre les métriques techniques des appels aux fournisseurs IA. Elle ne calcule volontairement pas encore les coûts en FCFA et ne débite aucun crédit.

## Mise en place

Après fusion de la branche et avant d'utiliser la nouvelle télémétrie, appliquer le schéma :

```bash
npm run db:init
```

Cela crée la table `ai_usage_logs`. Aucun prompt, message d'élève, réponse générée, image ou contenu personnel n'est copié dans cette table.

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

## Limites connues de cette première version

- Les réponses Groq et Gemini enregistrent les tokens lorsque le fournisseur renvoie les métadonnées d'utilisation. Pour Groq en streaming, le flux demande explicitement le bloc final d'utilisation.
- Les appels d'embedding enregistrent les tokens si l'API Gemini fournit cette information dans sa réponse.
- Les appels TTS sont suivis en caractères et en octets audio, car leur facturation ne se résume pas aux tokens texte habituels.
- Les appels échoués ne sont pas encore tous enregistrés. Les coûts unitaires doivent être ajoutés après vérification des tarifs officiels des modèles réellement utilisés.
- Cette télémétrie est une mesure d'observation, pas encore un système de crédits : aucun plafond, débit ou blocage Premium/Gratuit n'est appliqué ici.

La prochaine étape sera d'exporter quelques jours d'utilisation réelle, de rapprocher les volumes des factures fournisseurs, puis de calculer le coût moyen par fonctionnalité et les budgets de crédits.
