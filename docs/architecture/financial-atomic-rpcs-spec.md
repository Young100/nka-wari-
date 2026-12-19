# Nka Wari — Spécification des RPC financières atomiques

**Statut :** spécification de conception uniquement. Aucune fonction SQL n'est implémentée ou exécutée.

## 1. Décisions structurantes

1. Le journal `transactions` reste append-only : aucune mutation ni suppression. Une correction crée une écriture de compensation.
2. Toute mutation financière passe par une RPC `SECURITY DEFINER` dédiée. Aucun INSERT direct depuis le navigateur sur `transactions` ou `transfers`.
3. Chaque RPC utilise exclusivement `auth.uid()` comme identité de l'appelant. Aucun `user_id` fourni par le client ne fait autorité.
4. Les fonctions fixent un `search_path` explicite, qualifient les objets sensibles et révoquent l'exécution à `PUBLIC`. Seul le rôle `authenticated` reçoit les droits d'exécution nécessaires.
5. Les montants sont des `NUMERIC`, strictement positifs, jamais des flottants. La devise du compte doit correspondre exactement à celle de l'opération.
6. Les contrôles de permission sont effectués dans la fonction : `SECURITY DEFINER` ne doit pas être considéré comme une protection RLS automatique.
7. Les comptes sont verrouillés avec `SELECT ... FOR UPDATE`, dans un ordre déterministe par UUID croissant, afin de réduire les interblocages.
8. Une même clé d'idempotence associée à une charge utile différente doit produire un conflit, jamais retourner le résultat d'une autre opération.

## 2. Ajustement préalable obligatoire : registre d'idempotence

Le DDL v2 utilise actuellement `owner_user_id + idempotency_key` dans `transfers` et `transactions`. Ce modèle ne distingue pas suffisamment l'acteur (propriétaire ou collaborateur), le type d'opération et une répétition identique d'une réutilisation de clé avec paramètres différents.

Avant les RPC, ajouter `public.financial_idempotency_keys` avec au minimum :
- `actor_user_id UUID NOT NULL REFERENCES auth.users(id)` ;
- `operation TEXT NOT NULL` limité à `MANUAL_TRANSACTION`, `TRANSFER`, `COMPENSATION` ;
- `idempotency_key TEXT NOT NULL` avec longueur bornée ;
- `request_payload JSONB NOT NULL`, construit côté serveur à partir des paramètres métier validés et normalisés ;
- `status TEXT NOT NULL` limité à `PROCESSING` ou `COMPLETED` ;
- `result_id UUID`, `created_at`, `completed_at` ;
- contrainte unique `(actor_user_id, operation, idempotency_key)`.

Les RPC construisent elles-mêmes un payload JSONB canonique ; le client ne transmet jamais de hash faisant autorité. Une clé rejouée compare le payload JSONB stocké au payload normalisé de la nouvelle requête : égalité = retry identique, différence = conflit. Réservation de clé, écriture métier, écritures du journal et passage à `COMPLETED` doivent appartenir à la même transaction PostgreSQL. Une erreur annule l'ensemble. Un appel concurrent portant la même clé attend le premier puis relit son résultat. Les clés techniques internes des deux jambes d'un transfert doivent être distinctes et générées par le serveur.

## 3. RPC `create_manual_transaction`

### Entrée
Compte, direction `CREDIT|DEBIT`, type manuel autorisé (`INCOME|EXPENSE`; `OPENING_BALANCE` via un flux distinct), montant positif, devise, catégorie, libellé, canal, date et clé d'idempotence.

Le client ne fournit jamais `owner_user_id`, `personal_space_id`, `business_space_id`, `activity_id` ou un solde calculé. Ces données sont dérivées du compte verrouillé.

### Séquence
1. Exiger `auth.uid()`, valider les paramètres et réserver/relire la clé d'idempotence.
2. Comparer le hash canonique en cas de retry.
3. Verrouiller le compte avec `FOR UPDATE`.
4. Refuser compte absent, archivé, devise incohérente ou propriétaire/scope invalide.
5. Pour un compte personnel, exiger la propriété de l'espace. Pour un compte professionnel, exiger `ledger.write` (permission financière à formaliser) sur l'espace.
6. Lire propriétaire, scope et activité depuis le compte, jamais depuis le client.
7. Insérer une écriture validée avec le propriétaire réel et une clé technique interne.
8. Enregistrer le résultat et passer l'idempotence à `COMPLETED`.
9. Retourner l'écriture créée, ou le résultat existant pour un retry strictement identique.

Refus : montant nul/négatif, devise différente, compte archivé/inexistant, permission absente, utilisateur anonyme, type non autorisé ou clé réutilisée avec un autre hash.

## 4. RPC `create_transfer`

### Entrée
Compte source, compte cible, montant positif, devise, libellé, date et clé d'idempotence. Le client ne choisit ni propriétaire, ni scopes, ni directions, ni IDs des écritures.

### Séquence
1. Authentifier, valider et réserver la clé.
2. Verrouiller les deux comptes par UUID croissant.
3. Vérifier comptes distincts, actifs, existants, même devise et même propriétaire.
4. Vérifier le droit sur chaque côté : propriétaire personnel ou permission `ledger.write` sur chaque espace professionnel. Un transfert inter-espace exige les droits des deux côtés.
5. Insérer la ligne `transfers` avec le propriétaire réel.
6. Insérer dans la même transaction exactement deux lignes `transactions` :
   - source : `DEBIT`, `entry_kind = TRANSFER` ;
   - cible : `CREDIT`, `entry_kind = TRANSFER`.
   Les deux partagent transfert, montant, devise, date et référence ; chaque compte et scope doit correspondre à sa ligne.
7. Vérifier le nombre de jambes, directions, comptes, montant et devise avant finalisation.
8. Finaliser l'idempotence et retourner transfert + deux écritures.

Un transfert ne doit jamais être visible sans ses deux jambes. L'atomicité assure le rollback si une insertion échoue. Ajouter également un contrôle différé en base (contrainte/trigger différé ou mécanisme équivalent) contre tout autre chemin d'écriture privilégié.

Refus : comptes identiques, archivés, devises différentes, propriétaires différents, montant invalide, droits manquants d'un côté ou clé réutilisée avec un autre hash. Aucun frais, conversion, transfert partiel ou découvert implicite n'est introduit ici.

## 5. RPC `compensate_transaction`

### Entrée
ID de l'écriture originale, motif obligatoire et clé d'idempotence. Le client ne choisit ni montant, ni devise, ni compte, ni direction.

### Séquence
1. Authentifier, valider le motif et réserver la clé.
2. Lire/verrouiller l'écriture originale et son compte.
3. Refuser écriture absente, écriture qui est elle-même une compensation ou écriture de type `TRANSFER`. Un transfert exige une opération dédiée compensant les deux jambes.
4. Vérifier le droit de mutation sur l'espace.
5. Refuser si une compensation existe déjà ; conserver l'index unique partiel `uq_transactions_reversal_once` comme barrière concurrente.
6. Insérer `COMPENSATION` sur le même compte, montant/devise identiques, direction inverse, scope dérivé du compte et `reversal_of_id` vers l'original.
7. Finaliser l'idempotence et retourner la compensation.

L'original reste intact. Les deux événements demeurent dans l'historique.

## 6. Propriétaire et collaborateur : correction de modèle

Dans le DDL v2, `financial_accounts.owner_user_id` représente le propriétaire du compte. Un collaborateur peut agir sans devenir propriétaire. Les RPC doivent donc stocker le propriétaire réel du compte dans `owner_user_id`, enregistrer `auth.uid()` dans `created_by_user_id`, utiliser `auth.uid()` comme acteur du registre d'idempotence et vérifier les permissions de chaque espace. Ne jamais assimiler `actor_user_id` ou `created_by_user_id` à `owner_user_id`.

La politique actuelle `transfers_read` autorise seulement `owner_user_id = auth.uid()`. Elle peut empêcher un collaborateur autorisé de lire un transfert professionnel. Revoir la visibilité pour qu'elle corresponde à `ledger.read` sur les espaces source et cible, sans exposer d'autres espaces.

## 7. Références documentaires

Le DDL v2 exige `transfers.reference_code`, mais ne contient pas encore de compteur documentaire. Avant la numérotation définitive, intégrer un compteur atomique par portée et année. Une référence technique temporaire peut être utilisée en prototype, mais ne doit pas être présentée comme référence documentaire finale.

## 8. Matrice de tests obligatoire

| Domaine | Scénario | Résultat attendu |
|---|---|---|
| Auth | appel anonyme / session invalide | refus |
| Compte | inexistant, archivé ou autre propriétaire | refus, aucune écriture |
| Devise | devise demandée différente du compte | refus |
| Montant | zéro, négatif, précision excessive | refus |
| Permission | propriétaire personnel | autorisé si compte actif |
| Permission | collaborateur avec `ledger.write` | autorisé sur l'espace permis |
| Permission | sans droit, DENY explicite, membre suspendu | refus |
| Idempotence | même clé et mêmes paramètres | même résultat, aucune ligne en plus |
| Idempotence | même clé, paramètres différents | conflit |
| Concurrence | deux appels simultanés, même clé | un seul résultat métier |
| Rollback | insertion échoue après réservation | aucune donnée partielle, retry possible |
| Transfert | même devise, comptes distincts | transfert + exactement 2 jambes |
| Transfert | compte identique / devises différentes | refus, zéro écriture |
| Transfert | droits présents d'un seul côté | refus, zéro écriture |
| Transfert | échec de la deuxième jambe | rollback complet |
| Transfert | appels concurrents sur mêmes comptes | cohérence, pas de deadlock |
| Compensation | opération normale | une écriture inverse, original intact |
| Compensation | double appel concurrent | une seule compensation |
| Compensation | compenser une compensation ou une jambe de transfert | refus |
| Journal | UPDATE/DELETE direct | refus |
| Privilèges | INSERT direct par `authenticated` | refus |
| Privilèges | RPC par `anon` ou `PUBLIC` | refus |
| Isolation | ID d'un autre espace injecté | refus |
| Multi-devise | soldes XOF, EUR, USD | aucune agrégation inter-devises |

Les tests de concurrence doivent être exécutés sur un vrai PostgreSQL de test, pas uniquement avec mocks ou Firestore.

## 9. Ordre d'implémentation

1. Corriger le DDL : registre d'idempotence, permissions financières explicites, politique de lecture des transferts et références.
2. Écrire les fonctions auxiliaires privées de validation d'accès compte/espace.
3. Implémenter `create_manual_transaction`.
4. Implémenter `create_transfer` et l'invariant différé des deux jambes.
5. Implémenter `compensate_transaction`.
6. Révoquer explicitement les privilèges par défaut et accorder seulement les signatures RPC nécessaires à `authenticated`.
7. Ajouter tests SQL/RLS, intégration et concurrence.
8. Valider sur un projet Supabase de développement isolé.

## 10. Interdictions et limites

Aucune exécution SQL, migration locale/distante, modification Supabase, migration de données ou opération de production dans cette étape. Aucun `service_role` dans le navigateur. Aucune mutation/suppression du journal. Aucune agrégation de devises différentes. Aucune fusion dans `main` sans revue et tests réels.

**Conclusion :** les trois RPC sont spécifiées, mais leur implémentation SQL doit attendre la correction du registre d'idempotence et des droits de lecture/écriture des collaborateurs. Ce document n'est pas une migration exécutable.
