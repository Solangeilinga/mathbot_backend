-- db/schema.sql — Schéma PostgreSQL pour MathBot BEPC
-- Conversion depuis le schéma MySQL d'origine.

-- ── Fonction générique pour auto-mettre à jour "updated_at" ───────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ── users ──────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id                  TEXT PRIMARY KEY,
  nom                 VARCHAR(100) NOT NULL,
  prenom              VARCHAR(100) NOT NULL,
  email               VARCHAR(255) UNIQUE NOT NULL,
  password            VARCHAR(255) NOT NULL,
  xp                  INTEGER      DEFAULT 0,
  niveau              INTEGER      DEFAULT 1,
  profil_pedagogique  TEXT         DEFAULT NULL,
  profil_updated_at   TIMESTAMP    DEFAULT NULL,
  created_at          TIMESTAMP    DEFAULT NOW(),
  updated_at          TIMESTAMP    DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Les adresses email sont uniques sans tenir compte de la casse.
-- Si des doublons historiques existent, les fusionner manuellement avant migration.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

-- ── progression ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS progression (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapitre   VARCHAR(100) NOT NULL,
  score      INTEGER DEFAULT 0,
  sessions   INTEGER DEFAULT 0,
  exercices  INTEGER DEFAULT 0,
  reussites  INTEGER DEFAULT 0,
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE (user_id, chapitre)
);

DROP TRIGGER IF EXISTS trg_progression_updated_at ON progression;
CREATE TRIGGER trg_progression_updated_at
  BEFORE UPDATE ON progression
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── conversation_history ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS conversation_history (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapitre   VARCHAR(100) NOT NULL,
  role       VARCHAR(10) NOT NULL CHECK (role IN ('user', 'assistant')),
  content    TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_conv_user_chapitre ON conversation_history (user_id, chapitre);

-- ── exercices_log ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS exercices_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapitre   VARCHAR(100) NOT NULL,
  correct    BOOLEAN NOT NULL,
  xp_gagne   INTEGER DEFAULT 0,
  verified   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE exercices_log ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;

-- ── exam_results ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS exam_results (
  id            BIGSERIAL PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapitre      VARCHAR(100) NOT NULL,
  score         INTEGER NOT NULL,
  total         INTEGER NOT NULL,
  percentage   INTEGER NOT NULL,
  temps_restant INTEGER DEFAULT 0,
  verified      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMP DEFAULT NOW()
);
ALTER TABLE exam_results ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_exam_user_chapitre ON exam_results (user_id, chapitre);

-- ── exam_subjects ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS exam_subjects (
  id         BIGSERIAL PRIMARY KEY,
  session    VARCHAR(50) NOT NULL,
  chapitre   VARCHAR(100) NOT NULL,
  sujet      TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE (session, chapitre)
);

-- ── Paiements et abonnements ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS payment_orders (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code           VARCHAR(30) NOT NULL CHECK (plan_code IN ('monthly', 'quarterly')),
  amount              INTEGER NOT NULL CHECK (amount > 0),
  currency            VARCHAR(3) NOT NULL DEFAULT 'XOF',
  provider            VARCHAR(30) NOT NULL DEFAULT 'sebpay',
  external_reference  VARCHAR(255) NOT NULL UNIQUE,
  checkout_session_id VARCHAR(255) UNIQUE,
  status              VARCHAR(20) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'paid', 'failed')),
  failure_reason      VARCHAR(500),
  created_at          TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMP NOT NULL DEFAULT NOW(),
  paid_at             TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created
  ON payment_orders (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_order_id TEXT NOT NULL UNIQUE REFERENCES payment_orders(id),
  plan_code       VARCHAR(30) NOT NULL CHECK (plan_code IN ('monthly', 'quarterly')),
  status          VARCHAR(20) NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'cancelled', 'expired')),
  starts_at       TIMESTAMP NOT NULL,
  expires_at      TIMESTAMP NOT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user_expiry
  ON subscriptions (user_id, status, expires_at DESC);


-- ── Mesure de consommation des fournisseurs IA ───────────────────────────────
-- Aucun contenu de prompt/réponse n'est stocké ici : uniquement les métriques.
CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id              BIGSERIAL PRIMARY KEY,
  user_id         TEXT REFERENCES users(id) ON DELETE SET NULL,
  feature         VARCHAR(60) NOT NULL,
  provider        VARCHAR(30) NOT NULL,
  model           VARCHAR(100) NOT NULL,
  input_tokens    INTEGER,
  output_tokens   INTEGER,
  total_tokens    INTEGER,
  input_chars     INTEGER,
  output_chars    INTEGER,
  image_count     INTEGER NOT NULL DEFAULT 0,
  duration_ms     INTEGER,
  status          VARCHAR(20) NOT NULL DEFAULT 'success'
                  CHECK (status IN ('success', 'partial', 'error')),
  error_code      VARCHAR(100),
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created ON ai_usage_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_feature_created ON ai_usage_logs (feature, created_at DESC);

-- Estimation de coût (USD) : NULL lorsque le tarif ou l'usage n'est pas connu.
ALTER TABLE ai_usage_logs
  ADD COLUMN IF NOT EXISTS estimated_cost_usd NUMERIC(18, 10);
ALTER TABLE ai_usage_logs
  ADD COLUMN IF NOT EXISTS event_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_usage_logs_event_id
  ON ai_usage_logs (event_id);

-- Migration idempotente : autoriser aussi les flux IA interrompus après émission.
ALTER TABLE ai_usage_logs
  DROP CONSTRAINT IF EXISTS ai_usage_logs_status_check;
ALTER TABLE ai_usage_logs
  ADD CONSTRAINT ai_usage_logs_status_check
  CHECK (status IN ('success', 'partial', 'error'));

-- ── Budgets IA mensuels et réservations ───────────────────────────────────────
-- 1 crédit représente AI_CREDIT_USD (défaut : 0,00001 USD).
-- Les budgets par défaut sont configurables via AI_FREE_MONTHLY_CREDITS et
-- AI_PREMIUM_MONTHLY_CREDITS. Une nouvelle ligne est créée à chaque mois UTC.
CREATE TABLE IF NOT EXISTS ai_credit_accounts (
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_start      DATE NOT NULL,
  allowance_credits BIGINT NOT NULL CHECK (allowance_credits >= 0),
  spent_credits     BIGINT NOT NULL DEFAULT 0 CHECK (spent_credits >= 0),
  reserved_credits  BIGINT NOT NULL DEFAULT 0 CHECK (reserved_credits >= 0),
  updated_at        TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, period_start)
);

CREATE TABLE IF NOT EXISTS ai_credit_reservations (
  id                UUID PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_start      DATE NOT NULL,
  feature           VARCHAR(60) NOT NULL,
  reserved_credits  BIGINT NOT NULL CHECK (reserved_credits > 0),
  actual_credits    BIGINT NOT NULL DEFAULT 0 CHECK (actual_credits >= 0),
  status            VARCHAR(20) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'settled')),
  created_at        TIMESTAMP NOT NULL DEFAULT NOW(),
  settled_at        TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_credit_reservations_pending
  ON ai_credit_reservations (created_at) WHERE status = 'pending';
-- Permet de régulariser un usage IA reçu après la fermeture prématurée de la réponse.
ALTER TABLE ai_credit_reservations
  ADD COLUMN IF NOT EXISTS settled_with_reserved BOOLEAN NOT NULL DEFAULT FALSE;
-- Bail de cinq minutes : un heartbeat le renouvelle tant que la requête IA est active.
ALTER TABLE ai_credit_reservations
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMP NOT NULL DEFAULT (NOW() + INTERVAL '5 minutes');
CREATE INDEX IF NOT EXISTS idx_ai_credit_reservations_expired_lease
  ON ai_credit_reservations (lease_expires_at)
  WHERE status = 'pending';

-- Chaque événement fournisseur ne peut régler une réservation qu'une seule fois.
CREATE TABLE IF NOT EXISTS ai_credit_usage_events (
  event_id       UUID PRIMARY KEY,
  reservation_id UUID NOT NULL REFERENCES ai_credit_reservations(id) ON DELETE CASCADE,
  credits        BIGINT NOT NULL CHECK (credits > 0),
  created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_credit_usage_events_reservation
  ON ai_credit_usage_events (reservation_id, created_at DESC);


-- QCM d'entraînement générés et corrigés côté serveur.
CREATE TABLE IF NOT EXISTS exercise_quizzes (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapitre        VARCHAR(100) NOT NULL,
  question        TEXT NOT NULL,
  options         JSONB NOT NULL,
  correct_option  CHAR(1) NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
  explanation     TEXT NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'answered', 'expired')),
  selected_option CHAR(1) CHECK (selected_option IN ('A', 'B', 'C', 'D')),
  is_correct      BOOLEAN,
  awarded_xp      INTEGER NOT NULL DEFAULT 0 CHECK (awarded_xp >= 0),
  expires_at      TIMESTAMP NOT NULL,
  answered_at     TIMESTAMP,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exercise_quizzes_user_status
  ON exercise_quizzes (user_id, status, expires_at DESC);

-- Tentatives d'examen créées et contrôlées côté serveur.
CREATE TABLE IF NOT EXISTS exam_attempts (
  id             UUID PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id     BIGINT NOT NULL REFERENCES exam_subjects(id),
  session        VARCHAR(50) NOT NULL,
  chapitre       VARCHAR(100) NOT NULL,
  sujet_snapshot TEXT NOT NULL,
  mode           VARCHAR(20) NOT NULL CHECK (mode IN ('annale', 'demo')),
  status         VARCHAR(20) NOT NULL DEFAULT 'started'
                 CHECK (status IN ('started', 'submitted', 'expired', 'cancelled')),
  awarded_xp     INTEGER NOT NULL DEFAULT 0 CHECK (awarded_xp >= 0),
  started_at     TIMESTAMP NOT NULL DEFAULT NOW(),
  expires_at     TIMESTAMP NOT NULL,
  submitted_at   TIMESTAMP,
  created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_user_status
  ON exam_attempts (user_id, status, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_subject
  ON exam_attempts (subject_id, created_at DESC);

-- Les notes peuvent comporter des demi-points ou quarts de point.
ALTER TABLE exam_results
  ALTER COLUMN score TYPE NUMERIC(5,2) USING score::NUMERIC(5,2);

-- Un seul examen blanc de démonstration par compte gratuit.
CREATE TABLE IF NOT EXISTS free_exam_demo_uses (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  exam_session VARCHAR(50) NOT NULL,
  claimed_at   TIMESTAMP NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP
);


-- ── Administration, rôles et suspension de comptes ───────────────────────────
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'student'
  CHECK (role IN ('super_admin', 'admin', 'support', 'student'));
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS account_status VARCHAR(20) NOT NULL DEFAULT 'active'
  CHECK (account_status IN ('active', 'suspended'));
CREATE INDEX IF NOT EXISTS idx_users_role_status ON users (role, account_status);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(80) NOT NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_actor ON admin_audit_logs (actor_user_id, created_at DESC);

-- Un seul compte super administrateur peut exister à la fois.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_super_admin
  ON users (role) WHERE role = 'super_admin';
