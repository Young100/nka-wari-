# Nka Wari — Contrat d'idempotence et de concurrence financière live (v1)

> Statut : audit et contrat cible ; aucun SQL appliqué au projet Supabase distant.
> Dépend du draft de références NW/TRF/ACT, qui doit d'abord passer la CI PostgreSQL 18.

## 1. Constat live confirmé

Les tables live ont déjà des index uniques partiels :
- transactions(workspace_id, idempotency_key) lorsque la clé n'est pas NULL ;
- interspace_transfers(source_workspace_id, idempotency_key) lorsque la clé n'est pas NULL.

Mais les colonnes restent nullable.

### create_interspace_transfer

La fonction :
- accepte actuellement target_idempotency_key DEFAULT NULL ;
- valide une longueur 8–200 seulement si la clé n'est pas NULL ;
- rejoue la même demande si la clé existe et si plusieurs champs correspondent ;
- ne compare pas encore tous les champs du payload : source/destination account, montants, fee et exchange_rate sont comparés, mais exchange_rate_source, provider, exchange_rate_at et note ne le sont pas ;
- verrouille le compte source puis le compte destination, donc l'ordre de verrouillage peut être inversé lors de demandes opposées.

**Correctif cible :** clé obligatoire, non vide après trim, longueur 8–200 ; comparaison exacte de tous les champs du payload ; même clé et payload différent = conflit 23505 ; même clé et payload identique = même transfer_id, référence TRF et état, sans incrément ni réservation supplémentaire.

### accept_interspace_transfer

La fonction verrouille la demande, puis les comptes source et destination dans cet ordre. Une deuxième acceptation ne recrée pas les écritures, mais renvoie seulement transfer_id et status lorsque la demande n'est plus pending ; elle ne restitue pas les IDs des transactions déjà créées.

**Correctif cible :** verrouiller les comptes par UUID ASC ; si le transfert est déjà accepted, retourner les mêmes source_transaction_id et destination_transaction_id, ainsi que la transaction de frais si elle existe, avec idempotent_replay=true. Rejet et expiration restent des états terminaux sans nouvelle mutation.

### reverse_interspace_transfer

La fonction refuse une deuxième compensation même si la première a été validée. Elle ne restitue pas les IDs des contrepassations déjà enregistrées. Elle retourne actuellement fee_reversed=false : les frais ne sont pas compensés. Elle appelle ensuite validate_transaction une fois par jambe ; chacune verrouille son compte. Deux compensations simultanées de transferts opposés peuvent donc acquérir les comptes dans des ordres inverses.

**Correctif cible :** après contrôle des permissions dans les deux espaces, si reversed_at est déjà renseigné, restituer les deux IDs de contrepassation et idempotent_replay=true. Ne pas modifier la politique des frais sans décision produit explicite.

### reverse_transaction

La fonction vérifie l'existence d'une contrepassation puis renvoie une erreur 23505 si elle existe déjà.

**Correctif cible :** retrouver la contrepassation par reversal_of_transaction_id. Si la raison est identique, retourner la même contrepassation et son statut ; si la raison diffère, retourner un conflit explicite. Une seule contrepassation reste autorisée par transaction d'origine.

### validate_transaction

La fonction refuse actuellement tout statut autre que draft/pending. Si l'appel de validation a réussi mais que la réponse a été perdue, le retry reçoit une erreur même si le ledger a déjà été posté.

**Correctif cible :** après verrouillage et contrôle de permission, si le statut est déjà validated, retourner le statut, le nombre d'écritures existantes et l'éventuelle transaction de frais associée, sans mutation. Les statuts cancelled restent non validables.

## 2. Contrat général des clés d'idempotence

Pour toute opération initiée par un client :
- clé stable générée une seule fois par intention métier, puis conservée lors de tous les retries réseau ;
- format recommandé : UUID v4, longueur 36 caractères ;
- même clé + même payload canonique = même ressource et même référence ;
- même clé + payload différent = conflit, aucune mutation ;
- clé différente = nouvelle opération ;
- aucune clé vide, NULL ou générée à chaque tentative HTTP.

Les clés doivent être scoped par workspace conformément aux index live. Pour les transferts inter-espace, le scope est le workspace source initiateur.

Les opérations internes doivent utiliser une clé déterministe dérivée de leur parent :
- frais de transfert interne : transfer-fee:<transaction_id> ;
- jambes comptables d'un transfert inter-espace : interspace:<transfer_id>:out et interspace:<transfer_id>:in ;
- contrepassation : reverse:<original_transaction_id>.

Les clés internes ne remplacent pas les vérifications de statut et les contraintes uniques ; elles complètent l'atomicité des fonctions parentes.

## 3. Création de transactions ordinaires

Le schéma live autorise encore INSERT direct à authenticated via privilège SQL et policy RLS. Le trigger impose le statut draft et les permissions, mais ne demande pas de clé d'idempotence. Le nouveau trigger de référence attribue NW/TRF, mais ne rend pas encore l'opération rejouable.

Contrat cible :
1. créer une RPC create_transaction_draft couvrant les types ordinaires autorisés ;
2. vérifier auth.uid(), permission transactions.create, workspace/activity, compte et devise ;
3. exiger une clé stable et non vide ;
4. rechercher une transaction existante par workspace + clé ;
5. comparer tous les champs métier ; retourner l'existante si identique, sinon conflit ;
6. insérer le draft avec la clé ; le trigger de référence attribue NW ou TRF dans la même transaction ;
7. retourner transaction_id, reference, status et idempotent_replay.

Les types reversal et les jambes inter-espace restent créés uniquement par leurs RPC parentes, avec des clés déterministes. La création d'un compte et son écriture d'ouverture doivent également être atomiques dans une RPC dédiée.

**Révocation INSERT direct :** seulement après migration des clients vers les RPC et tests de couverture de tous les chemins légitimes. Ne pas retirer le privilège dans le draft de références.

## 4. Ordre canonique des verrous

Les fonctions suivantes doivent verrouiller les comptes concernés dans l'ordre UUID croissant, puis réaffecter les lignes aux variables source/destination :
- create_interspace_transfer ;
- accept_interspace_transfer ;
- validate_transaction pour transaction_type='transfer' ;
- reverse_interspace_transfer : verrouiller les deux comptes des jambes originales en UUID ASC avant d'appeler validate_transaction sur les deux contrepassations. Sans ce verrou préalable, deux compensations de transferts opposés peuvent prendre A puis B et B puis A à travers les deux appels successifs à validate_transaction.

L'ordre logique des rôles ne doit jamais déterminer l'ordre physique des verrous. Le parent inter-espace peut être verrouillé avant les comptes ; les opérations doivent conserver le même ordre relatif parent → comptes. Les écritures de ledger et les transitions de statut restent dans la même transaction.

Ne pas ajouter un retry SQL général qui masquerait le deadlock : l'ordre déterministe est la correction primaire. Un retry applicatif borné avec jitter peut compléter la protection après l'ordre canonique.

## 5. Tests bloquants

- clé NULL, vide ou trop courte rejetée ;
- même clé / même payload : même identifiant, même référence, même état ;
- même clé / payload différent : 23505, aucun changement de compteur, solde ou réservation ;
- 2 clés différentes : 2 opérations et 2 références distinctes ;
- 2 créations opposées A→B et B→A simultanées : aucun deadlock évitable ;
- acceptations opposées concurrentes : ordre UUID ASC et écritures atomiques ;
- compensations simultanées de transferts opposés : pré-verrouillage des deux comptes UUID ASC avant les deux appels de validation ;
- double acceptation même transfert : même résultat et mêmes IDs de transactions ;
- double compensation même transfert : mêmes IDs de contrepassation ;
- double compensation même transaction : même ressource si raison identique ; conflit si raison différente ;
- double validation d'une transaction déjà validée : résultat de replay, aucune deuxième écriture ;
- frais créés une seule fois ;
- rollback complet si une des deux jambes inter-espace échoue ;
- aucune réservation dépassant le solde disponible ;
- rôles et workspaces isolés avec claims JWT sub distincts, RLS active, pas superuser.

SQLSTATE à surveiller : 40P01 (deadlock), 55P03 (lock not available), 23505 (idempotency conflict). L'ordre canonique doit faire disparaître les deadlocks déterministes du scénario A↔B.

## 6. Ordre de livraison

1. Valider la CI du draft de références NW/TRF/ACT.
2. Corriger l'ordre de verrouillage de create_interspace_transfer, accept_interspace_transfer, validate_transaction et reverse_interspace_transfer ; ajouter tests multi-session, y compris les compensations opposées.
3. Rendre create_interspace_transfer strictement idempotente sur tous les champs.
4. Rendre acceptation, validation et compensations rejouables avec restitution des mêmes IDs.
5. Créer create_transaction_draft et la RPC atomique compte + ouverture.
6. Rendre les clés obligatoires sur les chemins externes et internes ; ajouter contraintes NOT NULL après migration applicative.
7. Migrer frontend/repositories vers RPC.
8. Retirer INSERT direct authenticated seulement après couverture complète et tests négatifs RLS.

Aucune de ces modifications n'est appliquée à Supabase distant. Les PR #21 et #22 restent en brouillon.
