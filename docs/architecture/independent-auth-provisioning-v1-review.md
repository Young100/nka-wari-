# Revue indépendante — Provisionnement Supabase Auth v1

**Périmètre :** commit `10622c752cf512078e49f79f165004ea8a809281`, PR #15.  
**Méthode :** lecture statique du SQL, du DDL core v3, des tests CI et du workflow. Aucun SQL n'a été exécuté sur un projet Supabase réel.

## Conclusion

**Avis : corriger avant validation finale ; ne pas fusionner ni déployer ce brouillon en l'état.**

Le flux général est cohérent : l'identité vient de `auth.users`, les espaces existants sont réutilisés, le compte XOF est marqué explicitement, l'inscription et le provisionnement sont transactionnels, et aucun solde initial artificiel n'est créé. Le run PostgreSQL 18 valide le scénario simulé.

La revue relève deux améliorations de sécurité/robustesse de niveau P2 et une lacune de couverture de test. Aucun contournement direct de privilèges client n'a été démontré dans le SQL lu.

## Findings

### P2 — AUTH-01 : durcir le search_path des fonctions SECURITY DEFINER

**Fichier :** `docs/architecture/supabase-auth-provisioning-v1-draft.sql`  
**Fonctions :** `provision_personal_space_for_auth_user` et `handle_new_auth_user_provisioning`

Les deux fonctions déclarent `search_path = pg_catalog, public, auth`. Les références aux tables et fonctions applicatives sont actuellement qualifiées, ce qui réduit fortement le risque immédiat. Toutefois, inclure `public` et `auth` dans le chemin de résolution d'une fonction `SECURITY DEFINER` n'est pas nécessaire ici et augmente la surface de risque en cas de privilèges CREATE trop permissifs ou d'évolution future du code.

**Correction recommandée :**
- utiliser `SET search_path = pg_catalog` ;
- conserver les références aux objets applicatifs explicitement qualifiées (`public.*`, `auth.*`) ;
- ajouter un test de privilèges confirmant qu'aucun rôle client ne peut créer d'objet dans les schémas concernés.

### P2 — AUTH-02 : ne pas adopter un compte XOF archivé comme caisse par défaut

**Fichier :** `docs/architecture/supabase-auth-provisioning-v1-draft.sql`  
**Requête :** sélection du plus ancien compte `CASH/XOF` avant son marquage `is_system_default = true`.

La table `financial_accounts` possède un champ `is_archived`, mais la requête d'adoption ne filtre pas les comptes archivés. Si un ancien utilisateur ne possède qu'un compte XOF archivé, celui-ci devient sa caisse système par défaut. L'interface et les règles métier pourraient ensuite refuser les opérations sur ce compte ou présenter un compte inactif comme compte principal.

**Correction recommandée :**
- ajouter `AND fa.is_archived = false` à la sélection du compte à adopter ;
- si aucun compte XOF actif n'existe, créer une nouvelle caisse système active ;
- ajouter un test couvrant le cas « compte XOF archivé uniquement ».

## Lacune de tests — AUTH-03 : concurrence du provisioning

Le verrouillage de la ligne `personal_spaces` devrait sérialiser les appels concurrents pour un même utilisateur une fois l'espace créé. C'est une bonne protection. Néanmoins, les tests actuels ne démontrent pas ce comportement avec deux sessions simultanées, ni le cas de deux backfills concurrents.

**Test recommandé :**
- lancer deux sessions qui provisionnent simultanément le même utilisateur ;
- vérifier exactement un profil, un espace personnel et une caisse système ;
- vérifier l'absence d'erreur de conflit unique non gérée et l'absence de doublon.

Le contrôle actuel de `has_function_privilege` est utile, mais un test complémentaire sous `SET ROLE authenticated` et `SET ROLE anon` peut vérifier concrètement que l'appel direct aux deux fonctions privées est refusé.

## Limites de validation

Le succès du workflow concerne PostgreSQL 18 avec un shim minimal `auth.users`. Il ne valide pas :
- les triggers dans le véritable schéma géré par Supabase Auth/GoTrue ;
- le comportement des rôles et privilèges du projet Supabase cible ;
- les JWT, PostgREST, les politiques RLS réelles ou les flux de confirmation d'e-mail ;
- la migration des identifiants Firebase historiques vers les UUID Supabase.

Ces validations doivent être réalisées dans un projet Supabase de développement isolé, avec données fictives, après correction des points ci-dessus.

## Décision

- **CI PostgreSQL 18 :** réussie sur le commit revu.
- **Revue statique :** corrections P2 recommandées avant approbation.
- **Fusion / déploiement :** non autorisés à ce stade.
- **Production, staging et données réelles :** non consultés ni modifiés.
