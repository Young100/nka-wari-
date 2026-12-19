# Cartographie Firestore vers Supabase PostgreSQL

> Statut : document de conception, lecture seule du code existant.  
> Base auditée : branche `main` au 19 décembre 2026.  
> Ce document ne constitue ni une migration SQL, ni une autorisation de migration de données.

## 1. Objectif et périmètre

La cible de production retenue pour Nka Wari est :

- Supabase Auth pour l'identité, les sessions, OAuth, la vérification et la récupération de compte.
- Supabase PostgreSQL comme source de vérité des données durables.
- RLS PostgreSQL pour l'isolation par utilisateur, espace et permissions collaborateur.
- Backend Express conservé pendant la transition pour la logique métier, les opérations financières atomiques, les webhooks et les traitements privilégiés.
- Cloudflare R2 pour les fichiers, avec bucket privé et URL présignées délivrées côté serveur.
- Firestore limité à la transition et aux tests historiques ; il ne doit pas rester une source de données de production après bascule.

## 2. État observé dans le dépôt

### 2.1 Collections utilisées par les dépôts Firestore

Les dépôts interrogés utilisent les sous-collections suivantes sous `users/{uid}` :

| Collection Firestore | Rôle observé | Table cible proposée | État dans Drizzle actuel |
|---|---|---|---|
| `personalSpaces` | Espace personnel | `personal_spaces` | Existe |
| `businessSpaces` | Espaces professionnels | `business_spaces` | Existe |
| `activities` | Activités d'un espace professionnel | `activities` | Existe |
| `accounts` | Comptes financiers | `financial_accounts` | Existe |
| `transactions` | Écritures financières | `transactions` | Existe |
| `transfers` | Registre maître des transferts | `transfers` | Existe |
| `budgets` | Budgets et alertes | `budgets` | À créer |
| `savingsGoals` | Objectifs d'épargne | `savings_goals` | À créer |
| `savingsContributions` | Versements d'épargne | `savings_contributions` | À créer |
| `clients` | Clients/prospects et pipeline | `contacts` | À créer |
| `quotes` | Devis | `quotes`, `quote_lines` | À créer |
| `invoices` | Factures et avoirs | `invoices`, lignes à confirmer | À créer |
| `payments` | Paiements reçus | `business_payments` | À créer |
| `expenses` | Dépenses professionnelles | `business_expenses` | À créer |
| `suppliers` | Fiches fournisseurs et montants suivis | `suppliers` | À créer |
| `reminderLogs` | Journal des relances | `reminder_logs` | À créer |
| `notifications` | Notifications utilisateur | `notifications` | À créer |

Les huit tables effectivement déclarées dans `src/db/schema.ts` sont : `users`, `personal_spaces`, `business_spaces`, `activities`, `financial_accounts`, `document_counters`, `transfers` et `transactions`.

### 2.2 Contrats métier supplémentaires

`src/shared/types.ts` déclare aussi des types pour les budgets de projet, les dépenses récurrentes, les membres d'équipe, les abonnements, les statuts de synchronisation Mobile Money et le calendrier fiscal. La présence d'un type ne prouve pas l'existence d'une persistance opérationnelle. Ces domaines doivent être retracés dans les écrans, contrôleurs et appels de dépôt avant de décider de leurs tables.

Le contrat `OperationsRepository` contient les opérations sur les budgets, l'épargne, les contacts, devis, factures, paiements, dépenses, fournisseurs, relances et notifications. L'implémentation Firestore existe, mais la fabrique actuelle ne fournit pas d'implémentation PostgreSQL/API équivalente.

## 3. Modèle relationnel cible proposé

Cette proposition est un modèle logique à valider avant DDL.

### 3.1 Identité, espaces et collaborateurs

- `profiles` : PK UUID égale à `auth.users.id`; informations de profil non sensibles.
- `personal_spaces` : un espace personnel maximum par profil.
- `business_spaces` : espaces professionnels appartenant à un profil.
- `activities` : activités rattachées à un espace professionnel.
- `workspace_members` : appartenance d'un utilisateur à un espace professionnel, statut d'invitation et rôle.
- `workspace_member_permissions` : permissions personnalisées par membre, module et action. Les décisions d'autorisation sont stockées en base et vérifiées côté serveur/RLS ; elles ne reposent pas sur un champ libre modifiable par le client.

Les règles d'accès doivent distinguer propriétaire, administrateur, comptable et membre, tout en autorisant les permissions personnalisées déjà retenues pour Nka Wari.

### 3.2 Comptabilité et trésorerie

- `financial_accounts` : compte, espace, activité éventuelle, type, fournisseur Mobile Money/banque, devise et statut.
- `document_counters` : séquences atomiques de références par espace, type et période.
- `transfers` : opération maître d'un transfert, comptes source/cible, montant, devise, référence et clé d'idempotence.
- `transactions` : journal append-only des écritures, lié au compte, à l'espace, à l'activité et éventuellement au transfert ou à l'écriture compensée.

Contraintes impératives :
- Montants en `NUMERIC(18,2)`, jamais en flottants binaires.
- Une écriture porte une seule devise.
- Les soldes sont calculés par compte et devise.
- Les écritures validées ne sont ni modifiées ni supprimées ; une correction produit une écriture compensatrice.
- Les deux jambes d'un transfert sont validées dans une seule transaction SQL.
- Idempotence côté serveur sur les créations financières.
- Les privilèges applicatifs ordinaires ne permettent pas UPDATE/DELETE sur les écritures.

### 3.3 Budgets et épargne

- `budgets` : espace, catégorie, montant alloué, devise, période, report et seuils d'alerte.
- `savings_goals` : objectif, mode enveloppe virtuelle ou compte réel lié, cible, devise et date cible.
- `savings_contributions` : historique append-only des versements liés à un objectif.

Le montant courant d'un objectif doit être dérivé des contributions et, pour le mode compte lié, rapproché du compte associé ; éviter deux soldes concurrents non réconciliés.

### 3.4 Gestion commerciale

- `contacts` : client/prospect, coordonnées, entreprise éventuelle et statut du pipeline.
- `quotes` et `quote_lines` : devis et lignes détaillées, référence, état, dates, devise et conditions.
- `invoices` et éventuellement `invoice_lines` : factures, acomptes, soldes et avoirs ; liens explicites vers le devis source et la facture corrigée.
- `business_payments` : encaissements, moyen, frais, compte de destination, devise, état et date.
- `business_expenses` : dépenses professionnelles, catégorie, fournisseur, état, moyen de paiement et lien vers l'écriture financière quand elle existe.

La structure historique exacte des lignes de facture doit être inspectée dans les documents Firestore avant de figer `invoice_lines`. La conversion devis → facture et l'émission d'un avoir doivent être atomiques et conserver les références historiques.

### 3.5 Fournisseurs, relances et notifications

- `suppliers` : identité et coordonnées du fournisseur.
- `supplier_bills` et `supplier_payments` : à créer si l'historique contient des factures fournisseurs et des paiements partiels détaillés ; ne pas réduire un historique de paiements à un seul champ `paidAmount`.
- `reminder_logs` : journal des relances, étape, canal, résultat et horodatage.
- `notifications` : message, type, état lu/non lu, date et destinataire.
- Les préférences de livraison et l'envoi effectif (e-mail, push, WhatsApp) sont séparés du journal métier.

### 3.6 Fichiers Cloudflare R2

- `storage_objects` : UUID, propriétaire, espace, clé d'objet R2, catégorie métier, nom d'origine, type MIME, taille, empreinte, visibilité, état et horodatages.
- Bucket privé par défaut.
- Upload/download via URL présignée de courte durée générée côté serveur après contrôle de session Supabase et de permission sur l'espace.
- Clés R2 et secrets uniquement dans les secrets backend.
- Suppression contrôlée, journalisée et cohérente avec les références métier.

## 4. Stratégie d'identifiants et migration des données

Le code Firestore utilise des IDs techniques textuels (ex. préfixes `acc`, `tx`, `bud`, `sav`), alors que le schéma Drizzle actuel utilise des colonnes `serial/integer` dans plusieurs tables.

Ne pas supposer qu'un ID Firestore peut être converti en entier, ni réutiliser un ID SQL sans table de correspondance.

Prévoir une table de migration isolée, par exemple `migration_id_map`, contenant :
- source système et collection ;
- ancien identifiant texte ;
- nouvel identifiant PostgreSQL UUID ;
- statut de transfert ;
- horodatages et empreinte de la source ;
- code d'erreur/reprise si nécessaire.

La migration doit être idempotente, vérifiable et réconciliable. Les références croisées (comptes, écritures, transferts, objectifs, devis, factures, paiements) sont migrées après leurs parents ou via une résolution en deux passes.

## 5. Ordre de conception et d'implémentation

1. Terminer l'inventaire des champs réels des documents Firestore et des parcours UI.
2. Valider le modèle logique et les relations, sans exécuter de SQL.
3. Concevoir Supabase Auth, profils et middleware Express JWT.
4. Définir le schéma SQL, les contraintes, fonctions transactionnelles, grants et RLS.
5. Implémenter les dépôts PostgreSQL/API et couvrir toutes les méthodes de `OperationsRepository`.
6. Intégrer R2 et les métadonnées de fichiers.
7. Tester sur un projet Supabase de développement/staging distinct de la production.
8. Migrer les données si elles doivent être conservées, puis réconcilier et basculer après validation.

## 6. Critères d'acceptation avant production

- Authentification Supabase testée : inscription, Google OAuth, vérification, récupération, renouvellement, déconnexion.
- Tests RLS positifs et négatifs pour propriétaires, membres, espaces et activités.
- Aucun accès croisé entre espaces non autorisés.
- Tests d'atomicité, idempotence, compensation et concurrence sur transferts et références.
- Tests de non-mélange des devises et de précision des montants.
- Tests de conservation de l'historique devis/factures/paiements/avoirs.
- Tests R2 : MIME/taille, expiration URL, droits par espace, bucket privé et révocation/suppression.
- Tests de restauration et réconciliation de la migration.
- Aucun secret `service_role` ou R2 dans le bundle frontend.

## 7. Limites de l'audit

Cette cartographie provient du code des dépôts et des interfaces TypeScript, pas d'un export réel de la base Firestore. Elle ne confirme donc pas que tous les documents historiques sont conformes aux types, ni que toutes les fonctionnalités affichées ont une persistance effective.

Aucune migration SQL, écriture de données, modification de projet Supabase ou opération Cloudflare n'a été réalisée.