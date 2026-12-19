# Audit des flux métier avant migration Supabase

Date de l'audit : 2026-12-19  
Périmètre : branche `main`, lecture seule. Aucun test d'intégration ni accès à une base distante n'a été exécuté.

## 1. Architecture d'exécution constatée

`createWorkspaceRepositories()` sélectionne actuellement :
- le mode DEMO : repositories en mémoire ;
- le mode AUTHENTICATED avec Firebase configuré : repositories Firestore pour espaces, comptes, journal et opérations ;
- le mode AUTHENTICATED sans Firebase/Firestore : repositories API pour espaces, comptes et journal PostgreSQL, mais **aucun OperationsRepository**.

Le contrat `WorkspaceRepositories.operations` est optionnel. Dans `useWorkspaceController`, si ce repository est absent :
- `loadOperationsModule()` marque budgets, épargne et opérations commerciales comme `ready`, sans signaler que les données ne sont pas chargées depuis un stockage durable ;
- plusieurs handlers construisent des objets localement, mettent à jour le state React et affichent un feedback de succès ;
- ces modifications ne sont donc pas persistées par le chemin API/PostgreSQL.

C'est un risque de cohérence produit : une session authentifiée sur le chemin API peut afficher un succès pour une mutation qui n'a été enregistrée ni dans PostgreSQL ni dans Firestore.

**Mesure préalable recommandée :** rendre le statut de persistance explicite. Tant que l'adaptateur Supabase n'existe pas, une mutation métier non prise en charge doit échouer clairement (ou être désactivée), jamais afficher « enregistré » après une simple mise à jour locale. Le snapshot absent doit être présenté comme indisponible/non implémenté, pas comme un chargement réussi vide.

## 2. Matrice des capacités actuelles

| Domaine | Firestore authentifié | API/PostgreSQL actuelle | Écart / exigence cible |
|---|---|---|---|
| Espaces personnel/professionnel et activités | Oui | Oui, routes dédiées | Reproduire les contraintes et contrôles d'appartenance sous Supabase/RLS. |
| Comptes financiers | Oui | Oui, routes dédiées | Préserver les contrôles d'espace, devise et historique d'ouverture. |
| Transactions, transferts, compensations | Oui, repository Firestore | Oui, routes et service PostgreSQL | Le service PostgreSQL possède déjà des contrôles de montant, devise, idempotence et écritures compensatoires ; le chemin authentifié Firebase configuré continue toutefois d'utiliser Firestore. |
| Budgets | Oui, création et lecture | Aucun repository opérations | Le champ `spent` est initialisé à zéro ; aucun recalcul par le journal n'a été identifié dans le flux audité. |
| Objectifs d'épargne | Oui, création, contributions et changement de mode | Aucun repository opérations | Contribution et incrément de l'objectif sont atomiques sous Firestore. Définir précisément le traitement comptable d'une enveloppe virtuelle vs un compte lié pour éviter le double comptage. |
| Contacts / pipeline CRM | Oui, création et mise à jour du statut | Aucun repository opérations | Vérifier l'appartenance du contact à l'espace et à l'activité côté serveur/RLS. |
| Devis | Oui, création avec compteur transactionnel | Aucun repository opérations | Conserver les lignes, taxes/remises si prévues, devise et référence séquentielle par espace/période. |
| Conversion devis → facture | Oui, transaction Firestore | Aucun repository opérations | Le statut du devis et la facture sont écrits dans une transaction. Le modèle `InvoiceItem` ne contient pas de lignes et la conversion auditée ne copie pas les lignes du devis : perte de détail à corriger avant migration. |
| Avoir | Oui, transaction Firestore | Aucun repository opérations | La création de l'avoir et l'annulation de la facture sont atomiques. Définir les règles pour les factures partiellement payées et la traduction en écritures de correction du grand livre. |
| Encaissements | Oui, enregistrement et mise à jour du montant payé de facture | Aucun repository opérations | Aucun lien explicite vers une écriture du journal n'est créé dans la méthode auditée. Confirmation, idempotence, frais et mise à jour de créance doivent être atomiques avec l'écriture financière. |
| Dépenses professionnelles | Oui, document Firestore | Aucun repository opérations | La méthode auditée crée une dépense métier mais aucune écriture de sortie dans le journal. Distinguer prévue/engagée/payée/dette fournisseur. |
| Fournisseurs | Lecture et mise à jour du cumul payé | Aucun repository opérations | Pas de méthode d'ajout de fournisseur dans le contrat audité ; règlement partiel met à jour un cumul sans historique de paiements détaillé ni écriture du journal. |
| Relances | Journalisation manuelle dans Firestore | Aucun repository opérations | Ne pas confondre journalisation manuelle et envoi réel d'un email/WhatsApp. |
| Notifications | Lecture et marquage comme lues | Aucun repository opérations | La création/génération des notifications n'est pas couverte par le contrat audité. |
| Budgets de projet, dépenses récurrentes, équipe, abonnements, calendrier fiscal, fournisseurs de synchronisation | Données de démonstration visibles dans le contrôleur ; aucune persistance authentifiée confirmée | Aucun endpoint/repository correspondant dans le périmètre audité | À traiter comme fonctionnalités non persistées jusqu'à preuve d'un autre chemin de stockage. |

## 3. Transactions métier à implémenter côté PostgreSQL

Les opérations suivantes doivent être des transactions serveur atomiques (SQL transaction ou fonction PostgreSQL/RPC correctement sécurisée), pas une suite de mutations client :

1. **Encaissement confirmé** : valider l'espace, la facture, la devise et le montant restant ; enregistrer le paiement avec une clé d'idempotence ; créer l'écriture financière entrante et frais éventuels ; mettre à jour le cumul payé et le statut de facture. Un paiement en attente ne doit pas augmenter le montant encaissé.
2. **Dépense payée** : enregistrer la dépense et son écriture financière sortante dans une même transaction. Une dépense engagée ou prévue ne doit pas diminuer le solde avant paiement.
3. **Règlement fournisseur** : enregistrer chaque règlement partiel comme événement distinct, avec compte, devise, date et référence ; mettre à jour le solde dû par agrégation transactionnelle ; produire l'écriture financière correspondante lorsqu'un paiement est réellement effectué.
4. **Conversion devis → facture** : verrouiller/contrôler le devis, empêcher la conversion répétée, allouer la référence de facture, copier toutes les lignes et totaux, créer la facture et changer le statut du devis dans la même transaction.
5. **Avoir** : contrôler l'état de la facture, calculer le montant remboursable/annulable selon les paiements et règles métier, créer le document d'avoir et les écritures de correction/compensation dans une transaction. Ne jamais modifier/supprimer une écriture financière validée.
6. **Contribution d'épargne** : enregistrer l'événement de contribution et mettre à jour le cumul atomiquement ; si elle déplace réellement des fonds entre comptes, créer aussi le transfert correspondant, sans double comptage d'un compte lié.
7. **Budget** : calculer les dépenses à partir des écritures éligibles du journal, selon période, catégorie, espace et devise ; ne pas faire confiance à un compteur `spent` modifiable côté client.

## 4. Contrats API cibles proposés

Les chemins sont indicatifs ; le contrat final sera aligné sur le modèle Supabase et la stratégie de permissions.

- `GET/POST /api/operations/budgets`
- `GET/POST /api/operations/savings-goals`
- `POST /api/operations/savings-goals/:id/contributions`
- `PATCH /api/operations/savings-goals/:id/mode`
- `GET/POST /api/operations/contacts`
- `PATCH /api/operations/contacts/:id/pipeline`
- `GET/POST /api/operations/quotes`
- `POST /api/operations/quotes/:id/convert`
- `POST /api/operations/invoices/:id/credit-notes`
- `GET/POST /api/operations/payments`
- `GET/POST /api/operations/expenses`
- `POST /api/operations/suppliers/:id/payments`
- `POST /api/operations/reminders`
- `PATCH /api/operations/notifications/read`

Les contrôles d'accès doivent être appliqués côté serveur et par RLS sur chaque table exposée. L'identité et les droits d'espace doivent provenir de la session Supabase validée et des tables d'appartenance/permissions, pas d'un `userId` ou `workspaceId` arbitraire envoyé par le navigateur.

## 5. Découpage de migration recommandé

- **Lot A — modèle et intégrité** : tables métier, clés étrangères, contraintes, références documentaires, lignes de devis/factures, historique des paiements fournisseurs, idempotence et lien explicite entre opérations métier et écritures du journal.
- **Lot B — repositories Supabase** : implémenter le contrat `OperationsRepository` ou le remplacer par des services API typés ; rendre les capacités obligatoires/explicites et supprimer les faux succès locaux en mode authentifié.
- **Lot C — intégration comptable** : encaissements, dépenses payées, frais, paiements fournisseurs, avoirs et transferts d'épargne avec le grand livre via transactions atomiques.
- **Lot D — RLS et permissions** : isolation par utilisateur/espace/activité, rôles et permissions personnalisées des collaborateurs ; tests positifs et négatifs.
- **Lot E — migration des données** : seulement après validation du schéma, établir mapping des identifiants Firestore vers UUID PostgreSQL, importer de façon idempotente et réconcilier les totaux par devise.
- **Lot F — tests staging** : tests d'intégration sur un projet Supabase non-production ; Firestore ou tests de type ne valident pas la conformité Supabase.

## 6. Garde-fous

- Aucune somme entre XOF, EUR et USD.
- Les écritures validées du journal restent immuables ; correction par écriture compensatoire.
- Pas de suppression physique d'une facture émise, d'un paiement confirmé ou d'une écriture validée.
- Aucun secret Supabase `service_role` dans le navigateur.
- Aucune migration SQL ni modification d'environnement distant avant preuve d'un environnement PostgreSQL/Supabase de test et validation explicite.
- Cette note est un audit statique du code ; elle ne prétend pas que les parcours ont été exécutés ou testés en intégration.
