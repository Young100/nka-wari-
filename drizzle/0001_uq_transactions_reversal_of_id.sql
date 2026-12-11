-- Migration Drizzle préparée (NON EXÉCUTÉE automatiquement — en attente de validation)
-- Prérequis vérifié avant rédaction : 0 doublon sur transactions.reversal_of_id dans la base active.
-- Objectif : garantir au niveau PostgreSQL l'unicité d'une compensation par écriture d'origine,
-- indépendamment du niveau d'isolation transactionnelle ou de tout futur chemin d'écriture SQL.

CREATE UNIQUE INDEX IF NOT EXISTS "uq_transactions_reversal_of_id"
ON "transactions" USING btree ("reversal_of_id")
WHERE "reversal_of_id" IS NOT NULL;
