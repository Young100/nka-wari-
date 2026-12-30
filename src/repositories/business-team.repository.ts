import { AppError } from '../utils/errors.ts';
import { DEMO_TEAM } from '../shared/demoData.ts';
import type {
  ActivityMemberRole,
  BusinessTeamData,
  BusinessTeamCapabilities,
  BusinessWorkspaceInvitation,
  TeamActivityAssignment,
  TeamMember,
  TeamRole,
  WorkspaceMemberRole,
} from '../shared/types.ts';
import type { ApiService } from '../services/api.service.ts';

export interface CreateBusinessWorkspaceInvitationInput {
  workspaceId: string;
  email: string;
  role: Exclude<WorkspaceMemberRole, 'owner'>;
  activityAssignments: Array<{ activityId: string; role: ActivityMemberRole }>;
}

export interface CreateBusinessWorkspaceInvitationResult {
  invitationId: string;
  invitationUrl: string;
  emailSent: boolean;
  expiresAt: string;
}

export interface BusinessTeamRepository {
  load(workspaceId: string): Promise<BusinessTeamData>;
  createInvitation(input: CreateBusinessWorkspaceInvitationInput): Promise<CreateBusinessWorkspaceInvitationResult>;
  acceptInvitation(token: string): Promise<{ workspaceId: string; role: WorkspaceMemberRole }>;
  revokeInvitation(workspaceId: string, invitationId: string): Promise<void>;
  setMemberStatus(workspaceId: string, userId: string, status: 'active' | 'suspended'): Promise<void>;
  setMemberRole(workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>): Promise<void>;
  setActivityRole(workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null): Promise<void>;
  setPermissionOverrides(workspaceId: string, userId: string, activityId: string | null, overrides: Record<string, boolean>): Promise<void>;
}

interface RawActivityAssignment {
  activity_id?: unknown;
  activityId?: unknown;
  activity_name?: unknown;
  activityName?: unknown;
  role?: unknown;
  status?: unknown;
  permission_overrides?: unknown;
  permissionOverrides?: unknown;
}

interface RawTeamMember {
  id?: unknown;
  user_id?: unknown;
  workspace_id?: unknown;
  email?: unknown;
  full_name?: unknown;
  avatar_path?: unknown;
  role?: unknown;
  status?: unknown;
  joined_at?: unknown;
  workspace_permission_overrides?: unknown;
  activity_assignments?: unknown;
}

interface RawInvitation {
  id?: unknown;
  workspace_id?: unknown;
  email?: unknown;
  role?: unknown;
  status?: unknown;
  expires_at?: unknown;
  invited_by?: unknown;
  activity_assignments?: unknown;
}

interface RawTeamData {
  members?: unknown;
  invitations?: unknown;
  capabilities?: unknown;
}

const ROLE_LABELS: Record<WorkspaceMemberRole, TeamRole> = {
  owner: 'Owner',
  admin: 'Admin',
  accountant: 'Accountant',
  member: 'Member',
};

const MODULE_LABELS: Record<string, string> = {
  accounts: 'Comptes',
  transactions: 'Transactions',
  transfers: 'Transferts',
  budgets: 'Budgets',
  savings: 'Épargne',
  invoicing: 'Facturation',
  payments: 'Paiements',
  accounting: 'Comptabilité',
  reports: 'Rapports',
  tax: 'Fiscalité',
  collaborators: 'Collaborateurs',
  activity: 'Activités',
  workspace: 'Espace professionnel',
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function mapOverrides(value: unknown): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(asRecord(value)).filter(([, flag]) => typeof flag === 'boolean')
  ) as Record<string, boolean>;
}

function mapActivityAssignment(raw: RawActivityAssignment): TeamActivityAssignment {
  const activityId = String(raw.activity_id ?? raw.activityId ?? '');
  return {
    activityId,
    activityName: String(raw.activity_name ?? raw.activityName ?? activityId),
    role: (['manager', 'accountant', 'member'].includes(String(raw.role))
      ? String(raw.role)
      : 'member') as ActivityMemberRole,
    status: raw.status === 'suspended' ? 'suspended' : 'active',
    permissionOverrides: mapOverrides(raw.permission_overrides ?? raw.permissionOverrides),
  };
}

function deniedModules(workspaceOverrides: Record<string, boolean>, assignments: TeamActivityAssignment[]): string[] {
  const deniedKeys = [
    ...Object.entries(workspaceOverrides).filter(([, value]) => value === false).map(([key]) => key),
    ...assignments.flatMap((assignment) => Object.entries(assignment.permissionOverrides)
      .filter(([, value]) => value === false).map(([key]) => key)),
  ];
  return [...new Set(deniedKeys.map((key) => MODULE_LABELS[key.split('.')[0]] ?? key.split('.')[0]))];
}

function mapTeamMember(raw: RawTeamMember): TeamMember {
  const workspaceRole = String(raw.role) as WorkspaceMemberRole;
  const role = ROLE_LABELS[workspaceRole] ?? 'Member';
  const assignments = Array.isArray(raw.activity_assignments)
    ? raw.activity_assignments.map((entry) => mapActivityAssignment(asRecord(entry) as RawActivityAssignment))
    : [];
  const workspaceOverrides = mapOverrides(raw.workspace_permission_overrides);
  return {
    id: String(raw.user_id ?? raw.id ?? ''),
    userId: String(raw.user_id ?? raw.id ?? ''),
    businessSpaceId: String(raw.workspace_id ?? ''),
    fullName: String(raw.full_name ?? 'Collaborateur'),
    role,
    email: String(raw.email ?? ''),
    activityScope: ['owner', 'admin'].includes(workspaceRole)
      ? 'Toutes les activités'
      : assignments.map((assignment) => assignment.activityName).join(', ') || 'Aucune activité',
    status: raw.status === 'suspended' ? 'Suspendu' : 'Actif',
    customDeniedModules: deniedModules(workspaceOverrides, assignments),
    joinedAt: typeof raw.joined_at === 'string' ? raw.joined_at : null,
    workspacePermissionOverrides: workspaceOverrides,
    activityAssignments: assignments,
  };
}

function mapInvitation(raw: RawInvitation): BusinessWorkspaceInvitation {
  const workspaceRole = String(raw.role) as Exclude<WorkspaceMemberRole, 'owner'>;
  const role = ROLE_LABELS[workspaceRole] ?? 'Member';
  const assignments = Array.isArray(raw.activity_assignments)
    ? raw.activity_assignments.map((entry) => {
      const value = asRecord(entry);
      return {
        activityId: String(value.activityId ?? value.activity_id ?? ''),
        role: (['manager', 'accountant', 'member'].includes(String(value.role))
          ? String(value.role)
          : 'member') as ActivityMemberRole,
      };
    })
    : [];
  return {
    id: String(raw.id ?? ''),
    businessSpaceId: String(raw.workspace_id ?? ''),
    email: String(raw.email ?? ''),
    role: role as Exclude<TeamRole, 'Owner'>,
    status: (['pending', 'expired', 'revoked'].includes(String(raw.status)) ? String(raw.status) : 'pending') as BusinessWorkspaceInvitation['status'],
    expiresAt: String(raw.expires_at ?? ''),
    invitedBy: String(raw.invited_by ?? ''),
    activityAssignments: assignments,
  };
}

export class AuthenticatedBusinessTeamRepository implements BusinessTeamRepository {
  constructor(private readonly api: ApiService) {}

  async load(workspaceId: string): Promise<BusinessTeamData> {
    const raw = await this.api.get<RawTeamData>(
      '/api/business/team?workspaceId=' + encodeURIComponent(workspaceId),
      'Impossible de charger les collaborateurs de cet espace.'
    );
    if (!Array.isArray(raw.members) || !Array.isArray(raw.invitations) || !raw.capabilities || typeof raw.capabilities !== 'object') {
      throw new AppError('Réponse invalide du répertoire des collaborateurs.', { code: 'INVALID_RESPONSE' });
    }
    return {
      members: raw.members.map((member) => mapTeamMember(asRecord(member) as RawTeamMember)),
      invitations: raw.invitations.map((invitation) => mapInvitation(asRecord(invitation) as RawInvitation)),
      capabilities: {
        invite: asRecord(raw.capabilities).invite === true,
        suspend: asRecord(raw.capabilities).suspend === true,
        managePermissions: asRecord(raw.capabilities).manage_permissions === true,
        manageAdministrators: asRecord(raw.capabilities).manage_administrators === true,
      },
    };
  }

  async createInvitation(input: CreateBusinessWorkspaceInvitationInput): Promise<CreateBusinessWorkspaceInvitationResult> {
    const result = await this.api.request<{
      invitationId?: string;
      invitationUrl?: string;
      emailSent?: boolean;
      expiresAt?: string;
    }>('/api/business/invitations', {
      method: 'POST',
      body: input,
      fallbackErrorMessage: 'Impossible de créer cette invitation.',
    });
    if (!result.invitationId || typeof result.invitationUrl !== 'string' || typeof result.emailSent !== 'boolean' || !result.expiresAt) {
      throw new AppError('Réponse invalide lors de la création de l’invitation.', { code: 'INVALID_RESPONSE' });
    }
    return {
      invitationId: result.invitationId,
      invitationUrl: result.invitationUrl,
      emailSent: result.emailSent,
      expiresAt: result.expiresAt,
    };
  }

  async acceptInvitation(token: string): Promise<{ workspaceId: string; role: WorkspaceMemberRole }> {
    const result = await this.api.post<{ workspace_id?: string; role?: string }>(
      '/api/business/invitations/accept',
      { token },
      'Impossible d’accepter cette invitation.'
    );
    if (!result.workspace_id || !['owner', 'admin', 'accountant', 'member'].includes(String(result.role))) {
      throw new AppError('Réponse invalide lors de l’acceptation de l’invitation.', { code: 'INVALID_RESPONSE' });
    }
    return { workspaceId: result.workspace_id, role: result.role as WorkspaceMemberRole };
  }

  async revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
    await this.api.request('/api/business/invitations/' + encodeURIComponent(invitationId) + '/revoke', {
      method: 'POST',
      body: { workspaceId },
      fallbackErrorMessage: 'Impossible de révoquer cette invitation.',
    });
  }

  async setMemberStatus(workspaceId: string, userId: string, status: 'active' | 'suspended'): Promise<void> {
    await this.api.request('/api/business/team/' + encodeURIComponent(userId) + '/status', {
      method: 'PATCH',
      body: { workspaceId, status },
      fallbackErrorMessage: 'Impossible de modifier le statut de ce collaborateur.',
    });
  }

  async setMemberRole(workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>): Promise<void> {
    await this.api.request('/api/business/team/' + encodeURIComponent(userId) + '/role', {
      method: 'PATCH',
      body: { workspaceId, role },
      fallbackErrorMessage: 'Impossible de modifier le rôle de ce collaborateur.',
    });
  }

  async setActivityRole(workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null): Promise<void> {
    await this.api.request('/api/business/team/' + encodeURIComponent(userId) + '/activities/' + encodeURIComponent(activityId), {
      method: role === null ? 'DELETE' : 'PUT',
      body: { workspaceId, role },
      fallbackErrorMessage: 'Impossible de modifier cet accès à une activité.',
    });
  }

  async setPermissionOverrides(workspaceId: string, userId: string, activityId: string | null, overrides: Record<string, boolean>): Promise<void> {
    await this.api.request('/api/business/team/' + encodeURIComponent(userId) + '/permissions', {
      method: 'PUT',
      body: { workspaceId, activityId, overrides },
      fallbackErrorMessage: 'Impossible d’enregistrer ces permissions personnalisées.',
    });
  }
}

export class DemoBusinessTeamRepository implements BusinessTeamRepository {
  private members: TeamMember[];
  private invitations: BusinessWorkspaceInvitation[] = [];

  constructor(initialMembers: TeamMember[] = DEMO_TEAM) {
    this.members = initialMembers.map((member) => ({ ...member, activityAssignments: [...(member.activityAssignments ?? [])] }));
  }

  async load(workspaceId: string): Promise<BusinessTeamData> {
    return {
      members: this.members.filter((member) => member.businessSpaceId === workspaceId).map((member) => ({ ...member })),
      invitations: this.invitations.filter((invitation) => invitation.businessSpaceId === workspaceId).map((invitation) => ({ ...invitation })),
      capabilities: { invite: true, suspend: true, managePermissions: true, manageAdministrators: true },
    };
  }

  async createInvitation(input: CreateBusinessWorkspaceInvitationInput): Promise<CreateBusinessWorkspaceInvitationResult> {
    const invitationId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.invitations = [
      ...this.invitations.filter((invitation) => !(invitation.businessSpaceId === input.workspaceId
        && invitation.email.toLowerCase() === input.email.trim().toLowerCase() && invitation.status === 'pending')),
      {
        id: invitationId, businessSpaceId: input.workspaceId, email: input.email.trim().toLowerCase(),
        role: ROLE_LABELS[input.role] as Exclude<TeamRole, 'Owner'>,
        status: 'pending', expiresAt, invitedBy: 'demo-owner',
        activityAssignments: input.activityAssignments,
      },
    ];
    return { invitationId, invitationUrl: '', emailSent: false, expiresAt };
  }

  async acceptInvitation(_token: string): Promise<{ workspaceId: string; role: WorkspaceMemberRole }> {
    throw new AppError('Les invitations réelles ne sont pas disponibles en mode démonstration.', { code: 'DEMO_LIMITATION' });
  }

  async revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
    this.invitations = this.invitations.map((invitation) => invitation.businessSpaceId === workspaceId && invitation.id === invitationId
      ? { ...invitation, status: 'revoked' }
      : invitation);
  }

  async setMemberStatus(workspaceId: string, userId: string, status: 'active' | 'suspended'): Promise<void> {
    this.members = this.members.map((member) => member.businessSpaceId === workspaceId && (member.userId ?? member.id) === userId
      ? { ...member, status: status === 'active' ? 'Actif' : 'Suspendu' }
      : member);
  }

  async setMemberRole(workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>): Promise<void> {
    this.members = this.members.map((member) => member.businessSpaceId === workspaceId && (member.userId ?? member.id) === userId
      ? { ...member, role: ROLE_LABELS[role] }
      : member);
  }

  async setActivityRole(workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null): Promise<void> {
    this.members = this.members.map((member) => {
      if (member.businessSpaceId !== workspaceId || (member.userId ?? member.id) !== userId) return member;
      const current = member.activityAssignments ?? [];
      const next = role === null
        ? current.filter((assignment) => assignment.activityId !== activityId)
        : [
          ...current.filter((assignment) => assignment.activityId !== activityId),
          { activityId, activityName: activityId, role, status: 'active' as const, permissionOverrides: {} },
        ];
      return {
        ...member, activityAssignments: next,
        activityScope: next.map((assignment) => assignment.activityName).join(', ') || 'Aucune activité',
      };
    });
  }

  async setPermissionOverrides(workspaceId: string, userId: string, activityId: string | null, overrides: Record<string, boolean>): Promise<void> {
    this.members = this.members.map((member) => {
      if (member.businessSpaceId !== workspaceId || (member.userId ?? member.id) !== userId) return member;
      const workspacePermissionOverrides = activityId === null ? overrides : member.workspacePermissionOverrides ?? {};
      const activityAssignments = activityId === null
        ? member.activityAssignments ?? []
        : (member.activityAssignments ?? []).map((assignment) => assignment.activityId === activityId
          ? { ...assignment, permissionOverrides: overrides }
          : assignment);
      return {
        ...member, workspacePermissionOverrides, activityAssignments,
        customDeniedModules: deniedModules(workspacePermissionOverrides, activityAssignments),
      };
    });
  }
}
