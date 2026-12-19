# Nka Wari — Conception des références et compteurs atomiques (v1)

> Statut : conception uniquement, sans migration ni modification du schéma Supabase distant.
> Base d'analyse : schéma Supabase live observé le 19 décembre 2026, `src/db/schema.ts`, `src/utils/references.ts`, tests de références et `firebase-blueprint.json`.

## 1. Décision d'architecture

La numérotation doit être **allouée dans la même transaction PostgreSQL que la création du document métier**. Une RPC autonome `allocate_reference()` appelée par le frontend puis suivie d'un INSERT séparé n'est pas acceptable : une interruption, un double clic ou un retry pourrait consommer des numéros sans créer le document correspondant.

Le modèle cible comporte deux responsabilités :

1. Un compteur atomique qui réserve la prochaine séquence pour un périmètre et un type de référence.
2. Une création métier idempotente qui vérifie d'abord la clé d'idempotence, appelle le helper privé de numérotation, crée le document et retourne sa référence dans une seule transaction.

Le helper d'allocation sera privé dans `app_private`, `SECURITY DEFINER`, `SET search_path = ''`, objets entièrement qualifiés et sans droit EXECUTE pour `anon` ou `authenticated`. Seules les RPC métier autorisées pourront l'appeler.

## 2. Sources historiques confirmées

### 2.1 Blueprint Firestore

`ReferenceCounter` définit les champs `scopeKind` (`PERSONAL|BUSINESS`), `spaceId`, `prefix` (`NW|TRF|ACT|DEV|FAC|AVO|PAY`), `year` et `lastSequence`. La description indique une séquence par espace, type de document et année métier.

### 2.2 Drizzle historique

`src/db/schema.ts` définit `document_counters` avec :
- `user_id`, `space_type`, `scope_id`, `doc_type`, `year`, `last_value`;
- unicité sur `(user_id, space_type, scope_id, doc_type, year)`;
- `year` documenté comme 2000..9999 pour NW/TRF et 0 pour ACT.

Ce schéma historique est une source de compatibilité, pas un DDL à recopier : il utilise des IDs entiers et les anciens espaces Firebase/PostgreSQL, incompatibles avec les UUID et `workspaces` du modèle live.

### 2.3 Formatage frontend et tests

`src/utils/references.ts` confirme les formats suivants :
- `NW-YYYY-NNNNNN` : transactions / écritures comptables ;
- `TRF-YYYY-NNNNNN` : transfert ;
- `DEV-YYYY-NNNN` : devis ;
- `FAC-YYYY-NNNN` : facture ;
- `AVO-YYYY-NNNN` : avoir ;
- `PAY-YYYY-NNNN` : paiement ;
- `ACT-NN` : code d'activité numérique séquentiel, sans année.

Les références DEV/FAC/AVO/PAY acceptent historiquement des références à trois chiffres lors du parsing (compatibilité legacy), mais les nouvelles références sont formatées sur au moins quatre chiffres. NW/TRF sont formatées sur au moins six chiffres. La séquence est toujours un entier strictement positif ; le padding n'est pas une limite maximale.

Les codes ACT peuvent aussi être alphanumériques et saisis manuellement ; tous les codes ACT ne sont donc pas nécessairement issus du compteur numérique. Une unicité normalisée par espace professionnel doit protéger aussi les codes manuels.


## 2.4 Implémentation PostgreSQL historique et code serveur existants

L'examen complémentaire de `src/db/sql/a2_2b_1/001_phase1_foundation.sql` confirme que l'ancien backend PostgreSQL possède déjà `public.fn_allocate_document_reference()`. Elle :
- valide le contexte applicatif `nkawari.auth_user_id` et l'égalité avec `p_user_id` ;
- valide le propriétaire de l'espace personnel/professionnel ;
- calcule NW/TRF en année UTC et ACT avec `year=0`, réservé aux espaces BUSINESS ;
- utilise un UPSERT sur `document_counters` ;
- retourne NW/TRF sur six chiffres et ACT sur au moins deux chiffres ;
- évite les collisions ACT avec les codes déjà présents ;
- impose actuellement un plafond de 999999 pour tous les compteurs dans ce script historique.

Le service `src/server/modules/ledger/ledger.service.ts` appelle cette fonction pour attribuer une référence NW avant l'insertion de transaction, dans la même transaction Drizzle. La création ordinaire de transaction ne montre toutefois pas de clé d'idempotence métier : un retry après un succès dont la réponse a été perdue pourrait créer une seconde transaction avec une nouvelle référence. Ce chemin doit être corrigé avant la bascule.

Le même service appelle `public.fn_create_transfer_atomic()` pour les transferts. Le SQL historique de cette fonction sérialise les retries par `transferGroupId`, verrouille les comptes par ID croissant, alloue les trois références (TRF, NW débit, NW crédit) dans un ordre canonique, puis insère le transfert maître et ses deux jambes dans une seule transaction. La migration historique `004_transfer_idempotency.sql` renforce le rejeu idempotent.

**Séparation essentielle :** ces fonctions appartiennent à l'ancien modèle PostgreSQL/Drizzle (IDs entiers, `users`, `personal_spaces`, `business_spaces`, `document_counters`, contexte `nkawari.auth_user_id`). Elles ne sont pas les fonctions du schéma Supabase live, qui utilise UUID, `workspaces`, `auth.uid()`, `app_private` et un ledger différent. Il est interdit de copier ou d'appliquer directement ces scripts à la base Supabase live.

Le plafond historique de 999999 entre en tension avec les fonctions TypeScript qui acceptent des séquences arbitrairement longues après le padding minimum. Pour le portage, la décision prudente est de conserver le plafond 999999 afin de ne pas changer le contrat de production historique sans validation ; l'éventuel passage à `bigint` sans plafond fonctionnel doit faire l'objet d'une décision et de tests explicites.

## 3. Portée et clés d'unicité

La clé logique recommandée est :

- Références datées : `(workspace_id, prefix, business_year)` pour NW, TRF, DEV, FAC, AVO et PAY.
- Codes d'activité : `(workspace_id, prefix='ACT')`, sans année ; l'activité est exclusivement rattachée à un workspace de type business.

Le modèle live utilise un UUID `workspace_id`, et non le triplet historique `user_id + space_type + scope_id`. Le workspace est le périmètre de sécurité et de numérotation ; l'activité peut préciser le contexte métier mais ne doit pas créer un compteur distinct par activité sans décision produit explicite.

Les références doivent être uniques dans leur périmètre. Il faut également préserver les références globalement associées à leur document et interdire toute réutilisation après annulation, archivage ou suppression logique.

## 4. Année métier et fuseau horaire

Le code historique `extractBusinessYear()` extrait explicitement l'année UTC depuis la date métier ISO ou un objet Date. Il n'utilise pas le fuseau horaire du navigateur. Les dates invalides ou absentes sont rejetées ; aucun fallback silencieux vers l'année courante n'est admis.

Pour conserver la compatibilité initiale, les RPC devront recevoir une date métier explicite et en dériver l'année selon la règle UTC déjà utilisée, plutôt que de prendre `now()` ou l'heure locale du navigateur. Les dates futures ou passées sont acceptables si elles sont cohérentes avec la date du document et les règles métier.

Le modèle live `workspaces` ne possède pas de fuseau horaire. Il ne faut donc pas inventer une règle basée sur le fuseau du propriétaire ou sur `Africa/Ouagadougou`. Si le produit décide ultérieurement que l'année de référence doit suivre le fuseau de l'entreprise, il faudra ajouter et valider un `timezone` au niveau workspace, puis migrer la règle dans une version dédiée. Ce changement ne doit pas être mélangé au premier portage.

Pour ACT, utiliser une clé sans année (équivalent historique `year=0`) ; ne pas introduire artificiellement une année calendaire.

## 5. Idempotence et création atomique

La stratégie recommandée est d'utiliser les clés d'idempotence des RPC métier, et non une allocation autonome côté client :

1. La RPC reçoit une clé d'idempotence stable, liée à l'intention métier et conservée lors des retries.
2. Elle vérifie si l'opération/document existe déjà dans le même workspace avec cette clé.
3. Si oui, elle retourne l'identifiant et la référence déjà attribués, sans toucher au compteur.
4. Sinon, elle verrouille/alloue la séquence, crée le document avec sa référence et enregistre la clé d'idempotence, le tout dans la même transaction.
5. Toute erreur provoque le rollback du document et de l'incrément du compteur.

Les tables live `transactions` et `interspace_transfers` disposent déjà d'une clé d'idempotence, mais les RPC doivent la rendre obligatoire et restituer l'objet existant au retry. Les futures tables devis, factures, avoirs et paiements devront disposer d'une contrainte d'idempotence au niveau workspace avant de recevoir une référence.

Pour un transfert inter-espace, la RPC crée atomiquement le parent `interspace_transfers` avec sa référence TRF ; lors de l'acceptation, les deux en-têtes comptables créés portent chacun une référence NW dans leur workspace respectif. Un retry de création retourne le même parent et la même référence TRF ; un retry d'acceptation retourne les mêmes transactions sans créer de nouvelles références. Pour un transfert du même workspace, le modèle live utilise un seul en-tête `transactions` avec des `transaction_entries` : cet en-tête porte TRF et les lignes de journal ne reçoivent pas de références NW indépendantes.

Ne pas utiliser une clé d'idempotence générée à chaque tentative côté client. Elle doit être créée une fois par intention d'action et réutilisée en cas de retry.

## 6. Allocation SQL proposée (forme logique, pas encore un script exécutable)

Table de compteurs additive envisagée :
- `workspace_id uuid NOT NULL REFERENCES public.workspaces(id)`;
- `prefix text NOT NULL`;
- `business_year integer NOT NULL` (0 réservé à ACT) ;
- `last_sequence bigint NOT NULL DEFAULT 0`;
- `created_at`, `updated_at` ;
- contrainte CHECK du préfixe et de l'année ;
- contrainte UNIQUE `(workspace_id, prefix, business_year)`.

Le helper privé devra effectuer un UPSERT atomique du type `INSERT ... ON CONFLICT ... DO UPDATE SET last_sequence = ... RETURNING last_sequence`. La première allocation retourne 1. Les validations du préfixe, de l'année et du type d'espace doivent être réalisées côté serveur avant l'UPSERT.

Un verrou de ligne acquis par l'UPSERT sérialise les demandes concurrentes pour la même clé. Les demandes sur des espaces, préfixes ou années différents restent indépendantes. Le type numérique doit être `bigint` pour ne pas plafonner inutilement les séquences à la capacité d'un entier 32 bits.

Le helper renvoie le numéro séquentiel ; le formatage final est effectué dans une fonction SQL privée unique ou dans la RPC métier, avec exactement les largeurs historiques. La base doit rester l'autorité finale, même si le frontend conserve des fonctions pures de parsing/affichage.

## 7. Matrice de permissions à compléter avant implémentation

Le schéma live utilise actuellement `app_private.has_permission(permission, workspace_id, activity_id)`. Cette fonction maintient une allowlist stricte et s'appuie sur `role_has_permission`, les rôles et les overrides.

Permissions observées actuellement : `transactions.create`, `transfers.interspace.send`, `invoicing.create`, `payments.read`, `activity.settings.manage`, etc. Les permissions dédiées `quotes.create`, `invoices.create`, `invoices.issue`, `credit_notes.create`, `payments.create` et `activities.create` n'ont pas été trouvées dans l'allowlist live examinée.

Matrice de départ à valider lors de chaque domaine métier :
- NW : `transactions.create` pour les transactions ordinaires ; `accounts.create` pour la création d'un compte et de son écriture d'ouverture atomique ; `transactions.reverse` pour une contrepassation. Les jambes comptables d'un transfert inter-espace sont créées par les RPC autorisées, jamais par le client.
- TRF : `transactions.create` pour un transfert même workspace (en-tête `transactions`) ; `transfers.interspace.send` pour un transfert inter-espace (parent `interspace_transfers`). Le compteur TRF est partagé par workspace initiateur.
- ACT : permission de gestion d'activité ; `activity.settings.manage` est présente mais sa sémantique couvre actuellement les réglages d'activité, pas nécessairement la création. Ajouter `activities.create` si nécessaire.
- DEV : permission dédiée `quotes.create` ou permission commerciale équivalente à introduire.
- FAC : permission dédiée `invoices.create` / `invoices.issue` à introduire ; `invoicing.create` ne doit être conservée comme permission générique que si le produit assume explicitement qu'elle couvre devis, factures et avoirs.
- AVO : permission dédiée `credit_notes.create` ou permission de correction de facture à introduire.
- PAY : permission dédiée `payments.create` à introduire ; `payments.read` ne suffit pas.

Toute nouvelle permission devra être ajoutée de façon cohérente dans l'allowlist de `has_permission`, dans `role_has_permission`, dans l'allowlist des overrides et dans les tests de permissions. L'allocation ne doit jamais être accessible avec une simple permission de lecture.

## 8. Tests obligatoires avant migration

### Concurrence
- 50 à 100 allocations concurrentes sur une même clé : séquences uniques, contiguës dans un scénario sans rollback.
- Allocations concurrentes sur deux workspaces : aucune collision ni blocage croisé.
- Même workspace, préfixes différents et années différentes : compteurs indépendants.
- ACT concurrent dans un même workspace : séquences numériques uniques.
- Échec après allocation dans la transaction métier : ni document ni incrément persistant.
- Double appel avec la même clé d'idempotence : même document et même référence, compteur incrémenté une seule fois.
- Deux clés d'idempotence différentes : deux documents et deux références distinctes.
- Annulation/avoir : la référence d'origine reste réservée et n'est jamais recyclée.

### Sécurité et permissions
- `anon` ne peut pas appeler les RPC.
- `authenticated` ne peut pas appeler le helper privé.
- Un membre d'un autre workspace ne peut ni créer un document ni consommer un compteur.
- Un utilisateur avec permission read seule ne peut pas créer ni allouer.
- Les overrides refusant explicitement une permission doivent être respectés.
- Un membre limité à une activité ne peut pas créer un document dans une autre activité.
- Les préfixes inconnus, années hors plage et espace personnel pour ACT sont rejetés.

### Compatibilité
- Tests exacts de format : `NW-YYYY-NNNNNN`, `TRF-YYYY-NNNNNN`, `DEV/FAC/AVO/PAY-YYYY-NNNN`, `ACT-NN`.
- Vérifier le parsing des anciennes références à trois chiffres DEV/FAC/AVO/PAY sans en générer de nouvelles à trois chiffres.
- Vérifier que les séquences supérieures à la largeur minimale ne sont pas tronquées.
- Vérifier les dates ISO, les timestamps avec offset, les dates invalides et les changements d'année UTC.

Les tests doivent s'exécuter sur PostgreSQL 18 éphémère, avec rôles `anon` et `authenticated`, claims JWT simulés et sessions distinctes pour les tests de concurrence. Une fixture PostgreSQL superuser seule ne valide pas les contrôles RLS.

## 9. Ordre d'implémentation

1. Finaliser la cartographie des appels applicatifs qui créent les transactions, transferts, activités, devis, factures, avoirs et paiements.
2. Ajouter les permissions manquantes et leurs tests, sans élargir les rôles par défaut sans justification produit.
3. Ajouter la table de compteur additive et le helper privé, avec contraintes et tests de concurrence.
4. Adapter chaque RPC de création métier pour l'idempotence et l'allocation dans une transaction unique.
5. Mettre à jour les repositories/API et supprimer toute génération de références persistantes dans le frontend.
6. Conserver les helpers TypeScript pour parser, valider et afficher les références, mais jamais pour attribuer le prochain numéro en production.
7. Préparer le backfill des compteurs à partir des références réellement persistées seulement après inventaire des documents et rapprochement des doublons. Ne jamais initialiser un compteur à partir de données de démonstration ou de références fabriquées côté client.

## 10. Points bloquants restant à résoudre

- Le schéma live n'a pas encore de tables devis, factures, avoirs, paiements ou CRM. Le helper ne doit donc pas être livré comme endpoint public générique avant les RPC de création correspondantes.
- Les permissions actuelles sont trop grossières pour séparer proprement tous les types documentaires. La matrice de permissions doit être arrêtée par domaine.
- Le code frontend possède des générateurs de démonstration et des parseurs ; il faut confirmer que tous les chemins de production utilisent bien les références retournées par le serveur.
- Les migrations Supabase live doivent être reconstituées à partir de l'historique exact avant de définir le numéro et la séquence de migration additive.
- Les données réelles Firestore n'ont pas été inventoriées ici. Aucun compteur live ne doit être initialisé tant que le relevé des références existantes n'est pas disponible.

**Aucune migration n'est créée ni appliquée par ce document.**


> Complément de cartographie des RPC live et distinction TRF/NW entre transfert même workspace et transfert inter-espace : [live-supabase-creation-paths-idempotency-audit.md](./live-supabase-creation-paths-idempotency-audit.md).
