# Audit de préparation de l’espace professionnel

Date : 30 décembre 2026  
Branche de référence : `release/mvp-preview`  
Périmètre : interface, repositories applicatifs et routes Cloudflare Worker.  
Contrainte : aucune modification du schéma Supabase, des migrations, RPC, politiques RLS ou données.

## Résumé exécutif

L’espace professionnel dispose déjà d’un socle persistant pour les espaces, comptes, écritures du ledger et dépenses professionnelles. En revanche, plusieurs modules commerciaux affichés dans l’interface ne sont pas encore reliés à un repository persistant dans le mode authentifié. Certains handlers modifient uniquement l’état React puis affichent un message de succès. Les changements disparaissent donc après rechargement et ne doivent pas être présentés comme des enregistrements confirmés.

## Constats vérifiés

### P0 — Risque de fausse confirmation sur les opérations commerciales

Dans `src/services/data-source.service.ts`, le factory authentifié instancie les repositories `spaces`, `accounts`, `ledger`, `expenses` et `personalOperations`. Il ne fournit pas de repository `operations`.

Dans `src/hooks/useWorkspaceController.ts`, lorsque `repositories.operations` est absent, plusieurs handlers poursuivent avec des créations locales via `setState` et affichent un feedback positif. Cela concerne notamment :
- création et mise à jour des contacts/prospects ;
- création de devis ;
- conversion d’un devis en facture ;
- émission d’un avoir ;
- enregistrement d’un paiement client.

Ces handlers n’appellent pas d’API persistante dans le mode authentifié. Le succès affiché est donc trompeur et les données sont perdues au rechargement.

### P1 — Couverture API professionnelle incomplète

Dans `worker/index.ts`, les routes dédiées observées couvrent notamment :
- lecture de l’aperçu des espaces ;
- création d’un espace professionnel ;
- lecture/création/paiement/annulation des dépenses professionnelles ;
- lecture et mutations du ledger (transactions, transferts, comptes).

Les chemins non implémentés retombent sur `API_ENDPOINT_NOT_IMPLEMENTED` (501). Aucun endpoint métier dédié aux contacts, devis, factures, avoirs ou encaissements clients n’est actuellement câblé dans le routeur Worker inspecté.

### P1 — Chargement des opérations en mode authentifié

Dans `loadOperationsModule`, le chemin authentifié charge le snapshot personnel et les dépenses professionnelles. Il ne charge pas de snapshot CRM/facturation, faute de repository métier authentifié. Les états des contacts, devis, factures et paiements ne sont donc pas alimentés depuis une source persistante.

### Modules visibles mais sans données authentifiées persistantes

Le contrôleur réserve plusieurs ensembles de données à la démonstration et les renvoie vides en mode authentifié lorsqu’aucun repository dédié n’existe. Cela concerne notamment :
- budgets de projet ;
- fournisseurs et dépenses récurrentes ;
- calendrier fiscal et équipe ;
- abonnements et statuts de synchronisation ;
- CRM, devis, factures, encaissements et journaux de relance.

Ces écrans ne doivent pas être interprétés comme des modules métier prêts pour une exploitation réelle. Leur disponibilité doit être clairement distinguée du socle financier déjà persistant.

### Socle déjà présent

- La création d’espace professionnel est câblée dans le Worker.
- Le ledger professionnel utilise les repositories authentifiés et le scope d’espace.
- Le cycle des dépenses professionnelles dispose d’un repository authentifié, d’endpoints Worker et d’un mécanisme d’idempotence côté client/serveur.
- Les données des dépenses sont liées à un espace et une activité ; les opérations du module restent distinctes des données personnelles.

## Plan de correction compatible avec le schéma actuel

1. Empêcher immédiatement les handlers CRM/facturation/paiements non persistants d’afficher un faux succès en mode authentifié. En mode démonstration, conserver le comportement local.
2. Clarifier dans l’interface les modules qui sont consultables mais pas encore enregistrables en mode authentifié, sans masquer les fonctions déjà opérationnelles.
3. Renforcer les tests du cycle dépenses et vérifier le scope workspace/activité sur chaque mutation.
4. Préparer séparément les contrats API et le modèle de persistance nécessaires au CRM et à la facturation. Ne pas les implémenter en base tant qu’une évolution du schéma n’a pas été explicitement autorisée.

## Hors périmètre et garanties

- Aucune requête d’écriture Supabase.
- Aucune migration, table, colonne, fonction SQL/RPC, permission ou politique RLS modifiée.
- Aucune donnée utilisateur ou financière consultée ou modifiée.
- Aucun secret, jeton ou clé privilégiée utilisé.
- Aucun merge et aucun déploiement.

## Fichiers audités

- `src/services/data-source.service.ts`
- `src/hooks/useWorkspaceController.ts`
- `src/layouts/BusinessSpaceLayout.tsx`
- `src/repositories/business-expenses.repository.ts`
- `worker/index.ts`
- `src/routes/AppRouter.tsx`


## Deuxième passe — cycle des dépenses professionnelles

Date : 30 décembre 2026. Revue statique du code livré par la PR #58 et des tests associés, sans appel d'écriture à Supabase.

### Contrôles confirmés dans le code

- Le repository authentifié utilise exclusivement les routes Worker `/api/business/expenses`; le mode DEMO reste séparé via son store local.
- La lecture des dépenses récupère les paiements associés et calcule le total payé côté repository. Les dépenses annulées sont exclues de la vue métier.
- La création passe par la RPC `create_business_expense`, avec une clé d'idempotence, un espace de type `business`, une activité rattachée à cet espace et une devise autorisée (XOF/EUR/USD).
- Le schéma impose les clés étrangères espace/activité/fournisseur. Les tables dépenses et paiements ont RLS activé; les rôles clients ne disposent pas de droits directs d'écriture. Les RPC publiques sont refusées à `anon` et exécutables par `authenticated`.
- Le règlement passe par `pay_business_expense`. La RPC verrouille la dépense et le compte, vérifie les permissions de création/validation, le compte actif, son rattachement au même espace et à la même activité, la devise, le montant restant et le solde disponible.
- Les montants XOF sont contrôlés comme entiers dans la RPC. Le paiement crée l'écriture de transaction, le lien de paiement et la validation du ledger dans une même transaction PostgreSQL.
- La clé d'idempotence du paiement est revérifiée après verrouillage de la dépense afin d'éviter un second débit lors d'appels concurrents ou d'une réponse réseau perdue.
- L'annulation est idempotente si la dépense est déjà annulée et refuse une dépense déjà payée ou partiellement réglée.

### Tests et limites constatés

- Les tests repository couvrent les paiements partiels, la libération de réservation après règlement complet, le refus d'annulation après paiement partiel et la reprise idempotente après perte de réponse.
- Le workflow de validation de la PR #65 exécute le script dépenses professionnelles; le résultat précédemment vérifié était 12/12 tests réussis.
- La migration du cycle des dépenses a été validée dans un PostgreSQL isolé. Cette validation automatisée ne remplace pas les essais utilisateur de bout en bout dans un espace professionnel de test.
- La route de lecture impose une limite fixe de 500 dépenses et ne met pas encore en œuvre de pagination. À surveiller avant une exploitation à grand volume.
- Le repository de dépenses ne propose pas encore de gestion CRUD autonome des fournisseurs. Les fournisseurs sont créés/normalisés au fil de la création des dépenses; le module fournisseurs complet reste non livré.
- Le stockage documentaire externe (OneDrive) n'est pas encore connecté. Il reste facultatif et distinct des données comptables.

### Conclusion de cette passe

Le cycle des dépenses professionnelles dispose d'un chemin persistant complet et de garde-fous SQL/ledger documentés. Aucun défaut bloquant supplémentaire n'a été établi par cette revue statique. Les limites confirmées sont la pagination à 500 éléments, l'absence de gestion fournisseur autonome et l'absence de stockage documentaire OneDrive. Aucune modification de schéma, migration, RPC, RLS, donnée de production, fusion ou déploiement n'a été effectuée dans cette passe.


## Troisième passe — création et accès à l’espace professionnel

Date : 30 décembre 2026. Revue statique des routes, écrans et contrôleur, sans écriture Supabase.

### Parcours initial vérifié

- `WorkspaceRouteGuard` attend la fin du chargement des espaces et redirige un utilisateur authentifié sans espace vers `/setup`. En cas d'échec de chargement, il présente une erreur et un mécanisme de nouvelle tentative plutôt que de supposer que l'utilisateur n'a aucun espace.
- `InitialSpaceSetupPage` impose le choix d'un seul espace initial (Personnel OU Professionnel). Un utilisateur possédant déjà un espace est redirigé vers son accueil, ce qui évite de repasser par l'inscription initiale.
- Le formulaire professionnel utilise le schéma Zod commun, la liste de secteurs partagée et le secteur initial `Commerce & distribution`. Le champ « Autre » transmet la valeur personnalisée.
- La soumission professionnelle utilise un `requestId` conservé pendant une tentative non confirmée. Un double clic est bloqué côté interface et la clé est réutilisée en cas de reprise réseau.
- Le Worker valide les champs puis appelle la RPC `create_business_workspace` avec le JWT utilisateur. La création renvoie l'espace et au moins une activité. La transaction atomique est couverte par les tests SQL isolés de la PR #64.
- Après création, l'écran navigue vers l'espace créé. La garde ne demande pas de créer immédiatement le second espace.

### Isolation et navigation

- `BusinessSpaceLayout` résout l'espace demandé par son identifiant. Si l'identifiant est inconnu ou inaccessible, il n'affiche pas les données d'un autre espace.
- Le filtre d'activité dans l'URL est vérifié contre les activités du workspace résolu. Un identifiant d'activité invalide ou provenant d'un autre espace est retiré.
- Les mutations de paiements et de dépenses reçoivent le workspace courant depuis le layout; les RPC de dépenses revérifient les permissions, le rattachement activité/espace et le compte au niveau PostgreSQL.

### Amélioration réalisée séparément

La PR #66 (`fix/business-expense-pagination`) supprime la troncature silencieuse de l'historique des dépenses au-delà de 500 lignes : Worker avec pagination bornée à 200 lignes par page, ordre déterministe et chargement successif par le repository. Validation CI terminée : 11/11 tests du repository dépenses réussis, tests SQL isolés des dépenses, de la création d'espace professionnel et des opérations personnelles réussis, TypeScript, build frontend et Worker dry-run réussis. Aucun déploiement production n'a été exécuté.

### Conclusion

Le parcours de configuration initiale et la création professionnelle sont cohérents avec la règle « un seul espace initial », et les contrôles de navigation ne substituent pas silencieusement un autre workspace. La PR #66 traite la limite de pagination. Les fonctionnalités métier CRM/facturation, gestion autonome des fournisseurs, budgets projet, dépenses récurrentes, calendrier fiscal, équipe et abonnements restent des chantiers distincts de persistance; ils ne doivent pas être présentés comme enregistrés tant que leur repository authentifié n'existe pas.


## Quatrième passe — vérification des modules encore en attente

Revue des composants d'interface professionnels et de leurs points d'entrée dans `BusinessViews`.

- **Fournisseurs :** la liste affichée est une projection calculée depuis les dépenses et leurs paiements, regroupée par identifiant fournisseur et devise. Elle n'est pas un référentiel fournisseur CRUD indépendant. Cela évite un solde fournisseur maintenu en double, mais ne permet pas encore de gérer les coordonnées, catégories ou fiches fournisseurs autonomes.
- **Charges récurrentes :** la sous-section reçoit une collection distincte, mais aucun repository authentifié ni action de création/modification n'est raccordé. Elle ne doit pas être considérée comme un échéancier persistant.
- **Budgets projet :** les données sont utilisées comme projections dans les rapports/trésorerie, mais aucun stockage authentifié n'est raccordé.
- **Calendrier fiscal :** l'interface indique explicitement un calendrier indicatif et que le dépôt fiscal reste externe. Les échéances ne sont pas présentées comme une déclaration ou un dépôt fiscal automatisé.
- **Collaborateurs :** l'écran affiche les membres déjà rattachés et un état vide. Aucun parcours d'invitation ou de modification de permissions n'est raccordé à un repository authentifié dans ce flux.
- **Abonnements :** l'écran est une consultation des informations disponibles et affiche un état vide si aucun abonnement n'est chargé; aucun achat ou changement de formule n'est déclenché depuis ce composant.
- **Rapports :** les indicateurs de trésorerie sont calculés depuis les comptes et écritures chargés. Ils ne constituent pas une persistance indépendante.

### Priorisation proposée pour la suite

1. Référentiel fournisseurs autonome, en réutilisant les fournisseurs déjà créés par le cycle des dépenses et en ajoutant les coordonnées seulement après définition du modèle et des règles de confidentialité.
2. Budgets de projet, car ils complètent le pilotage financier déjà affiché dans les rapports.
3. Charges récurrentes, avec génération contrôlée d'une dépense réelle (jamais de débit automatique sans validation explicite).
4. Collaborateurs/invitations, en s'appuyant sur le modèle de membres et permissions existant.
5. Abonnements et intégrations de synchronisation, après définition des contrats de service.
6. Calendrier fiscal : conserver le caractère indicatif et valider les échéances avec les sources officielles avant toute automatisation.

Ces modules exigent des contrats de données et, pour plusieurs d'entre eux, des migrations SQL. Le présent audit ne modifie pas le schéma et n'autorise pas l'application de migrations en production.


## Cinquième passe — modèle réel du référentiel fournisseurs

Date : 30 décembre 2026. Vérification croisée de la migration candidate du cycle dépenses, du Worker et de l'interface, sans écriture Supabase.

### Ce qui existe réellement

- La migration candidate `20261229_business_expense_lifecycle.sql` crée déjà `public.business_suppliers`, avec une identité canonique par couple workspace/nom normalisé.
- La RPC `create_business_expense` crée ou réutilise cette identité au moment de la création d'une dépense. Le fournisseur n'est donc pas seulement un libellé libre, mais il n'existe que parce qu'une dépense l'a référencé.
- La table fournisseur n'expose pas de coordonnées ni de métadonnées métier (téléphone, e-mail, ville, catégorie, notes). Les privilèges directs sont révoqués; aucun contrat API CRUD autonome n'est raccordé au Worker.
- Dans `BusinessViews`, les fiches visibles sont calculées depuis les dépenses, groupées par `supplierId + currency`. Les dépenses engagées/prévues sont écartées de cette projection. Les montants totaux et payés sont dérivés des dépenses et paiements, ce qui est préférable à un solde stocké en double.
- Dans `BusinessExpensesSection`, les fiches n'offrent ni création, ni modification, ni archivage, ni consultation des coordonnées. Elles sont une vue de dettes par fournisseur/devise, pas un répertoire de contacts.

### Décision d'architecture pour l'implémentation

Conserver `business_suppliers` comme référentiel canonique au niveau workspace et ne jamais stocker un solde fournisseur dans cette table. Les soldes restent calculés à partir des dépenses et paiements comptabilisés, séparément par devise. Ajouter les champs de contact facultatifs uniquement dans une migration dédiée, puis exposer des contrats Worker/RPC qui vérifient les permissions de l'espace et de l'activité. Les fiches sans dette doivent pouvoir exister indépendamment d'une dépense. Les écritures historiques doivent conserver leur fournisseur lié; la normalisation ne doit jamais fusionner deux espaces.

### Garde-fous avant livraison

- Migration additive, testée sur PostgreSQL 17 isolé avec le schéma de base des dépenses.
- Tests d'isolation entre deux workspaces, de permission lecture/écriture, de doublon de nom normalisé et de calcul des soldes par devise.
- Aucun droit direct d'écriture accordé à `anon` ou `authenticated`; privilégier des RPC contrôlées et `search_path = ''`.
- Aucune migration appliquée au projet Supabase de production sans autorisation distincte.
