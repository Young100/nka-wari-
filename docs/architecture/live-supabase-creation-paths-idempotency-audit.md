# Nka Wari — Audit des chemins de création et d'idempotence (v1)

> Statut : audit de conception uniquement. Aucune migration, RPC ou modification de données n'est appliquée au projet Supabase distant.
> Branche : `work/firebase-supabase-cutover-assessment`.
> Sources : code de la branche, blueprint Firestore, ancien SQL Drizzle et catalogue Supabase live consulté en lecture seule le 19 décembre 2026.

## 1. Résumé exécutif

Les références historiques sont actuellement attribuées dans plusieurs couches :
- ancien backend Drizzle/PostgreSQL : fonction SQL `public.fn_allocate_document_reference()` appelée depuis des transactions applicatives ;
- Firestore : helpers `readCounterInTransaction()` / `writeCounterSequenceInTransaction()` appelés par les repositories ;
- frontend : fonctions TypeScript de formatage et de parsing ;
- Supabase live : aucune table de compteur ni RPC de numérotation n'est encore présente.

Le modèle Supabase live possède déjà des clés d'idempotence sur `transactions` et `interspace_transfers`, mais le simple index unique ne garantit pas que les RPC métier renvoient le résultat antérieur en cas de retry. Ce comportement doit être testé et codé explicitement dans chaque RPC.

**Décision structurante :** le helper de compteur reste privé et non appelable par le client. Chaque RPC métier crée le document et lui attribue sa référence dans une seule transaction SQL. Une allocation isolée exposée au frontend est exclue.

## 2. Cartographie des chemins de création historiques

| Domaine | Chemin observé | Référence | Idempotence observée | Évaluation |
|---|---|---|---|---|
| Compte financier | `createLedgerAccount` (Drizzle) | NW si solde initial > 0 | Pas de clé visible sur le compte ; unicité d'ouverture protège l'écriture | Compte + ouverture doivent être atomiques côté serveur ; prévoir clé d'idempotence de création de compte |
| Transaction ordinaire | `createLedgerTransaction` (Drizzle) / `FirestoreLedgerRepository.createTransaction` | NW | Pas de clé métier dans ces chemins ; ID technique généré par tentative | Risque de doublon et de numéro consommé lors d'un retry après réponse perdue |
| Transfert interne | `createLedgerTransfer` → `fn_create_transfer_atomic` / Firestore `createTransfer` | TRF + 2 NW | Drizzle : `transferGroupId` obligatoire, verrou advisory, rejeu complet ; Firestore : identifiant technique généré dans l'appel | Drizzle est le meilleur contrat historique ; le modèle live doit garder une clé stable et retourner le même résultat |
| Compensation | `createLedgerCompensation` / Firestore `createCompensation` | NW | Unicité d'une compensation par écriture d'origine ; retry renvoie actuellement un conflit, pas nécessairement le résultat existant | Ajouter un comportement de rejeu idempotent sur la même clé ou sur l'écriture d'origine |
| Activité | `POST /api/spaces/business`, `POST /api/spaces/business/:businessId/activities` / Firestore `createActivity` | ACT numérique, ou code manuel | Pas de clé d'idempotence explicite ; unicité manuelle vérifiée en amont dans Firestore, donc risque de course | Ajouter un code persistant et une contrainte unique en base ; protéger le code manuel et le code séquentiel |
| Devis | Firestore `addQuote` | DEV | ID technique neuf par appel ; transaction compteur + document, mais pas de clé stable | Retry peut consommer un autre numéro et créer un doublon |
| Facture depuis devis | Firestore `convertQuoteToInvoice` | FAC | Le devis est lu/écrit dans la transaction ; un retry après conversion renvoie une erreur « déjà converti » | Bonne protection contre la double conversion, mais doit retourner la facture déjà créée et liée au devis |
| Avoir | Firestore `createCreditNote` | AVO | Vérification `creditNoteRef` dans transaction ; retry retourne un conflit, pas le document existant | Préserver unicité facture/avoir et rendre le retry lisible |
| Paiement | Firestore `addBusinessPayment` | PAY | ID fourni par l'appelant, mais pas de lecture de paiement existant avant incrément compteur | Même ID peut écraser le document avec un nouveau PAY ; le retry doit retourner le paiement initial sans incrément |
| Dépense | Firestore `addBusinessExpense` | Pas de référence observée | Écriture directe `setDoc`, sans transaction ni clé d'idempotence | À intégrer plus tard à une RPC métier si elle doit poster un mouvement comptable ; ne pas lui attribuer PAY |

Les références des documents commerciaux sont stockées dans les collections Firestore correspondantes. Le modèle historique n'a pas de référence documentaire persistée dans chaque route Express pour les domaines commerciaux : ces chemins sont encore principalement Firestore.

## 3. Constatations Supabase live

### 3.1 Transactions et transferts

Le schéma live possède :
- `transactions.reference` nullable ;
- `transactions.idempotency_key` nullable et index unique partiel `(workspace_id, idempotency_key)` ;
- `transactions.reversal_of_transaction_id` et index unique partiel limitant à une contrepassation par écriture ;
- `interspace_transfers.idempotency_key` nullable et index unique partiel `(source_workspace_id, idempotency_key)` ;
- `interspace_transfers` n'a actuellement pas de colonne de référence documentaire ;
- les transactions ont déjà un `transaction_type` de type transfer et un lien vers `interspace_transfer_id`.

Le modèle live n'est donc pas une copie du modèle Drizzle : il possède une demande de transfert inter-espace et un ledger transactionnel, tandis que l'ancien modèle représentait un transfert interne avec un parent `transfers` et deux écritures.

### 3.2 Activités et compteurs

- `business_activities` possède `id`, `workspace_id`, `workspace_type`, `name`, `description`, `status`, `created_by`, timestamps.
- Elle ne possède pas de colonne `code).
- Aucun compteur `document_counters` ou équivalent n'existe dans le schéma public live.
- La clé logique de compteur par workspace ne doit pas être confondue avec un ID d'activité.

### 3.3 Permissions effectivement autorisées

La fonction `app_private.has_permission(text, uuid, uuid)` possède une allowlist stricte. Elle inclut notamment :
- `transactions.create`, `transactions.reverse`, `transactions.validate` ;
- `transfers.interspace.send`, `transfers.interspace.accept` ;
- `invoicing.create`, `invoicing.issue`, `invoicing.cancel`, `invoicing.update_draft`, `invoicing.read` ;
- `payments.read` ;
- `activity.settings.manage`, `workspace.settings.manage`.

Elle ne contient actuellement ni `payments.create), ni `activities.create), ni permissions distinctes `quotes.create), `invoices.create`, `credit_notes.create). `role_has_permission` donne aussi des droits différents selon owner/admin/accountant/manager.

Ne pas utiliser `payments.read` pour autoriser une création. Ne pas utiliser automatiquement `activity.settings.manage` pour créer une activité : ce sont deux opérations différentes. `invoicing.create` et `invoicing.issue` peuvent être réutilisées pour devis/factures uniquement si leur sémantique est explicitement définie dans le produit et dans les tests.


## 3.4 Revue ciblée des RPC financières live

L'inspection des définitions réelles dans `app_private` confirme :

- `create_interspace_transfer(..., target_idempotency_key text, ...)` vérifie la clé uniquement si elle est non nulle. Comme le paramètre a une valeur par défaut NULL, un appel peut actuellement créer une demande sans clé d'idempotence. La future version doit exiger une clé non vide pour toutes les créations.
- Le rejeu avec la même clé et le même payload retourne déjà le même `transfer_id` et `idempotent_replay=true`. Le rejeu avec un payload différent déclenche un conflit. C'est le bon contrat à préserver.
- `create_interspace_transfer` verrouille actuellement le compte source puis le compte destination, sans ordre UUID canonique. Cela confirme le risque de deadlock des transferts opposés. Le correctif doit verrouiller les deux comptes dans un ordre total déterministe (UUID ASC), puis recharger chaque ligne dans son rôle source/destination.
- `accept_interspace_transfer` verrouille la ligne transfert, puis le compte source et le compte destination dans l'ordre source→destination. Il doit adopter le même ordre canonique de verrouillage des comptes. Son verrou sur la ligne transfert fait qu'un second appel après acceptation retourne l'état final sans recréer les écritures : comportement de rejeu à conserver.
- `reverse_transaction` refuse une seconde compensation si elle existe déjà ; l'index unique protège l'intégrité, mais le retry n'est pas un rejeu idempotent qui restitue l'identifiant de la contrepassation.
- `validate_transaction` ne doit pas être appelé comme endpoint de création de référence : il transforme un brouillon en écritures comptables. La référence doit être attribuée au moment de la création du document draft, puis conservée pendant validation.
- Les RPC de création/validation s'appuient déjà sur `auth.uid()`, `has_permission` et des triggers internes ; les évolutions doivent rester dans ce modèle `SECURITY DEFINER` avec `search_path=''`.

### Conséquence sur le modèle TRF/NW live

Le live n'a pas un parent `transfers` analogue à l'ancien modèle. Un transfert du même workspace est représenté par un seul en-tête `transactions` de type `transfer` et plusieurs lignes `transaction_entries`. Il ne faut donc pas créer artificiellement deux références NW pour les deux écritures de journal : les lignes `transaction_entries` ne sont pas des documents indépendants.

Recommandation de mapping :
- transfert même workspace : référence TRF portée par l'en-tête `transactions.reference` ; les écritures de journal héritent de l'ID de transaction, pas de références NW indépendantes ;
- transfert inter-espace : référence TRF portée par `interspace_transfers.reference` ; les deux en-têtes comptables associés portent chacun une référence NW dans `transactions.reference`, allouée au workspace correspondant ;
- transaction ordinaire, solde initial, contrepassation : référence NW portée par `transactions.reference`.

Le compteur TRF est partagé par workspace initiateur, quelle que soit la catégorie de transfert. Cela évite deux espaces de numérotation qui pourraient se chevaucher pour des transferts initiés par le même workspace. Cette règle remplace l'idée legacy de créer des NW distincts pour chaque jambe d'un transfert interne, car le modèle de ledger live est différent.


## 3.5 Point de contrôle supplémentaire : INSERT direct sur transactions

L'inspection des policies, privilèges et triggers live révèle un écart important à corriger avant la mise en production de la numérotation :

- `authenticated` possède actuellement le privilège SQL `INSERT` sur `public.transactions`.
- La policy `transactions_insert_authorized` autorise l'insertion d'une ligne si `has_permission('transactions.create', workspace_id, activity_id)` retourne vrai.
- Le trigger `guard_transaction_write` exige que la transaction soit créée en état `draft`, vérifie la permission, renseigne l'auteur et les timestamps, mais n'exige ni `idempotency_key` ni `reference`, et n'alloue pas lui-même la référence.
- Il est donc actuellement possible, pour un membre autorisé, de créer directement un brouillon sans référence documentaire. L'index unique d'idempotence ne s'applique qu'aux clés non NULL.

Ce n'est pas une preuve d'accès non autorisé aux données : RLS et le trigger contrôlent toujours le périmètre et les permissions. C'est néanmoins un contournement fonctionnel du futur service de numérotation si le client conserve l'INSERT direct.

### Contrat recommandé au cutover

1. Introduire des RPC métier `SECURITY DEFINER` pour créer les brouillons : transaction ordinaire, transfert même workspace, compte avec ouverture, etc.
2. Dans chaque RPC : vérifier `auth.uid()`, `has_permission`, workspace/activity, clé d'idempotence obligatoire, rejeu exact ou conflit de payload, allouer la référence puis insérer le document.
3. Révoquer `INSERT` direct sur `public.transactions` pour `authenticated` et supprimer/remplacer la policy d'insertion directe, après migration de tous les clients et vérification que les RPC couvrent chaque chemin légitime.
4. Conserver `validate_transaction` comme transition métier distincte : elle valide un brouillon déjà référencé et crée les lignes du ledger ; elle n'alloue pas une nouvelle référence.
5. Examiner également `financial_accounts` : l'ouverture de compte avec une écriture initiale doit être créée par une seule RPC transactionnelle. Ne pas permettre un compte dont le solde d'ouverture attendu serait posté dans une requête séparée.
6. Les privilèges directs ne doivent être révoqués qu'au moment où l'application utilise effectivement les RPC Supabase ; aucune révocation distante n'est effectuée pendant l'audit.

La fonction `validate_transaction` verrouille actuellement les comptes source et destination d'un transfert même-workspace dans l'ordre source puis destination. Pour des transferts opposés simultanés, elle doit aussi adopter le verrouillage UUID ASC, comme `create_interspace_transfer` et `accept_interspace_transfer`. Les trois chemins doivent partager le même ordre canonique.

## 4. Matrice cible des créations et permissions

| Objet | Permission cible | Référence | Idempotence et transaction |
|---|---|---|---|
| Transaction courante | `transactions.create` | NW | Clé obligatoire, création draft/pending + référence dans une seule RPC ; validation via RPC existante |
| Écriture d'ouverture | `accounts.create` + politique d'ouverture dans la RPC compte | NW | Création compte + écriture d'ouverture atomiques ; retry renvoie le compte et l'ouverture existants |
| Compensation | `transactions.reverse` | NW | Une seule contrepassation par origine ; retry retourne la contrepassation existante |
| Transfert entre comptes du même workspace | `transactions.create` ou permission dédiée si séparation métier | TRF + NW selon contrat produit | Parent/transfert et jambes atomiques ; clé stable ; verrouillage comptes dans ordre UUID total |
| Transfert inter-espace | `transfers.interspace.send` | TRF à ajouter au parent `interspace_transfers`, NW pour les transactions postées | Clé existante ; création, acceptation et posting séparés par états mais chaque transition idempotente |
| Création d'activité | Nouvelle permission `activities.create` (ou décision documentée de la rattacher à `workspace.settings.manage`) | ACT obligatoire, généré automatiquement ou fourni manuellement | Code généré ou fourni, contrainte unique workspace ; retry par clé |
| Devis | `invoicing.create` | DEV | Devis + référence + clé d'idempotence atomiques |
| Facture | `invoicing.create` pour brouillon, `invoicing.issue` pour émission | FAC | Conversion devis→facture avec lien unique et retour du document existant au retry |
| Avoir | `invoicing.cancel` pour initier une annulation ne suffit pas automatiquement à émettre un avoir ; décider permission dédiée `invoicing.credit_note.create` ou règle d'autorisation explicite | AVO | Avoir + lien facture + mise à jour de statut atomiques ; unicité par facture selon politique métier |
| Paiement | Nouvelle permission `payments.create` | PAY | Paiement, référence et mise à jour facture/écriture ledger atomiques ; clé obligatoire |
| Dépense | À définir selon le modèle de dépenses et sa relation avec le ledger | NW si elle génère une écriture comptable, sinon pas de référence comptable | Ne pas créer une deuxième représentation financière concurrente |

Toute permission nouvelle doit être ajoutée de manière cohérente dans :
1. allowlist de `app_private.has_permission` ;
2. matrice `app_private.role_has_permission` ;
3. validation des `permission_overrides` ;
4. tests owner/admin/accountant/manager/member ;
5. tests d'isolation workspace et activity.

Ne pas élargir silencieusement les droits des rôles existants. Le rôle owner conserve le comportement actuel de propriétaire ; les autres rôles doivent recevoir uniquement les capacités validées par le modèle d'accès.


### Proposition de rôles par défaut (à valider avant migration)

Pour limiter les changements et rester proche des capacités actuelles :
- `activities.create` : owner/admin et manager ; pas accountant/member par défaut.
- `payments.create` : owner/admin, accountant et manager. Le rôle accountant peut enregistrer les paiements dans le cadre du rapprochement ; manager peut enregistrer les paiements commerciaux.
- `invoicing.create` reste la permission de création des devis et brouillons de facture ; `invoicing.issue` reste l'autorisation de finaliser/émettre un document fiscal. Le rôle accountant/manager n'obtient pas automatiquement `invoicing.issue`.
- `invoicing.cancel` ne doit pas automatiquement autoriser l'émission d'un avoir sans règle explicite ; par prudence, l'avoir suit `invoicing.issue` tant qu'une permission dédiée n'est pas décidée.
- `transactions.create` et `transactions.validate` restent distinctes : la création ne vaut pas validation.
- `transfers.interspace.send` et `transfers.interspace.accept` restent distinctes et les droits actuels ne sont pas élargis dans ce lot.

Cette matrice est une recommandation de conception, pas une modification du modèle live. Avant le SQL, elle doit être confirmée dans la spécification d'accès et testée avec les rôles owner/admin/accountant/manager/member et les overrides workspace/activity.

## 5. Décisions de schéma nécessaires avant SQL

1. **Références d'activité :** le draft v1 ajoute `business_activities.code` et le rend NOT NULL après installation du trigger d'attribution. Il préserve les codes manuels (ex. `ACT-SOL`) et génère les codes séquentiels. Pour ne pas contourner les protections du ledger, la migration verrouille `business_activities`, `transactions` et `interspace_transfers`, puis refuse de s'exécuter si l'une de ces tables n'est plus vide. Une migration de reprise distincte sera nécessaire si des données apparaissent avant le cutover.
2. **Référence des transferts inter-espace :** ajouter `interspace_transfers.reference` (TRF) et une unicité par workspace source. Les références TRF legacy étaient associées à un parent de transfert ; le parent live est `interspace_transfers`.
3. **Référence NW des transactions :** le champ `transactions.reference` existe et doit devenir la référence serveur de type NW pour les écritures concernées. Ne pas créer un champ parallèle `reference_code`.
4. **Compteurs :** table additive `document_counters` basée sur UUID workspace, préfixe et année ; ACT utilise l'année logique 0. Contraintes de préfixes autorisés, plafond historique 999999 et unicité de la clé.
5. **Idempotence :** exiger une clé non vide pour les RPC de création financière et documentaire. Les index uniques partiels existants ne sont pas suffisants si les RPC ne détectent pas la collision et ne retournent pas l'objet déjà créé.
6. **Références déjà consommées :** ne jamais recycler un numéro même si un document est annulé, rejeté, archivé ou compensé.

## 6. Ordre de livraison recommandé

### Lot 1A — Contrats et permissions
- Décider les permissions manquantes et les rôles qui peuvent les utiliser.
- Définir les préfixes réellement nécessaires dans le modèle live.
- Définir la portée de TRF : transferts internes, inter-espace, ou les deux avec une règle sans collision.
- Fixer les contrats de clé d'idempotence (UUID généré une fois par intention et conservé sur retry).

### Lot 1B — Fondations de référence
- Draft préparé : [live-supabase-reference-foundation-v1-draft.sql](./live-supabase-reference-foundation-v1-draft.sql).
- Ajouter `document_counters`, registre privé, helper d'allocation, code ACT et référence TRF inter-espace.
- Ajouter les index uniques et rendre les colonnes de référence NOT NULL après installation des triggers.
- Précondition : les trois tables métier sont vides ; le draft échoue et rollback si des lignes existent.
- CI PostgreSQL 18 ajoutée pour ACT manuel/séquentiel, références NW/TRF, année UTC, isolation workspace, immuabilité, ACL, concurrence et refus sur fixture non vide. Résultat CI en attente.

### Lot 1C — RPC transactionnelles
- Adapter/créer RPC de création transaction, compte + solde initial, transfert interne et inter-espace, compensation.
- Introduire les RPC devis/facture/avoir/paiement uniquement avec les tables de ces domaines.
- Pour chaque RPC : vérifier permission, valider workspace/activity, vérifier idempotence, allouer, créer et retourner la ressource en transaction unique.
- Pour transfert inter-espace, ne pas allouer la référence TRF à la demande et aux deux transitions : la référence est créée une seule fois au moment de la demande initiale, puis conservée pendant acceptation/rejet/expiration/compensation.

### Lot 1D — Migration applicative
- Introduire le client `@supabase/supabase-js` et l'adaptateur auth/repositories seulement après contrats SQL et tests.
- Remplacer les générateurs de références persistantes côté Firestore/frontend par les références retournées par les RPC Supabase.
- Maintenir les parseurs/formatteurs TypeScript comme validation et affichage seulement.
- Garder Firebase disponible jusqu'à couverture de tous les domaines et tests de non-régression.

## 7. Tests bloquants

- 100 créations concurrentes sur même workspace/préfixe/année : aucune référence dupliquée.
- Deux workspaces indépendants : aucun conflit de compteur.
- Même clé et même payload : même ressource et même référence, sans nouvel incrément.
- Même clé et payload différent : conflit explicite, aucune mutation.
- Deux clés différentes : deux ressources et deux références distinctes.
- Échec après allocation : rollback du compteur et du document.
- Création activity avec code manuel en collision : conflit atomique.
- Création activity sans code : ACT séquentiel unique.
- Transferts A→B et B→A : ordre de verrouillage déterministe, aucun deadlock évitable.
- Double acceptation d'un transfert : même résultat, aucune seconde écriture.
- Compensation rejouée : renvoie la compensation existante.
- Rôle read-only, membre d'un autre workspace, membre d'une autre activité et anon : aucune allocation ni mutation.
- Rôle accountant/manager : comportement conforme à la matrice permission approuvée.
- Référence annulée ou avoir émis : numéro non réutilisé.

Les tests d'autorisation doivent tourner avec `anon` / `authenticated`, JWT `sub` distincts et RLS active, pas uniquement sous superuser.

## 8. Risques et garde-fous

- Le schéma live ne comporte encore aucune table de devis, factures, avoirs, paiements, clients ou fournisseurs. Ne pas écrire maintenant leurs RPC ou permissions complètes comme si les tables existaient.
- Le code Firestore génère des IDs techniques à chaque appel pour devis, transactions et compensations ; certains chemins commerciaux ont des protections de statut mais ne renvoient pas l'objet existant au retry.
- Le backend Drizzle historique utilise IDs entiers, `users`, `personal_spaces`, `business_spaces`, `document_counters` et `nkawari.auth_user_id`. Il n'est pas compatible directement avec le schéma Supabase UUID/workspaces/auth.uid().
- Les deux comptes Auth Supabase actuels sont des comptes de test et restent exclus de toute migration/backfill.
- Aucun SQL n'est appliqué à Supabase distant par ce travail.

## 9. Recommandation finale

Le draft de migration additive des fondations NW/TRF/ACT est maintenant préparé et documenté dans [live-supabase-reference-foundation-design.md](./live-supabase-reference-foundation-design.md). Il n'est pas encore validé par CI et n'a pas été appliqué au projet distant. Les adaptations idempotentes des RPC financières restent le lot suivant ; les tables commerciales et leurs RPC seront livrées plus tard avec leurs propres lots.

La règle TRF est maintenant fixée dans le draft : compteur partagé par workspace initiateur et année UTC, pour le transfert interne (en-tête `transactions`) comme pour le parent de transfert inter-espace (`interspace_transfers`). Les jambes comptables inter-espace reçoivent leurs références NW dans leurs workspaces respectifs.


## 3.6 Contrat d'idempotence et nouveau chemin de deadlock

L'audit approfondi des définitions live confirme que :
- `create_interspace_transfer` accepte une clé NULL et ne compare pas tous les champs du payload lors d'un replay ;
- `accept_interspace_transfer` ne recrée pas les écritures après acceptation, mais son replay ne restitue pas les IDs des transactions existantes ;
- `reverse_interspace_transfer` refuse un deuxième appel après compensation et ne restitue pas les IDs existants ;
- `reverse_transaction` retourne un conflit si la contrepassation existe déjà ;
- `validate_transaction` refuse un retry après validation, même si les écritures ont déjà été postées.

Le contrat de correction est détaillé dans [live-supabase-idempotency-hardening-design.md](./live-supabase-idempotency-hardening-design.md).

Le risque de deadlock couvre maintenant quatre chemins : création inter-espace, acceptation inter-espace, validation d'un transfert même-workspace, et compensation inter-espace. Pour cette dernière, les deux appels successifs à `validate_transaction` verrouillent indirectement les comptes des deux jambes ; `reverse_interspace_transfer` doit donc pré-verrouiller les deux comptes par UUID ASC avant les validations.

