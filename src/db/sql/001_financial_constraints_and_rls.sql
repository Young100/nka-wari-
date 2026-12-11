-- Nka Wari — Contraintes PostgreSQL natives, fonctions de calcul et politiques RLS
-- Ce script complète le schéma Drizzle pour les règles d'intégrité financière strictes.

-- 1. Contraintes CHECK : montants positifs et domaines contrôlés
ALTER TABLE transactions
  ADD CONSTRAINT chk_transactions_amount_positive CHECK (amount > 0),
  ADD CONSTRAINT chk_transactions_direction CHECK (direction IN ('CREDIT', 'DEBIT')),
  ADD CONSTRAINT chk_transactions_status CHECK (status IN ('DRAFT', 'VALIDATED')),
  ADD CONSTRAINT chk_transactions_space_type CHECK (space_type IN ('PERSONAL', 'BUSINESS'));

ALTER TABLE financial_accounts
  ADD CONSTRAINT chk_accounts_space_type CHECK (space_type IN ('PERSONAL', 'BUSINESS'));

-- 2. Trigger d'immuabilité : une transaction VALIDATED ne peut être ni modifiée ni supprimée
CREATE OR REPLACE FUNCTION fn_prevent_validated_tx_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status = 'VALIDATED' THEN
    RAISE EXCEPTION 'Les écritures validées sont immuables. Utilisez une écriture compensatoire.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_transactions_immutable_update ON transactions;
CREATE TRIGGER trg_transactions_immutable_update
  BEFORE UPDATE OR DELETE ON transactions
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_validated_tx_mutation();

-- 3. Fonction de calcul du solde d'un compte uniquement depuis les écritures VALIDATED
CREATE OR REPLACE FUNCTION fn_compute_account_balance(p_account_id INTEGER)
RETURNS NUMERIC(18, 2) AS $$
  SELECT COALESCE(
    SUM(
      CASE
        WHEN direction = 'CREDIT' THEN amount
        WHEN direction = 'DEBIT' THEN -amount
        ELSE 0
      END
    ),
    0.00
  )::NUMERIC(18, 2)
  FROM transactions
  WHERE account_id = p_account_id
    AND status = 'VALIDATED';
$$ LANGUAGE sql STABLE;

-- 4. Politiques Row-Level Security (RLS) pour isolation par utilisateur et espace
ALTER TABLE personal_spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;

-- Exemple de politique basée sur la variable de session applicative app.current_user_id
CREATE POLICY personal_spaces_owner_policy ON personal_spaces
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::INTEGER);

CREATE POLICY business_spaces_owner_policy ON business_spaces
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::INTEGER);

CREATE POLICY financial_accounts_owner_policy ON financial_accounts
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::INTEGER);

CREATE POLICY transactions_owner_policy ON transactions
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::INTEGER);
