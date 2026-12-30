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
