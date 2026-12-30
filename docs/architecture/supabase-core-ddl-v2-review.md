# Revue de conception — DDL cœur Supabase v2

> Statut : brouillon technique non exécutable en production. Le fichier SQL associé est une base de discussion et de revue, pas une migration approuvée.

## Périmètre

Le fichier `supabase-core-ddl-v2-draft.sql` décrit les fondations suivantes :
- identité applicative liée à `auth.users(id)` ;
- espaces personnels et professionnels ;
- activités et membres professionnels ;
- permissions personnalisées ALLOW/DENY ;
- comptes financiers ;
- transferts mono-devise ;
- journal financier append-only ;
- premières politiques RLS et index.

## Décisions explicites

- UUID comme identifiant canonique pour toutes les nouvelles tables.
- `NUMERIC(18,2)` pour rester cohérent avec le schéma Drizzle actuel ; le traitement des fractions de XOF doit encore être tranché.
- Une table financière porte exactement un scope personnel ou professionnel.
- Les FK composites non nulles empêchent les relations compte/propriétaire/devise incohérentes. Le scope personnel/professionnel nullable est contrôlé explicitement par trigger : une FK composite PostgreSQL en MATCH SIMPLE serait ignorée dès qu'une colonne du scope est NULL.
- Un transfert ne peut relier que deux comptes du même propriétaire et de la même devise.
- Le journal est immuable : aucune modification ou suppression, correction par compensation.
- Les écritures de transferts ne sont pas autorisées en accès direct : une RPC atomique devra créer le transfert et ses deux écritures.
- Les collaborateurs n'obtiennent que les permissions explicitement accordées ; un refus explicite prévaut.
- Aucun `service_role` dans le navigateur.

## Limites identifiées à résoudre avant exécution

1. **Provisioning Auth** : écrire et tester le mécanisme de création du profil et de l'espace personnel après inscription, avec gestion des échecs et des comptes déjà existants.
2. **RPC financières** : créer `create_manual_transaction`, `create_transfer` et `compensate_transaction` avec validation stricte, idempotence, verrouillage et contrôle des permissions.
3. **Transfert complet** : imposer à la validation de transaction exactement une écriture DEBIT et une CREDIT, même montant/devise, comptes source/cible attendus. La seule contrainte UNIQUE direction ne suffit pas à elle seule.
4. **Scope du compte** : le trigger de cohérence valide que le scope de chaque transaction correspond à celui du compte ; ce contrôle est nécessaire parce qu'une FK composite contenant des colonnes nullable peut être contournée en MATCH SIMPLE.
4. **RLS et permissions** : auditer les politiques croisées et les fonctions SECURITY DEFINER avec de vrais utilisateurs de test ; vérifier les privilèges effectifs des rôles Supabase.
5. **Gestion des permissions** : la création et la révocation de permissions doivent être exclusivement contrôlées côté serveur ; ne pas permettre à un membre de s'accorder lui-même un droit.
6. **Transactions immuables** : décider si toutes les écritures sont insérées directement validées via RPC, ou si un workflow brouillon distinct est nécessaire. Le présent journal ne permet volontairement aucune mutation.
7. **Cycle de vie des espaces** : la suppression d'un compte Auth et les demandes RGPD doivent être conciliées avec la conservation légale des documents financiers ; les FK utilisent RESTRICT par défaut.
8. **Migration historique** : la correspondance des IDs Firestore/serial vers UUID et le contrôle des doublons seront conçus séparément.

## Problèmes de périmètre volontairement non traités

- document_counters et références commerciales ;
- budgets, objectifs et contributions d'épargne ;
- contacts, devis, lignes de devis, factures, lignes de factures, avoirs ;
- paiements entrants, frais, remboursements ;
- dépenses, fournisseurs et paiements partiels ;
- rappels, notifications et métadonnées de fichiers R2 ;
- migrations de données, triggers d'audit, vues/projections de soldes.

## Tests obligatoires avant toute migration

- Auth : utilisateur nouveau, profil existant, email non vérifié, compte suspendu.
- RLS : propriétaire, membre actif avec droit, membre sans droit, DENY explicite, membre suspendu, utilisateur étranger, anonyme.
- Isolation : espace personnel vs espace professionnel, activité A vs activité B, compte et devise incohérents.
- Journal : refus UPDATE/DELETE, montant invalide, devise invalide, compensation doublée, idempotence.
- Transfert : débit/crédit atomiques, concurrence, retry, comptes identiques, devises différentes, manque de permission.
- Privilèges : vérifier que `authenticated` ne peut pas contourner les RPC et que `service_role` n'est jamais exposé au client.

## Conclusion

Ce fichier est une première fondation de conception, pas un schéma prêt pour production. La prochaine itération doit compléter les RPC financières et les tests RLS avant d'ajouter les modules commerciaux. Aucun SQL n'a été exécuté sur Supabase ou PostgreSQL.
