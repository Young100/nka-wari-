# Nka Wari — Fondations des références documentaires live (v1)

> Statut : draft SQL et tests CI préparés, pas encore validés par CI au dernier contrôle. Aucun SQL appliqué au projet Supabase distant.
> Schéma cible : Supabase live UUID / `workspaces` / `auth.uid()` / `app_private`.
> Ne pas appliquer le DDL core v3 historique.

## 1. Décisions de conception

### Portée des compteurs

Clé atomique : `(workspace_id, prefix, period_year)`.

- NW : année UTC de `transactions.transaction_date`, séquence six chiffres.
- TRF interne : année UTC de `transactions.transaction_date`, workspace du transfert.
- TRF inter-espace : année UTC de `interspace_transfers.created_at`, workspace source.
- ACT : période logique 0, séquence minimum deux chiffres, espace professionnel uniquement.
- Plafond conservé du contrat historique : 999999.
- DEV/FAC/AVO/PAY sont reportés aux lots commerciaux : leurs tables n'existent pas encore dans le schéma live.

### Références et registre

Le draft ajoute deux tables privées dans `app_private` :
- `document_counters` : compteur atomique avec UPSERT et verrouillage de ligne implicite PostgreSQL.
- `document_reference_registry` : registre commun pour empêcher une collision de référence entre deux types de ressources dans le même workspace.

Le registre conserve le workspace, le préfixe, l'année, la séquence, la référence et la ressource. La clé ressource rend l'allocation réentrante : une seconde demande pour le même document retourne la référence déjà attribuée.

Aucune table ni fonction n'est exposée en lecture/écriture aux rôles clients. Le helper est `SECURITY DEFINER`, `search_path=''`, entièrement qualifié et non exécutable par `anon`, `authenticated` ou `service_role`. Il n'existe pas de RPC publique d'allocation autonome.

### Attribution serveur

Des triggers BEFORE INSERT attribuent les références aux nouvelles ressources :
- `transactions` : TRF uniquement pour `transaction_type='transfer'`, NW pour les autres types (y compris les transactions de jambes inter-espace et les contrepassations).
- `interspace_transfers` : TRF sur le workspace source.
- `business_activities` : code ACT automatique si absent ; code manuel normalisé en majuscules si fourni.

Les références/codes sont immuables après création. Le client ne peut pas imposer une référence financière arbitraire : toute valeur `reference` reçue à l'INSERT est remplacée par le trigger serveur.

Les codes ACT personnalisés sont conservés (ex. `ACT-SOL`). Si un code manuel occupe un numéro séquentiel (ex. `ACT-03`), le prochain générateur saute cette valeur, comme l'ancien repository Firestore.

## 2. Backfill et garde-fous

Le draft :
1. ajoute les tables privées et le registre ;
2. préserve les références NW/TRF canoniques déjà présentes ;
3. refuse explicitement les formats historiques non reconnus ou incohérents avec le type de transaction ;
4. reconstruit les compteurs à partir des séquences déjà enregistrées ;
5. attribue des références aux transactions sans référence ;
6. ajoute la référence TRF aux transferts inter-espaces existants ;
7. attribue des codes ACT aux activités existantes ;
8. installe les triggers et index d'unicité.

Toute collision du registre, référence existante mal formée ou incohérence provoque l'échec de la transaction de migration. Aucun numéro n'est silencieusement réécrit. Les références annulées/compensées restent dans le registre et ne sont pas recyclées.

La colonne `business_activities.code` reste nullable dans cette première version pour garder une migration additive et éviter de supposer que tous les clients ont déjà été mis à jour. Les nouveaux INSERT obtiennent toutefois un code via trigger. Le passage NOT NULL peut être réalisé après le cutover complet et une vérification des anciennes lignes.

## 3. Fichiers préparés

- SQL draft : [live-supabase-reference-foundation-v1-draft.sql](./live-supabase-reference-foundation-v1-draft.sql)
- Fixture CI : [00_reference_fixture.sql](../../tests/supabase-live-reference/00_reference_fixture.sql)
- Tests smoke : [10_reference_foundation_smoke.sql](../../tests/supabase-live-reference/10_reference_foundation_smoke.sql)
- Test multi-session : [concurrency_tests.py](../../tests/supabase-live-reference/concurrency_tests.py)
- Workflow : job `validate-live-reference-foundation` dans `.github/workflows/postgres18-financial-rpcs.yml`.

## 4. Matrice de tests ajoutée

- Conservation d'une référence NW existante.
- Backfill NW après la séquence maximale existante.
- Référence TRF unique et partagée entre transfert interne et parent inter-espace d'un même workspace source.
- Backfill ACT des activités existantes.
- Codes ACT manuels, normalisation, unicité et saut d'une valeur manuelle séquentielle.
- Écrasement d'une référence financière fournie par le client.
- Références immuables après création.
- Réallocation pour le même resource ID retourne la même référence.
- Aucun privilège direct sur compteurs/registre/helper pour anon, authenticated et service_role.
- Année UTC testée avec un timestamp dont l'offset local traverse la limite d'année.
- Deux workspaces indépendants repartent chacun à leur propre première référence.
- Code ACT manuel dupliqué rejeté.
- 60 INSERT multi-sessions : références NW distinctes, séquentielles et sans collision.

## 5. Ce que ce lot ne résout pas encore

La numérotation garantit l'unicité des références, mais ne remplace pas l'idempotence des opérations métier :
- les clés `idempotency_key` restent actuellement nullable sur les tables live ;
- `create_interspace_transfer` accepte encore une clé NULL ;
- les RPC de création doivent ensuite exiger une clé stable et retourner la ressource existante pour le même payload, ou un conflit pour un payload différent ;
- l'INSERT direct sur `transactions` reste autorisé par la policy actuelle. Il reçoit désormais une référence serveur dans le draft, mais le cutover doit encore migrer tous les clients vers des RPC métier puis retirer l'INSERT direct authenticated ;
- les trois chemins de verrouillage des transferts doivent être alignés UUID ASC : `create_interspace_transfer`, `accept_interspace_transfer`, `validate_transaction`.

Les références DEV/FAC/AVO/PAY, les permissions commerciales et leurs RPC sont hors de portée tant que leurs tables métier ne sont pas créées.

## 6. État de livraison

- Aucun SQL exécuté sur le projet Supabase distant.
- Aucun accès aux données financières n'a été modifié.
- Le job CI PostgreSQL 18 a été ajouté mais doit terminer avec succès avant que le draft soit considéré comme validé.
- Le fixture CI est un modèle réduit des dépendances live ; il ne prouve pas à lui seul l'intégralité du schéma, RLS, JWT, GoTrue ou PostgREST réels.
