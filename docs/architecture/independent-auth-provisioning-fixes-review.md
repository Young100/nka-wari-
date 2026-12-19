# Revue indépendante — Corrections Auth provisioning v1

**Périmètre :** commit `d8d7e789533ee08b9e7d286307c168f7367c3ea4`, PR #17.  
**Base comparée :** `implementation/supabase-auth-provisioning-v1`.  
**Méthode :** revue statique indépendante du diff, du SQL complet de provisionnement, du DDL core v3, des tests et du workflow CI. Le run PostgreSQL 18 associé a été vérifié : `50491542217`, conclusion `success`. Aucun projet Supabase réel n'a été utilisé.

## Conclusion

**Avis : les deux corrections AUTH-01 et AUTH-02 sont correctement appliquées. Aucun nouveau défaut bloquant du SQL de provisionnement n'a été identifié dans le périmètre examiné.** Une lacune de couverture demeure sur le scénario de concurrence à l'état initial ; elle doit être corrigée avant de considérer la validation concurrente comme complète.

La PR #17 reste un brouillon. Cette revue ne recommande ni fusion ni déploiement réel.

## Vérification des corrections précédentes

### AUTH-01 — search_path des fonctions SECURITY DEFINER

**Statut : corrigé.**

Les deux fonctions `provision_personal_space_for_auth_user` et `handle_new_auth_user_provisioning` utilisent désormais `SET search_path = pg_catalog`. Les objets applicatifs appelés dans leurs corps sont explicitement qualifiés (`public.*`). Cela supprime la dépendance inutile à `public` et `auth` dans le chemin de résolution.

Les privilèges EXECUTE sont révoqués à `PUBLIC`, `anon` et `authenticated`. Les tests CI vérifient à la fois les privilèges et le refus d'appels directs sous les deux rôles clients.

### AUTH-02 — adoption d'un compte XOF archivé

**Statut : corrigé.**

La sélection du compte CASH/XOF à adopter exige maintenant `fa.is_archived = false`. Si aucun compte actif n'est disponible, la fonction crée une nouvelle caisse XOF par défaut. Le smoke test couvre le cas où le seul compte préexistant est archivé et vérifie qu'il ne devient pas la caisse système.

## Finding restant

### P2 — AUTH-04 : le test concurrent ne couvre pas le provisionnement initial sans espace préexistant

**Fichier :** `tests/supabase-ci/concurrency_tests.py`, fonction `test_auth_provisioning_concurrency_and_client_denial`.

Le test insère d'abord l'utilisateur dans `auth.users` alors que le trigger de provisionnement est actif. À la fin de cet INSERT, le profil, l'espace personnel et la caisse par défaut existent déjà. Les deux appels concurrents suivants testent donc surtout le chemin idempotent sur des lignes préexistantes et le verrouillage de l'espace existant.

Cela ne démontre pas directement le cas concurrent le plus intéressant pour le backfill : deux sessions qui tentent de provisionner simultanément un utilisateur Auth existant alors qu'aucun profil, espace personnel ou compte système n'a encore été créé.

**Correction recommandée :**
- créer un utilisateur Auth de test sans déclencher le provisionnement (par exemple en désactivant temporairement le trigger dans la base CI jetable, puis en le réactivant) ;
- lancer ensuite deux appels simultanés au helper pour cet utilisateur ;
- vérifier exactement un profil, un espace personnel et une caisse système XOF active ;
- vérifier que les deux appels se terminent sans erreur inattendue.

Ce point est une lacune de preuve par test, pas un défaut démontré dans l'algorithme : l'INSERT avec contrainte unique et le `SELECT ... FOR UPDATE` sur l'espace personnel semblent assurer la sérialisation attendue. Le test proposé doit toutefois confirmer ce comportement dans le cas initial.

## Vérifications du workflow

- Le workflow se déclenche sur les pushes de la branche de correction.
- Le filtre `pull_request` inclut la branche cible réelle de la PR #17 (`implementation/supabase-auth-provisioning-v1`).
- Le run `50491542217` a terminé avec succès ; les étapes d'application DDL/RPC, smoke tests, provisionnement Auth et concurrence sont toutes marquées réussies.
- La base CI est un PostgreSQL 18 jetable avec shim Auth minimal, pas une instance Supabase complète.

## Limites restantes avant une validation réelle

Le workflow ne prouve toujours pas le comportement avec GoTrue, les rôles et privilèges d'un projet Supabase réel, PostgREST, les JWT, les flux de confirmation e-mail ou les politiques RLS réelles. Une validation ultérieure devra se faire dans un projet Supabase de développement isolé, avec données fictives et secrets gérés hors du dépôt.

## Décision

- **AUTH-01 :** corrigé.
- **AUTH-02 :** corrigé.
- **AUTH-04 :** test complémentaire recommandé avant approbation finale.
- **CI PostgreSQL 18 :** réussie sur le commit examiné.
- **Fusion / déploiement :** non recommandés à ce stade.
- **Staging, production et données financières réelles :** non consultés ni modifiés.
