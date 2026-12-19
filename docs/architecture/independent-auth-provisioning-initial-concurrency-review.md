# Revue indépendante — Provisionnement Auth initial concurrent

**Périmètre :** commit `ac4ee4e9571be25f0699ad3802367f8105a39e0f`, PR #19.  
**CI :** run `50492320710`, PostgreSQL 18 jetable, conclusion `success`.  
**Méthode :** revue statique du changement de test, de ses helpers de concurrence et du workflow. Aucun environnement Supabase réel n'a été utilisé.

## Conclusion

**Avis : correction AUTH-04 satisfaisante dans le périmètre testé. Aucun défaut bloquant identifié dans le nouveau scénario.**

Le test couvre désormais un utilisateur déjà présent dans `auth.users`, mais dépourvu de profil, d'espace personnel et de caisse système. Deux sessions PostgreSQL distinctes démarrent les appels au helper derrière une barrière de synchronisation. Le test vérifie l'absence de données initiales, le succès des deux appels, puis l'unicité du profil, de l'espace et de la caisse XOF active.

## Vérifications

### Fixture initiale

Le trigger de provisionnement est désactivé, l'utilisateur de test est inséré, puis le trigger est réactivé dans la même transaction. Si une instruction échoue, la transaction est annulée : le test ne laisse donc pas volontairement le trigger désactivé dans la base CI.

Les assertions confirment qu'aucun profil, espace personnel ou compte système n'existe avant le test concurrent.

### Concurrence

`concurrent_admin` lance deux processus `psql` indépendants et les libère depuis une barrière commune. Les deux appels portent sur le même utilisateur et les deux doivent réussir.

Les assertions postérieures vérifient exactement :
- un profil ;
- un espace personnel ;
- une caisse système non archivée, de type CASH et de devise XOF.

Cette couverture teste maintenant le chemin de création initiale/backfill concurrent, et non plus uniquement le chemin idempotent sur un espace déjà créé.

### Workflow CI

Le workflow s'exécute sur les pushes de la branche de correction. Le run `50492320710` est terminé avec succès ; les étapes d'initialisation PostgreSQL, application DDL/RPC, smoke tests, provisionnement Auth et tests multi-session sont toutes réussies.

## Limites

Le test reste un test PostgreSQL 18 avec shim minimal de `auth.users`. Il ne valide pas GoTrue, les hooks réels Supabase Auth, PostgREST, les JWT, les rôles gérés par Supabase ni les politiques RLS d'un projet réel.

La prochaine validation doit se dérouler dans un projet Supabase de développement isolé, avec données fictives et secrets gérés hors du dépôt. Aucun staging, production ou compte financier réel n'a été consulté ou modifié.

## Décision

- **AUTH-04 :** couverture complémentaire ajoutée et validée.
- **CI PostgreSQL 18 :** réussie.
- **Revue indépendante :** favorable pour ce changement de test.
- **Fusion / déploiement :** ne sont pas autorisés par cette revue ; les PR restent à examiner ensemble et les validations Supabase réelles restent à faire.
