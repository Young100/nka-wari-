# Évaluation du schéma Supabase réellement déployé

> Date de l'inventaire : 2026-12-19. Consultation en lecture seule du projet Supabase Nka Wari (`mpsbzyiewkfanjmisogt`). Aucun SQL de modification, aucune migration et aucune donnée n'ont été écrits pendant cet inventaire.

## 1. État du projet

- Projet : `nka wari`
- Région : `eu-central-1`
- Statut observé : `ACTIVE_HEALTHY`
- PostgreSQL : `17.12.0.002`
- Historique Supabase : 31 migrations enregistrées.
- Schéma applicatif `public` : 11 tables, toutes avec RLS activée ; 21 policies et 13 triggers.
- Deux vues publiques : `account_balances` et `account_available_balances`.
- Les 11 tables applicatives examinées ne contiennent actuellement aucune ligne.
- Supabase Auth contient deux utilisateurs confirmés, avec deux identités de fournisseur `email`.
- Aucun trigger n'est attaché à `auth.users` pour provisionner automatiquement un profil ou un espace.
- Les tables `public.user_profiles` et `public.workspaces` sont vides.
- Aucun bucket n'a été retourné par l'inventaire de `storage.buckets`. Cela ne renseigne pas sur un éventuel stockage Cloudflare R2 externe.

Cet état est une photographie du projet au moment de la consultation ; il ne prouve pas l'absence de données dans Firebase, PostgreSQL historique, Cloudflare R2 ou d'autres environnements.

## 2. Modèle relationnel actuellement déployé

Tables applicatives publiques observées :

1. `user_profiles`
2. `workspaces`
3. `workspace_members`
4. `business_activities`
5. `activity_members`
6. `permission_audit_logs`
7. `financial_accounts`
8. `transactions`
9. `transaction_entries`
10. `interspace_transfers`
11. `financial_overdraft_settings`

Ce modèle est sensiblement plus avancé et différent du DDL core v3 draft du dépôt GitHub. Il inclut notamment :
- un modèle de journal avec `transactions` et `transaction_entries` ;
- les états `draft`, `pending`, `validated` et `cancelled` ;
- des transferts inter-espaces avec approbation, expiration et compensation appariée ;
- la prise en charge des devises, taux de change, frais et provenance du taux ;
- des politiques de découvert configurables ;
- des permissions au niveau espace et activité, avec journal d'audit.

Les deux vues de solde ont `security_invoker=true`. La vue `account_available_balances` dispose d'un privilège SELECT pour `anon`, mais l'accès sous-jacent est exécuté avec les droits de l'appelant ; l'accès anonyme à `financial_accounts` n'est pas accordé. Ce point reste à inclure dans les tests d'accès effectifs.

## 3. Fonctions et privilèges observés

Le schéma privé `app_private` contient 24 fonctions applicatives, dont 22 `SECURITY DEFINER`.

Constats de catalogue :
- Les 22 fonctions `SECURITY DEFINER` ont un `search_path` vide (`SET search_path TO ''`).
- Les références observées dans les définitions consultées sont qualifiées explicitement (`public.*`, `auth.uid()`, `app_private.*`).
- Aucune de ces fonctions n'est exécutable par `anon`.
- Quinze fonctions `SECURITY DEFINER` sont exécutables par `authenticated`, notamment les RPC métier et helpers de lecture/permission.
- Le schéma `app_private` autorise `USAGE` à `authenticated`, mais pas à `anon`.

Le contrôle à terminer est une revue exhaustive de chaque corps de fonction, des ACL exactes, des dépendances des vues et de l'exposition effective de `app_private` par PostgREST. Les seuls extraits de fonctions consultés ne suffisent pas à conclure à une revue exhaustive.

## 4. Différences critiques avec les brouillons GitHub

Les brouillons `supabase-core-ddl-v3-draft.sql`, `supabase-financial-rpcs-v1-draft.sql` et `supabase-auth-provisioning-v1-draft.sql` ne décrivent pas le schéma actuellement déployé.

Différences visibles :
- Le brouillon v3 utilise notamment `profiles`, `personal_spaces`, `business_spaces`, `activities`, `transfers` et un journal simplifié ; le projet réel utilise `user_profiles`, `workspaces`, `business_activities`, `transactions`, `transaction_entries` et `interspace_transfers`.
- Le projet réel possède déjà des règles de validation de brouillons, de transferts inter-espaces, de change, de frais et de découvert qui ne sont pas représentées par le journal simplifié du brouillon v3.
- Les stratégies de permissions et les signatures des fonctions sont différentes.
- Les deux modèles ne doivent pas être appliqués l'un sur l'autre sans une analyse de correspondance détaillée.

**Décision technique : ne pas appliquer le DDL v3 draft au projet existant.** Il faut prendre le schéma réellement déployé comme base d'analyse et décider quelles corrections additives sont nécessaires. Le brouillon v3 reste utile comme référence de conception, pas comme migration à exécuter.

## 5. Point bloquant : provisionnement Auth

Deux utilisateurs Auth confirmés existent, mais :
- aucun trigger de provisionnement n'est attaché à `auth.users` ;
- aucune ligne n'existe dans `user_profiles` ;
- aucune ligne n'existe dans `workspaces`.

Cela signifie que le provisionnement automatique décrit dans les brouillons GitHub n'est pas présent dans le projet consulté. Avant d'activer Supabase Auth comme unique fournisseur dans l'application, il faut concevoir puis tester une migration additive/backfill et un mécanisme transactionnel de provisionnement. Ne pas créer de profil ou espace à partir d'une identité sans stratégie de rapprochement validée.

## 6. Alertes et limites

- L'advisor Supabase signale que la protection contre les mots de passe compromis est désactivée. Recommandation : l'activer après vérification du parcours de connexion et de la politique de mots de passe.
- Les tables applicatives vides ne prouvent pas que les sources Firebase ou PostgreSQL historiques sont vides.
- L'absence de bucket dans Supabase Storage ne prouve rien sur Cloudflare R2, qui doit être inventorié séparément.
- Aucun test GoTrue/PostgREST/JWT réel n'a été exécuté dans cet audit.
- Aucune donnée d'utilisateur, adresse e-mail, identifiant d'authentification ou secret n'est reproduit ici.

## 7. Suite recommandée

1. Geler toute tentative d'application du DDL v3 draft au projet réel.
2. Réconcilier les migrations GitHub et les 31 migrations enregistrées sur le projet Supabase.
3. Auditer intégralement les 22 fonctions `SECURITY DEFINER`, leurs ACL, les 13 triggers, les vues et l'exposition PostgREST.
4. Corriger et tester le provisionnement Auth de manière additive, avec backfill idempotent, sans créer de doublons.
5. Comparer ce modèle métier existant aux 19 types de documents Firestore et aux tables Drizzle historiques.
6. Compléter les domaines métier manquants sans remplacer les fonctions financières déjà déployées.
7. Préparer un environnement de staging isolé et les tests de bout en bout avant toute bascule Firebase.

Aucune fusion de PR, migration distante, suppression Firebase, modification de données ou opération de production n'est autorisée par ce document.
