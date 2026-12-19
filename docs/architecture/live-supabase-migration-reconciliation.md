# Réconciliation des migrations Supabase et contrôles de livraison

> État vérifié le 19 décembre 2026. Lecture seule du projet Supabase et du dépôt GitHub ; aucune migration ni aucun déploiement distant n'a été exécuté.

## 1. Historique réellement enregistré dans Supabase

Le projet Supabase `mpsbzyiewkfanjmisogt` retourne 31 migrations enregistrées :

| Version | Nom enregistré |
|---|---|
| 20261203204036 | lot_1_identity_workspaces_activities |
| 20261203204053 | lot_1_membership_fk_indexes |
| 20261203212123 | fix_suspended_workspace_activity_access |
| 20261203213028 | block_suspended_workspace_access |
| 20261203214050 | create_permission_engine |
| 20261203214407 | secure_custom_permission_updates |
| 20261203214428 | include_payments_permission |
| 20261203214533 | harden_permission_rpc_and_audit_indexes |
| 20261203214600 | align_accountant_payment_default |
| 20261203225602 | lot_5_10_1_financial_accounts |
| 20261203225612 | lot_5_10_1_financial_accounts_fk_indexes |
| 20261203225623 | harden_financial_accounts_table_grants |
| 20261203230758 | lot_5_10_2_transaction_ledger_core |
| 20261203230821 | lot_5_10_2_opening_balance_uniqueness |
| 20261203230916 | lot_5_10_2_reversal_and_fk_indexes |
| 20261203231017 | lot_5_10_2_fee_posting_and_balance_view |
| 20261203231043 | lot_5_10_2_harden_reversal_permissions |
| 20261203231129 | lot_5_10_2_secure_account_balance_view |
| 20261203232912 | lot_5_10_3_interspace_transfer_schema_and_permissions |
| 20261203232932 | lot_5_10_3_interspace_transfer_rpcs_balances_and_expiry |
| 20261203232944 | lot_5_10_3_interspace_transfer_fk_indexes |
| 20261203232958 | lot_5_10_3_response_actor_semantics |
| 20261203233014 | lot_5_10_3_pending_reservations_and_paired_reversal_guard |
| 20261203233032 | lot_5_10_3_exchange_rate_provenance_for_all_transfers |
| 20261203233049 | lot_5_10_3_atomic_interspace_transfer_reversal |
| 20261203233101 | lot_5_10_3_secure_available_balance_reservations |
| 20261203233411 | lot_5_10_3_configurable_overdraft_policy |
| 20261203233425 | lot_5_10_3_overdraft_policy_upsert_and_trigger_order |
| 20261203233448 | lot_5_10_3_overdraft_reservation_hardening |
| 20261203234716 | fix_interspace_transfer_initiator_permissions |
| 20261203234802 | fix_internal_transfer_balance_guard_permissions |

## 2. Écart de traçabilité Git

Au début de la réconciliation, l'arbre Git ne contenait pas les 31 fichiers sources. Le 19 décembre 2026, les 31 tableaux `statements` de `supabase_migrations.schema_migrations` ont été récupérés en lecture seule, contrôlés par recherche de motifs d'affectation de secrets (aucune correspondance), puis restaurés à l'identique dans `supabase/migrations/` sur la branche de travail de la PR #22.

Les fichiers SQL Supabase actuellement présents dans le dépôt sont des brouillons d'architecture et de tests, notamment :
- `docs/architecture/supabase-core-ddl-v3-draft.sql`
- `docs/architecture/supabase-financial-rpcs-v1-draft.sql`
- `docs/architecture/supabase-auth-provisioning-v1-draft.sql`
- `docs/architecture/live-supabase-view-grants-hardening-v1-draft.sql`

Les scripts `scripts/pg18_7_a2_2b_1/03_run_migrations.sh` et `03_lib_migration_guard.sh` concernent une campagne historique PostgreSQL 18 distincte. Leur manifeste et leurs postconditions visent notamment les anciennes tables `document_counters` et `transfers`; ils ne constituent pas la source des migrations Supabase listées ci-dessus.

**Conséquence :** le dépôt ne permet pas encore de reconstruire de façon fiable, migration par migration, l'état du schéma Supabase déployé. Ne pas créer des fichiers de migration reconstitués à partir des seuls noms, ni tenter de rejouer ces migrations. Il faut récupérer les SQL exacts qui ont produit l'état actuel, les comparer au schéma live et les enregistrer dans un historique versionné vérifiable.

## 3. Portée réelle de la CI

Le workflow `PostgreSQL 18 financial RPC draft validation` du commit `c1f1dba45c4da865750471b61436d1c4a9226192` est terminé avec succès. Son job applique le DDL core v3, les RPC financières et le brouillon de provisionnement Auth dans un conteneur PostgreSQL éphémère, puis exécute les tests fonctionnels et de concurrence.

Cette réussite ne valide pas :
- les 31 migrations réellement enregistrées sur le projet Supabase ;
- l'équivalence exacte du schéma live avec les brouillons DDL v3 ;
- la migration additive de privilèges sur `account_available_balances`, qui n'est pas incluse dans ce workflow ;
- GoTrue, JWT et PostgREST réels, ni Cloudflare R2.

## 4. Contrôle Cloudflare

Les commentaires automatiques Cloudflare sur la PR #22 rapportent deux builds échoués :

| Commit | Build Cloudflare | Résultat | Déploiement |
|---|---|---|---|
| `c1f1dba` | `554d3e61-cc08-480d-aa34-23bc1191d34d` | Failed | Not deployed |
| `b3069aa` | `be1c4ce8-478c-457d-b8f3-ed2d3ed8d7ad` | Failed | Not deployed |

Le second résultat a été observé après l'ajout de la première note de réconciliation. Le dernier commit documentaire ne dispose pas encore d'un run PostgreSQL Actions retourné par l'API.

Le détail des logs de ce build n'est pas disponible via les connexions actuellement accessibles. La cause racine reste donc **non déterminée**. Il ne faut pas attribuer cet échec au SQL ou au workflow PostgreSQL sans preuve. L'échec de build ne signifie pas qu'un déploiement a eu lieu : le statut rapporté est explicitement `Not deployed`.

## 5. Actions de réconciliation avant toute bascule

1. Obtenir les scripts SQL exacts des 31 versions appliquées, depuis la source de déploiement ou les archives d'origine.
2. Vérifier leurs empreintes, leur ordre, leurs préconditions et leurs effets sur les objets live.
3. Comparer chaque migration avec les objets du schéma réel ; produire un rapport de dérive et de dépendances.
4. Construire ensuite un historique de migrations versionné et reproductible, sans rejouer les versions déjà appliquées.
5. Ajouter un test isolé dédié à `live-supabase-view-grants-hardening-v1-draft.sql`, avec les privilèges attendus pour `anon`, `authenticated` et `service_role`.
6. Récupérer les logs du build Cloudflare et corriger la cause dans une branche séparée, sans déployer sur production.

## 6. Garde-fous

- Les deux utilisateurs Auth confirmés dans le projet sont des comptes de test explicitement identifiés par le propriétaire ; ils sont exclus du plan de migration et de tout backfill client.
- Aucun SQL n'a été appliqué au projet Supabase pendant cette réconciliation.
- Les PR #21 et #22 restent en brouillon et non fusionnées.
- Aucun déploiement ni aucune suppression de Firebase n'a été effectué.
- Le DDL core v3 draft ne doit pas être appliqué au projet Supabase existant.


## 7. Suite de l'audit — provisionnement Auth et vues (19 décembre 2026)

Le schéma live a été réinspecté sur les objets d'identité :
- `user_profiles` n'a pas de colonne email ; elle contient notamment `display_name`, `locale` et `timezone`.
- `workspaces` contient `type`, `owner_user_id`, `name`, `status`.
- L'index partiel `workspaces_one_personal_per_owner` impose un workspace personnel unique par propriétaire.
- Le trigger `workspaces_add_owner_membership` crée déjà le membership propriétaire `owner/active`.
- Aucun trigger de provisionnement n'est présent sur `auth.users`.

Un nouveau brouillon adapté au modèle live a été ajouté : `docs/architecture/live-supabase-auth-provisioning-v1-draft.sql`. Il crée le profil, le workspace personnel et s'appuie sur le trigger existant pour le membership. Il n'effectue aucun backfill, ne crée pas de workspace professionnel, de compte financier ou d'écriture d'ouverture, et ne fait pas confiance aux métadonnées utilisateur pour les permissions.

La CI PostgreSQL 18 du commit `f1a071afe369617a26ba68ad7de46007bdf89423` (run `50514661055`) est entièrement réussie :
- provisionnement Auth sur fixture reproduisant le modèle d'identité live ;
- idempotence, RLS, absence d'exécution client et rollback atomique ;
- correction des privilèges de `account_available_balances` ;
- tests ACL, préservation des privilèges `service_role` et RLS des vues ;
- workflow PostgreSQL 18 existant sur DDL/RPC draft et tests de concurrence.

Une première exécution isolée du test de vues avait détecté un délimiteur dollar mal fermé dans le bloc de vérification. Le délimiteur a été remplacé par `$view_grants_check$`, puis le workflow combiné a validé le SQL corrigé. L'échec initial n'a concerné que la base CI jetable.

Le plan de couverture métier a également été ajouté dans `docs/architecture/live-supabase-domain-coverage-roadmap.md`. Il décrit les écarts avec les 19 types de documents Firestore et les lots à concevoir avant la bascule.

**Limite persistante :** ces tests utilisent des fixtures PostgreSQL et un shim Auth. Ils ne constituent pas un test GoTrue/JWT/PostgREST réel et ne prouvent pas que le schéma complet a été reconstruit à partir des 31 migrations sources. Aucun SQL n'a été appliqué au projet Supabase distant.


## 8. Suite de l'audit — références et idempotence (19 décembre 2026)

Les 31 versions enregistrées ont été re-listées via l'API de gestion Supabase. Leurs SQL exacts ont ensuite été lus depuis `supabase_migrations.schema_migrations.statements` et restaurés dans `supabase/migrations/`, avec les noms `version_name.sql` dans l'ordre chronologique. Les fichiers sont une archive fidèle de scripts déjà appliqués ; ils ne doivent pas être rejoués sur le projet existant. La restauration dans Git ne prouve pas encore que le dossier peut être rejoué de zéro dans un projet Supabase vierge.

Nouveaux audits :
- `docs/architecture/live-supabase-document-reference-counters-design.md` : contrat de numérotation, formats legacy, allocation privée, idempotence et tests.
- `docs/architecture/live-supabase-creation-paths-idempotency-audit.md` : chemins de création legacy, colonnes et index live, permissions, INSERT direct transactions, contrats RPC et règles TRF/NW.
- `docs/architecture/live-supabase-financial-domain-audit.md` : ajout du chemin `validate_transaction` dans l'analyse des deadlocks.

Constats supplémentaires issus du schéma et des RPC live :
- `transactions` possède une clé d'idempotence unique partielle par workspace, mais l'INSERT direct authenticated reste autorisé par privilège SQL et policy RLS ; le trigger impose draft et permission mais n'exige ni clé ni référence.
- `interspace_transfers` possède une clé d'idempotence unique partielle par workspace source, mais `create_interspace_transfer` accepte encore une clé NULL.
- `create_interspace_transfer`, `accept_interspace_transfer` et `validate_transaction` verrouillent actuellement des paires de comptes dans l'ordre source puis destination ; les trois doivent passer à un ordre UUID ASC pour réduire les deadlocks de transferts opposés.
- `reverse_transaction` bloque une deuxième compensation mais ne retourne pas encore la ressource déjà créée au retry.
- Le modèle live a un seul en-tête `transactions` pour un transfert même-workspace et un parent `interspace_transfers` pour un transfert inter-espace. La référence TRF doit suivre ces objets parents ; les `transaction_entries` ne reçoivent pas de références indépendantes.

Les nouveaux documents sont des analyses et recommandations, pas des migrations SQL. Aucun objet Supabase distant n'a été modifié.

## 9. CI du dernier commit documentaire

Le commit `363cd6f831be77ee9e6390ed95ddf3f07c84e77c` est le HEAD observé de la PR #22, toujours ouverte, en brouillon et non fusionnée. Les trois jobs du workflow PostgreSQL 18 ont été lancés mais étaient encore en file d'attente lors du dernier contrôle :
- DDL/RPC draft et tests de concurrence ;
- provisionnement identité ;
- privilèges de vues.

Le résultat doit être contrôlé à nouveau avant de déclarer ce commit validé par CI. Les commits concernés n'ajoutent que de la documentation ; ils ne modifient pas les scripts SQL ni les jobs de test.



## 10. Fondations de références — draft v1 ajouté

Un brouillon additif compatible avec les objets live a été préparé :
- `docs/architecture/live-supabase-reference-foundation-v1-draft.sql`
- `docs/architecture/live-supabase-reference-foundation-design.md`
- fixture et tests dans `tests/supabase-live-reference/`
- job CI indépendant `validate-live-reference-foundation`.

Le modèle utilise des compteurs et un registre privés dans `app_private`, avec attribution par triggers serveur pour NW, TRF et ACT. Il conserve les codes ACT manuels et garantit l'unicité par workspace. Les références sont immuables après création et les trois colonnes deviennent NOT NULL.

**Précondition impérative :** la migration verrouille `business_activities`, `transactions` et `interspace_transfers`, puis refuse de continuer si l'une contient une ligne. La vérification en lecture seule du 19 décembre 2026 a confirmé 0 ligne dans chacune de ces tables. Cette précaution évite toute mise à jour rétroactive qui entrerait en conflit avec `guard_transaction_write` et l'immutabilité du ledger. Si des données apparaissent avant déploiement, un plan de backfill distinct sera nécessaire ; aucun trigger ne sera désactivé.

Le job PostgreSQL 18 couvre les formats NW/TRF/ACT, codes manuels, année UTC, isolation par workspace, référence serveur, immutabilité, ACL privées, 60 insertions concurrentes et refus de migration sur fixture non vide. Le résultat CI doit être contrôlé avant validation du draft.

**Limite :** ce lot attribue des références serveur mais ne rend pas encore obligatoires les clés d'idempotence métier et ne retire pas l'INSERT direct authenticated sur `transactions`. Ces opérations dépendent du cutover des clients vers des RPC métier et seront livrées dans un lot séparé. Aucun SQL n'a été appliqué au projet Supabase distant.


## 11. Récupération des 31 sources SQL exactes (19 décembre 2026)

Les 31 migrations ont été récupérées depuis la colonne `statements` de `supabase_migrations.schema_migrations` après vérification de son schéma et inventaire des longueurs. Un contrôle automatisé des 31 contenus n'a détecté aucune affectation potentielle de mot de passe, secret, clé API, jeton ou URL littérale selon les motifs examinés. Les 31 fichiers SQL sont maintenant versionnés sous `supabase/migrations/` dans la branche de la PR #22.

Cette récupération est une opération de lecture du projet distant et d'écriture dans Git uniquement. Aucun SQL n'a été rejoué sur Supabase. La prochaine étape est de valider l'intégrité des fichiers, puis de reconstruire une base PostgreSQL 17/Supabase locale à partir de l'historique complet et d'y appliquer séparément les brouillons additifs live. Le schéma Supabase distant reste inchangé.
