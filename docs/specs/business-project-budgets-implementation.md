# Budgets de projets professionnels — contrat d’implémentation

Date : 2026-12-30  
Statut : spécification technique de travail — aucune migration appliquée.

## Objectif

Remplacer les budgets projets de démonstration par des budgets persistants, isolés par espace professionnel et activité. Les montants réalisés doivent provenir exclusivement des dépenses professionnelles persistées et explicitement rattachées au projet et à une ligne budgétaire.

## Modèle de données cible

### `business_project_budgets`

- `id uuid primary key`
- `workspace_id uuid not null`, avec contrainte composite vers un workspace de type `business`
- `activity_id uuid not null`, avec contrainte composite vers l’activité du même workspace
- `title text not null` (1–180 caractères après trim)
- `client_name text null` (1–180 caractères si fourni)
- `currency text not null`, limité à XOF/EUR/USD
- `status text not null`, valeurs initiales `active` / `archived`
- `created_by uuid not null`, `created_at`, `updated_at`
- contrainte unique composite `(id, workspace_id, activity_id, currency)` pour servir de cible aux clés étrangères des lignes et dépenses.

### `business_project_budget_lines`

- `id uuid primary key`
- `budget_id uuid not null`
- `workspace_id uuid not null`
- `activity_id uuid not null`
- `currency text not null`
- `label text not null` (1–160 caractères)
- `allocated_amount numeric(20,4) not null check (allocated_amount > 0)`
- `sort_order integer not null default 0`
- `created_at`, `updated_at`
- clé étrangère composite vers le budget garantissant workspace, activité et devise identiques.
- unicité de `(id, budget_id, workspace_id, activity_id, currency)`.

### Rattachement des dépenses

Ajouter à `business_expenses` deux colonnes nullables :
- `project_budget_id uuid`
- `project_budget_line_id uuid`

Une dépense est soit non rattachée (les deux colonnes NULL), soit rattachée à une ligne (les deux non NULL). Une clé étrangère composite garantit que la ligne appartient au budget, au workspace, à l’activité et à la devise de la dépense. Les dépenses existantes restent donc inchangées et non rattachées.

Le rattachement ne doit jamais créer de transaction comptable supplémentaire. Il ne modifie ni le montant, ni le statut, ni le paiement, ni les réservations de trésorerie de la dépense.

## Calcul financier

- `spent` n’est pas une colonne modifiable ni une valeur saisie.
- Le réalisé d’une ligne est calculé depuis `business_expenses` liées, en excluant les dépenses annulées.
- Pour le budget, le réalisé est la somme des réalisés de ses lignes.
- Le disponible est `allocated_amount - spent`. Il peut être négatif si le budget est dépassé : ne pas le plafonner à zéro.
- Les agrégats sont strictement séparés par devise. Aucun taux de conversion implicite.
- Les dépenses engagées/payables/partiellement payées sont comptées selon le montant engagé total, et non le montant déjà payé : le budget mesure la consommation de l’enveloppe, pas seulement les sorties de trésorerie. L’interface doit distinguer « engagé » et « payé » si elle présente les deux notions.

## API et permissions

Routes authentifiées prévues :
- `GET /api/business/project-budgets?workspaceId=...` : budgets, lignes et agrégats calculés.
- `POST /api/business/project-budgets` : création du budget et de ses lignes dans une transaction serveur.
- `PATCH /api/business/project-budgets/:id` : mise à jour du titre, client, statut et lignes, sans écraser les rattachements historiques.
- L’ajout d’un rattachement à une dépense se fait dans le flux de création de dépense existant ; le changement ultérieur doit être une action dédiée et autorisée, journalisable et idempotente.

Les contrôles d’autorisation s’appuient sur les permissions existantes de l’activité :
- lecture : `transactions.read` / permission de lecture métier équivalente validée dans le schéma courant ;
- création/modification de budget et rattachement : permission existante `transactions.create` sur l’activité correspondante.
Aucune confiance accordée au workspace ou à l’activité fournis par le navigateur sans vérification serveur.

## Sécurité PostgreSQL

- Tables avec RLS activée et aucun droit direct d’écriture pour `anon` ou `authenticated`.
- RPC `SECURITY DEFINER` avec `SET search_path TO ''`, vérification de `auth.uid()`, du workspace business actif, de l’appartenance de l’activité et des permissions.
- Pas de fonction publique permettant de contourner l’isolation entre workspaces.
- Les lectures agrégées respectent aussi les permissions par activité.
- La création/modification d’un budget et chaque changement de rattachement sont atomiques dans leur RPC. Le rattachement facultatif du formulaire de dépense est un second appel, séparé de la création initiale de la dépense.
- Les clés d’idempotence sont obligatoires pour les créations susceptibles d’être rejouées.

## Interface

- Un écran « Budgets projets » dans le périmètre « Dépenses & Projets ».
- Création/édition d’un projet, choix d’une activité, d’une devise et de lignes budgétaires.
- Dans le formulaire de dépense, rattachement facultatif à un projet puis à une ligne compatible avec l’activité et la devise sélectionnées.
- Afficher alloué, engagé/réalisé, disponible et taux de consommation.
- Ne jamais mélanger les activités lorsque le filtre « Toutes les activités » est actif ; les budgets restent identifiés par leur activité.
- En mode authentifié, aucun succès optimiste : rafraîchir après confirmation serveur et afficher une erreur explicite si la persistance échoue.
- En mode DEMO, conserver les interactions locales de démonstration sans les mélanger aux repositories authentifiés.

## Tests obligatoires avant toute proposition de fusion

1. Migration additive sur PostgreSQL 17 isolé, avec données existantes de dépenses.
2. Dépenses historiques inchangées et non rattachées après migration.
3. Création, modification et archivage de budgets/lignes.
4. Rejet d’une ligne d’une autre activité, d’un autre workspace ou d’une autre devise.
5. Rejet explicite des rattachements inter-workspaces, inter-activités et inter-devises ; vérification des privilèges Data API et des appels anonymes.
6. Contrôle des permissions `transactions.read` / `transactions.create` dans le contrat serveur ; l’authentification et les permissions effectives doivent également être vérifiées sur un environnement Supabase de test avant migration de production.
7. Réalisé calculé à partir des dépenses non annulées, y compris engagées et payables.
8. Disponibilité négative en cas de dépassement, agrégats XOF/EUR/USD indépendants.
9. Rejeu idempotent sans double création ni double rattachement.
10. Régressions du cycle de dépenses, paiements, ledger et transferts.
11. Build frontend, type-check et Worker dry-run.

## Garde-fous de livraison

Cette branche est dépendante de `feature/business-supplier-directory` (PR #68). Ne pas fusionner les PR dans le mauvais ordre. Cette spécification n’autorise ni migration Supabase production, ni fusion, ni déploiement. Ces actions restent soumises à une autorisation explicite.
