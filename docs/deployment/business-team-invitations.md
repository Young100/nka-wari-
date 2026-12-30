# Invitations et gestion des collaborateurs — Nka Wari

## Sécurité et fonctionnement

- L’invitation est créée par une RPC PostgreSQL avec le JWT de l’utilisateur connecté.
- Le Worker génère un jeton aléatoire de 256 bits. Seul son SHA-256 est enregistré dans `business_workspace_invitations`.
- Le jeton expire après 7 jours et ne peut être accepté qu’une seule fois.
- L’adresse e-mail du compte connecté doit correspondre à l’adresse invitée et être confirmée dans Supabase Auth.
- Les rôles d’espace disponibles sont Administrateur, Comptable et Membre. Seul le propriétaire peut inviter, promouvoir, révoquer ou remplacer une invitation d’administrateur, ou modifier un administrateur (rôle, accès aux activités et permissions personnalisées). La limite de 50 affectations d’activité est également contrôlée dans la RPC SQL.
- Les rôles d’activité sont Responsable, Comptable et Membre.
- La suspension du membre bloque son accès à l’ensemble de l’espace sans supprimer son historique ni ses affectations.
- Les écritures de membres passent par des RPC SECURITY DEFINER à `search_path` vide. Les contrôles serveur protègent aussi les administrateurs contre les modifications par un autre administrateur, y compris les permissions personnalisées et les affectations d’activité. Les accès directs en écriture aux tables `workspace_members` et `activity_members` sont retirés ; les lectures RLS existantes sont conservées.
- Aucun appel à l’API Admin Supabase et aucun secret `service_role` ne sont utilisés.

## Envoi des e-mails

L’envoi par Resend est facultatif. Si les paramètres d’e-mail ne sont pas configurés, le Worker crée quand même l’invitation et renvoie un lien à copier et transmettre manuellement.

Configurer les variables/secrets Cloudflare Worker :

- `RESEND_API_KEY` — secret Resend.
- `RESEND_FROM_EMAIL` — expéditeur validé dans Resend, par exemple une adresse du domaine vérifié.
- `APP_BASE_URL` — URL HTTPS publique de l’application. Si elle est absente, le Worker utilise l’origine de la requête courante.

Ne jamais placer la clé Resend dans le dépôt Git, le frontend ou un fichier de configuration public. L’expéditeur doit être autorisé et vérifié dans Resend.

## Migration

Migration candidate : `supabase/forward-migrations/20261230_business_workspace_team_management.sql`.

Elle doit être validée sur PostgreSQL 17 isolé et sur un environnement Supabase de test avant toute application en production. Elle n’est pas appliquée par ce chantier.
