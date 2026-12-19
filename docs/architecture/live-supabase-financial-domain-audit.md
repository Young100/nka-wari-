# Audit du modèle financier Supabase live

> Audit en lecture seule du projet `mpsbzyiewkfanjmisogt`, le 19 décembre 2026. Aucun SQL distant n'a été exécuté pour modifier le schéma ou les données. Les cinq tables financières examinées sont vides.

## 1. Périmètre observé

Tables :
- `financial_accounts`
- `transactions`
- `transaction_entries`
- `interspace_transfers`
- `financial_overdraft_settings`

Vues :
- `account_balances`
- `account_available_balances`

Toutes ces tables ont RLS activée. Les vues sont en `security_invoker=true`.

## 2. Comptes financiers

`financial_accounts` porte le périmètre workspace/activity, le titulaire du compte Mobile Money, le type, le fournisseur, la devise et le cycle de vie du compte.

Constats confirmés :
- `account_type` est limité à `cash`, `mobile_money`, `bank`, `savings`, `other`.
- La contrainte `financial_accounts_mobile_money_check` exige pour un compte Mobile Money un `provider_code` parmi `orange_money`, `moov_money`, `telecel_money`, `wave` et un `limit_owner_user_id` non nul. Pour les autres types, le titulaire de limite doit être nul.
- Le trigger `guard_financial_account` rend immuables l'identité, le workspace, l'activité, le type, le fournisseur, le titulaire et la devise après création.
- La limite de deux comptes Mobile Money non clôturés par titulaire/opérateur est protégée par verrou advisory transactionnel et comptage. L'hypothèse initiale d'un contournement par titulaire ou fournisseur nul est donc infirmée par la contrainte CHECK.
- Les comptes créés commencent actifs. Les états sont `active`, `archived`, `closed`. La clôture exige un solde nul et l'absence d'opérations/transferts en attente ou en cours.
- Le solde n'est pas stocké dans le compte : il est calculé depuis les écritures des transactions validées.

Point de vigilance applicatif : `account_identifier` peut contenir un numéro/référence. Les interfaces ne doivent pas le rendre visible à des membres qui n'ont pas une permission métier explicite adaptée.

## 3. Journal et transactions

Le modèle sépare :
- `transactions` : entête métier, périmètre, état, type, date, montants, références, métadonnées de change, idempotence et validation ;
- `transaction_entries` : écritures signées qui déterminent les soldes.

Constats confirmés :
- Montants de transaction strictement positifs dans l'entête ; signe comptable porté par `transaction_entries.amount`.
- Devise ISO alpha-3 en majuscules.
- États : `draft`, `pending`, `validated`, `cancelled`.
- Types pris en charge : revenu, dépense, transfert, dépôt, retrait, ouverture, ajustement, contrepassation et jambes de transfert inter-espaces.
- La validation passe par `app_private.validate_transaction`, qui verrouille l'entête, contrôle les permissions, l'état, le compte, le workspace/activity, la devise et le statut du compte avant de créer les écritures.
- Les transferts internes vérifient les deux comptes, leur périmètre, leurs devises, les frais et le taux si les devises diffèrent.
- Les écritures sont immuables : le trigger `transaction_entries_immutable` bloque UPDATE/DELETE. Les corrections passent par des écritures de contrepassation.
- Un index unique limite à une écriture d'ouverture non annulée par compte. Un autre limite à une contrepassation par transaction d'origine.
- La clé d'idempotence des transactions est unique par workspace lorsqu'elle est renseignée.

La politique RLS de `transaction_entries` n'autorise que la lecture selon le périmètre de la transaction parente. Les écritures sont créées par les RPC de validation, pas par un insert client direct.

## 4. Transferts inter-espaces

Le modèle `interspace_transfers` conserve les deux workspaces, les activités et comptes source/destination, les montants et devises, le taux et sa provenance, les frais, l'idempotence, les dates d'expiration et les références des écritures d'origine et de contrepassation.

Cycle observé :
1. `create_interspace_transfer` vérifie l'identité Auth, les comptes actifs, les workspaces actifs, le droit d'initier depuis l'espace source et les règles de change. Il crée une demande `pending_acceptance`.
2. Le trigger de réservation contrôle le solde disponible en tenant compte des demandes inter-espaces en attente et des transactions sortantes réservées.
3. `accept_interspace_transfer` vérifie les permissions du destinataire, verrouille la demande et les comptes, crée les deux jambes du journal, poste les écritures et accepte la demande dans la même transaction SQL.
4. Le rejet et l'expiration libèrent la réservation en changeant l'état de la demande.
5. `reverse_interspace_transfer` exige le droit de contrepassation dans les deux espaces et crée les deux jambes compensatoires dans une seule transaction.

Les demandes inter-espaces ne sont pas modifiables par une politique client directe ; les mutations passent par les RPC `SECURITY DEFINER`, avec `search_path` vide et vérification de `auth.uid()`/permissions.

### Point de décision métier — frais lors d'une contrepassation

La fonction `accept_interspace_transfer` poste les frais comme une dépense distincte dans le workspace source. La fonction `reverse_interspace_transfer` contre-passe les deux jambes principales, mais retourne explicitement `fee_reversed: false` et ne contre-passe pas la dépense de frais.

Ce comportement peut être correct si les frais du prestataire restent dus même lorsque le transfert est retourné. Il ne doit toutefois pas être présenté comme une annulation financière intégrale sans règle métier explicite. Décision à documenter :
- soit les frais restent définitivement comptabilisés lors d'une contrepassation ;
- soit ils sont eux aussi compensés, par une écriture distincte et traçable ;
- soit le traitement dépend de la cause/du statut du transfert, si le métier peut prouver que les frais sont remboursés.

Aucune modification n'est proposée avant cette décision.

### Point de robustesse — ordre des verrous

Les RPC de création et d'acceptation verrouillent successivement les comptes source puis destination avec `FOR UPDATE`. Deux transferts simultanés opposés entre les mêmes comptes peuvent donc tenter d'acquérir les mêmes verrous dans l'ordre inverse et provoquer un deadlock PostgreSQL. La transaction sera annulée (pas de corruption comptable), mais l'appelant peut recevoir une erreur transitoire.

À tester en CI avec deux sessions concurrentes. Si reproduit, imposer un ordre de verrouillage déterministe des comptes (par UUID) dans les chemins création/acceptation, puis retester les transferts et la réservation de solde. Ne pas corriger directement le projet live.

## 5. Permissions et surface RLS

- `financial_accounts` : SELECT/INSERT/UPDATE limités aux permissions `accounts.*`.
- `transactions` : SELECT/INSERT et UPDATE des brouillons/en attente contrôlés par `transactions.*`, avec trigger métier qui impose le cycle de validation.
- `transaction_entries` : SELECT via la transaction parente ; pas de politique client d'écriture.
- `interspace_transfers` : SELECT si le membre possède le droit de lecture du côté source ou destination ; les mutations sont effectuées par RPC.
- `financial_overdraft_settings` : lecture via `accounts.read`; écriture via `set_overdraft_policy`, qui exige `workspace.settings.manage` ou `activity.settings.manage`.
- Les RPC de mutation examinées sont `SECURITY DEFINER`, ont `SET search_path TO ''` et sont exécutables par `authenticated` ; la fonction d'expiration est réservée à `service_role`.

Ces constats proviennent de l'inspection du catalogue et des corps SQL. Ils ne remplacent pas les tests d'intégration avec de vrais JWT, GoTrue et PostgREST.

## 6. Couverture de mapping Firestore

| Modèle Firestore | Cible live | Traitement de migration |
|---|---|---|
| `accounts` | `financial_accounts` | Mapper type + provider ; ne pas importer un solde mutable ; créer une écriture d'ouverture idempotente. |
| `transactions` | `transactions` + `transaction_entries` | Mapper statuts/types, préserver les métadonnées historiques et créer les écritures selon les règles de validation. |
| `transfers` | `transactions` ou `interspace_transfers` | Distinguer transfert intra-workspace et inter-workspace ; préserver taux, frais, provenance, état et deux jambes. |
| `referenceCounters` | absent | Concevoir un compteur atomique workspace/préfixe/année avant migration des devis/factures. |

Les types Mobile Money Firestore doivent être normalisés vers `account_type='mobile_money'` et le `provider_code` approprié, sans perdre Orange Money, Moov Money, Telecel Money ou Wave.

## 7. Suite technique

1. Ajouter des tests PostgreSQL concurrents pour les transferts opposés et la réservation de fonds.
2. Tester négativement les accès RLS aux comptes, transactions, écritures, demandes inter-espaces et paramètres de découvert avec des identités synthétiques.
3. Définir et tester la politique comptable des frais lors d'une contrepassation inter-espace.
4. Concevoir le domaine des compteurs documentaires et sa RPC atomique.
5. Reconstituer les 31 migrations sources exactes avant de fabriquer un historique versionné reproductible.

## 8. Garde-fous

- Audit en lecture seule ; aucune modification du schéma ou des données Supabase.
- Les deux comptes Auth de test restent exclus de toute migration/backfill client.
- Aucune migration reconstruite à partir de noms seulement.
- Aucun merge des PR #21/#22, aucun déploiement, aucune suppression Firebase.


## 9. Analyse approfondie de la concurrence des transferts

L'inspection directe des fonctions live `app_private.create_interspace_transfer` et `app_private.accept_interspace_transfer` confirme que les comptes sont verrouillés dans l'ordre logique source puis destination :

- `create_interspace_transfer` : verrouille le compte source avec `FOR UPDATE`, puis le compte destination.
- `accept_interspace_transfer` : verrouille d'abord la demande de transfert, puis le compte source, puis le compte destination.

Deux opérations concurrentes opposées peuvent donc créer un cycle d'attente sur les deux comptes. PostgreSQL détectera le deadlock et annulera l'une des transactions. Ce n'est pas une corruption silencieuse du journal, mais une erreur opérationnelle évitable.

### Correction proposée — ordre total des verrous

Pour toute opération qui doit verrouiller deux comptes, appliquer le même ordre total, indépendant du sens métier :
1. comparer les deux UUID de comptes ;
2. verrouiller le compte dont l'UUID est le plus petit ;
3. verrouiller ensuite le compte dont l'UUID est le plus grand ;
4. conserver les variables source/destination distinctes pour les validations et écritures métier.

Appliquer cette règle dans `create_interspace_transfer` et `accept_interspace_transfer`. La fonction `reverse_interspace_transfer` verrouille la demande puis les deux entêtes de transaction d'origine ; elle ne verrouille pas directement les comptes dans le code observé. Vérifier néanmoins les verrous pris indirectement par `validate_transaction` avant de conclure à l'absence de cycle global.

Le verrouillage de la ligne `interspace_transfers` dans l'acceptation doit rester avant le posting pour sérialiser les réponses à une même demande. Il faut ensuite maintenir un ordre cohérent entre les lignes de transfert, comptes et transactions dans toutes les RPC qui interagissent.

### Tests de concurrence à ajouter en CI

Sur une base PostgreSQL 18 jetable construite à partir du schéma live et des fonctions live pertinentes (pas à partir du DDL core v3 draft) :

- scénario A : deux créations simultanées A→B et B→A ; aucune session ne doit rester bloquée et aucun deadlock ne doit être signalé ;
- scénario B : deux acceptations concurrentes de transferts opposés entre les mêmes comptes ; les deux sessions doivent terminer sans deadlock, sous réserve que les fonds disponibles suffisent ;
- scénario C : deux sessions acceptent la même demande ; une seule paire de jambes comptables doit être postée, l'autre appel doit retourner l'état final idempotent ;
- scénario D : création simultanée de plusieurs demandes qui consomment presque tout le solde ; les réservations ne doivent jamais dépasser le solde disponible ;
- scénario E : erreur forcée pendant le posting ; aucun état partiel ne doit persister (demande, entêtes, écritures et frais doivent être rollbackés ensemble).

Les tests doivent capturer SQLSTATE `40P01` (deadlock_detected), `55P03` (lock_not_available) et les résultats finaux. Un retry applicatif borné avec jitter peut être ajouté pour les erreurs transitoires PostgreSQL, mais il ne remplace pas l'ordre déterministe des verrous.

### Limite de validation

La base live n'a pas été modifiée. Une fixture réduite ne suffit pas pour prétendre tester le comportement des fonctions live : les tests doivent réutiliser les définitions et triggers réels ou une fixture reproductible explicitement rapprochée du catalogue live. Les tests de concurrence du DDL v3 draft existant ne couvrent pas automatiquement ce cas du schéma live.


## 10. Matrice de tests négatifs RLS à partir des policies live

Les policies actuellement exposées par `pg_policies` sont les suivantes :

| Table | Opération autorisée par policy | Permission requise |
|---|---|---|
| `financial_accounts` | SELECT | `accounts.read` |
| `financial_accounts` | INSERT | `accounts.create` |
| `financial_accounts` | UPDATE | `accounts.update` ou `accounts.archive` ou `accounts.close` |
| `transactions` | SELECT | `transactions.read` |
| `transactions` | INSERT | `transactions.create` |
| `transactions` | UPDATE | statut courant draft/pending et `transactions.update_draft`; le WITH CHECK accepte draft/pending/cancelled |
| `transaction_entries` | SELECT | `transactions.read` sur la transaction parente |
| `interspace_transfers` | SELECT | `accounts.read` sur le périmètre source OU destination |
| `financial_overdraft_settings` | SELECT | `accounts.read` |

Aucune policy client INSERT/UPDATE/DELETE n'est définie sur `transaction_entries` ou `interspace_transfers`. Les paramètres de découvert sont lus via RLS et modifiés par RPC contrôlée.

### Cas négatifs obligatoires

1. Utilisateur anonyme : aucune lecture ni mutation des cinq tables.
2. Membre d'un workspace A sans permission : aucune lecture de compte, transaction, écriture, transfert ou configuration de découvert dans A.
3. Membre de A uniquement : aucune lecture des données privées de B ; un transfert inter-espace reste visible si et seulement si la permission `accounts.read` existe sur au moins l'un des deux côtés, conformément à la policy actuelle.
4. Permission `accounts.read` sans `accounts.create` : lecture possible, insertion compte refusée.
5. Permission `transactions.read` sans `transactions.create` : lecture possible, insertion transaction refusée.
6. Permission `transactions.create` sans `transactions.update_draft` : création autorisée, modification du brouillon refusée.
7. Tentative directe d'insertion, modification ou suppression de `transaction_entries` : refusée par ACL/RLS et trigger d'immutabilité, selon la commande.
8. Tentative directe d'insertion ou modification d'une demande `interspace_transfers` : refusée ; seuls les RPC autorisés doivent changer son état.
9. Permission `accounts.read` sans permission de paramétrage : lecture du découvert possible, modification via RPC refusée.
10. Tentative de changer le workspace, l'activité, le compte financier, le fournisseur, le titulaire ou la devise d'un compte après création : refusée par le trigger de protection même si la policy UPDATE générique s'applique.
11. Tentative de faire passer directement une transaction draft à validated/cancelled ou de modifier une transaction validée : refusée hors du cycle métier autorisé.
12. Un utilisateur ayant accès au workspace mais pas à l'activité concernée ne doit pas obtenir les lignes de l'activité privée, conformément à la sémantique de `has_permission`.

### Point de contrôle important

La policy UPDATE de `transactions` autorise en `WITH CHECK` les statuts `draft`, `pending`, `cancelled`, alors que la clause `USING` limite les lignes initiales à `draft` ou `pending`. La policy seule ne permet donc pas de conclure qu'une annulation directe est exploitable : le trigger `guard_transaction_write` doit être testé avec un vrai JWT authentifié pour confirmer que seuls les chemins autorisés peuvent passer à `cancelled`.

### Exigence de fixture

Ces cas doivent être exécutés avec des rôles `anon` et `authenticated`, des claims JWT `sub` distincts et des membres synthétiques A/B. Il faut définir `request.jwt.claim.sub`/les claims comme le fait PostgREST, et non seulement appeler les fonctions comme superuser. Les tests doivent vérifier les lignes retournées, les SQLSTATE et l'absence de modifications après chaque tentative.


### Complément — ordre de verrouillage du transfert même-workspace

La relecture de `app_private.validate_transaction(uuid)` confirme un troisième chemin de verrouillage : pour `transaction_type='transfer'`, la fonction verrouille d'abord le compte source puis le compte destination. Deux validations simultanées de transferts opposés peuvent donc prendre les deux mêmes comptes dans l'ordre inverse.

Le correctif de l'ordre total UUID ASC doit couvrir les trois fonctions suivantes, et pas seulement les deux RPC inter-espace :
- `create_interspace_transfer` ;
- `accept_interspace_transfer` ;
- `validate_transaction` pour `transaction_type='transfer'`.

Pour les trois fonctions, déterminer les deux UUID, verrouiller les comptes dans l'ordre croissant avec `FOR UPDATE`, puis recharger les lignes source/destination par ID. La vérification du rôle, des devises et du solde reste rattachée aux rôles source/destination, indépendamment de l'ordre physique des verrous.

La policy live `transactions_insert_authorized` et le privilège SQL INSERT autorisent encore les membres disposant de `transactions.create` à créer directement un brouillon. Le trigger impose l'état draft et vérifie la permission, mais n'exige pas de clé d'idempotence ni de référence. Avant le cutover de l'application, il faudra remplacer ce chemin par des RPC de création référencées, puis retirer l'INSERT direct à authenticated après validation de la couverture fonctionnelle. Aucune révocation n'est effectuée pendant l'audit.



### Complément — risque de deadlock dans les compensations inter-espace

La relecture de la définition live de `reverse_interspace_transfer` confirme un chemin indirect supplémentaire : la fonction verrouille la demande et les deux transactions d'origine, crée les deux transactions de contrepassation, puis appelle `validate_transaction` successivement pour chaque jambe. Chaque validation verrouille le compte de sa jambe. Deux compensations simultanées de transferts opposés peuvent donc prendre les comptes A puis B et B puis A, même si `validate_transaction` ne traite qu'un compte par contrepassation.

Le correctif complet doit donc couvrir quatre fonctions :
- `create_interspace_transfer` : verrouiller source/destination en UUID ASC ;
- `accept_interspace_transfer` : même ordre après verrouillage du parent ;
- `validate_transaction` : pour un transfert même-workspace, verrouiller les deux comptes en UUID ASC ;
- `reverse_interspace_transfer` : verrouiller les deux comptes des jambes originales en UUID ASC avant les deux appels à `validate_transaction`.

Tests multi-session à ajouter : compensations simultanées A→B et B→A, en plus des créations et acceptations opposées. Conserver le verrou du parent de transfert avant les verrous comptes pour sérialiser les opérations sur une même demande. Aucune fonction distante n'a été modifiée.
