# Validation PostgreSQL isolée — RPC financières Nka Wari

Ce dossier fournit un harnais CI pour analyser les brouillons SQL cœur v3 et RPC v1 sur un conteneur PostgreSQL 18 éphémère.

## Ce que fait le workflow

1. Démarre un service `postgres:18` propre à l'exécution GitHub Actions.
2. Crée les rôles `anon` et `authenticated`, un schéma `auth`, une table minimale `auth.users` et une fonction `auth.uid()` pilotée par le paramètre de session `request.jwt.claim.sub`.
3. Applique le DDL cœur v3 puis les RPC financières v1.
4. Exécute les tests de fumée sur les écritures manuelles, l'idempotence, les transferts, les compensations, l'isolation RLS et les privilèges directs.
5. Lance plusieurs processus `psql` indépendants pour vérifier la concurrence sur l'idempotence, les transferts inversés et les compensations, puis injecte un échec sur la seconde jambe d'un transfert pour vérifier le rollback complet.

## Scénarios multi-session

Le script `concurrency_tests.py` orchestre des sessions PostgreSQL séparées à l'aide de processus `psql` et d'une barrière de départ Python. Un trigger de délai **propre aux tests** est installé dans la base jetable afin de maintenir certaines transactions ouvertes et d'exercer les attentes sur index unique et verrous de lignes.

- Même clé et même payload : les deux appels doivent retourner le même UUID et ne produire qu'une seule écriture.
- Même clé et payload différent : un appel réussit, l'autre est rejeté avec SQLSTATE `22023`.
- Transferts simultanés en sens inverse : les deux opérations doivent réussir, sans deadlock, avec quatre jambes de journal au total.
- Deux compensations simultanées de la même transaction : une seule compensation doit être créée ; l'autre appel est rejeté avec SQLSTATE `23505`.
- Échec injecté sur la jambe CREDIT d'un transfert : le transfert parent, la jambe DEBIT et la réservation d'idempotence doivent tous être annulés.

## Corrections P1 et tests de régression

- Identité d'un compte (propriétaire, espaces, activité et devise) immuable.
- Invitation créée uniquement en statut `INVITED`; seul le compte invité peut accepter. Les gestionnaires ne peuvent pas activer directement ni réactiver une adhésion suspendue/révoquée.
- XOF entier au niveau SQL et RPC ; EUR/USD à deux décimales.
- Tests RLS du propriétaire, lecteur, rédacteur, refus explicite, membre suspendu et utilisateur externe, avec vérification de l'attribution propriétaire/acteur.

## Provisionnement Supabase Auth (brouillon)

Le script `docs/architecture/supabase-auth-provisioning-v1-draft.sql` installe un trigger `AFTER INSERT` sur le shim `auth.users`, crée le profil, réutilise ou crée l'espace personnel et provisionne une caisse XOF vide. Il exécute aussi un backfill idempotent des identités déjà présentes. Dans le workflow, il est appliqué après les smoke tests financiers pour préserver leurs fixtures historiques avant la phase de backfill.

Le test `20_auth_provisioning_smoke.sql` vérifie le backfill, l'inscription, l'idempotence, l'absence de solde initial fictif, l'absence d'espace professionnel implicite, les privilèges des fonctions privées et le rollback complet lorsqu'une création de compte échoue.

## Limites importantes

- Le shim Auth n'est **pas** Supabase Auth et ne valide ni JWT, ni GoTrue, ni PostgREST.
- Le conteneur est jetable. Aucun secret, projet Supabase, Cloudflare R2, environnement staging/production ou donnée réelle n'est utilisé.
- Ces tests valident les comportements SQL sur PostgreSQL 18 avec des sessions concurrentes ; ils ne remplacent pas les tests d'intégration PostgREST, la validation sur un projet Supabase de développement, ni les tests de charge.
- La barrière synchronise le démarrage des processus et le trigger de test provoque un chevauchement contrôlé ; cela ne constitue pas un test de stress ou une preuve formelle de toutes les interleavings possibles.
- Le workflow vérifie PostgreSQL 18, pas une version mineure précise de Supabase.
- Les fichiers SQL sources conservent leur statut de brouillon et leurs avertissements « DO NOT RUN AGAINST ANY DATABASE ». Le workflow les applique uniquement à sa base éphémère déclarée.
- Un échec de parsing ou d'exécution est un résultat utile : il bloque la validation et doit être corrigé dans la branche de travail, sans contourner les contrôles.

## Lancement

Le workflow se déclenche sur les pushes de cette branche, les pull requests ciblant cette branche et manuellement via `workflow_dispatch`.

Aucun lancement manuel n'est requis pour la validation normale d'une mise à jour de branche.
