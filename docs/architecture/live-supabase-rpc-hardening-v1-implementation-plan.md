# Implémentation v1 — durcissement des RPC de transfert live

Date : 19 décembre 2026  
Statut : plan d'implémentation vérifié, aucun SQL exécuté sur Supabase réel.

## 1. CI et état du dépôt

Le workflow PostgreSQL 18 run `50520439930` est terminé avec **5/5 jobs réussis** :

- DDL/RPC financiers du DDL v3 historique et concurrence multi-session ;
- ACL/RLS de `account_available_balances` ;
- fondation des références NW/TRF/ACT, concurrence et preflight fail-closed ;
- provisionnement Auth, idempotence, RLS et rollback ;
- helper de verrouillage des comptes, tests multi-session sur fixture réduite et contrôle statique des points d'intégration du nouveau draft.

Le cinquième job valide le helper isolément et les contrats statiques du brouillon ; il **ne compile ni n'exécute encore les cinq RPC live modifiées**. Aucun job actuel ne remplace une validation intégrée du patch complet contre une fixture reproduisant les 31 migrations live, ni des appels réels via GoTrue/PostgREST/JWT.

## 2. Signatures live exactes

Les fonctions sont dans `app_private`, `SECURITY DEFINER`, `search_path = ''`.
Leurs ACL live donnent EXECUTE à `authenticated` (et selon fonction à
`service_role`) ; aucune permission ne doit être élargie.

Signatures extraites de `pg_proc` :

- `create_interspace_transfer(uuid, uuid, numeric, numeric, numeric, text, text, timestamptz, numeric, text, text)`
- `accept_interspace_transfer(uuid)`
- `validate_transaction(uuid)`
- `reverse_interspace_transfer(uuid, text)`
- `reverse_transaction(uuid, text)`

Correction : les anciennes notes contenaient une signature erronée de
`create_interspace_transfer` (un argument numeric supplémentaire et types décalés).
Toute migration et tout test doivent utiliser la signature exacte ci-dessus.

## 3. Schéma et contraintes live confirmés

`interspace_transfers` possède les colonnes :
- source/destination workspace, activity et account ;
- source/destination amount et currency ;
- `exchange_rate`, `exchange_rate_source`, `exchange_rate_provider`,
  `exchange_rate_at` ;
- `fee_amount`, `fee_currency`, `idempotency_key`, `note` ;
- `source_transaction_id`, `destination_transaction_id` ;
- métadonnées de contrepassation et identifiants des deux contrepassations.

L'index unique existant est :
`(source_workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.

La contrainte actuelle accepte une clé NULL ou de longueur 8 à 200. La colonne
est nullable. La cible v1 proposée est non-null, non-blanc, longueur 1 à 128.
Le changement doit remplacer explicitement la contrainte existante et ajouter
NOT NULL seulement après un preflight qui vérifie l'absence de lignes historiques
avec clé NULL ou invalide. Le dernier audit indiquait les tables financières vides,
mais la migration doit refaire le preflight au moment de son exécution.

La table live n'a pas encore de colonne `reference` pour TRF. La fondation
documentaire v1 la crée et installe l'allocation de référence. La migration de
durcissement des RPC dépend donc de la fondation des références et doit être
testée après celle-ci. Les RPC ne doivent pas inventer ou allouer un numéro côté
client.

## 4. Stratégie de verrouillage

Ajouter un helper privé unique `app_private.lock_financial_accounts_in_order(uuid[])`.
Il parcourt les UUID distincts non nuls par ordre croissant et verrouille chaque
compte individuellement. L'argument tableau est nécessaire pour les contrepassations
dont les écritures d'origine peuvent référencer plusieurs comptes. Le helper ne
retourne aucune donnée métier, n'est pas exécutable par les rôles clients et ne
doit pas être exposé comme RPC.

Patron interne :

```sql
for account_id in
  select distinct u.candidate_id
  from pg_catalog.unnest(coalesce(target_account_ids, '{}'::uuid[])) as u(candidate_id)
  where u.candidate_id is not null
  order by u.candidate_id
loop
  perform 1 from public.financial_accounts fa
  where fa.id = account_id
  for update;
  if not found then
    raise exception 'Financial account not found' using errcode = 'P0002';
  end if;
end loop;
```

Après ce helper, les fonctions relisent et valident les deux comptes. Les éventuels
`SELECT ... FOR UPDATE` historiques deviennent réentrants car les deux verrous
sont déjà acquis dans l'ordre canonique.

Points d'insertion :
- création inter-espace : verrouiller les deux comptes avant lecture/validation ;
- acceptation : verrouiller les deux comptes après le verrou de la demande et
  avant création des écritures ;
- validation transfert interne : verrouiller source/destination via le
  helper après validation du type/état et avant lecture des comptes ;
- validation d'une contrepassation : verrouiller la transaction d'origine,
  collecter tous les comptes distincts de ses écritures, puis verrouiller ces
  comptes par UUID croissant avant insertion des écritures inverses ;
- compensation inter-espace : verrouiller d'abord la demande, vérifier les
  permissions, verrouiller les deux transactions d'origine par UUID croissant,
  collecter les comptes de leurs écritures, puis verrouiller ces comptes par
  UUID croissant avant de créer et valider les deux contrepassations ;
- compensation ordinaire : verrouiller la transaction d'origine ; la validation
  de la contrepassation applique ensuite le même helper sur tous les comptes
  présents dans le journal d'origine.

**Ordre global corrigé :** lorsqu'un chemin doit verrouiller à la fois des lignes
de transactions existantes et des comptes, il acquiert d'abord les transactions
par UUID croissant, puis les comptes par UUID croissant. Ne jamais prendre un
verrou de compte avant d'attendre une transaction existante. La demande
`interspace_transfers` reste verrouillée en premier pour sérialiser ses
opérations ; vérifier qu'aucun autre chemin ne prend cette demande après avoir
verrouillé transaction ou compte. Cette correction est détaillée dans
`live-supabase-rpc-lock-order-correction-v1.md` et remplace le précédent ordre
décrit pour la compensation inter-espace.

## 5. Contrat d'idempotence v1

### Création

- Clé obligatoire : `btrim(key) <> ''`, longueur 1 à 128.
- Comparaison payload via `IS DISTINCT FROM` pour traiter correctement NULL :
  comptes source/destination, montants, frais, devises, taux, source/fournisseur/
  timestamp du taux et note.
- Une même clé et un payload identique retournent le transfert existant avec
  `idempotent_replay=true`, son statut et sa référence TRF si la fondation est
  installée.
- Une même clé avec un payload différent retourne un conflit explicite.
- La collision sur l'index unique doit être gérée dans un bloc PL/pgSQL
  `EXCEPTION WHEN unique_violation` (sous-transaction), puis relire la ligne
  gagnante et appliquer exactement la même comparaison. Ne pas avaler une
  violation unique provenant d'une autre contrainte : après collision, rechercher
  explicitement la clé attendue ; si elle est absente, relancer l'exception.
- Le compteur TRF ne doit être consommé que par le premier INSERT gagnant ;
  l'allocation par trigger et l'INSERT doivent rester dans la même transaction.

### Acceptation

- Après verrouillage, si le statut est déjà `accepted`, retourner les deux
  identifiants persistés et l'identifiant de la dépense de frais si elle existe,
  avec `idempotent_replay=true`.
- La dépense de frais peut être retrouvée par
  `related_transaction_id = source_transaction_id`, type `expense`, et la
  description déterministe liée à l'UUID du transfert.
- Ne jamais créer de nouvelles écritures lors du rejeu.
- Rejet/expiration/inversion renvoient un état stable sans mutation supplémentaire.

### Compensations

- Compensation inter-espace : si `reversed_at` est renseigné, vérifier que les
  deux identifiants de contrepassation sont présents et que le motif normalisé
  correspond ; retourner les identifiants existants et
  `idempotent_replay=true`. Motif différent : conflit.
- Compensation ordinaire : rechercher la ligne unique par
  `reversal_of_transaction_id` après verrouillage de l'original ; si elle existe,
  retourner le résultat de cette contrepassation validée.
- Ne pas changer la politique de frais : `fee_reversed=false` reste inchangé
  dans ce patch technique.

## 6. Tests à construire avant toute migration

Fixture PostgreSQL 18 reflétant les colonnes, contraintes, triggers et RPC live.
Les assertions d'autorisation doivent utiliser `anon`/`authenticated` et des
claims `auth.uid()` distincts ; le superuser ne doit servir qu'au bootstrap.

Tests fonctionnels :
- clé absente, vide, blanche, 129 caractères : rejet ;
- clé valide 1 et 128 caractères : acceptée ;
- payload identique : même ID et même référence ;
- modification de chaque champ métier sous la même clé : conflit ;
- collision concurrente même payload : une seule ligne et une seule référence ;
- collision concurrente payload différent : une ligne gagnante, l'autre conflit ;
- acceptation rejouée : mêmes IDs source/destination/frais ;
- acceptation rejetée/expirée : aucun posting ;
- compensation rejouée : mêmes deux IDs ; motif différent : conflit ;
- compensation ordinaire rejouée : même transaction de contrepassation ;
- échec sur une jambe : rollback de tous les postings et de la référence.

Tests de concurrence :
- création A→B et B→A ;
- acceptation simultanée de transferts opposés ;
- validation simultanée de transferts internes opposés ;
- compensation simultanée de transferts opposés ;
- double acceptation et double compensation ;
- réservations concurrentes sans dépassement du disponible.

Pour les tests de deadlock, utiliser deux sessions contrôlées avec barrières afin
de forcer l'interleaving qui provoquait l'inversion. Capturer SQLSTATE `40P01`,
`55P03` et `23505`. Le critère est absence de deadlock sous le scénario
déterministe, pas seulement que PostgreSQL annule une transaction.

## 6 bis. Artefacts source et portée des tests actuels

Les définitions déployées ont été capturées en lecture seule depuis
`pg_get_functiondef` et versionnées sous
`docs/architecture/snapshots/` :

- `create_interspace_transfer-live-2026-12-19.sql`
- `accept_interspace_transfer-live-2026-12-19.sql`
- `validate_transaction-live-2026-12-19.sql`
- `reverse_interspace_transfer-live-2026-12-19.sql`
- `reverse_transaction-live-2026-12-19.sql`

Le nouveau job `validate-live-rpc-lock-order` vérifie le helper privé,
l'absence d'EXECUTE client/service_role, des appels concurrents avec tableaux
d'UUID inversés et les positions d'intégration dans le draft. Sa fixture est
volontairement réduite : elle n'embarque pas les tables, triggers, politiques RLS
et fonctions de permission du schéma live complet. Le draft SQL complet reste
donc **non compilé/non exécuté en CI à ce stade**. La prochaine barrière avant
toute proposition de migration est une fixture d'intégration fondée sur le
schéma live réel, puis les tests fonctionnels et de concurrence des cinq RPC.

## 7. Séquence de livraison

1. Implémenter le helper et les remplacements complets des fonctions dans un
   brouillon SQL versionné.
2. Construire une fixture live dédiée et les tests fonctionnels/RLS/concurrence.
3. Ajouter le job à `.github/workflows/postgres18-financial-rpcs.yml`.
4. Obtenir une CI entièrement verte.
5. Vérifier le diff de schéma et la précondition de données sur staging.
6. Seulement après autorisation explicite : appliquer sur staging, tester via
   PostgREST/JWT et réaliser un audit de régression.
7. La production et le cutover restent hors périmètre sans validation explicite.

## 8. Garde-fous

- Aucune écriture SQL effectuée sur le projet Supabase réel pendant cet audit.
- Aucun changement des données ou permissions.
- Aucun déploiement ni merge.
- Les migrations historiques existent dans la table de métadonnées Supabase mais
  ne sont pas versionnées dans le dépôt ; la définition live extraite reste la
  source de comparaison. Ajouter un export contrôlé de l'historique au dépôt
  avant le cutover final pour assurer la reproductibilité.
