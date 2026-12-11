# Tentatives d'examen validées côté serveur

## Parcours

1. Le frontend charge un sujet par session et chapitre.
2. Il appelle `POST /api/exam/attempts` avec l'identifiant du sujet et le mode (`annale` ou `demo`).
3. Le backend vérifie l'existence du sujet, l'accès Free/Premium et, pour la démonstration gratuite, l'unicité du compte.
4. Le backend crée une ligne `exam_attempts` et conserve une copie du sujet (`sujet_snapshot`). La tentative expire après 2 heures en mode démo ou 4 heures en mode annale.
5. Le frontend soumet les réponses à `POST /api/exam/attempts/:attemptId/submit`. Il n'envoie aucun score.
6. Le backend vérifie la propriété, le statut et l'expiration de la tentative, puis demande la correction IA avec le sujet stocké.
7. La note est extraite et contrôlée côté serveur. Dans une transaction, le backend enregistre le résultat comme `verified = true`, met à jour la progression et attribue les XP.
8. La tentative passe à `submitted`. Une seconde soumission ne peut pas réattribuer les XP.

## Récompenses

Les règles historiques sont conservées :
- Première tentative vérifiée d'un chapitre : 50 XP si le score atteint 60 %, sinon 25 XP.
- Tentatives vérifiées suivantes : 10 XP si le score atteint 60 %, sinon 5 XP.
- Le bonus de première tentative est sérialisé par utilisateur et chapitre avec un verrou transactionnel.

## Sens du champ verified

`verified = true` signifie que le résultat a été généré par le backend à partir d'une tentative serveur et d'une correction IA. Cela ne signifie pas qu'un barème déterministe ou une correction humaine a été appliqué. Les notes peuvent être indicatives lorsque le sujet est incomplet, contient des figures ou ne fournit pas de barème précis.

## Limites temporaires

- L'ancien endpoint `POST /api/exam/results` renvoie désormais HTTP 410 : le navigateur ne peut plus enregistrer directement une note.
- Les QCM du chat et les exercices issus de l'analyseur ne donnent temporairement plus d'XP. Leur correction est encore déterminée côté navigateur ; ils doivent passer par un mécanisme serveur dédié avant de réactiver les récompenses.
- Les anciens résultats non vérifiés restent en base, mais ne sont pas inclus dans l'historique officiel ni dans les statistiques.
- Le déploiement nécessite l'application de `db/schema.sql` sur la base cible avant d'activer le nouveau frontend.

## Validation à faire avant production

- Tester la migration sur une copie de la base existante.
- Tester les tentatives Free et Premium, les expirations et les doubles soumissions.
- Tester la démo gratuite avec plusieurs requêtes simultanées.
- Tester les erreurs fournisseur IA et la régularisation des crédits.
- Faire un test fonctionnel dans le navigateur sur ordinateur et mobile.


## QCM d'entraînement vérifiés

Le tuteur et l'analyseur peuvent proposer un QCM dédié, créé avec `POST /api/exercise/quiz`.

- Le serveur génère la question, les quatre options, la bonne réponse et l'explication.
- Seules la question et les options sont renvoyées au navigateur ; la réponse correcte et l'explication restent en base jusqu'à la soumission.
- La question est liée au compte et au chapitre, et expire après deux heures.
- `POST /api/exercise/quiz/:quizId/answer` verrouille la ligne en transaction, vérifie l'utilisateur, l'expiration et le statut.
- Une bonne réponse rapporte 20 XP ; une mauvaise réponse rapporte 5 XP pour encourager l'effort.
- Le journal `exercices_log` est marqué `verified = true` uniquement pour cette correction serveur.
- La progression, le journal et le total XP sont mis à jour dans la même transaction.

Le QCM est généré et sa clé de réponse est conservée côté serveur, mais la génération et la correction reposent encore sur un modèle IA. `verified` signifie donc que la réponse soumise a été comparée à la clé stockée par le serveur ; cela ne garantit pas qu'un enseignant humain a validé la question ou que le modèle n'a commis aucune erreur mathématique.

Les QCM créés directement dans le texte libre du chat ou dans l'ancienne section d'entraînement de l'analyseur ne sont pas récompensés. Les XP ne sont attribués que via le nouveau flux dédié.
