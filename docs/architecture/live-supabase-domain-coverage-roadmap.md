# Nka Wari — Matrice de couverture métier et feuille de route de migration

> État préparé le 19 décembre 2026 à partir du schéma Supabase live et de `firebase-blueprint.json`. Document de conception uniquement : aucune table ni migration n'est créée ici.

## 1. Conclusion

Le schéma Supabase actuellement déployé couvre le socle identité, espaces, activités, permissions, comptes et journal financier. Il ne couvre pas encore tous les domaines Firestore.

La bascule complète de Firebase/Firestore vers Supabase est donc bloquée tant que les domaines métier absents ne disposent pas d'un modèle cible, de RLS, de services applicatifs, de tests et d'un plan de reprise des données.

## 2. Couverture du socle existant

| Domaine | Firestore | Supabase live | Évaluation |
|---|---|---|---|
| Profil | `UserProfile` | `user_profiles` + `auth.users` | Partiel : email dans Auth, mais pas de devise par défaut dans le profil |
| Espaces personnels/professionnels | `PersonalSpace`, `BusinessSpace` | `workspaces` | Partiel : type/owner/name/status existent ; données juridiques et devise primaire absentes |
| Activités | `Activity` | `business_activities` | Partiel : nom/description/statut existent ; code et secteur Firestore à réconcilier |
| Membres et permissions | Règles UID propriétaire | `workspace_members`, `activity_members`, `permission_audit_logs` | Modèle cible plus riche ; migration des rôles à spécifier |
| Comptes financiers | `FinancialAccount` | `financial_accounts` | Partiel : types à mapper via `account_type` et `provider_code` ; soldes dérivés |
| Transactions | `TransactionEntry` | `transactions` + `transaction_entries` | Socle présent ; métadonnées historiques et statuts à mapper |
| Transferts | `TransferRecord` | `interspace_transfers` + journal | Socle présent ; préserver les deux jambes, taux, frais, états et compensations |
| Découverts | Pas d'entité dédiée dans le blueprint | `financial_overdraft_settings` | Capacité Supabase additionnelle |
| Compteurs documentaires | `referenceCounters` | Aucun équivalent identifié | Absent |
| Budgets | `budgets` | Aucun | Absent |
| Épargne | `savingsGoals`, `savingsContributions` | Aucun | Absent |
| CRM | `clients` | Aucun | Absent |
| Devis | `quotes` | Aucun | Absent |
| Factures et avoirs | `invoices` | Aucun | Absent |
| Paiements | `payments` | Aucun | Absent |
| Dépenses | `expenses` | Aucun | Absent |
| Fournisseurs | `suppliers` | Aucun | Absent |
| Relances | `reminderLogs` | Aucun | Absent |
| Notifications | `notifications` | Aucun | Absent |

## 3. Invariants à préserver pendant le mapping

### 3.1 Identité, espaces et activités

- Le Firebase UID historique ne doit jamais être transformé arbitrairement en UUID Supabase.
- Une table de correspondance contrôlée entre identités historiques et `auth.users.id` sera nécessaire pour le cutover.
- Le profil live ne contient pas `email` ni `defaultCurrency`. L'email reste dans Auth ; la devise par défaut doit être décidée comme préférence utilisateur ou préférence d'espace.
- `workspaces` ne contient actuellement ni `legal_form`, ni IFU, ni RCCM, ni `country_code`, ni devise primaire. Ces champs du blueprint doivent être ajoutés de façon additive ou modélisés dans une table de détails professionnels.
- `business_activities` ne contient pas les champs `code` et `sector` du blueprint Firestore. Vérifier le contrat frontend avant de choisir les colonnes et les contraintes d'unicité.

### 3.2 Comptes et journal financier

- Les types Firestore `CASH`, `BANK`, `ORANGE_MONEY`, `MOOV_MONEY`, `TELECEL_MONEY`, `WAVE`, `MOBILE_MONEY_MANUAL`, `SAVINGS` doivent être normalisés vers les valeurs live de `account_type` et `provider_code`. Ne pas perdre le fournisseur d'un compte Mobile Money.
- `openingBalance` et `computedBalance` Firestore ne doivent pas être importés comme soldes mutables. Le solde live est calculé à partir des écritures validées.
- Pour un compte historique avec un solde initial, la reprise doit créer une écriture d'ouverture traçable et idempotente dans le journal, sans écraser l'historique ni fabriquer une seconde écriture lors d'un retry.
- Les entrées `DRAFT` et `VALIDATED` doivent être rapprochées des états live `draft`, `pending`, `validated`, `cancelled`. Une écriture annulée ou corrigée doit conserver son historique.
- Les métadonnées comme `origin`, `reconciled`, `attachmentName`, `accountName`, `referenceCode` et les anciennes clés doivent être conservées dans un champ explicite ou une table de migration/audit si elles ne disposent pas d'un champ métier live.
- Les transferts doivent rester atomiques, avec les jambes de journal appariées. Ne jamais agréger deux devises différentes ; conserver le montant source, le montant destination, le taux, les frais et la provenance du taux.

### 3.3 Compteurs documentaires

> Le lot suivant, idempotence et verrous financiers, est spécifié dans [live-supabase-idempotency-hardening-design.md](./live-supabase-idempotency-hardening-design.md). Il couvre les clés obligatoires, le replay des RPC et quatre chemins de verrouillage à aligner, y compris les compensations inter-espace.


> Fondations des références préparées en draft SQL et CI : [live-supabase-reference-foundation-design.md](./live-supabase-reference-foundation-design.md). Le job PostgreSQL 18 teste les compteurs NW/TRF/ACT, l'unicité, l'allocation multi-session et le refus fail-closed si les tables métier ne sont plus vides. Aucun SQL n'est appliqué au projet distant.


> Audit des chemins de création, références et idempotence : [live-supabase-creation-paths-idempotency-audit.md](./live-supabase-creation-paths-idempotency-audit.md). Il confirme les colonnes et index d'idempotence live, les permissions manquantes et les chemins legacy qui ne sont pas encore rejouables de façon idempotente.


> La conception détaillée des formats historiques, du compteur ACT sans année, des permissions, de l'idempotence et des tests est documentée dans [live-supabase-document-reference-counters-design.md](./live-supabase-document-reference-counters-design.md). Aucun compteur/RPC n'est encore déployé dans le schéma live.


Firestore utilise les préfixes `NW`, `TRF`, `ACT`, `DEV`, `FAC`, `AVO`, `PAY`.

La cible doit fournir une allocation atomique isolée au minimum par espace, préfixe et année métier. Une lecture suivie d'un UPDATE depuis le frontend est interdite : utiliser une fonction SQL/RPC transactionnelle avec verrouillage ou `INSERT ... ON CONFLICT ... DO UPDATE ... RETURNING`. Les références générées doivent être uniques et ne jamais être réutilisées après annulation.

### 3.4 Budgets et épargne

- Un budget est rattaché à un workspace et éventuellement à une activité, une catégorie, une période et une devise.
- Le montant alloué est une donnée métier ; le montant dépensé doit idéalement être calculé depuis les transactions validées correspondant à la période/catégorie, plutôt que maintenu par un compteur mutable désynchronisable.
- Un objectif d'épargne conserve son mode `VIRTUAL_ENVELOPE` ou `LINKED_ACCOUNT`.
- Pour une enveloppe virtuelle, les contributions sont un suivi d'affectation et ne doivent pas créer artificiellement une sortie de trésorerie.
- Pour un compte lié, les mouvements réels doivent être représentés par le journal (transfert ou écriture appropriée), sans compter deux fois les contributions et les soldes.

### 3.5 CRM, devis, factures et paiements

- Les clients/prospects sont rattachés à un workspace professionnel et éventuellement à une activité. Le statut pipeline et le type client/prospect sont distincts.
- Un devis contient des lignes détaillées, des totaux calculés et une référence atomique. Le nom et les coordonnées du client peuvent être conservés comme snapshot documentaire, en plus du lien CRM.
- Une facture brouillon peut être modifiée selon les permissions ; une facture émise doit être verrouillée. Une correction d'une facture émise passe par un avoir, jamais par la réécriture silencieuse de la facture.
- Les paiements doivent référencer la facture, le compte financier de destination et une transaction du journal. La confirmation d'un paiement et la mutation du ledger doivent être atomiques/idempotentes.
- Les frais de paiement doivent être représentés séparément dans le modèle financier lorsqu'ils affectent le solde. Ne pas compter le montant du paiement deux fois (table métier + journal).

### 3.6 Dépenses, fournisseurs et relances

- Les dépenses métier peuvent avoir des états de planification (prévue/engagée/payée/dette fournisseur), mais la sortie de trésorerie n'existe dans le journal qu'au moment correspondant à la règle comptable retenue.
- Le fournisseur doit être une fiche relationnelle distincte. Les dettes, échéances et paiements partiels doivent être des opérations liées, pas seulement des champs `totalAmount` / `paidAmount` écrasés.
- Les relances manuelles doivent produire des événements immuables : facture, étape (J-3, J, J+3, J+7, J+15), canal, date, acteur et résultat. La relance n'envoie pas automatiquement un message si le canal n'a pas été confirmé.

### 3.7 Notifications et fichiers

- Les notifications sont privées à un utilisateur, avec état lu/non lu et horodatage.
- Les notifications déclenchées par une opération métier doivent être produites après commit via un outbox/worker ; aucun appel réseau ne doit se produire dans un trigger financier.
- Cloudflare R2 reste un stockage externe à Supabase. Il faut inventorier les clés objet, métadonnées, droits, URLs signées et pièces jointes. En base, stocker les métadonnées et la clé objet, jamais un secret ou une URL signée durable.

## 4. Ordre de livraison proposé

| Lot | Domaine | Dépendances / sortie attendue |
|---|---|---|
| 0 | Schéma live, migrations, Auth et permissions | Historique SQL reconstitué, provisionnement Auth testé, identité fiable |
| 1 | Compteurs et références | Conception détaillée dans [live-supabase-document-reference-counters-design.md](./live-supabase-document-reference-counters-design.md) ; RPC atomique intégrée aux créations métier, idempotence, unicité, concurrence et année UTC |
| 2 | Budgets | Modèle workspace/activité/période, agrégats issus du journal |
| 3 | Épargne | Objectifs virtuels ou liés à un compte, contributions sans double comptage |
| 4 | CRM | Clients/prospects, activités, pipeline, RLS personnalisée |
| 5 | Devis et factures/avoirs | Lignes, références, snapshots, cycle de vie et verrouillage |
| 6 | Paiements, dépenses et fournisseurs | Rapprochement ledger, dettes, règlements partiels, idempotence |
| 7 | Relances et notifications | Journal des événements, outbox, worker et préférences |
| 8 | R2 et pièces jointes | Inventaire, clés objets, métadonnées, URLs temporaires |
| 9 | Cutover Firebase | Migration complète, rapprochement sans écart, gel des écritures, plan de retour arrière |

## 5. Décisions à ne pas prendre prématurément

- Ne pas créer toutes les tables en une seule migration monolithique.
- Ne pas ajouter des colonnes aux tables live sans vérifier les contrats frontend et les migrations d'origine.
- Ne pas importer `spent`, `paidAmount`, `currentAmount` ou `computedBalance` comme vérités financières indépendantes lorsqu'ils peuvent être dérivés d'événements ou du journal.
- Ne pas mettre les données CRM/facturation sous un simple `user_id` si les permissions doivent être gérées au niveau workspace/activité.
- Ne pas désactiver Firestore avant que chaque domaine utilisé dispose d'un chemin de persistance Supabase complet et testé.

## 6. État

Cette feuille de route est une base de conception. Les prochaines étapes sont la validation des deux tests SQL de durcissement et la reconstruction des 31 migrations live. Les tables métier manquantes ne seront créées qu'après cette réconciliation et la revue des contrats applicatifs.
