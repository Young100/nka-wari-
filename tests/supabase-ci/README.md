# Validation PostgreSQL isolée — RPC financières Nka Wari

Ce dossier fournit un premier harnais CI pour analyser les brouillons SQL v3 et RPC v1 sur un conteneur PostgreSQL 18 éphémère.

## Ce que fait le workflow

1. Démarre un service `postgres:18` propre à l'exécution GitHub Actions.
2. Crée les rôles `anon` et `authenticated`, un schéma `auth`, une table minimale `auth.users` et une fonction `auth.uid()` pilotée par le paramètre de session `request.jwt.claim.sub`.
3. Applique le DDL cœur v3 puis les RPC financières v1.
4. Exécute des tests de fumée sur les écritures manuelles, la répétition idempotente, le transfert à deux jambes, la compensation et les privilèges directs sur le journal.

## Limites importantes

- Le shim Auth n'est **pas** Supabase Auth et ne valide ni JWT, ni GoTrue, ni PostgREST.
- Le conteneur est jetable. Aucun secret, projet Supabase, Cloudflare R2, environnement staging/production ou donnée réelle n'est utilisé.
- Ce premier lot ne remplace pas les tests RLS complets, les tests multi-session de concurrence, les tests d'intégration PostgREST ni la validation sur un projet Supabase de développement.
- Le workflow vérifie PostgreSQL 18, pas une version mineure précise de Supabase.
- Les fichiers SQL sources conservent leur statut de brouillon et leurs avertissements « DO NOT RUN AGAINST ANY DATABASE ». Le workflow les applique uniquement à sa base éphémère déclarée.
- Un échec de parsing ou d'exécution est un résultat utile : il bloque la validation et doit être corrigé dans la branche de travail, sans contourner les contrôles.

## Lancement

Le workflow se déclenche sur les pushes de cette branche, les pull requests ciblant cette branche et manuellement via `workflow_dispatch`.

Aucun lancement manuel n'est requis pour la validation normale d'une mise à jour de branche.
