# Nka Wari — Fondations des références documentaires live (v1)

> Statut : draft SQL et tests CI préparés ; résultat CI à confirmer. Aucun SQL appliqué au projet Supabase distant.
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

Les colonnes `business_activities.code`, `transactions.reference` et `interspace_transfers.reference` deviennent NOT NULL. Les références/codes sont immuables après création. Le client ne peut pas imposer une référence financière arbitraire : toute valeur `reference` reçue à l'INSERT est remplacée par le trigger serveur.

Les codes ACT personnalisés sont conservés (ex. `ACT-SOL`). Si un code manuel occupe un numéro séquentiel (ex. `ACT-03`), le prochain générateur saute cette valeur, comme l'ancien repository Firestore. Les préfixes financiers réservés (NW, TRF, DEV, FAC, AVO, PAY) sont interdits comme codes activité afin de ne pas réserver artificiellement l'espace de numérotation documentaire ; le validateur TypeScript devra reprendre cette règle lors du cutover.

## 2. Précondition de migration : tables métier vides

La relecture du trigger live `guard_transaction_write` montre que les transactions validées/annulées sont immuables. Une mise à jour massive de leurs références pourrait être bloquée et ne doit pas contourner le guard du ledger.

Le projet Supabase a été contrôlé en lecture seule le 19 décembre 2026 :
- `business_activities` : 0 ligne ;
- `transactions` : 0 ligne ;
- `interspace_transfers` : 0 ligne.

Le draft :
1. verrouille ces trois tables en `ACCESS EXCLUSIVE` ;
2. vérifie qu'elles sont toujours vides ;
3. échoue immédiatement si une seule ligne est apparue ;
4. crée les compteurs, le registre, les colonnes et les triggers ;
5. impose ensuite `NOT NULL` sur les trois colonnes de référence.

Il n'effectue **aucun backfill** et ne réécrit aucune écriture comptable existante. Si des données apparaissent avant le déploiement, il faudra concevoir et valider séparément une migration de reprise respectant les protections d'immuabilité. Ne pas désactiver les triggers ni utiliser `session_replication_role` pour contourner les protections.

## 3. Fichiers préparés

- SQL draft : [live-supabase-reference-foundation-v1-draft.sql](./live-supabase-reference-foundation-v1-draft.sql)
- Fixture CI : [00_reference_fixture.sql](../../tests/supabase-live-reference/00_reference_fixture.sql)
- Tests smoke : [10_reference_foundation_smoke.sql](../../tests/supabase-live-reference/10_reference_foundation_smoke.sql)
- Test multi-session : [concurrency_tests.py](../../tests/supabase-live-reference/concurrency_tests.py)
- Test precondition non-empty : [preflight_rejects_existing_data.sh](../../tests/supabase-live-reference/preflight_rejects_existing_data.sh)
- Workflow : job `validate-live-reference-foundation` dans `.github/workflows/postgres18-financial-rpcs.yml`.

## 4. Matrice de tests préparée

- Le fixture démarre avec les trois tables métier vides, comme la précondition live.
- Premier code ACT, codes manuels, normalisation, unicité et saut d'une valeur manuelle séquentielle.
- NW séquentiel par workspace et année UTC.
- TRF partagé entre transfert même-workspace et parent inter-espace initié par le même workspace.
- Année UTC testée avec un timestamp dont l'offset local traverse la limite d'année.
- Deux workspaces indépendants repartent chacun à leur propre première référence.
- Référence fournie par le client écrasée par l'allocation serveur.
- Références immuables après création.
- Réallocation pour le même resource ID retourne la même référence.
- Aucun privilège direct sur compteurs/registre/helper pour anon, authenticated et service_role.
- 60 INSERT multi-sessions : références NW distinctes, séquentielles et sans collision.
- Le test de précondition confirme que la migration refuse un fixture contenant déjà des données et qu'aucune modification de schéma partielle ne subsiste.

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
- Le job CI PostgreSQL 18 a été ajouté ; son résultat doit être vérifié avant de considérer le draft validé.
- Le fixture CI est un modèle réduit des dépendances live ; il ne prouve pas à lui seul l'intégralité du schéma, RLS, JWT, GoTrue ou PostgREST réels.
