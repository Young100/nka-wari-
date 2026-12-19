# Revue de conception — DDL cœur Supabase v3

> Statut : brouillon de conception non approuvé pour déploiement. Le DDL v3 a été appliqué et validé dans le conteneur PostgreSQL 18 éphémère de GitHub Actions ; il n'a pas été appliqué à un projet Supabase persistant.

## Changements par rapport à v2

1. **Catalogue des permissions** : ajout de `permission_catalog` avant la table `workspace_member_permissions` (ordre de création corrigé lors de la revue statique) et d'une FK depuis les permissions des membres. Les permissions applicatives sont des clés connues et documentées, notamment `ledger.read` et `ledger.write`.
2. **Traçabilité de l'acteur et idempotence dédiée** : ajout de `created_by_user_id` sur `transactions` et `transfers`, distinct de `owner_user_id`, ainsi que de `financial_idempotency_keys`, dont la clé unique est `(actor_user_id, operation, idempotency_key)`. L'acteur collaborateur reste traçable sans devenir propriétaire des fonds.
3. **Comparaison de requête sûre** : le registre stocke `request_payload JSONB`, plutôt qu'un hash transmis par le client. Les RPC devront construire elles-mêmes un objet JSON canonique à partir des paramètres validés, puis comparer l'égalité JSONB. Aucun hash fourni par le navigateur ne sera accepté.
4. **Confidentialité de l'idempotence** : RLS activée, aucune policy client, privilèges directs révoqués pour `anon` et `authenticated`. Les RPC contrôlées seront les seules à lire/écrire ce registre.
5. **Lecture des transferts par collaborateurs** : ajout de `can_read_transfer`, fonction `SECURITY DEFINER` utilisant `auth.uid()` et vérifiant l'accès de lecture sur les deux comptes source/cible. Cela évite de confondre propriété du compte et identité du collaborateur, et évite que la RLS de `financial_accounts` masque les comptes lors du contrôle.

## Invariants attendus des futures RPC

- Une opération est idempotente par acteur, type d'opération et clé.
- Une clé rejouée avec le même payload canonique retourne le même résultat ; une clé rejouée avec un payload différent produit un conflit.
- L'acteur n'est jamais utilisé comme propriétaire financier par défaut.
- Les permissions de lecture et d'écriture du journal sont séparées.
- Un transfert n'est lisible que si l'appelant peut lire chacun de ses deux comptes.
- Les écritures de journal restent append-only.

## Limites restantes avant toute implémentation

- Les RPC `create_manual_transaction`, `create_transfer` et `compensate_transaction` sont définies dans le fichier compagnon `supabase-financial-rpcs-v1-draft.sql`, qui reste un brouillon non approuvé pour déploiement.
- L'invariant différé garantissant exactement deux jambes d'un transfert est défini dans ce fichier RPC compagnon et couvert par les tests CI PostgreSQL 18.
- Le registre d'idempotence est utilisé par les RPC privilégiées ; les accès directs des rôles clients restent révoqués.
- La référence documentaire des transferts et son compteur atomique restent à concevoir.
- La politique de transfert inter-espace doit être validée : la v2 impose même propriétaire et même devise aux deux comptes.
- La portée et les droits du propriétaire de l'espace doivent être testés avec des utilisateurs distincts.
- Les fonctions `SECURITY DEFINER` utilisent un `search_path` fixé à `pg_catalog, pg_temp`, avec `pg_temp` explicitement placé en dernier; les objets applicatifs sont qualifiés par leur schéma.
- Les tests RLS, fonctionnels et de concurrence passent dans le harnais CI PostgreSQL 18 avec un shim minimal de Supabase Auth. Il reste à valider l'intégration réelle GoTrue/JWT/PostgREST sur un projet Supabase de développement isolé.

## Risques / points à vérifier au prochain passage

- Confirmer le comportement de `SECURITY DEFINER` avec les propriétaires de fonctions et les privilèges réels du projet Supabase cible, notamment les privilèges effectifs EXECUTE et l'absence de droits CREATE non maîtrisés sur les schémas exposés.
- Le helper `can_read_transfer` révoque EXECUTE à `PUBLIC`, `anon` et `authenticated`, puis l'accorde à `authenticated` ; le harnais CI vérifie ces privilèges sur PostgreSQL 18, à confirmer également sur l'environnement Supabase cible.
- Tester que le helper retourne false si un des deux comptes est inaccessible, inexistant ou ne correspond pas au propriétaire du transfert.
- Le catalogue des permissions expose uniquement la lecture aux utilisateurs authentifiés ; aucune écriture client n'est accordée.
- Tester les politiques combinées sur `transfers` et `financial_accounts` sans fuite inter-espace.
- Vérifier que les clés d'idempotence sont toujours créées et finalisées dans une seule transaction RPC.

## Interdictions

Aucune exécution SQL sur une base persistante, aucune migration distante, aucun changement Supabase, aucune migration de données et aucune opération de production. Les seules applications SQL effectuées sont celles du conteneur CI éphémère. Aucun changement de `main`.
