# Paiements SebPay — MathBot

## Formules configurées

- Mensuel : 1 500 XOF, durée d'un mois.
- Trimestriel : 3 500 XOF, durée de trois mois.

Les prix sont définis côté serveur dans \`controllers/billingController.js\`. Le navigateur ne peut pas choisir le montant.

## Variables d'environnement backend

Ajouter dans l'environnement du serveur (ne jamais les mettre dans le frontend) :

\`\`\`env
SEBPAY_PUBLIC_KEY=pk_test_...
SEBPAY_SECRET_KEY=sk_test_...
SEBPAY_WEBHOOK_SECRET=whsec_...
SEBPAY_API_BASE_URL=https://newapi.sebpay.bj/api/v1
FRONTEND_URL=https://adresse-du-frontend
BACKEND_PUBLIC_URL=https://adresse-publique-du-backend
\`\`\`

Pour les tests, utiliser les clés sandbox SebPay (\`pk_test_\`). Les clés live ne doivent être ajoutées qu'après validation complète du parcours.

## Initialisation de la base

Exécuter \`npm run db:init\` après déploiement de cette branche. Le schéma ajoute les tables \`payment_orders\` et \`subscriptions\` sans supprimer les données existantes.

## Parcours

1. L'utilisateur authentifié choisit une formule.
2. Le backend crée une commande locale avec un montant fixé côté serveur.
3. Le backend crée une session de checkout hébergé SebPay.
4. Le frontend redirige vers \`checkout_url\`.
5. Au retour, le frontend appelle \`POST /api/billing/confirm\`.
6. Le backend relit la session auprès de SebPay et n'active l'abonnement que si \`transaction_status = approved\`.
7. Le webhook signé sert de confirmation asynchrone complémentaire. La commande est traitée de façon idempotente.

## Routes

- \`GET /api/billing/plans\` : formules publiques.
- \`GET /api/billing/me\` : abonnement et dernières commandes de l'utilisateur.
- \`POST /api/billing/checkout\` : crée une session de paiement (JWT requis).
- \`POST /api/billing/confirm\` : confirme le checkout de l'utilisateur (JWT requis).
- \`POST /api/billing/webhook\` : callback SebPay signé.

## Vérifications avant production

- Confirmer auprès de SebPay que le checkout Burkina Faso est effectivement ouvert sur le compte marchand.
- Tester avec une clé sandbox et un numéro de test fourni par SebPay.
- Vérifier la réception des webhooks HTTPS et le secret \`whsec_\`.
- Vérifier les scénarios rejet, paiement en attente, webhook renvoyé, retour utilisateur répété et expiration de session.
- N'activer aucune fonctionnalité Premium payante avant d'avoir défini précisément ce qui reste gratuit et ce qui est réservé aux abonnés.
- Les frais de collecte et de reversement doivent être pris en compte dans le calcul de marge.

## Point de vigilance : disponibilité au Burkina Faso

Au moment de l'intégration, la page SebPay des pays pris en charge affiche le Burkina Faso comme « Coming Soon », alors que la page des opérateurs liste Moov Money Burkina comme « Active ». Ces deux indications publiques ne sont pas cohérentes. Ne pas activer les clés live avant confirmation écrite de SebPay et un paiement sandbox concluant avec un numéro de test burkinabè.
