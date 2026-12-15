# Nka Wari — Spécification de Sécurité Firestore (Phase 0)

## 1. Invariants de données (The Eight Pillars)

1. **Isolation stricte par locataire (`userId`) et email vérifié :** Toute donnée appartient à un chemin `/users/{userId}/...` où `request.auth != null && request.auth.token.email_verified == true && request.auth.uid == userId`, et chaque document porte `userId == request.auth.uid` immuable après création.
2. **Séparation stricte Personnel vs Professionnel :** Un `FinancialAccount` ou `TransactionEntry` avec `spaceType == 'PERSONAL'` doit référencer un `personalSpaceId` existant et avoir `businessSpaceId == null`. En mode `'BUSINESS'`, il doit référencer un `businessSpaceId` existant et avoir `personalSpaceId == null`.
3. **Intégrité référentielle et atomicité (`existsAfter`) :**
   - Une `Activity` ne peut exister sans son `BusinessSpace` parent (`existsAfter`).
   - Une `TransactionEntry` ne peut exister sans son `FinancialAccount` parent (`existsAfter`).
   - Un `TransferRecord` ne peut exister sans ses deux comptes (`sourceAccountId != targetAccountId`) et ses deux écritures atomiques (`debitTransactionId`, `creditTransactionId`) validées dans la même transaction (`existsAfter`).
4. **Immuabilité du grand livre :** `transactions` et `transfers` interdisent strictement `update` et `delete`. Toute correction passe par une écriture `COMPENSATION` (`reversalOfId`).
5. **Intégrité temporelle & bornes volumétriques :** Tous les `createdAt`/`updatedAt` doivent valoir `request.time`. Tous les identifiants respectent `^[a-zA-Z0-9_\-]+$` (1..128), toutes les chaînes ont une borne `.size() <= MAX` alignée sur `firebase-blueprint.json`, et les clés exactes sont vérifiées (`hasAll` + `hasOnly`, `affectedKeys().hasOnly`).
6. **Requêtes `list` sécurisées :** Aucune règle `allow list` ne délègue le filtrage au client ; toutes imposent `existing().userId == request.auth.uid`.

## 2. Les « Dirty Dozen » — 12 payloads malveillants bloqués (`PERMISSION_DENIED`)

1. **Shadow Update / Ghost Field sur compte :** Création ou mise à jour d'un compte avec `{ ..., isAdmin: true }` -> rejeté par `keys().hasOnly(...)` / `affectedKeys().hasOnly(...)`.
2. **Identity Spoofing :** Création d'un `businessSpaces` sous `/users/victimUid/...` ou avec `userId: "victimUid"` -> rejeté par `request.auth.uid == userId` et `incoming().userId == request.auth.uid`.
3. **Email non vérifié :** Écriture par un utilisateur authentifié avec `email_verified: false` -> rejeté par `request.auth.token.email_verified == true`.
4. **ID Poisoning (clé 1.5KB / caractères spéciaux) :** `setDoc` sur `/users/{uid}/accounts/../../../evil` ou un ID de 500 caractères -> rejeté par `isValidId()`.
5. **Orphaned Activity :** Création d'une activité avec un `businessSpaceId` inexistant -> rejeté par `existsAfter(.../businessSpaces/$(incoming().businessSpaceId))`.
6. **Space Mixing sur compte :** Compte avec `spaceType: "PERSONAL"` et `businessSpaceId: "biz-1"` non nul -> rejeté par `isValidAccount()`.
7. **Ledger Tampering (update/delete transaction) :** Tentative de modifier `amount: 999999` ou supprimer une transaction validée -> rejeté par `allow update, delete: if false;`.
8. **Transfert orphelin à une seule jambe :** Création d'un document `transfers` sans `creditTransactionId` valide dans la même transaction -> rejeté par `existsAfter(.../transactions/$(incoming().creditTransactionId))`.
9. **Client Timestamp Forgery :** Création d'une transaction avec `createdAt: "2020-01-01T00:00:00Z"` ou un timestamp différent de `request.time` -> rejeté par `incoming().createdAt == request.time`.
10. **PII Blanket List :** `list` sur `/users` ou `get` sur `/users/otherUid` -> rejeté (`allow list: if false;`, `allow get: if isOwner(userId)`).
11. **Value Poisoning sur mise à jour autorisée :** Renommer un compte avec un `name` de type `number` ou > 120 caractères -> rejeté par `isValidAccount(incoming())` placé en tête de `allow update`.
12. **Terminal State Bypass sur facture verrouillée :** Modification du montant ou déverrouillage d'une facture `ANNULÉE` ou `PAYÉE` (`locked == true`) -> rejeté par la porte d'état terminal sur `invoices`.
