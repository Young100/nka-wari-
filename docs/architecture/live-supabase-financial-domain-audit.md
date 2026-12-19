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
