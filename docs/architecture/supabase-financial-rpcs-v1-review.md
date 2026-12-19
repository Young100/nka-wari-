# Revue technique — RPC financières atomiques v1

> Statut : brouillon d'implémentation. Ce SQL dépend strictement du DDL v3 et n'est pas une migration approuvée.

## Fonctions proposées

- `create_manual_transaction` : recettes/dépenses, direction déduite du type métier.
- `create_transfer` : transfert même propriétaire / même devise, avec débit et crédit créés dans une seule transaction PostgreSQL.
- `compensate_transaction` : compensation d'une écriture simple, sans mutation de l'original.

## Contrôles présents dans le brouillon

- Identité issue exclusivement de `auth.uid()`.
- Validation des paramètres, des montants et des devises.
- Permissions `ledger.write` vérifiées sur chaque compte concerné.
- Propriétaire financier conservé dans `owner_user_id`, acteur réel enregistré dans `created_by_user_id`.
- Idempotence par acteur + opération + clé ; comparaison du payload JSONB normalisé.
- Réservation, écriture métier et passage à `COMPLETED` dans la même transaction.
- Les retries revalident les permissions actuelles avant de retourner un UUID déjà créé.
- Verrouillage des comptes de transfert par ordre UUID stable.
- Triggers différés qui exigent exactement deux jambes cohérentes à la validation du transfert.
- Journal et transferts immuables ; privilèges d'exécution limités aux trois RPC exposées à `authenticated`.
- Les fonctions privilégiées fixent `search_path` à `pg_catalog, pg_temp` : le catalogue système est prioritaire et le schéma temporaire est explicitement placé en dernier.
- Compensation autorisée sur un compte archivé si le droit d'écriture reste valide, afin de permettre la correction du journal historique. L'archivage bloque les nouvelles opérations ordinaires, mais ne doit pas empêcher une correction comptable append-only.

## Limites explicites

1. Aucun flux `OPENING_BALANCE` : à traiter dans une RPC de provisionnement distincte.
2. Aucune compensation de transfert : une RPC dédiée devra compenser atomiquement les deux jambes.
3. Aucun frais, change, transfert partiel, découvert ou agrégation de devises.
4. Pas de compteur documentaire : les références `TXN-`, `TRF-` et `CMP-` sont techniques et temporaires.
5. La précision reste alignée sur `NUMERIC(18,2)` ; les fractions XOF sont rejetées par les contraintes SQL et les RPC.
6. Les retries idempotents, les conflits de payload, les rollbacks et les scénarios de concurrence sont exécutés dans le harnais CI PostgreSQL 18.
7. Le SQL a été analysé par le parseur PostgreSQL 18 et exécuté dans une base éphémère. La version PostgreSQL et les services Auth/PostgREST exacts du projet Supabase cible restent à valider.

## Vérifications statiques réalisées

- Présence des trois signatures RPC.
- Présence des contrôles d'identité et de permission.
- Présence du registre idempotence et des payloads JSONB.
- Présence des deux insertions de jambes de transfert et des triggers différés.
- Présence des révocations/grants EXECUTE pour les fonctions publiques.
- Vérification textuelle des paramètres nuls et des chemins de compensation.

Ces contrôles statiques sont complétés par les tests CI décrits ci-dessous ; ils ne prouvent pas à eux seuls le comportement exact de GoTrue, JWT et PostgREST dans un projet Supabase réel.

## Validation automatisée réalisée

- GitHub Actions applique le DDL v3 puis les RPC v1 dans un conteneur PostgreSQL 18 éphémère.
- Les tests fonctionnels couvrent les écritures manuelles, l'idempotence, les transferts, les compensations, les invariants différés, la RLS, les privilèges directs et les permissions collaborateurs.
- Le script multi-session couvre les principaux scénarios de concurrence financière.
- Le workflow applique également le brouillon de provisionnement Auth et exécute ses tests.
- Résultat du run de référence : https://github.com/Young100/nka-wari-/actions/runs/50510253596 (succès).
- Le bootstrap Auth du CI est un shim minimal ; il ne remplace pas un test d'intégration avec GoTrue, les JWT Supabase et PostgREST.
- Aucun de ces tests n'a appliqué de SQL à un projet Supabase persistant.

## Validations restantes avant déploiement

- Revoir la chaîne de dépendance DDL v3 puis RPC v1 avec la version PostgreSQL réellement utilisée par Supabase.
- Rejouer les tests sur un projet Supabase de développement isolé, jamais sur la production.
- Valider le vrai cycle Auth/GoTrue, les JWT et l'exposition PostgREST.
- Vérifier les privilèges effectifs, propriétaires des fonctions et absence de droits CREATE non maîtrisés sur les schémas exposés.
- Effectuer une revue indépendante des règles métier et du modèle de menace avant toute migration.

## Interdictions

Aucune exécution sur une base persistante, aucune migration distante, aucun accès en écriture au projet Supabase, aucune modification de données et aucune fusion vers `main` à ce stade. Les exécutions actuelles sont limitées au conteneur CI éphémère.
