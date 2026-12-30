import React, { useEffect, useMemo, useState } from 'react';
import type {
  Activity,
  ActivityMemberRole,
  BusinessTeamCapabilities,
  BusinessWorkspaceInvitation,
  TeamMember,
  TeamRole,
  WorkspaceMemberRole,
} from '../../shared/types.ts';
import type {
  CreateBusinessWorkspaceInvitationInput,
  CreateBusinessWorkspaceInvitationResult,
} from '../../repositories/business-team.repository.ts';
import type { WorkspaceModuleKey } from '../../hooks/useWorkspaceController.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

const PERMISSION_GROUPS: Array<{ label: string; items: Array<[string, string]> }> = [
  { label: 'Tableau de bord', items: [['dashboard.read', 'Consulter le tableau de bord']] },
  { label: 'Comptes', items: [
    ['accounts.read', 'Consulter les comptes'], ['accounts.create', 'Créer des comptes'],
    ['accounts.update', 'Modifier les comptes'], ['accounts.archive', 'Archiver les comptes'],
    ['accounts.close', 'Clôturer les comptes'],
  ] },
  { label: 'Transactions', items: [
    ['transactions.read', 'Consulter les transactions'], ['transactions.create', 'Créer des transactions'],
    ['transactions.update_draft', 'Modifier les brouillons'], ['transactions.validate', 'Valider les transactions'],
    ['transactions.reverse', 'Contrepasser les écritures'], ['transactions.export', 'Exporter les transactions'],
  ] },
  { label: 'Transferts', items: [
    ['transfers.interspace.send', 'Envoyer des transferts inter-espaces'],
    ['transfers.interspace.accept', 'Accepter des transferts inter-espaces'],
  ] },
  { label: 'Budgets et épargne', items: [
    ['budgets.read', 'Consulter les budgets'], ['budgets.manage', 'Gérer les budgets'],
    ['savings.read', 'Consulter l’épargne'], ['savings.manage', 'Gérer l’épargne'],
  ] },
  { label: 'Facturation et paiements', items: [
    ['invoicing.read', 'Consulter les devis et factures'], ['invoicing.create', 'Créer des devis et factures'],
    ['invoicing.update_draft', 'Modifier les brouillons'], ['invoicing.issue', 'Émettre les factures'],
    ['invoicing.cancel', 'Annuler les factures'], ['payments.read', 'Consulter les paiements'],
  ] },
  { label: 'Comptabilité et rapports', items: [
    ['accounting.read', 'Consulter la comptabilité'], ['accounting.manage', 'Gérer la comptabilité'],
    ['accounting.export', 'Exporter les données comptables'], ['reports.read', 'Consulter les rapports'],
    ['reports.export', 'Exporter les rapports'],
  ] },
  { label: 'Collaborateurs', items: [
    ['collaborators.read', 'Consulter les collaborateurs'], ['collaborators.invite', 'Inviter des collaborateurs'],
    ['collaborators.suspend', 'Suspendre ou réactiver des accès'],
    ['collaborators.permissions.manage', 'Gérer les rôles et permissions'],
  ] },
  { label: 'Paramètres', items: [
    ['activity.settings.read', 'Consulter les paramètres d’activité'],
    ['activity.settings.manage', 'Gérer les paramètres d’activité'],
    ['workspace.settings.read', 'Consulter les paramètres de l’espace'],
    ['workspace.settings.manage', 'Gérer les paramètres de l’espace'],
  ] },
  { label: 'Fiscalité', items: [
    ['tax.read', 'Consulter les échéances fiscales'], ['tax.prepare', 'Préparer les éléments fiscaux'],
    ['tax.export', 'Exporter les éléments fiscaux'],
  ] },
];

const ROLE_TO_DB: Record<TeamRole, WorkspaceMemberRole> = {
  Owner: 'owner',
  Admin: 'admin',
  Accountant: 'accountant',
  Member: 'member',
};

const DB_TO_LABEL: Record<Exclude<WorkspaceMemberRole, 'owner'>, Exclude<TeamRole, 'Owner'>> = {
  admin: 'Admin',
  accountant: 'Accountant',
  member: 'Member',
};

const ROLE_LABELS: Record<WorkspaceMemberRole, string> = {
  owner: 'Propriétaire',
  admin: 'Administrateur',
  accountant: 'Comptable',
  member: 'Membre',
};

const ACTIVITY_ROLE_LABELS: Record<ActivityMemberRole, string> = {
  manager: 'Responsable',
  accountant: 'Comptable',
  member: 'Membre',
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
}

interface PermissionEditorProps {
  businessId: string;
  member: TeamMember;
  onSave: (workspaceId: string, userId: string, activityId: string | null, overrides: Record<string, boolean>) => Promise<void>;
}

const MemberPermissionEditor: React.FC<PermissionEditorProps> = ({ businessId, member, onSave }) => {
  const userId = member.userId ?? member.id;
  const assignments = member.activityAssignments ?? [];
  const [scope, setScope] = useState('workspace');
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedOverrides = scope === 'workspace'
    ? member.workspacePermissionOverrides ?? {}
    : assignments.find((assignment) => assignment.activityId === scope)?.permissionOverrides ?? {};
  const serializedOverrides = JSON.stringify(selectedOverrides);

  useEffect(() => {
    if (scope !== 'workspace' && !assignments.some((assignment) => assignment.activityId === scope)) {
      setScope('workspace');
    }
  }, [scope, assignments]);

  useEffect(() => {
    setDraft(JSON.parse(serializedOverrides) as Record<string, boolean>);
    setError(null);
  }, [scope, serializedOverrides]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(businessId, userId, scope === 'workspace' ? null : scope, draft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible d’enregistrer ces permissions.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="mt-3 rounded-lg border border-[#E4E7EC] dark:border-[#29384A]">
      <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]">
        Permissions personnalisées
      </summary>
      <div className="space-y-3 border-t border-[#E4E7EC] dark:border-[#29384A] p-3">
        <div>
          <label className="block text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Portée des permissions</label>
          <select value={scope} onChange={(event) => setScope(event.target.value)}
            className="w-full rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]">
            <option value="workspace">Espace professionnel (global)</option>
            {assignments.map((assignment) => (
              <option key={assignment.activityId} value={assignment.activityId}>{assignment.activityName}</option>
            ))}
          </select>
        </div>
        <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
          « Hériter » conserve les droits du rôle. Les refus explicites restent prioritaires. Pour les opérations d’une activité, utilisez sa portée dédiée.
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          {PERMISSION_GROUPS.map((group) => (
            <section key={group.label} className="rounded-lg bg-[#F8FAFC] dark:bg-[#0D1B2A] p-3">
              <h4 className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] mb-2">{group.label}</h4>
              <div className="space-y-2">
                {group.items.map(([key, label]) => (
                  <label key={key} className="flex items-center justify-between gap-3 text-[11px] text-[#475467] dark:text-[#C6D0DD]">
                    <span>{label}</span>
                    <select value={draft[key] === undefined ? 'inherit' : draft[key] ? 'allow' : 'deny'}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDraft((current) => {
                          const next = { ...current };
                          if (value === 'inherit') delete next[key];
                          else next[key] = value === 'allow';
                          return next;
                        });
                      }}
                      className="shrink-0 rounded-md border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#172A3A] px-2 py-1 text-[10px]">
                      <option value="inherit">Hériter</option>
                      <option value="allow">Autoriser</option>
                      <option value="deny">Refuser</option>
                    </select>
                  </label>
                ))}
              </div>
            </section>
          ))}
        </div>
        {error && <p role="alert" className="text-xs text-[#B9314F]">{error}</p>}
        <div className="flex justify-end">
          <button type="button" disabled={saving} onClick={() => void save()}
            className="rounded-lg bg-[#176C89] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
            {saving ? 'Enregistrement…' : 'Enregistrer les permissions'}
          </button>
        </div>
      </div>
    </details>
  );
};

interface MemberCardProps {
  businessId: string;
  member: TeamMember;
  activities: Activity[];
  currentUserId?: string | null;
  capabilities: BusinessTeamCapabilities;
  onSetMemberStatus: (workspaceId: string, userId: string, status: 'active' | 'suspended') => Promise<void>;
  onSetMemberRole: (workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>) => Promise<void>;
  onSetActivityRole: (workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null) => Promise<void>;
  onSetPermissionOverrides: PermissionEditorProps['onSave'];
}

const MemberCard: React.FC<MemberCardProps> = ({
  businessId, member, activities, currentUserId, capabilities,
  onSetMemberStatus, onSetMemberRole, onSetActivityRole, onSetPermissionOverrides,
}) => {
  const userId = member.userId ?? member.id;
  const isSelf = Boolean(currentUserId && currentUserId === userId);
  const isOwner = member.role === 'Owner';
  const canManageMember = !isSelf && !isOwner;
  const canManageAdmin = member.role !== 'Admin' || capabilities.manageAdministrators;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newActivityId, setNewActivityId] = useState('');
  const [newActivityRole, setNewActivityRole] = useState<ActivityMemberRole>('member');
  const assignments = member.activityAssignments ?? [];
  const availableActivities = activities.filter((activity) => activity.isActive
    && !assignments.some((assignment) => assignment.activityId === activity.id));

  useEffect(() => {
    if (!availableActivities.some((activity) => activity.id === newActivityId)) {
      setNewActivityId(availableActivities[0]?.id ?? '');
    }
  }, [availableActivities, newActivityId]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Action impossible.'); }
    finally { setBusy(false); }
  };

  return (
    <article className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">{member.fullName}</p>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] break-all">{member.email}</p>
          <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1">{member.activityScope}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={member.role === 'Owner' ? 'info' : 'neutral'} label={ROLE_LABELS[ROLE_TO_DB[member.role]]} />
          <StatusBadge tone={member.status === 'Actif' ? 'info' : 'neutral'} label={member.status} />
          {capabilities.managePermissions && canManageMember && canManageAdmin && (
            <select aria-label={'Rôle de ' + member.fullName}
              value={ROLE_TO_DB[member.role]}
              disabled={busy}
              onChange={(event) => void run(() => onSetMemberRole(businessId, userId, event.target.value as Exclude<WorkspaceMemberRole, 'owner'>))}
              className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-2 py-1.5 text-[11px]">
              <option value="member">Membre</option>
              <option value="accountant">Comptable</option>
              {capabilities.manageAdministrators && <option value="admin">Administrateur</option>}
            </select>
          )}
          {capabilities.suspend && canManageMember && canManageAdmin && (
            <button type="button" disabled={busy}
              onClick={() => void run(() => onSetMemberStatus(businessId, userId, member.status === 'Suspendu' ? 'active' : 'suspended'))}
              className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] px-3 py-1.5 text-[11px] font-semibold text-[#475467] dark:text-[#C6D0DD] disabled:opacity-50">
              {member.status === 'Suspendu' ? 'Réactiver' : 'Suspendre'}
            </button>
          )}
        </div>
      </div>

      {assignments.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#667085] dark:text-[#AAB6C5]">Accès par activité</p>
          {assignments.map((assignment) => (
            <div key={assignment.activityId} className="flex flex-wrap items-center gap-2 rounded-lg bg-[#F8FAFC] dark:bg-[#0D1B2A] px-3 py-2">
              <span className="min-w-0 flex-1 text-xs text-[#172A3A] dark:text-[#F8FAFC]">{assignment.activityName}</span>
              <StatusBadge tone="neutral" label={ACTIVITY_ROLE_LABELS[assignment.role]} />
              {capabilities.managePermissions && canManageMember && canManageAdmin && member.status === 'Actif' && (
                <>
                  <select aria-label={'Rôle pour ' + assignment.activityName}
                    value={assignment.role} disabled={busy}
                    onChange={(event) => void run(() => onSetActivityRole(businessId, userId, assignment.activityId, event.target.value as ActivityMemberRole))}
                    className="rounded-md border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#172A3A] px-2 py-1 text-[10px]">
                    <option value="manager">Responsable</option>
                    <option value="accountant">Comptable</option>
                    <option value="member">Membre</option>
                  </select>
                  <button type="button" disabled={busy} onClick={() => void run(() => onSetActivityRole(businessId, userId, assignment.activityId, null))}
                    className="text-[10px] font-semibold text-[#B9314F] disabled:opacity-50">Retirer</button>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {capabilities.managePermissions && canManageMember && canManageAdmin && member.status === 'Actif' && availableActivities.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select value={newActivityId} onChange={(event) => setNewActivityId(event.target.value)}
            className="min-w-[150px] flex-1 rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs">
            {availableActivities.map((activity) => <option key={activity.id} value={activity.id}>{activity.name}</option>)}
          </select>
          <select value={newActivityRole} onChange={(event) => setNewActivityRole(event.target.value as ActivityMemberRole)}
            className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs">
            <option value="manager">Responsable</option>
            <option value="accountant">Comptable</option>
            <option value="member">Membre</option>
          </select>
          <button type="button" disabled={busy || !newActivityId}
            onClick={() => void run(() => onSetActivityRole(businessId, userId, newActivityId, newActivityRole))}
            className="rounded-lg bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Ajouter une activité</button>
        </div>
      )}

      {capabilities.managePermissions && canManageMember && canManageAdmin && member.status === 'Actif' && (
        <MemberPermissionEditor businessId={businessId} member={member} onSave={onSetPermissionOverrides} />
      )}

      {error && <p role="alert" className="text-xs text-[#B9314F]">{error}</p>}
      {isSelf && <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">Votre propre rôle et vos accès ne peuvent pas être modifiés depuis cette fiche.</p>}
    </article>
  );
};

export interface BusinessTeamSectionProps {
  businessId: string;
  activities: Activity[];
  team: TeamMember[];
  invitations: BusinessWorkspaceInvitation[];
  teamError?: string | null;
  teamLoading?: boolean;
  capabilities: BusinessTeamCapabilities | null;
  currentUserId?: string | null;
  onCreateInvitation: (input: CreateBusinessWorkspaceInvitationInput) => Promise<CreateBusinessWorkspaceInvitationResult>;
  onRevokeInvitation: (workspaceId: string, invitationId: string) => Promise<void>;
  onSetMemberStatus: (workspaceId: string, userId: string, status: 'active' | 'suspended') => Promise<void>;
  onSetMemberRole: (workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>) => Promise<void>;
  onSetActivityRole: (workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null) => Promise<void>;
  onSetPermissionOverrides: PermissionEditorProps['onSave'];
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const BusinessTeamSection: React.FC<BusinessTeamSectionProps> = ({
  businessId, activities, team, invitations, teamError, teamLoading, capabilities, currentUserId,
  onCreateInvitation, onRevokeInvitation, onSetMemberStatus, onSetMemberRole, onSetActivityRole,
  onSetPermissionOverrides, onRetryModule,
}) => {
  const activeActivities = useMemo(() => activities.filter((activity) => activity.isActive), [activities]);
  const [email, setEmail] = useState('');
  const [workspaceRole, setWorkspaceRole] = useState<Exclude<WorkspaceMemberRole, 'owner'>>('member');
  const [activityAssignments, setActivityAssignments] = useState<Array<{ activityId: string; role: ActivityMemberRole }>>([]);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdInvitation, setCreatedInvitation] = useState<CreateBusinessWorkspaceInvitationResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    if (workspaceRole === 'admin') {
      setActivityAssignments([]);
      return;
    }
    if (activityAssignments.length === 0 && activeActivities.length > 0) {
      setActivityAssignments([{
        activityId: activeActivities[0].id,
        role: workspaceRole === 'accountant' ? 'accountant' : 'member',
      }]);
    }
  }, [workspaceRole, activityAssignments.length, activeActivities]);

  const submitInvitation = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setFormError(null);
    setCreatedInvitation(null);
    setCopied(false);
    try {
      const result = await onCreateInvitation({ workspaceId: businessId, email, role: workspaceRole, activityAssignments });
      setCreatedInvitation(result);
      setEmail('');
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : 'Impossible de créer cette invitation.');
    } finally {
      setCreating(false);
    }
  };

  const addActivity = () => {
    const available = activeActivities.find((activity) => !activityAssignments.some((assignment) => assignment.activityId === activity.id));
    if (!available) return;
    setActivityAssignments((current) => [...current, {
      activityId: available.id,
      role: workspaceRole === 'accountant' ? 'accountant' : 'member',
    }]);
  };

  const revoke = async (invitationId: string) => {
    setRevokingId(invitationId);
    setFormError(null);
    try { await onRevokeInvitation(businessId, invitationId); }
    catch (cause) { setFormError(cause instanceof Error ? cause.message : 'Impossible de révoquer cette invitation.'); }
    finally { setRevokingId(null); }
  };

  const copyInvitation = async () => {
    if (!createdInvitation?.invitationUrl) return;
    try {
      await navigator.clipboard.writeText(createdInvitation.invitationUrl);
      setCopied(true);
    } catch {
      setFormError('Copie impossible. Sélectionnez et copiez manuellement le lien.');
    }
  };

  const roleLabel = (role: Exclude<WorkspaceMemberRole, 'owner'>) => ROLE_LABELS[role];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Collaborateurs et permissions
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Invitez des collaborateurs, définissez leurs activités, leurs rôles et les permissions personnalisées. Les refus explicites restent prioritaires.
        </p>
      </div>

      {teamLoading ? (
        <ModuleLoadingState label="Chargement des collaborateurs..." rows={2} />
      ) : teamError ? (
        <ModuleErrorState
          title="Collaborateurs indisponibles"
          message={teamError}
          onRetry={onRetryModule ? () => void onRetryModule('team') : undefined}
        />
      ) : (
        <>
          {capabilities?.invite && (
            <section className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Inviter un collaborateur</h2>
                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1">L’invitation expire après 7 jours. Le collaborateur doit créer ou utiliser un compte avec la même adresse e-mail.</p>
              </div>
              <form onSubmit={(event) => void submitInvitation(event)} className="space-y-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Adresse e-mail</label>
                    <input type="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)}
                      placeholder="nom@entreprise.com"
                      className="w-full rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Rôle dans l’espace</label>
                    <select value={workspaceRole} onChange={(event) => setWorkspaceRole(event.target.value as Exclude<WorkspaceMemberRole, 'owner'>)}
                      className="w-full rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]">
                      <option value="member">Membre</option>
                      <option value="accountant">Comptable</option>
                      {capabilities.manageAdministrators && <option value="admin">Administrateur</option>}
                    </select>
                  </div>
                </div>

                {workspaceRole !== 'admin' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-semibold text-[#667085] dark:text-[#AAB6C5]">Activités autorisées</label>
                      <button type="button" onClick={addActivity} disabled={activityAssignments.length >= activeActivities.length}
                        className="text-[11px] font-semibold text-[#176C89] dark:text-[#48A9C9] disabled:opacity-40">+ Ajouter une activité</button>
                    </div>
                    {activityAssignments.map((assignment, index) => (
                      <div key={assignment.activityId} className="grid gap-2 md:grid-cols-[1fr_180px_auto]">
                        <select value={assignment.activityId}
                          onChange={(event) => setActivityAssignments((current) => current.map((item, i) => i === index ? { ...item, activityId: event.target.value } : item))}
                          className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs">
                          {activeActivities.filter((activity) => !activityAssignments.some((item, i) => i !== index && item.activityId === activity.id))
                            .map((activity) => <option key={activity.id} value={activity.id}>{activity.name}</option>)}
                        </select>
                        <select value={assignment.role}
                          onChange={(event) => setActivityAssignments((current) => current.map((item, i) => i === index ? { ...item, role: event.target.value as ActivityMemberRole } : item))}
                          className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] bg-white dark:bg-[#0D1B2A] px-3 py-2 text-xs">
                          <option value="manager">Responsable</option>
                          <option value="accountant">Comptable</option>
                          <option value="member">Membre</option>
                        </select>
                        <button type="button" onClick={() => setActivityAssignments((current) => current.filter((_, i) => i !== index))}
                          className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] px-3 py-2 text-[11px] text-[#B9314F]">Retirer</button>
                      </div>
                    ))}
                    {activeActivities.length === 0 && <p className="text-xs text-[#B9314F]">Créez une activité avant d’inviter un collaborateur non-administrateur.</p>}
                  </div>
                )}

                {formError && <p role="alert" className="text-xs text-[#B9314F]">{formError}</p>}
                <button type="submit" disabled={creating || !email.trim() || (workspaceRole !== 'admin' && activityAssignments.length === 0)}
                  className="rounded-lg bg-[#176C89] px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50">
                  {creating ? 'Création…' : 'Créer l’invitation'}
                </button>
              </form>

              {createdInvitation && (
                <div className="rounded-lg bg-[#F8FAFC] dark:bg-[#0D1B2A] p-3 space-y-2">
                  <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                    {createdInvitation.emailSent ? 'Invitation envoyée par e-mail.' : 'Invitation créée. Aucun e-mail n’a été envoyé.'}
                  </p>
                  {createdInvitation.invitationUrl && (
                    <>
                      <p className="break-all text-[11px] text-[#667085] dark:text-[#AAB6C5]">{createdInvitation.invitationUrl}</p>
                      <button type="button" onClick={() => void copyInvitation()}
                        className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] px-3 py-2 text-[11px] font-semibold text-[#176C89] dark:text-[#48A9C9]">
                        {copied ? 'Lien copié' : 'Copier le lien d’invitation'}
                      </button>
                    </>
                  )}
                  <p className="text-[10px] text-[#667085] dark:text-[#AAB6C5]">Expiration : {formatDate(createdInvitation.expiresAt)}</p>
                </div>
              )}
            </section>
          )}

          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Membres de l’espace</h2>
            {team.length === 0 ? (
              <EmptyState title="Aucun collaborateur rattaché" description="Aucun membre n’est actuellement enregistré dans cet espace professionnel." />
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {team.map((member) => (
                  <MemberCard key={member.id} businessId={businessId} member={member} activities={activities}
                    currentUserId={currentUserId} capabilities={capabilities ?? { invite: false, suspend: false, managePermissions: false, manageAdministrators: false }}
                    onSetMemberStatus={onSetMemberStatus} onSetMemberRole={onSetMemberRole}
                    onSetActivityRole={onSetActivityRole} onSetPermissionOverrides={onSetPermissionOverrides} />
                ))}
              </div>
            )}
          </section>

          {invitations.length > 0 && (
            <section className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-3">
              <h2 className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Invitations en attente ou expirées</h2>
              <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                {invitations.filter((invitation) => invitation.status !== 'revoked').map((invitation) => (
                  <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] break-all">{invitation.email}</p>
                      <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                        {roleLabel(ROLE_TO_DB[invitation.role])} · expire le {formatDate(invitation.expiresAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge tone={invitation.status === 'pending' ? 'info' : 'neutral'} label={invitation.status === 'pending' ? 'En attente' : 'Expirée'} />
                      {capabilities?.invite && invitation.status === 'pending' && (
                        <button type="button" disabled={revokingId === invitation.id}
                          onClick={() => void revoke(invitation.id)}
                          className="text-[11px] font-semibold text-[#B9314F] disabled:opacity-50">
                          {revokingId === invitation.id ? 'Révocation…' : 'Révoquer'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
