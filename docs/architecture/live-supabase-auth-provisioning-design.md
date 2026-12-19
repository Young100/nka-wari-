# Provisionnement Auth adapté au schéma Supabase live

> Brouillon de conception et de test — 19 décembre 2026. Aucun SQL n'a été appliqué au projet Supabase distant.

## Décision d'architecture

Le provisionnement doit être construit sur les tables existantes, pas sur le DDL core v3 draft.

À l'inscription Auth, une seule transaction doit :
1. créer `public.user_profiles` ;
2. créer un workspace personnel dans `public.workspaces` ;
3. laisser le trigger existant `workspaces_add_owner_membership` créer le membership propriétaire ;
4. vérifier/réparer ce membership avec un `INSERT ... ON CONFLICT DO NOTHING`.

Le mécanisme ne crée ni workspace professionnel, ni compte financier, ni transaction, ni solde initial. Il n'invente aucune donnée financière.

## Champs confirmés sur le schéma live

- `user_profiles` : `id`, `display_name`, `avatar_path`, `locale`, `timezone`, `created_at`, `updated_at`. Il n'existe pas de colonne `email` dans cette table.
- `workspaces` : `id`, `type`, `owner_user_id`, `name`, `status`, `created_at`, `updated_at`.
- `workspace_members` : clé primaire composite `(workspace_id,user_id)`, rôle `owner|admin|accountant|member`, statut `active|suspended`.
- Index partiel unique `workspaces_one_personal_per_owner` : un seul workspace `personal` par `owner_user_id`.
- Trigger existant `workspaces_add_owner_membership` : insère le propriétaire comme membre actif `owner`.
- Aucun trigger de provisionnement n'est actuellement attaché à `auth.users`.

## Sécurité

- Les fonctions proposées sont dans `app_private`, non exposées par le schéma public.
- Elles sont `SECURITY DEFINER` avec `search_path = ''` et noms d'objets entièrement qualifiés.
- EXECUTE est révoqué à `PUBLIC`, `anon` et `authenticated`.
- Le seul point d'entrée est un trigger `AFTER INSERT ON auth.users`.
- `raw_user_meta_data` est modifiable par l'utilisateur : il sert uniquement à obtenir un libellé d'affichage limité à 120 caractères. Il ne contrôle jamais rôle, ownership, accès ou permissions.
- L'identité est toujours `NEW.id`, issue de `auth.users`.
- Toute erreur de provisionnement annule l'inscription Auth et ses écritures associées, car le trigger s'exécute dans la transaction d'insertion.
- La fonction ne stocke pas l'email dans `user_profiles`, qui n'a pas cette colonne.

La documentation Supabase recommande le provisionnement de profil via trigger sur `auth.users`, avec une fonction `SECURITY DEFINER` et un `search_path` vide. La présente version ajoute les garde-fous propres au modèle Nka Wari et aux permissions privées.

## Backfill

Aucun backfill n'est inclus dans le SQL draft. Les deux utilisateurs Auth existants ont été identifiés explicitement par le propriétaire comme comptes de test ; ils sont exclus de toute migration client.

Un éventuel backfill futur devra être un lot distinct, après réconciliation des identités réelles, avec allowlist explicite des comptes éligibles et vérification des espaces/memberships existants. Il ne devra jamais parcourir aveuglément `auth.users`.

## Artefacts ajoutés à la PR #22

- `docs/architecture/live-supabase-auth-provisioning-v1-draft.sql` : implémentation candidate sans backfill.
- `tests/supabase-live-identity/00_live_identity_schema.sql` : fixture PostgreSQL reproduisant le sous-ensemble exact du modèle d'identité live nécessaire au test.
- `tests/supabase-live-identity/10_auth_provisioning_smoke.sql` : tests de création, idempotence, métadonnées, rôles, RLS, ACL et rollback.
- `.github/workflows/postgres18-live-identity-provisioning.yml` : workflow indépendant sur PostgreSQL 18 éphémère.

La fixture crée deux identités synthétiques avant l'installation du trigger pour vérifier qu'aucun backfill implicite ne les provisionne. Ces UUID sont purement fictifs et ne correspondent pas aux identifiants réels des comptes de test du projet.

## Scénarios CI couverts

- Les identités préexistantes restent inchangées.
- Une nouvelle inscription crée un seul profil, un workspace personnel et un membership owner actif.
- Les métadonnées `role` et `is_admin` sont ignorées.
- Un retry ne duplique pas les lignes et n'écrase pas le profil.
- Les noms trop longs sont tronqués à 120 caractères.
- Les rôles clients ne peuvent pas exécuter directement les fonctions privées.
- Les fonctions privilégiées gardent `search_path = ''`.
- RLS continue d'isoler le profil de l'utilisateur.
- Une erreur pendant la création du membership annule intégralement l'inscription.

## Limites

La CI est un test PostgreSQL isolé avec un shim `auth.users`; elle ne reproduit pas GoTrue, les vrais JWT, PostgREST, les hooks d'authentification ou les paramètres Auth du projet. Elle ne valide pas non plus les 31 migrations live, car leurs scripts sources n'ont pas encore été retrouvés dans le dépôt.

Avant tout déploiement, il faudra reconstruire le schéma complet à partir des migrations réelles, tester sur un projet Supabase non-production dédié, puis vérifier les flux d'inscription et de connexion via GoTrue/PostgREST. Le projet distant reste inchangé.
