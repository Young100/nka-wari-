# Audit source des RPC financières live — 2026-12-19

## Portée et provenance

Audit en lecture seule du projet Supabase `mpsbzyiewkfanjmisogt` le 19 décembre 2026.
Les définitions courantes ont été extraites de `pg_proc` avec `pg_get_functiondef`.
Les migrations historiques correspondantes ont été retrouvées dans
`supabase_migrations.schema_migrations` (31 migrations présentes, 184 463 octets de SQL
au total). Elles ne sont pas encore versionnées dans le dépôt GitHub sous
`supabase/migrations/`.

Fonctions examinées dans `app_private` :

- `create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamptz,numeric,text,text)`
- `accept_interspace_transfer(uuid)`
- `validate_transaction(uuid)`
- `reverse_interspace_transfer(uuid,text)`
- `reverse_transaction(uuid,text)`

Migrations sources pertinentes :

- `20261203232932_lot_5_10_3_interspace_transfer_rpcs_balances_and_expiry`
- `20261203233049_lot_5_10_3_atomic_interspace_transfer_reversal`
- `20261203234716_fix_interspace_transfer_initiator_permissions`
- `20261203234802_fix_internal_transfer_balance_guard_permissions`

La migration 20261203234716 remplace la version initiale de
`create_interspace_transfer`. Toute correction doit partir de la définition live
finale, et non de la première version historique.

## État de sécurité commun observé

Les cinq fonctions sont dans `app_private`, en `SECURITY DEFINER`, avec
`SET search_path TO ''`. Les objets métier sont qualifiés par leur schéma.
L'acteur est dérivé de `auth.uid()`; les permissions sont contrôlées par
`app_private.has_permission`. Les signatures et noms de fonctions ont été
confirmés sur la base live.

## Défauts opérationnels confirmés

### 1. Ordre de verrouillage des comptes non déterministe

Les fonctions suivantes verrouillent les comptes dans l'ordre logique source puis
destination, et non selon un ordre total stable par UUID :

- `create_interspace_transfer` : source puis destination.
- `accept_interspace_transfer` : source puis destination.
- `validate_transaction`, pour `transaction_type = 'transfer'` : source puis
  destination.
- `reverse_interspace_transfer` : verrouille d'abord le transfert et les deux
  transactions d'origine, puis appelle deux validations de contrepassation l'une
  après l'autre. Ces validations prennent les verrous des comptes via
  `validate_transaction`.

Deux opérations concurrentes visant les mêmes comptes en sens inverse peuvent
donc acquérir les mêmes verrous dans des ordres opposés. PostgreSQL préserve
l'intégrité en annulant l'une des transactions, mais l'application reçoit une
erreur de deadlock (`40P01`). Il faut verrouiller les deux comptes selon un ordre
global unique (UUID ASC) dans tous les chemins concernés, avant toute lecture
`FOR UPDATE` de ces comptes. Après le verrou groupé, relire les lignes sans
réacquérir les verrous dans un ordre différent.

Patron à tester et à réutiliser :

```sql
perform 1
from public.financial_accounts fa
where fa.id = any (array[first_account_id, second_account_id]::uuid[])
order by fa.id
for update;
```

**Correction issue de la revue du graphe d'appels :** la compensation
inter-espace ne doit pas verrouiller les comptes avant les transactions
d'origine. `validate_transaction` verrouille la transaction puis le compte ;
un pré-verrouillage compte suivi d'une attente sur une transaction peut créer
un cycle transaction ↔ compte.

L'ordre corrigé est : verrou de la demande `interspace_transfers`, vérification
des permissions, verrous des deux transactions d'origine par UUID croissant,
puis verrous des comptes par UUID croissant, puis création/validation des
contrepassations. Cet ordre doit être confirmé contre tous les triggers et RPC
qui touchent ces relations. Voir
`live-supabase-rpc-lock-order-correction-v1.md`.

### 2. Idempotence incomplète de la création inter-espace

La définition live de `create_interspace_transfer` :

- accepte une clé idempotence NULL ;
- valide une clé non NULL de longueur 8 à 200 ;
- recherche une clé existante avant insertion ;
- compare seulement les comptes source/destination, les deux montants, les frais
  et le taux de change ;
- ne compare pas tous les champs métier du payload (notamment provenance/provider
  du taux, horodatage du taux et note) ;
- ne traite pas explicitement la collision concurrente où deux appels avec la
  même clé ne voient initialement aucune ligne, puis se rencontrent sur l'index
  unique.

Contrat cible :

- clé obligatoire, non vide, longueur 1 à 128 (ou une limite unique documentée et
  alignée sur tous les clients) ;
- empreinte ou comparaison canonique de l'intégralité du payload métier ;
- même clé + même payload : retourner la ressource existante et son état ;
- même clé + payload différent : conflit explicite ;
- collision unique concurrente : récupérer et comparer la ligne gagnante dans un
  bloc de gestion d'exception/subtransaction, sans consommer une seconde référence
  ni créer de réservation supplémentaire.

La normalisation du payload doit préciser le traitement de NULL, des décimaux,
des devises et des timestamps. Ne pas comparer une chaîne JSON construite avec
des ordres de clés variables.

### 3. Idempotence de l'acceptation et de la compensation

- `accept_interspace_transfer` retourne seulement l'identifiant et l'état lorsque
  le transfert n'est plus `pending_acceptance`. Un rejeu après succès ne renvoie
  pas les identifiants des deux écritures comptables ni celui de l'écriture de frais.
- `reverse_interspace_transfer` refuse un transfert déjà compensé au lieu de
  retourner les identifiants des deux contrepassations existantes.
- `reverse_transaction` refuse également une seconde compensation au lieu de
  retourner la compensation existante.

Les opérations de réponse doivent être réentrantes : après verrouillage de la
ressource, un rejeu doit renvoyer les identifiants déjà persistés. Une tentative
avec un payload ou un motif incompatible doit renvoyer un conflit explicite.
L'acceptation reste protégée par le verrou de ligne du transfert ; les tests
doivent prouver qu'un double appel ne poste jamais deux fois.

### 4. Frais de transfert lors d'une compensation

La compensation inter-espace retourne explicitement `fee_reversed: false`.
Les deux jambes principales sont contrepassées, mais l'écriture de frais créée à
l'acceptation ne l'est pas. Ce point est une politique métier à décider
séparément : conserver les frais comme coût non remboursable ou contrepasser aussi
l'écriture de frais. Le correctif technique ne doit pas modifier cette politique
implicitement.

## Ordre de correction recommandé

1. Capturer les définitions live exactes comme source de travail et les comparer
   aux quatre migrations sources ci-dessus.
2. Écrire les patches complets des cinq RPC à partir de leurs définitions live,
   en conservant permissions, validations métier, sécurité et réponses existantes.
3. Introduire l'ordre de verrouillage UUID ASC dans création, acceptation,
   validation de transfert interne et compensation inter-espace.
4. Rendre la clé obligatoire et l'idempotence complète dans la création
   inter-espace ; traiter les collisions concurrentes.
5. Rendre acceptation et compensations réentrantes avec retour des identifiants
   persistés.
6. Construire les tests multi-session PostgreSQL 18 et les tests RLS avec rôles
   `anon`/`authenticated` et claims JWT synthétiques.
7. Ne pas retirer l'INSERT direct sur `transactions` avant que les RPC de création
   transactionnelle avec référence et clé idempotence soient implémentées et que
   tous les clients soient migrés.

## Matrice de tests obligatoire

- création simultanée A→B et B→A ;
- acceptation simultanée de transferts opposés ;
- validations simultanées de transferts internes opposés ;
- compensations simultanées de transferts opposés ;
- rejeu simultané d'une même clé de création ;
- même clé avec payload différent ;
- double acceptation ;
- double compensation inter-espace ;
- double compensation d'une transaction ordinaire ;
- réservations concurrentes ne dépassant jamais le solde disponible ;
- rollback intégral après erreur sur une jambe ou sur les frais ;
- absence de contournement RLS avec des JWT distincts.

Capturer au minimum SQLSTATE `40P01`, `55P03` et `23505`. L'ordre déterministe
est le mécanisme principal ; un retry borné avec jitter peut compléter la
résilience mais ne remplace pas le verrouillage cohérent.

## Garde-fous

- Audit et extraction effectués en lecture seule.
- Aucun SQL appliqué au projet Supabase.
- Aucune donnée financière réelle modifiée.
- Aucun changement de permissions métier ni de politique de frais.
- Aucun merge ou déploiement.
- La fondation de références v1 reste un draft indépendant ; ses tests CI
  PostgreSQL 18 ont réussi dans le run 50518617621.
