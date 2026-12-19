# Compatibilité des brouillons Supabase avec le schéma réellement déployé

> Revue statique effectuée le 19 décembre 2026 à partir des SQL versionnés et de l'inventaire en lecture seule du projet Supabase. Aucun SQL n'a été exécuté sur le projet distant.

## Conclusion exécutive

Les brouillons SQL `supabase-core-ddl-v3-draft.sql`, `supabase-financial-rpcs-v1-draft.sql` et `supabase-auth-provisioning-v1-draft.sql` ne sont **pas compatibles** avec le schéma actuellement déployé dans Supabase.

Ils décrivent un autre modèle relationnel. Ils ont été testés dans une base PostgreSQL 18 éphémère construite à partir de zéro ; la réussite de cette CI ne signifie pas qu'ils peuvent être appliqués au projet `mpsbzyiewkfanjmisogt`.

**Interdiction de les appliquer au projet existant, même partiellement, avant une refonte additive fondée sur les objets live.**

## 1. Incompatibilités entre le provisionnement Auth draft et le schéma live

Le script `supabase-auth-provisioning-v1-draft.sql` référence les objets et colonnes suivants :

| Référence du brouillon | État observé dans le schéma live |
|---|---|
| `public.profiles` | La table réelle est `public.user_profiles` |
| `public.personal_spaces` | La table réelle est `public.workspaces`, avec `type = 'personal'` ou `'business'` |
| `personal_spaces.owner_user_id` | Le modèle réel utilise `workspaces.owner_user_id` |
| `financial_accounts.personal_space_id` | Le compte réel utilise `workspace_id` et `workspace_type` |
| `financial_accounts.account_kind` | La colonne réelle est `account_type` |
| `financial_accounts.is_archived` | Cette colonne n'est pas présente sous ce nom dans le modèle live inspecté |
| `financial_accounts.is_system_default` | Cette colonne n'a pas été observée dans le schéma live |

En conséquence, la fonction `provision_personal_space_for_auth_user` ne peut pas être reprise telle quelle : ses INSERT, SELECT, UPDATE et contraintes ciblent un modèle différent. Le trigger `AFTER INSERT ON auth.users` ne doit pas être créé à partir de ce fichier.

## 2. Risque de backfill des comptes de test

Le bloc `$backfill$` du brouillon parcourt sans filtre l'ensemble de `auth.users` et appelle la fonction de provisionnement pour chaque identité.

Le propriétaire du projet a explicitement confirmé que les deux utilisateurs Auth actuellement présents sont des comptes de test et ne doivent pas être considérés comme des clients à migrer.

Le script draft, s'il était adapté sans corriger cette logique, provisionnerait donc également ces comptes de test. Le futur backfill doit utiliser une sélection explicite d'identités éligibles, définie et vérifiée avant exécution. Aucun backfill ne doit être lancé sur la base live pendant cette phase.

## 3. Incompatibilités du DDL core et des RPC financières

Le DDL core v3 crée un modèle distinct autour de :
- `profiles`, `personal_spaces`, `business_spaces`, `activities` ;
- `financial_accounts.personal_space_id`, `business_space_id`, `account_kind` ;
- `transfers` et un modèle de journal simplifié.

Le schéma live utilise notamment :
- `user_profiles`, `workspaces`, `business_activities`, `activity_members` ;
- `financial_accounts.workspace_id`, `workspace_type`, `account_type` ;
- `transactions`, `transaction_entries`, `interspace_transfers` ;
- des fonctions, triggers, policies et vues déjà en place pour les validations, transferts, taux de change, frais et découverts.

Les RPC financières v1 dépendent directement des tables et colonnes du DDL core v3, notamment `public.transfers`, `public.personal_spaces`, `public.business_spaces` et les colonnes `account_id` / `direction` du journal draft. Elles ne constituent donc pas des fonctions complémentaires prêtes à être ajoutées au modèle live.

## 4. Portée des tests CI existants

Le workflow PostgreSQL 18 :
1. démarre une base vide et éphémère ;
2. crée un shim minimal `auth.users` / `auth.uid()` ;
3. applique le DDL core v3 draft ;
4. applique les RPC financières draft ;
5. applique le provisionnement Auth draft ;
6. exécute les tests fonctionnels et de concurrence sur ce modèle draft.

Ces tests démontrent une cohérence interne des brouillons dans cet environnement contrôlé. Ils ne testent ni la compatibilité avec les 31 migrations live, ni le schéma réellement déployé, ni les deux comptes de test dans le contexte du backfill réel.

## 5. Architecture de provisionnement à concevoir pour le modèle live

Le futur mécanisme devra être conçu spécifiquement pour les tables existantes :
- créer ou compléter `public.user_profiles` à partir de l'identité Auth ;
- créer un espace personnel dans `public.workspaces` avec `type = 'personal'` ;
- créer le membership propriétaire dans `public.workspace_members` selon les contraintes et triggers déjà déployés ;
- ne créer aucun espace professionnel par défaut ;
- ne créer aucun solde ou écriture financière fictive ;
- préserver les éventuels comptes et espaces déjà existants sans doublons ;
- être transactionnel, idempotent et sûr en cas de créations Auth concurrentes ;
- distinguer strictement le trigger destiné aux nouvelles inscriptions et le backfill historique ;
- exclure explicitement les deux identités de test confirmées par le propriétaire du projet du backfill de migration.

Les signatures, privilèges, dépendances RLS et triggers doivent être inspectés avant de rédiger la migration additive. La logique de provisionnement doit ensuite être testée sur une base jetable reproduisant le schéma live, et non sur le DDL core v3 draft.

## 6. Décisions de sécurité et de livraison

1. Conserver les brouillons v3 comme prototypes isolés, pas comme migrations applicables au projet existant.
2. Ne pas installer le trigger Auth depuis le fichier draft.
3. Ne pas exécuter le backfill sans filtre d'éligibilité explicite et revue.
4. Ne pas créer un second ensemble de tables parallèles pour contourner les incompatibilités.
5. Concevoir une migration additive et testée à partir des 31 migrations réelles et des définitions de fonctions/triggers live.
6. Maintenir les PR #21 et #22 en brouillon jusqu'à la revue de compatibilité et la validation des builds.

Aucun changement de données, trigger, fonction, table ou privilège n'a été appliqué au projet Supabase pendant cette revue.
