# Règles d'accès Gratuit / Premium

Cette note décrit les contrôles actuellement ajoutés côté serveur. Les règles d'accès ne reposent pas uniquement sur l'affichage du frontend.

## Annales du BEPC

- Un compte Gratuit ne voit et ne peut charger que la session la plus récente présente dans `exam_subjects`.
- Un compte Premium peut charger toutes les sessions disponibles.
- La session la plus récente est déterminée à partir de l'année la plus élevée trouvée dans le libellé (y compris les libellés de type `2023-2024`).
- Les routes concernées sont `GET /api/subject/sessions`, `GET /api/subject/:session` et `GET /api/subject/:session/:chapitre`.

## Simulation d'examen

- Le mode Annales est un entraînement sans chronomètre ; les restrictions de session ci-dessus s'appliquent.
- Le mode Examen blanc est chronométré.
- Un compte Gratuit peut démarrer une seule démonstration sur la session la plus récente.
- La réservation est créée dans `free_exam_demo_uses`. Une démonstration commencée mais non soumise peut être reprise ; elle est consommée à la soumission, même si la correction IA échoue.
- Les tentatives suivantes sont refusées côté serveur avec `FREE_DEMO_ALREADY_USED`.
- Un compte Premium peut lancer les simulations sans consommer le quota Gratuit.
- Routes : `POST /api/exam/demo/start`, `POST /api/exam/demo/complete` et `POST /api/exam/results`.

## Historique du tuteur

- Les données historiques restent conservées en base.
- En Gratuit, l'API renvoie les 20 derniers messages d'un chapitre, soit jusqu'à 10 échanges élève/tuteur.
- En Premium, l'API renvoie tout l'historique du chapitre.
- Aucun historique ancien n'est supprimé à l'expiration d'un abonnement.

## À vérifier avant la production

- Appliquer `db/schema.sql` sur la base cible, notamment la table `free_exam_demo_uses`.
- Tester avec deux comptes distincts : un Gratuit et un Premium.
- Vérifier le comportement après expiration d'un abonnement.
- Confirmer que les libellés de sessions en base permettent bien d'identifier l'année la plus récente.
- Le contrôle de session et le quota de démonstration sont côté backend ; l'interface ne fait qu'afficher les sessions autorisées.
