# Revue de sécurité approfondie du schéma Supabase déployé

> Complément à `live-supabase-project-assessment.md`. Revue de catalogue en lecture seule effectuée le 19 décembre 2026. Aucun changement n'a été appliqué au projet Supabase.

## 1. Fonctions `SECURITY DEFINER`

Le schéma `app_private` contient 24 fonctions :
- 22 fonctions `SECURITY DEFINER`.
- 2 fonctions ordinaires (`role_has_permission`, `set_updated_at`).

Contrôles de catalogue sur les 22 fonctions privilégiées :
- Les 22 déclarent `SET search_path TO ''` (chemin vide).
- Aucune ne contient d'instruction SQL dynamique `EXECUTE` dans le corps inspecté.
- Aucune n'est exécutable par le rôle `anon`.
- Les fonctions RPC destinées à l'application sont exécutables par `authenticated`; les fonctions de trigger internes ne le sont pas.
- Les fonctions métier exposées qui agissent au nom d'un utilisateur vérifient `auth.uid()` et les permissions applicatives avant les mutations.
- Les fonctions de trigger qui n'utilisent pas `auth.uid()` opèrent dans le contexte des écritures déclenchées et ne sont pas accordées directement aux rôles clients.

La configuration de chemin vide et les références de schéma qualifiées réduisent le risque de détournement d'objet via `search_path`. Cela ne remplace pas une revue manuelle de la logique métier ni les tests sous de vrais JWT.

## 2. Journal financier et immutabilité

Les protections observées comprennent :
- `transaction_entries_immutable` : bloque UPDATE et DELETE sur les lignes du journal et impose une transaction de correction.
- `guard_transaction_write` : les transactions validées ou annulées sont immuables ; les transactions doivent être créées en brouillon ; les changements de périmètre/identité sont refusés ; la validation passe par la fonction métier.
- `guard_financial_account` : protège les modifications sensibles des comptes, leur périmètre, leur clôture et les limites métier.
- `guard_financial_account_closure_balance` : contrôle la clôture en lien avec le solde.
- `guard_transfer_overdraft` : contrôle les fonds disponibles et les montants réservés lors des transferts.
- `workspaces_add_owner_membership` : ajoute le propriétaire comme membre à la création d'un espace.

Les écritures du journal sont donc protégées contre les modifications/suppressions directes au niveau trigger. La table `transactions` accepte INSERT/UPDATE pour `authenticated`, mais les policies RLS et le trigger restreignent les mises à jour aux brouillons/pending et au cycle de validation contrôlé. Cette combinaison doit rester couverte par des tests négatifs.

## 3. Point de durcissement identifié : privilèges de la vue de solde disponible

Le catalogue indique que la vue `public.account_available_balances` :
- a `security_invoker=true` ;
- possède des privilèges SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES et TRIGGER accordés à `anon` et `authenticated`.

La vue est construite à partir de colonnes et d'appels de fonctions calculés ; elle n'apparaît pas comme une vue directement modifiable. Le mode `security_invoker` et l'absence de droits anonymes sur les tables sous-jacentes empêchent de conclure à une fuite de données. Toutefois, accorder des privilèges de mutation et des privilèges anonymes sur une vue de lecture est inutile et augmente la surface d'attaque.

**Correction additive recommandée :** révoquer tous les privilèges sur `public.account_available_balances` de `anon`, puis n'accorder que SELECT à `authenticated`. Vérifier aussi que `account_balances` n'accorde que SELECT à `authenticated`. À appliquer uniquement via migration versionnée après revue, pas par SQL ad hoc.

## 4. Authentification et configuration

- Le seul avertissement de sécurité renvoyé par l'Advisor est `auth_leaked_password_protection` : la vérification des mots de passe compromis est désactivée. Activer cette protection après validation du parcours d'authentification et de la politique de mots de passe.
- Aucun Edge Function Supabase n'est actuellement déployé.
- Les deux utilisateurs Auth présents sont des comptes de test explicitement confirmés par le propriétaire du projet. Ils ne sont pas des comptes clients à conserver dans le plan de migration.
- Aucun trigger de provisionnement n'est attaché à `auth.users`; le provisioning applicatif devra être ajouté et testé avant le branchement définitif de l'inscription/connexion.
- Les 20 index signalés inutilisés par l'Advisor ne doivent pas être supprimés : le schéma est vide et les tests/usage réels n'ont pas encore fourni de statistiques représentatives.

## 5. État des contrôles

| Contrôle | Résultat |
|---|---|
| RLS sur les 11 tables applicatives | Activée |
| Fonctions SECURITY DEFINER avec search_path vide | 22/22 |
| Fonctions SECURITY DEFINER exécutables par anon | 0 |
| SQL dynamique dans les 22 fonctions inspectées | Aucun détecté |
| Trigger d'immutabilité du journal | Présent |
| Trigger de contrôle des transactions | Présent |
| Trigger de garde du découvert/transfert | Présent |
| Privilèges de la vue account_available_balances | À durcir |
| Protection mots de passe compromis | Désactivée |
| Provisionnement Auth automatique | Absent |
| Edge Functions | Aucune déployée |

## 6. Décisions

1. Conserver le modèle relationnel actuellement déployé comme fondation ; ne pas appliquer le DDL core v3 draft.
2. Préparer une migration additive pour réduire les privilèges de `account_available_balances`.
3. Préparer le provisionnement Auth avec création idempotente de `user_profiles`, `workspaces` et membership propriétaire, après définition du comportement des espaces personnels et professionnels.
4. Construire des tests d'intégration négatifs pour les rôles `anon` et `authenticated`, en particulier sur les vues, transactions validées, écritures de journal, transferts et permissions.
5. Traiter l'activation de la protection contre les mots de passe compromis comme une tâche de configuration Auth distincte.
6. Ne pas supprimer les index inutilisés avant d'avoir des données d'usage représentatives.
7. Ne rien exécuter directement sur le projet distant pendant cette phase d'audit.

## 7. Limites

Cette revue repose sur les catalogues PostgreSQL, les définitions des fonctions/triggers et les résultats de l'Advisor. Elle n'est pas un test d'intrusion, ne valide pas tous les chemins d'exécution sous JWT réel et ne remplace pas les tests d'intégration Supabase Auth/PostgREST. Les recommandations de correction doivent être implémentées dans une branche Git, testées sur une base jetable/staging, puis seulement proposées pour déploiement.
