# Revue indépendante — DDL core v3 et RPC financières v1

**Statut :** revue statique approfondie du code présent sur `ci/postgres18-financial-rpcs`, HEAD `1ee5fa54df6a0fc6261279c83fd01033c5154886`.

**Périmètre :** `docs/architecture/supabase-core-ddl-v3-draft.sql`, `docs/architecture/supabase-financial-rpcs-v1-draft.sql`, les tests smoke et multi-session du harnais PostgreSQL 18.

**Nature de la revue :** lecture statique et confrontation avec les tests présents. Le workflow PostgreSQL 18 du HEAD a réussi (run 50489023724), mais ce succès ne constitue pas une validation Supabase Auth / GoTrue / PostgREST réelle. Aucun projet Supabase, staging, production, secret ou donnée réelle n'a été utilisé.

## Synthèse

Les RPC ont une bonne base transactionnelle : identité tirée de `auth.uid()`, écritures financières atomiques, idempotence transactionnelle, verrouillage ordonné des comptes lors d'un transfert, compensation append-only et absence de DML client direct sur le journal.

**Avis : ne pas fusionner ni déployer les brouillons SQL en l'état.** La revue identifie trois points P1 à traiter avant une intégration métier : invariance du périmètre des comptes après écriture, cycle d'activation des collaborateurs et précision monétaire XOF. Les tests RLS des collaborateurs sont également insuffisants pour considérer la frontière multi-tenant validée.

## Findings

### P1 — Le périmètre d'un compte peut changer après la création d'écritures

**Emplacement :** `supabase-core-ddl-v3-draft.sql`, table `financial_accounts` et politique `accounts_update` (autour des lignes 158 et 493) ; trigger `assert_transaction_account_scope` (autour de la ligne 262).

**Constat :** la politique `accounts_update` autorise une mise à jour de la ligne entière si l'utilisateur possède le compte personnel ou dispose de `accounts.write` dans le nouvel espace professionnel. Elle ne limite pas les colonnes modifiables. Or les transactions enregistrent une copie de `personal_space_id`, `business_space_id` et `activity_id`. Le trigger `assert_transaction_account_scope` vérifie la cohérence uniquement lors de l'insertion d'une transaction ; il ne protège pas les transactions déjà présentes lorsqu'un compte est ensuite déplacé vers un autre espace ou une autre activité.

**Scénario :** un propriétaire ou collaborateur autorisé modifie le `business_space_id` ou l'`activity_id` d'un compte déjà utilisé. Les écritures historiques conservent l'ancien périmètre tandis que le compte appartient désormais au nouveau. Les politiques RLS des transactions et du compte peuvent alors présenter des historiques incohérents, cacher des écritures à l'ancien espace ou les dissocier du compte courant.

**Correction recommandée :**
- rendre immuables après la première écriture les champs d'identité financière : `owner_user_id`, `personal_space_id`, `business_space_id`, `activity_id` et `currency` ;
- faire respecter cette règle par un trigger SQL, pas uniquement par l'interface ;
- idéalement, ne jamais déplacer un compte qui a un historique : créer un nouveau compte et passer par une opération d'ouverture ou un transfert auditable ;
- ajouter un test négatif qui tente de changer le périmètre d'un compte possédant déjà des transactions et vérifie le rejet.

### P1 — Le modèle d'invitation permet l'activation directe d'un membre

**Emplacement :** `supabase-core-ddl-v3-draft.sql`, `workspace_members_owner_manage` (autour de la ligne 433), table `workspace_members`.

**Constat :** la politique `FOR ALL` permet à toute identité disposant de `members.manage` d'insérer ou modifier les lignes de membres. La colonne `status` accepte `ACTIVE`, et la politique ne force pas un nouvel enregistrement à commencer par `INVITED`, ni ne réserve l'activation au compte invité. La politique ne fige pas non plus `user_id`, `business_space_id` ou `invited_by` lors d'une mise à jour.

**Scénario :** un gestionnaire peut créer directement une adhésion active pour un UUID arbitraire, ou réaffecter une adhésion existante à une autre identité, sans étape d'acceptation démontrée par le schéma. Cela court-circuite un cycle d'invitation fiable si l'application s'appuie directement sur ces droits RLS.

**Correction recommandée :**
- séparer les opérations d'invitation, d'acceptation, de suspension et de révocation ;
- limiter la création par un gestionnaire au statut `INVITED` ;
- réserver l'acceptation à l'utilisateur dont `auth.uid() = user_id`, via une RPC dédiée qui vérifie l'invitation en attente ;
- interdire la modification de `user_id`, `business_space_id` et `invited_by` après création ;
- ajouter des tests owner / gestionnaire / invité / autre utilisateur, y compris activation frauduleuse et réaffectation d'identité.

Si le produit choisit explicitement de faire confiance à un administrateur pour activer un membre sans acceptation, ce choix doit être documenté comme règle métier et protégé par une opération dédiée, plutôt que laissé implicite dans une politique `FOR ALL`.

### P1 — Les montants XOF acceptent des fractions de franc

**Emplacement :** table `transfers` et table `transactions` dans le DDL v3 ; validations de montant dans `create_manual_transaction` (autour de la ligne 216) et `create_transfer` (autour de la ligne 408).

**Constat :** les validations imposent au plus deux décimales pour toutes les devises. Ainsi, des montants tels que 100,50 XOF sont acceptés. Pour Nka Wari au Burkina Faso, le XOF n'a pas de sous-unité monétaire en circulation comptable ; accepter des fractions introduit des valeurs non représentables dans les flux courants et peut créer des écarts d'arrondi à l'export ou au rapprochement.

**Correction recommandée :**
- confirmer la règle produit « XOF entier ; EUR/USD deux décimales » ;
- l'appliquer dans les deux RPC et dans les contraintes SQL des deux tables, afin qu'aucun autre chemin d'écriture ne puisse la contourner ;
- ajouter des tests d'acceptation et de rejet pour les trois devises ;
- ne pas convertir ni arrondir silencieusement une saisie XOF fractionnaire : la rejeter explicitement.

### P1 — La frontière RLS des collaborateurs n'est pas testée par le harnais actuel

**Emplacement :** `tests/supabase-ci/10_financial_rpcs_smoke.sql` et `tests/supabase-ci/README.md`.

**Constat :** les tests actuels valident principalement l'isolation entre deux propriétaires personnels. Ils ne créent pas de `business_spaces`, de `workspace_members` ni de `workspace_member_permissions`. Ils ne testent donc pas les chemins centraux de `has_business_space_permission`, les permissions ALLOW/DENY, les membres suspendus/révoqués, ni les frontières `accounts.read`, `accounts.write`, `ledger.read`, `ledger.write` et `members.manage`.

**Risque :** les règles multi-tenant et collaborateurs sont l'une des zones les plus sensibles du produit. Une CI verte sur les comptes personnels ne prouve pas que les collaborateurs ne peuvent ni lire ni modifier les espaces d'autrui.

**Correction recommandée :** enrichir le harnais avec au minimum :
1. propriétaire d'un espace professionnel ;
2. membre actif avec `ledger.read` seulement ;
3. membre actif avec `ledger.write` ;
4. membre avec un DENY explicite ;
5. membre suspendu puis révoqué ;
6. utilisateur externe non membre.

Tester pour chaque identité les lectures RLS, les appels RPC, l'écriture de comptes et la gestion des permissions. Vérifier également que la révocation d'un droit empêche un nouvel appel et un replay idempotent.

### P2 — Le helper SECURITY DEFINER de permission conserve EXECUTE par défaut à PUBLIC

**Emplacement :** `supabase-core-ddl-v3-draft.sql`, fonction `has_business_space_permission` (autour de la ligne 118).

**Constat :** contrairement à `can_read_transfer` et `can_write_financial_account`, la fonction `has_business_space_permission` ne révoque pas explicitement EXECUTE à `PUBLIC` et `anon`. PostgreSQL accorde EXECUTE à PUBLIC par défaut lors de la création d'une fonction.

La fonction dérive bien l'identité de `auth.uid()` et ne renvoie qu'un booléen ; je ne relève donc pas ici de lecture directe de données d'un autre utilisateur. C'est néanmoins une interface SECURITY DEFINER exposée inutilement, et son contrat d'accès dépend des privilèges par défaut du projet.

**Correction recommandée :** `REVOKE ALL` sur la signature depuis `PUBLIC, anon`, puis `GRANT EXECUTE` à `authenticated` uniquement. Ajouter un contrôle `has_function_privilege` au harnais.

### P2 — Le motif de compensation peut être tronqué silencieusement

**Emplacement :** `supabase-financial-rpcs-v1-draft.sql`, validation de `p_reason` et insertion de la compensation (autour des lignes 597 et 737).

**Constat :** la fonction accepte un motif jusqu'à 500 caractères, mais le copie dans `label` avec `left(..., 250)`. La partie excédentaire est perdue sans signalement. Le motif est une information d'audit et ne devrait pas être tronqué silencieusement.

**Correction recommandée :** soit limiter explicitement `p_reason` à la longueur réellement conservée, soit ajouter une colonne dédiée `reason` avec une limite adaptée et conserver l'intégralité du texte.

## Points positifs confirmés

- Les RPC utilisent `auth.uid()` comme identité d'acteur et séparent `created_by_user_id` du propriétaire financier.
- Les réservations d'idempotence, écritures métier et statuts `COMPLETED` sont dans la même transaction PostgreSQL.
- Les transferts verrouillent les comptes dans un ordre stable et écrivent les deux jambes dans la même transaction.
- Le trigger différé contrôle la présence d'une jambe DEBIT et d'une jambe CREDIT cohérentes.
- Les transactions et transferts sont protégés contre UPDATE/DELETE ; les clients n'ont pas de DML direct sur le journal.
- Les compensations créent une écriture inverse et ne modifient pas l'original.
- Les tests multi-session couvrent les collisions de clé d'idempotence, les transferts inversés, les compensations concurrentes et le rollback d'une seconde jambe en échec.

## Limites restantes avant toute intégration Supabase réelle

1. Valider les migrations sur un projet Supabase de développement distinct, jamais sur la production.
2. Tester avec de vrais JWT Supabase, GoTrue et PostgREST ; le shim CI ne reproduit pas ces composants.
3. Compléter le cycle de provisioning `profiles` / espace personnel et l'invitation des collaborateurs.
4. Ajouter les tests RLS collaborateurs décrits plus haut.
5. Décider et imposer la règle de précision XOF.
6. Ajouter une RPC dédiée à l'ouverture de solde et une compensation atomique de transfert avant de considérer le périmètre comptable complet.
7. Réaliser une revue de migration des identifiants Firebase existants vers les UUID Supabase, avec stratégie de correspondance et tests de reprise.

## Décision de revue

**À corriger avant intégration :** les quatre findings P1.

**À durcir avant déploiement :** les deux findings P2.

Cette revue n'applique aucune modification aux fichiers SQL d'implémentation et n'autorise ni migration réelle, ni merge, ni déploiement.
