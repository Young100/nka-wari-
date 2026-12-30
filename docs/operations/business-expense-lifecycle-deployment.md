# Déploiement contrôlé — cycle des dépenses professionnelles

> Statut mis à jour le 30 décembre 2026 : migration appliquée et contrôlée sur Supabase production. La PR #58 est fusionnée; le déploiement Cloudflare de production reste une action distincte et n'est pas autorisé par ce document.

## 1. État de production vérifié en lecture seule

Projet Supabase `nka wari` — ref `mpsbzyiewkfanjmisogt` :
- PostgreSQL `17.12.0.002` (branche PostgreSQL `17.12`); projet `ACTIVE_HEALTHY`.
- 36 migrations enregistrées; dernière version `20261230015436` (`business_expense_lifecycle`).
- Les tables `business_suppliers`, `business_expenses`, `business_expense_payments` et les RPC `create_business_expense`, `pay_business_expense`, `cancel_business_expense` sont présentes.
- RLS est activé sur les trois tables; les appels de création/paiement sont refusés à `anon` et accordés à `authenticated`.
- La fonction de réservation et la protection des comptes sont présentes; les triggers de protection des transferts internes et interespaces sont préservés.
- Contrôle post-migration : les trois tables contiennent zéro ligne; aucune dépense, aucun paiement et aucune transaction financière n'ont été créés par la migration.

La migration candidate est `supabase/forward-migrations/20261229_business_expense_lifecycle.sql`. Elle est volontairement séparée de `supabase/migrations/`, car les corps de toute la chaîne historique n'ont pas été récupérés et reconstruits de manière canonique.

## 2. Sauvegarde obligatoire avant application

Le projet est actuellement sur le plan Free. Supabase indique que ce plan ne bénéficie pas de sauvegardes quotidiennes automatiques. Une sauvegarde logique manuelle est donc un prérequis bloquant.

Depuis Termux, utiliser les paramètres exacts du **Session pooler** affichés dans Supabase Dashboard → Connect. Ne jamais inscrire le mot de passe dans le dépôt ou dans une commande sauvegardée dans l'historique.

```bash
# Le host exact est fourni dans Connect > Session pooler.
export PGHOST='<SESSION_POOLER_HOST>'
export PGPORT='5432'
export PGDATABASE='postgres'
export PGUSER='postgres.mpsbzyiewkfanjmisogt'
export PGSSLMODE='require'

read -rsp 'Mot de passe DB Supabase : ' PGPASSWORD
echo
export PGPASSWORD

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="$HOME/nka-wari-pre-expense-$STAMP.dump"
SCHEMA="$HOME/nka-wari-pre-expense-schema-$STAMP.sql"

pg_dump --format=custom --no-owner --no-acl --file="$BACKUP"
pg_restore --list "$BACKUP" >/dev/null
pg_dump --schema-only --no-owner --no-acl --schema=public --schema=app_private --file="$SCHEMA"

sha256sum "$BACKUP" "$SCHEMA"
ls -lh "$BACKUP" "$SCHEMA"

unset PGPASSWORD
```

Critères :
- Les deux commandes `pg_dump` doivent finir avec le code 0.
- `pg_restore --list` doit lire l'archive sans erreur.
- Conserver l'archive complète et le schéma hors du dépôt, dans un emplacement privé distinct du téléphone si possible.
- Noter les deux SHA-256 et vérifier qu'ils sont identiques après copie.
- `pg_restore --list` valide la lisibilité de l'archive, pas une restauration complète. Une restauration testée dans une base isolée reste la meilleure preuve de récupérabilité.

Ne jamais envoyer le dump, les identifiants DB ou les secrets dans GitHub, les logs ou le chat.

## 3. Préflight SQL — lecture seule

À exécuter immédiatement avant l'application :

```sql
select
  current_setting('server_version') as postgres_version,
  to_regclass('public.business_suppliers') as business_suppliers,
  to_regclass('public.business_expenses') as business_expenses,
  to_regclass('public.business_expense_payments') as business_expense_payments,
  to_regprocedure('app_private.get_account_reserved_outgoing(uuid)') as existing_reservation_function,
  to_regprocedure('app_private.guard_transfer_overdraft()') as existing_transfer_guard,
  (select count(*) from supabase_migrations.schema_migrations) as migration_count,
  (select max(version) from supabase_migrations.schema_migrations) as latest_migration;
```

État désormais attendu après migration : PostgreSQL 17.x, trois tables de dépenses présentes, fonctions de réservation et de protection présentes, 36 migrations et version maximale `20261230015436`. Ce bloc est un contrôle de cohérence post-migration en lecture seule; ne pas le traiter comme un préflight avant application ni rejouer la migration.

## 4. État de livraison et étapes restantes

1. Sauvegarde logique complète créée le 30-12-2026, archive lisible par `pg_restore --list`, schéma exporté; les deux fichiers ont été copiés dans `Download/Nka-Wari-Backups/` et les SHA-256 des copies correspondent aux originaux. Une restauration complète de répétition n'a toutefois pas été effectuée.
2. Migration `business_expense_lifecycle` appliquée via migration enregistrée Supabase le 30-12-2026; version enregistrée `20261230015436`.
3. Contrôles post-migration réussis : trois tables et trois RPC présentes, RLS activé, `anon` sans EXECUTE sur les RPC de création/paiement, `authenticated` autorisé, triggers de protection existants préservés, tables métier encore vides.
4. PR #58 est fusionnée dans `release/mvp-preview` par le commit de merge `ececeae03f83a347ae92f00810ac182d435067c4`; la PR est fermée avec `merged=true`.
5. Le workflow Worker validation #153 sur le commit de merge `ececeae03f83a347ae92f00810ac182d435067c4` est vert. Ses étapes réussies comprennent le type-check, les tests du cycle des dépenses, le test de migration sur PostgreSQL isolé, le build frontend et le dry-run du bundle Cloudflare Worker. Ce dry-run n'est pas un déploiement.
6. Le déploiement Cloudflare de production reste une opération séparée. Avant de l'autoriser, vérifier dans le compte Cloudflare la présence et la portée des variables `SUPABASE_URL` et `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), le nom du Worker et les routes/domaines associés. Ne jamais afficher ni journaliser leurs valeurs secrètes.
7. Effectuer les smoke tests fonctionnels dans un espace de test dédié, sans créer de fausses transactions dans les comptes réels. Tout test d'écriture en production nécessite une autorisation distincte.
8. Surveiller les erreurs Postgres/Worker et vérifier que le solde disponible et les transferts existants restent corrects.

## 5. Vérification post-migration — lecture seule

```sql
select
  to_regclass('public.business_suppliers') as suppliers,
  to_regclass('public.business_expenses') as expenses,
  to_regclass('public.business_expense_payments') as payments,
  to_regprocedure('public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid)') as create_rpc,
  to_regprocedure('public.pay_business_expense(uuid,uuid,numeric,uuid)') as pay_rpc,
  to_regprocedure('public.cancel_business_expense(uuid)') as cancel_rpc;

select c.relname, c.relrowsecurity
from pg_class c
join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public'
  and c.relname in ('business_suppliers','business_expenses','business_expense_payments')
order by c.relname;

select schemaname, tablename, policyname, cmd, roles
from pg_policies
where schemaname='public'
  and tablename in ('business_expenses','business_expense_payments')
order by tablename, policyname;

select
  p.oid::regprocedure::text as function_name,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_can_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_can_execute
from pg_proc p
join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
  and p.proname in ('create_business_expense','pay_business_expense','cancel_business_expense')
order by function_name;

select tgname, c.relname as table_name, pg_get_triggerdef(t.oid,true)
from pg_trigger t
join pg_class c on c.oid=t.tgrelid
join pg_namespace n on n.oid=c.relnamespace
where not t.tgisinternal
  and n.nspname='public'
  and (tgname in ('financial_accounts_guard_expense_reservation',
                  'guard_interspace_transfer_overdraft',
                  'zz_guard_internal_transfer_overdraft'))
order by c.relname,tgname;

select version, name
from supabase_migrations.schema_migrations
order by version desc
limit 3;
```

Expected: all three tables and all three RPCs exist; RLS is enabled on all three tables; the two read policies exist; anonymous execution is false and authenticated execution is true for the three expense RPCs; the two existing transfer triggers remain and the account-reservation trigger is present; the new migration is recorded.

## 6. Rollback policy

- The migration is wrapped in one SQL transaction. If it errors before commit, its DDL changes should roll back atomically; inspect the catalog before retrying.
- If the migration committed but the app release fails **before any expense data is created**, revert the app deployment first. The additive schema may safely remain dormant while the issue is investigated.
- A guarded SQL rollback is provided at `supabase/forward-migrations/rollback_business_expense_lifecycle.sql`. It refuses to run if any supplier, expense or payment row exists. It restores the exact pre-migration bodies of the two existing reservation/transfer functions captured from production, preserves their two existing trigger bindings, and removes only the new expense schema and trigger.
- **Never run that rollback after real expense data has been created.** In that situation, preserve all rows and use a forward corrective migration or a separately rehearsed recovery plan. Do not drop the expense tables to roll back application code.
- A database restore is a last resort, requires a verified backup and a deliberate recovery window, and can discard legitimate transactions created after the backup.

## 7. Known unrelated Supabase security finding

The current project security checks report:
- leaked-password protection disabled;
- `public.create_personal_workspace(text)` is executable by authenticated users as a SECURITY DEFINER function.

The function body was inspected read-only: it rejects a null `auth.uid()`, serializes concurrent creation per user, and always selects/inserts the personal workspace using that authenticated actor's UUID. `anon` cannot execute it; `authenticated` can. The linter warning is therefore an intentional authenticated RPC pattern in the current schema, not evidence by itself of cross-user access. Keep it under review rather than suppressing the finding blindly.

Leaked-password protection remains a separate Auth configuration improvement. Re-run Supabase security checks after the expense migration; inspect any new SECURITY DEFINER findings, especially the three new public expense RPCs, before enabling the feature.

## 8. Explicit release gates

The production database migration was explicitly authorized and applied on 2026-12-30. PR #58 a été fusionnée dans `release/mvp-preview` le 2026-12-30 (merge commit `ececeae03f83a347ae92f00810ac182d435067c4`). Le déploiement Cloudflare de production reste une action distincte et nécessite une autorisation explicite propre. The Cloudflare PR preview noted above is not production.
