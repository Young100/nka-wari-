# Plan de tests — RPC financières atomiques v1

**Statut :** plan uniquement. Aucun test SQL, PostgreSQL, Supabase, RLS ou concurrence n'a été exécuté.

## Préconditions d'environnement

- Projet Supabase de développement dédié, sans données réelles.
- Schéma v3 appliqué uniquement après revue et sur une base jetable.
- Deux utilisateurs Auth minimum : propriétaire et collaborateur.
- Espaces personnel et professionnel distincts.
- Deux comptes actifs de même propriétaire et devise pour les transferts.
- Un compte d'une autre devise, un compte archivé et un compte appartenant à un autre propriétaire.
- Collaborateur actif avec `ledger.write`, collaborateur sans cette permission, et membre suspendu.
- Outils de test permettant des transactions PostgreSQL concurrentes et la vérification des rôles `anon` et `authenticated`.

## A. `create_manual_transaction`

| Cas | Préparation / entrée | Résultat attendu |
|---|---|---|
| A01 | Utilisateur authentifié, compte personnel lui appartenant, INCOME | UUID créé ; une ligne CREDIT |
| A02 | Même cas, EXPENSE | UUID créé ; une ligne DEBIT |
| A03 | Collaborateur actif avec ledger.write sur le compte professionnel | Écriture créée ; owner_user_id reste le propriétaire ; created_by_user_id = collaborateur |
| A04 | Collaborateur sans ledger.write ou membre suspendu | Refus ; aucune écriture ni clé d'idempotence persistée |
| A05 | Utilisateur anonyme | Refus |
| A06 | Compte d'un autre utilisateur | Refus |
| A07 | Compte archivé | Refus |
| A08 | Devise différente du compte | Refus |
| A09 | Montant nul, négatif, supérieur au plafond ou précision supérieure à 2 décimales | Refus |
| A10 | Type OPENING_BALANCE ou TRANSFER passé à la RPC manuelle | Refus |
| A11 | Catégorie/libellé/canal invalide ou vide | Refus |
| A12 | Même acteur, même opération, même clé, même payload | Même UUID ; une seule écriture |
| A13 | Même acteur, même opération, même clé, payload différent | Conflit ; aucune deuxième écriture |
| A14 | Deux appels concurrents avec même clé et même payload | Un seul événement ; les deux appels obtiennent le même UUID |
| A15 | Permission retirée après l'opération initiale, puis retry | Le retry ne retourne pas le résultat sans permission actuelle |
| A15 | Échec provoqué pendant l'INSERT transactions | Rollback de l'écriture et de la réservation idempotence |

## B. `create_transfer`

| Cas | Préparation / entrée | Résultat attendu |
|---|---|---|
| B01 | Deux comptes actifs, même propriétaire, même devise | Un transfert et exactement deux écritures |
| B02 | Contrôle des jambes | Source DEBIT, cible CREDIT, montant/devise/date/libellé identiques |
| B03 | Collaborateur autorisé sur les deux comptes professionnels | Création ; owner_user_id du propriétaire ; created_by_user_id du collaborateur |
| B04 | Permission manquante sur le compte source ou cible | Refus ; zéro transfert et zéro écriture |
| B05 | Un compte personnel et un compte professionnel du même propriétaire, même devise, droits présents | Autorisé selon les permissions de chaque espace |
| B06 | Comptes de propriétaires différents | Refus |
| B07 | Comptes de devises différentes ou devise demandée différente | Refus |
| B08 | Même compte source et cible | Refus |
| B09 | Compte archivé ou absent | Refus |
| B10 | Même clé et même payload | Même transfert ; deux jambes seulement |
| B11 | Même clé, payload différent | Conflit |
| B12 | Échec de la deuxième jambe | Rollback du transfert et de la première jambe |
| B13 | Suppression d'une jambe par un chemin privilégié dans un test contrôlé | Le trigger différé doit empêcher le commit |
| B14 | Transfert sans jambes | Le trigger différé doit empêcher le commit |
| B15 | Trois jambes ou deux jambes dans la même direction | Le trigger différé doit empêcher le commit |
| B16 | Deux transferts concurrents sur les mêmes comptes inversés | Pas de deadlock reproductible ; intégrité préservée |
| B17 | Deux appels concurrents avec même clé | Un seul transfert |
| B18 | Lecture par un collaborateur ledger.read sur les deux comptes | Transfert visible |
| B19 | ledger.read sur un seul compte seulement | Transfert non visible |
| B20 | Utilisateur d'un espace étranger | Transfert non visible |
| B21 | Permission ledger.write retirée avant un retry idempotent | Le retry est refusé |

## C. `compensate_transaction`

| Cas | Préparation / entrée | Résultat attendu |
|---|---|---|
| C01 | Transaction INCOME ou EXPENSE non compensée, droit ledger.write | Une compensation de direction inverse |
| C02 | Vérifier l'original après compensation | Original inchangé et toujours présent |
| C03 | Compensation d'une transaction déjà compensée | Refus |
| C04 | Compensation d'une écriture de compensation | Refus |
| C05 | Compensation d'une jambe de transfert | Refus |
| C06 | Collaborateur sans ledger.write | Refus |
| C07 | Deux appels concurrents avec deux clés différentes sur le même original | Une seule compensation ; le second appel est refusé |
| C08 | Même clé et même payload | Même UUID de compensation |
| C09 | Même clé et motif différent | Conflit |
| C10 | Compte archivé, original valide, acteur toujours autorisé | Compensation permise pour corriger le journal historique |
| C11 | Original inexistant | Refus |
| C12 | Motif vide ou trop long | Refus |
| C13 | Permission retirée avant un retry idempotent | Le retry est refusé |

## D. Privilèges, RLS et journal

- `authenticated` ne peut pas INSERT directement dans `transactions` ou `transfers`.
- `authenticated` ne peut ni UPDATE ni DELETE `transactions` ou `transfers`.
- `anon` et `PUBLIC` ne peuvent pas exécuter les trois RPC.
- `authenticated` peut exécuter uniquement les trois RPC publiques prévues.
- Les helpers internes ne sont pas directement exécutables par les rôles clients.
- Le registre `financial_idempotency_keys` n'est ni lisible ni modifiable directement par les rôles clients.
- Les transactions restent append-only.
- Les soldes et rapports restent séparés par devise ; aucune somme XOF + EUR + USD.

## E. Points de revue avant test réel

1. Confirmer le comportement des triggers différés sur la version PostgreSQL du projet Supabase.
2. Vérifier le propriétaire des fonctions SECURITY DEFINER et les privilèges effectifs après migration.
3. Vérifier les politiques RLS combinées, notamment le helper de lecture des transferts.
4. Vérifier les retries PostgREST et les codes d'erreur réellement renvoyés au frontend.
5. Tester les appels concurrents avec deux sessions PostgreSQL réelles, pas uniquement des mocks.
6. Vérifier la politique produit sur les fractions XOF ; ce draft conserve NUMERIC(18,2).
7. Concevoir séparément l'annulation d'un transfert (compensation atomique de deux jambes).
8. Concevoir séparément la création de l'écriture OPENING_BALANCE.

## Critère de sortie

Aucune fusion dans `main` et aucune migration vers staging/production tant que :
- le SQL n'est pas accepté par le parseur/version PostgreSQL cible ;
- tous les tests ci-dessus ne passent pas sur une base de développement jetable ;
- les privilèges effectifs et politiques RLS n'ont pas été audités ;
- les tests de concurrence et de rollback n'ont pas fourni de preuves reproductibles.
