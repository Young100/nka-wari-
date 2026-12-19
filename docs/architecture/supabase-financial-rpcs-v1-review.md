# Revue technique — RPC financières atomiques v1

> Statut : brouillon d'implémentation. Ce SQL dépend strictement du DDL v3 et n'est pas une migration approuvée.

## Fonctions proposées

- `create_manual_transaction` : recettes/dépenses, direction déduite du type métier.
- `create_transfer` : transfert même propriétaire / même devise, avec débit et crédit créés dans une seule transaction PostgreSQL.
- `compensate_transaction` : compensation d'une écriture simple, sans mutation de l'original.

## Contrôles présents dans le brouillon

- Identité issue exclusivement de `auth.uid()`.
- Validation des paramètres, des montants et des devises.
- Permissions `ledger.write` vérifiées sur chaque compte concerné.
- Propriétaire financier conservé dans `owner_user_id`, acteur réel enregistré dans `created_by_user_id`.
- Idempotence par acteur + opération + clé ; comparaison du payload JSONB normalisé.
- Réservation, écriture métier et passage à `COMPLETED` dans la même transaction.
- Les retries revalident les permissions actuelles avant de retourner un UUID déjà créé.
- Verrouillage des comptes de transfert par ordre UUID stable.
- Triggers différés qui exigent exactement deux jambes cohérentes à la validation du transfert.
- Journal et transferts immuables ; privilèges d'exécution limités aux trois RPC exposées à `authenticated`.
- Compensation autorisée sur un compte archivé si le droit d'écriture reste valide, afin de permettre la correction du journal historique. L'archivage bloque les nouvelles opérations ordinaires, mais ne doit pas empêcher une correction comptable append-only.

## Limites explicites

1. Aucun flux `OPENING_BALANCE` : à traiter dans une RPC de provisionnement distincte.
2. Aucune compensation de transfert : une RPC dédiée devra compenser atomiquement les deux jambes.
3. Aucun frais, change, transfert partiel, découvert ou agrégation de devises.
4. Pas de compteur documentaire : les références `TXN-`, `TRF-` et `CMP-` sont techniques et temporaires.
5. La précision reste alignée sur `NUMERIC(18,2)` ; les fractions XOF sont rejetées par les contraintes SQL et les RPC.
6. Les retries idempotents sont testés dans le plan, mais aucun test n'a été exécuté.
7. Le SQL doit être vérifié avec le parseur PostgreSQL de la version Supabase cible ; la revue statique ne suffit pas.

## Vérifications statiques réalisées

- Présence des trois signatures RPC.
- Présence des contrôles d'identité et de permission.
- Présence du registre idempotence et des payloads JSONB.
- Présence des deux insertions de jambes de transfert et des triggers différés.
- Présence des révocations/grants EXECUTE pour les fonctions publiques.
- Vérification textuelle des paramètres nuls et des chemins de compensation.

Ces contrôles sont des vérifications textuelles du document. Ils ne prouvent ni la validité syntaxique PL/pgSQL ni le comportement transactionnel réel.

## Conditions préalables aux tests

- Revoir la chaîne de dépendance DDL v3 puis RPC v1.
- Appliquer uniquement sur une base jetable de développement.
- Tester propriétaire, collaborateur autorisé, permission refusée et membre suspendu.
- Tester retries identiques/différents, révocation de permission, rollback et concurrence.
- Tester l'invariant différé en provoquant volontairement des transferts incomplets.
- Vérifier les privilèges effectifs et l'absence d'accès direct aux tables.

## Interdictions

Aucune exécution de ce fichier, aucune migration locale ou distante, aucun accès Supabase, aucune modification de données et aucune fusion vers `main` à ce stade.
