# Nka Wari — plan de provisionnement Supabase Auth et des espaces

**Statut :** document de conception et d'audit, pas une migration exécutable.  
**Base auditée :** `main` au 19 décembre 2026 et DDL cible v3 porté par la PR #13.  
**Périmètre :** identité, profil, espace personnel, compte initial, compatibilité avec les identifiants historiques.  
**Hors périmètre :** migration réelle, bascule d'authentification, création d'un projet Supabase, modification de données ou de secrets.

## 1. Constat vérifié dans le dépôt

### Authentification actuellement active

- `src/middleware/auth.ts` vérifie les Bearer tokens avec `firebase-admin/auth` via `adminAuth.verifyIdToken()`.
- `AuthRequest.user` est actuellement typé `DecodedIdToken` de Firebase Admin.
- `src/db/users.ts` synchronise chaque identité Firebase avec `getOrCreateUser()`, en utilisant le Firebase UID dans `users.uid`.
- `src/db/schema.ts` déclare `users.id` comme identifiant numérique `serial`, avec `uid` textuel unique.
- Les espaces personnels, espaces professionnels, activités, comptes, transferts et transactions existants utilisent des clés étrangères numériques vers ce modèle utilisateur.
- `POST /api/spaces/personal` crée actuellement l'espace personnel et le compte de caisse XOF dans une transaction Express/PostgreSQL ; une deuxième demande renvoie actuellement HTTP 409.
- `POST /api/spaces/business` crée un espace professionnel, une première activité et un compte de caisse dans une transaction ; cette création nécessite des données métier fournies par l'utilisateur.

### Modèle Supabase cible

Le DDL v3 définit `auth.users(id uuid)` comme identité canonique, `public.profiles(id uuid)`, un espace personnel unique par utilisateur et des comptes financiers rattachés à des UUID. Le compte personnel initial est une entité financière vide : aucun solde ne doit être inventé ni initialisé implicitement.

**Conséquence :** il ne faut pas remplacer les IDs numériques historiques par des UUID au moyen d'une conversion directe. Il faut une stratégie de correspondance et une migration contrôlée de toutes les clés étrangères.

## 2. Décision d'architecture recommandée

### Source d'identité

Après bascule, Supabase Auth devient l'unique autorité d'authentification. L'UUID `auth.users.id` devient l'identifiant de référence dans le nouveau modèle.

Express peut rester la couche API métier. Il doit vérifier les jetons Supabase côté serveur et construire un contexte interne minimal contenant au moins :
- `authUserId` (UUID issu du claim `sub` vérifié) ;
- `email` et `emailVerified` issus de claims vérifiés, lorsqu'ils sont disponibles ;
- les métadonnées d'authentification utiles, sans les utiliser comme autorité de permissions métier.

Ne jamais faire confiance à un `user_id`, `owner_user_id`, `role` ou `business_space_id` envoyé par le client. Ne jamais accepter un JWT simplement décodé : signature, issuer, audience et expiration doivent être vérifiés. Ne pas conserver un chemin de secours qui accepte silencieusement des jetons Firebase après la date de bascule.

### Provisionnement atomique à la création Auth

Recommandation : un trigger PostgreSQL étroit sur `auth.users` qui appelle une fonction `SECURITY DEFINER` à `search_path` fixe. Dans la transaction de création Auth, la fonction doit :

1. créer le profil `public.profiles` avec l'UUID Auth, l'e-mail disponible et le nom d'affichage non sensible issu des métadonnées ;
2. créer l'unique `personal_spaces` du propriétaire ;
3. créer un compte de caisse personnel XOF associé à cet espace ;
4. ne créer aucune transaction `OPENING_BALANCE` et ne fixer aucun solde initial ;
5. utiliser des contraintes uniques et des insertions idempotentes pour ne pas dupliquer profil, espace ou compte ;
6. échouer de façon explicite si un invariant structurel ne peut être respecté, sans laisser un utilisateur partiellement provisionné.

Le trigger doit rester minimal : pas d'appel réseau, d'e-mail, de webhook, de génération documentaire ni de logique métier longue. Les e-mails de bienvenue et effets externes passent par un mécanisme asynchrone distinct après commit.

Le nom, l'e-mail et les autres champs de `raw_user_meta_data` sont des données fournies par l'utilisateur ; ils ne doivent jamais déterminer propriétaire, permissions, rôle ou accès.

### Espaces professionnels

Aucun espace professionnel ne doit être créé automatiquement à l'inscription : son nom, sa forme juridique et son activité initiale exigent une saisie explicite. La création reste une opération métier atomique distincte : espace + activité initiale + compte de caisse, sans solde initial.

### Provisionnement des comptes existants

La bascule doit être précédée d'une migration contrôlée :
- inventorier les comptes Firebase existants et leur statut de vérification ;
- définir la procédure de création/liaison du compte Supabase Auth par utilisateur ;
- conserver une table de correspondance privée entre ancien identifiant utilisateur numérique (et Firebase UID) et nouvel UUID Auth ;
- migrer les lignes dépendantes dans un ordre FK déterministe ;
- vérifier les cardinalités, propriétaires, espaces, comptes, transactions et transferts avant toute bascule ;
- conserver la correspondance et les références historiques nécessaires à l'audit.

Ne pas fusionner automatiquement deux identités sur la seule égalité d'une adresse e-mail. La liaison doit être prouvée par une session ou une procédure de récupération vérifiée.

## 3. Contrat API après bascule

| Parcours | Comportement cible |
|---|---|
| Première session authentifiée | Le profil, l'espace personnel et le compte par défaut existent déjà via le provisionnement Auth. |
| `GET /api/spaces/overview` | Retourne les espaces et comptes accessibles à l'identité vérifiée. |
| `POST /api/spaces/personal` | Devient idempotent : retourne l'espace existant, ou le crée uniquement dans un parcours de réparation explicite et atomique. |
| `POST /api/spaces/business` | Crée l'espace professionnel, l'activité initiale et le compte dans une transaction unique. |
| Invitation collaborateur | Invitation en attente, puis acceptation par l'identité invitée conformément aux règles de la PR #13. |
| Déconnexion / compte supprimé | Révocation Auth ; les données financières restent protégées et conservées selon la politique de rétention, sans cascade destructive. |

## 4. Contrôles de sécurité obligatoires

- La fonction appelée par le trigger a un `search_path` fixe, des privilèges minimaux et aucun droit d'exécution client inutile.
- Les utilisateurs ne peuvent pas insérer ou modifier directement leur `owner_user_id`, leur rôle ou leurs permissions.
- Les profils sont lisibles/modifiables selon des politiques limitées à l'identité concernée ; les champs sensibles ne sont pas librement modifiables.
- Les espaces et comptes restent soumis aux contraintes FK, RLS et politiques de la PR #13.
- Aucun privilège client `UPDATE`/`DELETE` sur le journal financier.
- Les actions financières restent idempotentes et append-only.
- Les soldes sont calculés par compte et devise ; aucune agrégation inter-devises.
- Les événements externes (Resend, webhooks, notifications) ne sont pas exécutés dans le trigger Auth.

## 5. Matrice de tests avant approbation

1. Inscription e-mail/mot de passe : exactement un profil, un espace personnel et un compte XOF.
2. Inscription OAuth : même résultat, sans dépendre de la présence de métadonnées facultatives.
3. Répétition/retry du parcours : aucun doublon.
4. Échec forcé de création du compte : transaction Auth et provisioning cohérents, pas de profil/space orphelin.
5. Métadonnées utilisateur falsifiées : aucun changement de propriétaire, rôle ou permission.
6. Utilisateur sans e-mail disponible : comportement défini, sans adresse fictive utilisée comme identité.
7. Session expirée, mauvais issuer/audience/signature : refus HTTP 401.
8. Identité Firebase historique non migrée : aucun accès par fallback implicite.
9. Création d'espace professionnel : toutes les entités créées ou aucune.
10. Suppression/désactivation Auth : aucune suppression en cascade du journal financier.
11. Tests RLS avec propriétaire, collaborateur autorisé, collaborateur refusé, suspendu, révoqué et utilisateur externe.
12. Tests d'intégration avec Supabase Auth/GoTrue/PostgREST réels dans un projet de développement isolé, après validation des tests PostgreSQL jetables.

## 6. Découpage d'implémentation proposé

- **Lot A — contrat d'identité :** type interne `AuthenticatedPrincipal`, vérification Supabase JWT côté Express, tests de rejet et suppression des dépendances Firebase du middleware après migration.
- **Lot B — provisioning SQL :** fonction/trigger Auth, contraintes d'unicité et tests PostgreSQL isolés.
- **Lot C — compatibilité API :** lecture du profil UUID, espace personnel idempotent, parcours business transactionnel.
- **Lot D — migration des identités :** mapping Firebase/ID numérique vers UUID, migration FK et rapport de réconciliation.
- **Lot E — bascule :** uniquement après répétition complète en staging, validation des comptes et plan de rollback documenté.

Chaque lot doit avoir sa branche et sa PR, des tests adaptés et une revue. Aucun merge ou déploiement n'est implicite.

## 7. Conditions bloquantes avant migration réelle

- La politique de récupération/liaison Firebase → Supabase Auth n'est pas encore spécifiée.
- Le schéma SQL cible UUID et le schéma applicatif actuel numérique ne sont pas encore unifiés.
- Le trigger Auth et ses tests GoTrue/PostgREST ne sont pas implémentés.
- Le comportement de provisioning en cas de panne doit être vérifié sur un projet Supabase de développement.
- Les règles de conservation et de suppression de compte doivent être formalisées.

**Conclusion :** provisionner automatiquement le profil, l'espace personnel et le compte de caisse à l'inscription Supabase Auth est le choix recommandé. Les espaces professionnels restent créés explicitement. La migration des identités et des clés étrangères est un lot séparé, jamais une conversion opportuniste à la connexion.
