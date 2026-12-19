# Plan de correctif — ordre de verrouillage et idempotence des transferts

Date de vérification : 19 décembre 2026  
Statut : conception technique, aucun SQL appliqué à Supabase.

## 1. Périmètre live vérifié

Les fonctions concernées existent dans `app_private` et sont des fonctions métier privilégiées :

- `create_interspace_transfer(uuid, uuid, numeric, numeric, numeric, numeric, text, text, timestamptz, text, text)`
- `accept_interspace_transfer(uuid)`
- `validate_transaction(uuid)`
- `reverse_interspace_transfer(uuid, text)`
- `reverse_transaction(uuid, text)`

Les fonctions utilisent `SECURITY DEFINER` avec `search_path = ''`. Les contrôles de permissions passent par `app_private.has_permission` et l'identité par `auth.uid()`.

Champs live confirmés :
- `interspace_transfers.idempotency_key` est nullable.
- `transactions.idempotency_key` est nullable.
- `interspace_transfers` contient les identifiants des deux transactions d'origine et des deux transactions de contrepassation.
- `transactions` contient `reversal_of_transaction_id` et `interspace_transfer_id`.

## 2. Ordre de verrouillage canonique

### 2.1 Verrouiller les comptes par UUID croissant

Toute opération touchant deux comptes doit verrouiller les deux lignes dans le même ordre, indépendamment du sens métier du transfert.

Patron SQL à utiliser dans chaque fonction concernée :

```sql
perform 1
from public.financial_accounts as fa
where fa.id = any (array[target_source_account_id, target_destination_account_id]::uuid[])
order by fa.id
for update;
```

Puis relire les deux lignes par identifiant sans reprendre de verrou dans un ordre différent :

```sql
select * into src
from public.financial_accounts
where id = target_source_account_id;

select * into dst
from public.financial_accounts
where id = target_destination_account_id;
```

Le nombre de lignes verrouillées doit être contrôlé avant de continuer. Le patron doit être adapté aux variables locales de chaque RPC.

À appliquer dans :
- `create_interspace_transfer`
- `accept_interspace_transfer`
- `validate_transaction` pour `transaction_type = 'transfer'`

### 2.2 Compensation d'un transfert inter-espace

`reverse_interspace_transfer` verrouille actuellement la demande de transfert, puis les deux transactions d'origine, puis appelle deux validations séparées. Ces validations verrouillent chacune leur compte. Deux compensations différentes portant sur les mêmes comptes peuvent donc demander les comptes dans des ordres opposés.

Ordre requis :
1. verrouiller la ligne `interspace_transfers` (sérialise les rejeux de la même demande) ;
2. vérifier le statut, les permissions dans les deux espaces et les références d'origine ;
3. verrouiller les deux comptes source/destination en UUID croissant ;
4. verrouiller les deux transactions d'origine dans un ordre UUID croissant ;
5. créer les deux brouillons de contrepassation ;
6. appeler les validations dans la même transaction ;
7. renseigner les deux identifiants de contrepassation et l'état final.

Le verrou préalable des comptes rend les appels successifs à `validate_transaction` cohérents avec l'ordre global. Les verrous déjà acquis sont réentrants au sein de la même transaction.

### 2.3 Verrou de ligne transfert et ordre global

Les RPC de réponse/compensation doivent conserver le verrou sur la ligne de transfert avant les comptes, afin de sérialiser les réponses sur une même demande. Les RPC de création verrouillent les comptes avant l'insertion du transfert ; elles ne doivent jamais attendre une ligne de transfert déjà créée.

Toute nouvelle fonction métier qui touche plusieurs comptes doit reprendre l'ordre UUID croissant. Les transactions doivent être verrouillées par UUID croissant lorsqu'une même opération en touche plusieurs.

## 3. Contrat d'idempotence

### 3.1 Création d'un transfert inter-espace

La clé doit être non nulle, non vide après `btrim`, et de longueur bornée (1 à 128 caractères). Le client doit générer une clé stable par intention métier et la réutiliser pour les retries réseau.

L'index unique existant sur `(source_workspace_id, idempotency_key)` reste le verrou d'unicité. La recherche de rejeu doit comparer l'ensemble du payload métier :
- compte source et compte destination ;
- montants source et destination ;
- montant et devise des frais ;
- taux de change ;
- source, fournisseur et horodatage du taux ;
- note, si elle fait partie du payload contractuel.

Une même clé avec payload identique retourne le même `transfer_id`, la référence TRF et le statut courant. Une même clé avec payload différent retourne un conflit explicite. Aucun nouveau numéro ne doit être consommé lors d'un rejeu.

La vérification applicative préalable doit être complétée par la gestion de la collision d'index unique : deux sessions peuvent ne pas trouver la clé puis tenter l'INSERT simultanément. Le chemin concurrent doit relire la ligne gagnante et appliquer la même comparaison de payload.

### 3.2 Acceptation

`accept_interspace_transfer` doit être rejouable :
- si le transfert est déjà accepté et que les deux transactions associées existent et sont validées, retourner les mêmes identifiants et références ;
- si le transfert est rejeté, expiré ou inversé, retourner un état métier stable ou un conflit explicite ;
- ne jamais recréer les écritures du journal.

La vérification des deux transactions doit être atomique et cohérente avec les références NW générées au moment de leur création.

### 3.3 Contrepassation inter-espace

Si `reversed_at` est déjà renseigné et que les deux identifiants de contrepassation existent, retourner ces mêmes identifiants et références avec `idempotent_replay = true`.

Le motif doit être traité comme une donnée immuable de l'intention : même motif normalisé = rejeu ; motif différent = conflit. La première contrepassation demeure la seule opération comptable autorisée.

La politique des frais reste une décision métier distincte : le comportement live renvoie actuellement `fee_reversed = false`. Le patch de concurrence ne doit pas changer cette règle silencieusement.

### 3.4 Contrepassation ordinaire

`reverse_transaction` doit rechercher une contrepassation existante après avoir verrouillé la transaction d'origine. Si elle existe, retourner son résultat validé au lieu de créer une seconde ressource ou de renvoyer une erreur de doublon non récupérable.

## 4. Permissions à préserver

Ne pas élargir les permissions :
- création : `transfers.interspace.send` dans l'espace source ;
- acceptation : `transfers.interspace.accept` dans l'espace destination ;
- compensation : `transactions.reverse` dans les deux espaces ;
- validation comptable : permissions déjà exigées par `validate_transaction`.

Le helper de verrouillage, s'il est extrait, doit rester dans `app_private`, ne pas être exécutable par `anon` ou `authenticated`, et être appelé uniquement par les RPC métier. Les fonctions existantes doivent conserver `SECURITY DEFINER`, `search_path = ''`, qualifications explicites et contrôles `auth.uid()`.

## 5. Tests PostgreSQL 18 obligatoires

La fixture doit exécuter les tests avec des rôles et claims représentatifs, jamais comme superuser pour les assertions de permissions.

1. Deux créations simultanées A→B et B→A.
2. Deux acceptations simultanées de transferts opposés.
3. Deux validations de transferts internes opposés.
4. Deux compensations distinctes touchant les mêmes comptes dans des directions opposées.
5. Double acceptation du même transfert : même réponse et mêmes identifiants.
6. Double compensation du même transfert : même réponse et mêmes identifiants.
7. Même clé et même payload concurrent : une ressource, un TRF.
8. Même clé et payload différent : conflit, aucune seconde ressource.
9. Clé nulle, vide ou trop longue : rejet.
10. Fonds réservés simultanément : aucun dépassement du disponible.
11. Échec lors de la validation de la seconde jambe : rollback complet des deux jambes et des références créées dans la transaction.
12. Isolation RLS entre les deux workspaces et permissions source/destination.

Les tests de concurrence doivent accepter un blocage transitoire mais ne doivent pas produire de SQLSTATE `40P01` (deadlock). Les retries applicatifs bornés avec jitter sont complémentaires, pas un substitut à l'ordre déterministe.

## 6. Séquence de livraison

1. Corriger et valider le draft de références NW/TRF/ACT sur base éphémère.
2. Capturer les définitions exactes des cinq RPC live dans le dépôt (elles ne sont pas encore versionnées comme migrations reproductibles).
3. Produire une migration additive avec les fonctions complètes, après comparaison avec les 31 migrations live.
4. Construire les fixtures et tests de concurrence ci-dessus.
5. Vérifier ACL, `search_path`, permissions et advisors.
6. Soumettre le tout en PR brouillon.
7. Déployer uniquement après validation explicite, sur staging d'abord.

## 7. Garde-fous

- Aucun SQL distant n'est exécuté par ce plan.
- Ne pas supprimer les privilèges INSERT directs sur `transactions` avant que tous les clients soient migrés vers les RPC de création idempotentes.
- Ne pas rendre `idempotency_key` NOT NULL directement avant d'avoir identifié tous les chemins d'insertion internes.
- Ne pas contourner les triggers d'immuabilité ou désactiver les protections du ledger.
- Ne pas modifier la politique de compensation des frais dans le même patch technique.
