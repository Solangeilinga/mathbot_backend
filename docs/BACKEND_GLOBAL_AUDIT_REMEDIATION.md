# Remédiation de l'audit global du backend MathBot

Branche : `fix/backend-global-audit`, basée sur `feature/ai-usage-metering`.

## Corrections appliquées dans cette branche

- La correction d'une annale vérifie désormais que le sujet correspond à un sujet stocké et applique les droits Free/Premium selon sa session.
- Les résultats d'examen envoyés par le navigateur sont enregistrés avec `verified = false`. Ils ne déclenchent plus d'XP ni de mise à jour des statistiques certifiées.
- Le endpoint de progression n'accorde plus d'XP et ne considère plus le booléen `correct` envoyé par le navigateur comme une preuve. Il enregistre uniquement une tentative non vérifiée.
- Ajout du champ `verified` aux tables `exam_results` et `exercices_log`, avec migration idempotente.
- Les statistiques d'examen ne comptent que les résultats vérifiés.
- La correction des annales réserve une enveloppe d'entrée correspondant au sujet et aux réponses.
- Le chat réserve une enveloppe plus large pour prendre en compte le contexte de conversation et le prompt système.
- Les appels TTS sont limités en taille de texte et leur réservation tient compte du maximum réellement synthétisé.
- Les clés Gemini des embeddings ne sont plus placées dans l'URL ; un timeout réseau est ajouté.
- Le corps HTTP brut n'est conservé que pour le webhook SebPay.
- Le mot de passe minimum passe à 8 caractères et le limiteur d'authentification est resserré.
- L'activation d'un abonnement verrouille aussi la ligne utilisateur pour sérialiser les paiements simultanés et vérifier la session checkout associée.

## Limites qui nécessitent une étape complémentaire

1. **XP et examens vérifiés** : le frontend envoie actuellement des résultats calculés côté client. Pour réactiver les XP et les statistiques officielles, il faut faire évoluer le parcours pour que le backend crée une tentative, conserve les questions/réponses attendues et calcule lui-même le résultat. Les résultats actuels restent consultables dans l'historique avec `verified = false`.
2. **Email unique sans casse** : l'index unique sur `LOWER(email)` bloque les doublons futurs. Si la base existante contient déjà des doublons qui ne diffèrent que par la casse, la migration échouera volontairement ; il faudra les examiner et les résoudre sans supprimer de compte automatiquement.
3. **SebPay** : le code ne peut pas valider le format exact des signatures, les statuts et les champs de session sans documentation contractuelle actuelle et un test sandbox du compte marchand.
4. **Rate limiting multi-instance** : le limiteur intégré reste en mémoire. Un store Redis partagé doit être configuré si plusieurs instances du backend sont déployées.
5. **Données personnelles** : la politique de conservation/suppression et les conditions fournisseurs doivent être définies avant l'ouverture publique.

## Validation

La CI GitHub doit être exécutée sur cette branche/PR. Aucun schéma n'a été appliqué à une base réelle, aucun paiement n'a été effectué et aucun déploiement n'a été lancé.
