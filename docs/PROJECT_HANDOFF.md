# Nka Wari — dossier de passation du projet

> **Document de continuité destiné à un développeur, une développeuse ou une autre IA.**  
> Dernière mise à jour : 30 décembre 2026.  
> Dépôt : [Young100/nka-wari-](https://github.com/Young100/nka-wari-)  
> Branche sur laquelle ce document est créé : `feature/business-team-invitations`.

Ce document rassemble les décisions produit, l'architecture connue, les réalisations importantes, les travaux en cours, les limites identifiées et les règles à respecter pour reprendre le projet sans dépendre de l'historique des conversations.

**Règle de lecture :** une fonctionnalité présente dans l'interface, une PR ouverte ou un test sur PostgreSQL isolé ne signifie pas automatiquement qu'elle est disponible en production. Toujours distinguer le code écrit, le code fusionné, les migrations appliquées, le déploiement effectué et le parcours réellement testé.

---

## 1. Présentation et objectif

Nka Wari est une application de gestion financière et de pilotage destinée notamment aux particuliers, indépendants, entrepreneurs, petites entreprises et équipes professionnelles. Le produit doit être moderne, clair et crédible dans le contexte du Burkina Faso, sans être limité à un seul pays.

Les usages centraux sont :
- gérer des espaces personnels et professionnels séparés ;
- suivre les comptes (espèces, banque et Mobile Money) et leurs soldes ;
- enregistrer les revenus, dépenses et transferts ;
- suivre la trésorerie et les opérations professionnelles ;
- à terme, gérer les clients, prospects, devis, factures, fournisseurs, budgets, collaborateurs et obligations fiscales ;
- prendre en charge notamment Orange Money, Moov Money, Telecel Money et Wave, avec une distinction claire entre saisie manuelle et intégrations réellement disponibles.

La devise de référence locale est le XOF (FCFA). Les devises prises en charge dans plusieurs modèles professionnels sont XOF, EUR et USD. Les montants XOF doivent être des francs entiers : pas de décimales artificielles.

## 2. Décisions produit à préserver

### Espaces et inscription
- Un compte Supabase Auth est l'identité utilisateur de référence.
- Lors de la configuration initiale, l'utilisateur choisit **un seul** espace : Personnel OU Professionnel. Ne pas lui imposer les deux.
- Une fois le premier espace configuré, l'utilisateur peut créer l'autre type d'espace depuis l'application.
- Les données personnelles et professionnelles restent isolées. Un membre d'un espace professionnel ne doit pas obtenir d'accès implicite à l'espace personnel du propriétaire.
- La démonstration (DEMO) doit rester distincte des données authentifiées réelles.

### Finances et comptabilité
- Le ledger serveur est la source de vérité des mouvements et des soldes. Ne pas traiter un solde React ou une valeur locale comme une écriture comptable.
- Les écritures de ledger validées sont immuables. Les corrections comptables passent par les mécanismes autorisés de contrepassation/compensation, pas par la modification directe d'une écriture.
- Les opérations financières doivent être atomiques et idempotentes. Une reprise après timeout ou perte de réponse ne doit pas débiter/créditer deux fois.
- Les transferts internes doivent respecter les règles de workspace, activité, devise, solde disponible, permissions et cohérence des écritures débit/crédit.
- Les opérations qui ne sont pas persistées ne doivent jamais afficher un faux message de réussite en mode authentifié.

### Expérience et documents
- Les documents PDF (reçus, justificatifs, devis, factures) doivent rester lisibles à l'impression, y compris en noir et blanc : fonds blancs ou très clairs, pas de grands aplats colorés, contraste suffisant et aucune information compréhensible uniquement par la couleur.
- L'application vise le mobile et le desktop. L'objectif à terme est une véritable application Android installable, et pas uniquement une PWA.
- Le futur traitement des SMS Mobile Money doit être natif Android, explicite et consenti : demander l'autorisation SMS, analyser localement les messages utiles, dédupliquer et transmettre uniquement les données nécessaires. Ne jamais aspirer ou stocker inutilement le contenu complet des SMS.
- OneDrive est envisagé pour les documents uniquement, pas comme base de données métier.

## 3. Architecture technique de référence

### Frontend et Worker
- Frontend : React, TypeScript, Vite, React Router et Tailwind CSS.
- Backend HTTP : Cloudflare Worker, principalement dans `worker/index.ts`.
- Le Worker expose les routes API, valide les entrées et relaie les opérations vers Supabase avec le JWT de l'utilisateur connecté.
- Déploiement cible actuel : Cloudflare Workers.
- URL Worker connue : https://nka-wari.ouattaraabdoulaye479.workers.dev/
- Un environnement de preview a notamment été utilisé pour la PR #69 : https://6fdae401-nka-wari.ouattaraabdoulaye479.workers.dev

### Authentification et données
- Supabase Auth est l'identité d'authentification de référence pour la production.
- Supabase PostgreSQL est la base de données de production.
- Firestore ne doit pas devenir une source de vérité de production. Les éventuels anciens usages Firebase/Firestore sont historiques, de test ou de préproduction et doivent être vérifiés avant toute suppression.
- Le frontend utilise des repositories et un mode de données explicite : `DEMO` ou `AUTHENTICATED`.
- Les repositories authentifiés connus comprennent notamment les espaces, comptes, ledger, dépenses professionnelles, fournisseurs, budgets projets, charges récurrentes, équipe et opérations personnelles (selon la branche et les PR concernées).
- Ne pas utiliser une clé `service_role` dans le navigateur. Les contrôles RLS et permissions doivent rester effectifs avec le JWT utilisateur.
- Ne pas faire confiance aux rôles, identifiants de workspace ou permissions transmis par le client sans vérification côté serveur/base.

### Organisation du code à connaître
- `src/context/AuthContext.tsx` : session et parcours d'authentification.
- `src/services/data-source.service.ts` : assemblage des repositories DEMO/AUTHENTICATED.
- `src/repositories/` : accès aux données et contrats métier.
- `src/hooks/useWorkspaceController.ts` : contrôleur des opérations de l'espace.
- `src/components/`, `src/layouts/`, `src/pages/` : interface et parcours.
- `src/routes/` : routage et garde d'accès.
- `worker/index.ts` : routes backend Cloudflare.
- `supabase/forward-migrations/` : migrations candidates et incrémentales.
- `tests/` : tests SQL/DB isolés par domaine.
- `docs/` : contrats, audits, procédures et passation.

## 4. Socle déjà réalisé et jalons importants

Les éléments ci-dessous sont tirés des descriptions de PR et documents présents dans le dépôt. Les PR fusionnées sont des jalons de code ; cela ne prouve pas que chaque migration candidate a été appliquée en production.

### Authentification et espaces
- Intégration du parcours Supabase Auth : inscription, connexion, confirmation d'adresse e-mail, renvoi de confirmation, récupération et mise à jour du mot de passe, avec PKCE.
- Corrections du parcours de confirmation lorsque le lien est ouvert dans un autre navigateur.
- Création et accès à l'espace personnel et professionnel via les routes Worker/RPC dédiées.
- Création initiale limitée à un espace choisi par l'utilisateur.
- Harmonisation du choix du secteur d'activité professionnel.
- Tests de parcours réels déjà rapportés : inscription, confirmation e-mail, connexion, création/persistance de l'espace personnel et création d'un compte Orange Money.

### Comptes, transactions et ledger
- Création authentifiée des comptes financiers via Worker/RPC.
- Création authentifiée des transactions, avec validation serveur et idempotence.
- Historique des comptes ordonné et horodaté.
- Transferts internes atomiques sur Supabase, avec deux écritures de ledger (débit et crédit), contrôles de même espace/activité/devise et protections contre le découvert.
- Corrections successives du rejeu idempotent des transferts et de la conservation de l'étape de confirmation/reçu dans l'interface.
- Une reprise utilisateur d'un transfert précédemment bloqué (5 000 FCFA d'Orange Money vers Moov Money) a été rapportée comme réussie après les corrections correspondantes.
- Les reçus PDF A5 minimalistes ont été ajoutés dans les travaux récents.

### Dépenses et opérations personnelles
- Le cycle des dépenses professionnelles dispose d'un repository authentifié, de routes Worker et de contrôles SQL : création, paiements, annulation encadrée, rattachement espace/activité et idempotence.
- Les budgets et objectifs d'épargne personnels ont été raccordés à des repositories/routes dédiés dans la PR #63, fusionnée dans `release/mvp-preview`. Sa migration candidate est `supabase/forward-migrations/20261230_personal_budgets_savings.sql` ; la description de la PR indique qu'elle n'a pas été appliquée à Supabase au moment de sa rédaction.
- Les objectifs liés à un compte suivent le solde réel ; ne pas permettre une contribution manuelle qui doublerait le solde comptable.

### Historique de quelques PR fusionnées
- #37 : intégration du parcours Auth Supabase.
- #39–#40 : PKCE et correction de l'ordre des Hooks React.
- #41 : création de l'espace personnel via RPC ; la description de PR rapporte une application et vérification de cette RPC en production.
- #42–#43 : création de compte financier et correction du parsing Bearer.
- #44–#45 : création de transaction authentifiée et alignement d'une garde SQL NULL.
- #48–#50 : transfert interne atomique, rejeu idempotent et reprise UI.
- #51–#53 : conservation du wizard/reçu, références de transfert et écritures débit/crédit.
- #58 : cycle des dépenses professionnelles (voir migration et tests dans le dépôt).
- #59 : création d'espace professionnel.
- #61 : correction du parsing Bearer pour la création d'espace professionnel.
- #62 : harmonisation du sélecteur de secteur.
- #63 : budgets et épargne personnels persistants dans le code.

Pour le détail, consulter les PR : https://github.com/Young100/nka-wari-/pulls?q=is%3Apr

## 5. État des PR ouvertes au 30 décembre 2026

Les PR suivantes ont été retrouvées ouvertes et en brouillon lors de la préparation de ce document. Leur état peut évoluer : toujours relire GitHub et la CI avant de reprendre.

| PR | Sujet | État / dépendance |
|---|---|---|
| #64 | Audit de préparation et persistance de l'espace professionnel | Ouverte, brouillon, documentation d'audit |
| #65 | Empêcher les faux succès pour les opérations professionnelles non persistantes | Ouverte, brouillon ; frontend/tests |
| #66 | Pagination de l'historique des dépenses professionnelles | Ouverte, brouillon ; limite par page de 200 |
| #67 | Persistance de l'état « notification lue » avant confirmation UI | Ouverte, brouillon |
| #68 | Répertoire fournisseurs autonome et persistant | Ouverte, brouillon ; base de la chaîne fournisseurs |
| #69 | Budgets projets et affectation des dépenses | Ouverte, brouillon ; dépend de #68 |
| #70 | Charges récurrentes persistantes | Ouverte, brouillon ; dépend de #69 |
| #71 | Invitations collaborateurs et gestion des permissions | Ouverte, brouillon ; dépend de #70 |

### Chaîne de dépendances
- #65, #66 et #67 ciblent indépendamment `release/mvp-preview`.
- #68 cible `release/mvp-preview`.
- #69 est empilée sur la branche de #68.
- #70 est empilée sur la branche de #69.
- #71 est empilée sur la branche de #70.

Ne pas rebaser, fusionner ou réordonner cette chaîne sans examiner les bases et les différences de chaque PR. Ne pas supposer que le fait d'avoir une branche enfant signifie que les PR parentes ont été fusionnées.

### Détails et précautions
- **#64** : l'audit constate que le socle espace/comptes/ledger/dépenses est déjà présent, mais que le CRM et la facturation ne disposent pas encore de persistance authentifiée complète.
- **#65** : corrige les faux succès React lorsque les repositories commerciaux persistants ne sont pas branchés. Cela ne rend pas le CRM/facturation persistants.
- **#66** : ajoute la pagination de l'historique professionnel, avec `limit`/`offset`, plafond de 200 éléments par requête et tri déterministe.
- **#67** : n'annonce le statut « lu » qu'après confirmation de persistance ; conserve le comportement local en DEMO.
- **#68** : répertoire fournisseurs indépendant par espace professionnel ; les dettes sont calculées depuis dépenses et paiements, pas stockées comme solde éditable.
- **#69** : budgets par activité, lignes budgétaires et réalisé calculé depuis les dépenses ; les dépassements restent visibles. Migration candidate : `supabase/forward-migrations/20261230_business_project_budgets.sql`.
- **#70** : modèles mensuels/trimestriels/annuels et enregistrement manuel confirmé d'une échéance comme dette. Aucun cron, débit automatique ou écriture de ledger automatique. Migration candidate : `supabase/forward-migrations/20261230_business_recurring_expenses.sql`. La description de PR rapporte une CI complète réussie sur le commit `f5173a7dc2f3262e1f132abae0163099bc08113e`.
- **#71** : invitations avec jeton aléatoire 256 bits, hash SHA-256 stocké, expiration de 7 jours, vérification de l'e-mail Supabase confirmé, rôles espace/activité, suspension et permissions personnalisées. Migration candidate : `supabase/forward-migrations/20261230_business_workspace_team_management.sql`.

### Dernier état de la PR #71 au 30 décembre 2026
- Branche : `feature/business-team-invitations`.
- Commit précédent : `2f1082a6a743c1c1f653391440688469df18b7a2` ; il corrigeait dans `src/pages/InviteAcceptancePage.tsx` l'utilisation de `user.uid`, cohérente avec `AppAuthUser`.
- La CI de validation a ensuite échoué sur le contrôle TypeScript, avant l'exécution des tests métier. Les deux erreurs étaient dans `src/repositories/business-team.repository.ts` (lignes 225 et 242 au commit testé) : `INVALID_RESPONSE` n'appartient pas à l'union `AppErrorCode` déclarée dans `src/utils/errors.ts`.
- Correction appliquée : les deux codes invalides ont été remplacés par `SERVER`, code déjà pris en charge par le type et utilisé pour les réponses serveur invalides dans les repositories voisins.
- Commit de correction : `e649df83dfb3ed59f48422cf4812a5890aa3c128`.
- La CI a ensuite dépassé le contrôle TypeScript et les tests repository (dépenses, opérations personnelles, budgets, charges récurrentes et équipe) ont réussi. Les tests SQL isolés PostgreSQL 17 ont aussi réussi jusqu'à la migration équipe ; l'assertion équipe échouait avant le scénario métier car les UUID de fixtures d'activités utilisaient une version UUID `0000`, rejetée à juste titre par la validation de format de la migration.
- Correction des fixtures uniquement (aucun assouplissement de la validation de production) : identifiants d'activités remplacés par des UUID v4 valides dans `tests/supabase-business-team/assertions.sql`.
- Commit de correction des tests : `d60a0b51cab87ed3658422745c6d9d7f26a4bda1`. Une nouvelle exécution CI est attendue ; la PR #71 reste non validée tant que tous les contrôles n'ont pas réussi.
- Aucun merge, aucune migration de production et aucun déploiement de production ne sont inclus dans ces corrections.

## 6. Écarts fonctionnels encore connus

### CRM et facturation
Les contacts/prospects, devis, factures, avoirs, paiements clients et relances ne doivent pas être considérés comme entièrement persistants en mode authentifié tant que les repositories, routes Worker, RPC/tables nécessaires et tests n'ont pas été réalisés et validés. La PR #65 empêche les faux succès ; elle ne livre pas ces fonctions.

### Modules professionnels
Le répertoire fournisseurs, budgets projets, charges récurrentes et gestion d'équipe sont en cours dans les PR #68–#71. Ils ne sont pas à considérer comme disponibles en production tant que la chaîne n'est pas validée, intégrée, migrée selon autorisation et déployée.

### Calendrier fiscal, stockage documentaire et abonnements
Le calendrier fiscal, OneDrive et les fonctions d'abonnement restent à spécifier/intégrer. Ne pas inventer des dates fiscales, des règles réglementaires ou des capacités d'intégration sans sources fiables et validation métier.

### Android natif et SMS
La lecture locale des SMS Mobile Money nécessite une véritable couche Android native, probablement via Capacitor et un module natif dédié. Le navigateur web seul ne peut pas fournir cette capacité. La permission doit être demandée explicitement ; traitement local, minimisation et déduplication sont obligatoires.

## 7. Base de données, migrations et sécurité

- Supabase PostgreSQL hébergé est la base de production de référence.
- Le contrat observé du schéma hébergé est documenté dans `docs/architecture/supabase-live-schema-contract.md`.
- Ce document d'architecture rapporte 11 tables applicatives observées dans `public`, RLS activé, deux vues de soldes et 35 versions dans l'historique de migrations lors de l'audit du 29 décembre 2026. Il signale aussi que le dépôt ne contenait pas la chaîne historique complète des migrations d'origine.
- Des migrations candidates récentes sont dans `supabase/forward-migrations/`. Une migration présente dans Git n'est pas une migration appliquée.
- Les tests PostgreSQL isolés (notamment PostgreSQL 17) valident des scénarios ciblés, mais ne remplacent pas la vérification du schéma hébergé ni les tests d'intégration sur un environnement autorisé.
- Préserver RLS, les permissions métier, les contraintes, les clés étrangères, les fonctions SECURITY DEFINER et leurs `search_path` contrôlés.
- Ne pas élargir les droits `anon`, `PUBLIC` ou `authenticated` pour contourner une erreur.
- Ne jamais exposer de secret, clé service-role, clé Resend ou jeton dans le frontend, les logs ou Git.

### Procédure obligatoire avant toute migration
1. Identifier exactement la migration et ses dépendances.
2. Vérifier le schéma/historique actuel de la cible.
3. Produire une sauvegarde adaptée et vérifier son intégrité ainsi que sa possibilité de restauration.
4. Exécuter les tests sur une base jetable compatible PostgreSQL 17 et comparer les objets/ACL/RLS pertinents.
5. Préparer un plan d'application, de vérification post-migration et de retour arrière.
6. Obtenir une autorisation explicite avant toute migration sur Supabase de production.

Ne jamais utiliser `db reset`, ne jamais reconstruire la base hébergée à partir d'un dump partiel et ne jamais supposer qu'une migration est réversible simplement parce qu'un fichier rollback existe.

## 8. Environnement de développement connu

L'environnement de travail disponible est principalement un téléphone Android 13 avec Termux. L'accès à un PC Windows n'est pas garanti.

- Termux sur Android ARM64.
- PostgreSQL client/outils locaux 18.2 dans les notes récentes ; serveur Supabase hébergé observé en PostgreSQL 17.12.
- Wrangler 4.177.0 a échoué directement dans Termux à cause de `workerd`; la solution documentée est Debian via `proot-distro`, où Wrangler fonctionne.
- Le dépôt a été travaillé depuis Termux/Debian.
- Vérifier les versions et l'état Git avant de lancer les commandes ; ne pas supposer qu'un ancien répertoire local ou une branche est encore présent.

Commandes de contrôle utiles (adapter au package manager et au lockfile réellement présents) :

```bash
git status --short --branch
git fetch --all --prune
git branch -avv
git log --oneline --decorate -20
npm run lint
npm run build
```

Les scripts disponibles dans le `package.json` observé sur `release/mvp-preview` incluent notamment `lint` (TypeScript), `build`, `test:expenses`, `test:personal-operations` et `test:pdf`. Vérifier le package.json de la branche courante : les scripts évoluent avec les PR.

## 9. Ordre de reprise recommandé

1. Recharger l'état GitHub : branches, PR ouvertes, commits HEAD, checks CI, reviews et dépendances.
2. Reprendre la PR #71 : examiner le diff complet et la correction `uid`, attendre/relancer la CI si nécessaire, vérifier le flux invitation avec utilisateur connecté/non connecté, adresse incorrecte, expiration, révocation, nouvel essai et changement de compte.
3. Remonter la chaîne dans l'ordre #68 → #69 → #70 → #71. Vérifier les contrats communs, les migrations candidates et les tests de sécurité.
4. Valider séparément #65, #66 et #67 sur leur base `release/mvp-preview`.
5. Vérifier les parcours de bout en bout sur une base/environnement de test autorisé, sans toucher à la production.
6. Après ces fondations, cadrer la persistance CRM/facturation (modèle, API, permissions, RLS, idempotence, tests) avant d'écrire des migrations.
7. Faire un audit final de sécurité, accessibilité, mobile, erreurs réseau, états vides, permissions et cohérence comptable.
8. Préparer les migrations et déploiements uniquement après sauvegarde vérifiée et autorisation explicite.

## 10. Autorisations et règles de collaboration

Les consignes de travail à respecter sont les suivantes :

- On peut inspecter le dépôt, lire les fichiers, analyser les PR, écrire des tests et préparer des corrections sur une branche de travail.
- **Ne pas fusionner de PR sans autorisation explicite.**
- **Ne pas déployer en production sans autorisation explicite.**
- **Ne pas appliquer de migration à Supabase production sans autorisation explicite.**
- Ne pas modifier ou supprimer des données de production pour faciliter un test.
- Ne pas écraser le travail d'une branche, d'une PR ou d'un autre contributeur.
- Ne pas demander une validation utilisateur pour chaque choix technique réversible et à faible risque ; prendre des décisions raisonnables et documenter les hypothèses.
- Demander une autorisation avant les opérations irréversibles, sensibles ou affectant la production.
- Signaler clairement ce qui est vérifié, ce qui est seulement déduit et ce qui reste inconnu.

## 11. Journal de mise à jour

| Date | Mise à jour |
|---|---|
| 2026-12-30 | Dossier de passation créé puis enrichi ; PR #71 : correction TypeScript (`e649df8`), UUID de fixtures SQL non conformes corrigés (`d60a0b5`). CI #477 : assertion de suspension sous le JWT propriétaire au lieu du membre suspendu, corrigée dans `710d7e6`. CI #479 : assertions de permissions encore évaluées sous le JWT propriétaire ; contexte JWT des tests corrigé dans `3ae3411`. **CI #482 réussie** sur le commit `3ae341135ccb89ff35c250953a4d0a23772d8155` : type-check, cinq tests repository, six tests SQL PostgreSQL 17 isolé (dont gestion équipe), build frontend et validation bundle Cloudflare Worker dry-run tous verts. Les deux dernières corrections touchent uniquement les assertions de test, pas la logique de production. PR #71 reste ouverte en brouillon et empilée sur #70 ; aucune fusion, migration de production ni mise en production effectuée. |
| 2026-12-30 | Audit approfondi des PR #68–#71 : #68 corrigée pour exclure les dépenses « engagées » des dettes fournisseurs (cohérence avec le cycle métier) et valider les e-mails au niveau SQL ; test ajouté, CI runs `52846826869` (validation) et `52846827004` (tests transfert) réussis sur le dernier commit ; le job de déploiement production `52846826895` est ignoré. #70 : migration des charges récurrentes enveloppée dans `BEGIN/COMMIT`, CI #52847539729 entièrement réussie (type-check, tests repository, migrations PostgreSQL 17, build et Worker dry-run). #71 : `subscriptions.manage` retirée des permissions personnalisables (contrôle réservé au propriétaire), tests ajoutés pour cette règle et les invitations expirées ; CI run `52847159552` entièrement verte, y compris sept validations SQL PostgreSQL 17, repository, build et Worker dry-run. #69 : CI run `52845631141` verte sur son HEAD historique, mais la comparaison GitHub indique maintenant une divergence de 7 commits avec la branche fournisseurs actuelle ; #70 est divergée de 10 commits avec #69 et #71 est en retard d’un commit sur #70. La chaîne #69–#71 doit être resynchronisée dans l’ordre après décision sur la PR parente, puis entièrement revalidée ; ne pas fusionner dans cet état. PR #64–#67 : contrôles CI historiques réussis ; les jobs de déploiement production associés aux PR #65–#67 sont ignorés. Toutes les PR restent ouvertes en brouillon ; aucune fusion, migration Supabase production ni mise en production effectuée. |
| 2026-12-30 | Seconde passe sécurité PR #71 : la RPC SQL bloque désormais le remplacement, par un administrateur, d’une invitation d’administrateur encore valide créée par le propriétaire ; une invitation administrateur expirée peut être remplacée. La limite de 50 affectations d’activité est imposée aussi dans la base, pas uniquement dans le Worker. Tests spécifiques ajoutés pour ces deux contournements potentiels, la règle propriétaire-only sur `subscriptions.manage` et les invitations expirées. **CI #52848662609 réussie** sur le commit code `273aaf17c4e515dd3daa2566196fd15c546c2454` : type-check, cinq tests repository, sept migrations SQL PostgreSQL 17, build et Worker dry-run. Le commit suivant `f64b0b6` ne change que la documentation. Aucun déploiement, aucune migration production et aucune fusion.

---

## Première consigne à la personne ou à l'IA qui reprend

Commencer par lire ce fichier, puis vérifier l'état réel du dépôt et de GitHub. Ne pas considérer ce document comme un état temps réel : les PR, checks, migrations et déploiements peuvent avoir évolué. Reprendre en priorité la validation de la PR #71 et de sa chaîne de dépendances, sans fusion, migration de production ni déploiement non autorisé.
