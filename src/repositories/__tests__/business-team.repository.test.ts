import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AuthenticatedBusinessTeamRepository,
  DemoBusinessTeamRepository,
} from '../business-team.repository.ts';
import type { ApiService } from '../../services/api.service.ts';
import type { TeamMember } from '../../shared/types.ts';

const member: TeamMember = {
  id: 'user-1',
  userId: 'user-1',
  businessSpaceId: 'workspace-1',
  fullName: 'Awa Traoré',
  role: 'Member',
  email: 'awa@example.com',
  activityScope: 'Commerce',
  status: 'Actif',
  customDeniedModules: [],
  workspacePermissionOverrides: {},
  activityAssignments: [{
    activityId: 'activity-1', activityName: 'Commerce', role: 'accountant',
    status: 'active', permissionOverrides: {},
  }],
};

test('authenticated team repository maps members, activity roles, overrides and invitations', async () => {
  const api = {
    get: async () => ({
      members: [{
        id: 'user-1', user_id: 'user-1', workspace_id: 'workspace-1',
        email: 'awa@example.com', full_name: 'Awa Traoré', role: 'accountant',
        status: 'active', joined_at: '2026-12-01T00:00:00Z',
        workspace_permission_overrides: { 'reports.export': false },
        activity_assignments: [{
          activity_id: 'activity-1', activity_name: 'Commerce', role: 'manager',
          status: 'active', permission_overrides: { 'transactions.read': false },
        }],
      }],
      capabilities: { invite: true, suspend: true, manage_permissions: true, manage_administrators: true },
      invitations: [{
        id: 'invite-1', workspace_id: 'workspace-1', email: 'new@example.com',
        role: 'member', status: 'pending', expires_at: '2027-01-06T00:00:00Z',
        invited_by: 'owner-1',
        activity_assignments: [{ activityId: 'activity-1', role: 'member' }],
      }],
    }),
  } as unknown as ApiService;
  const data = await new AuthenticatedBusinessTeamRepository(api).load('workspace-1');
  assert.equal(data.members.length, 1);
  assert.equal(data.members[0].role, 'Accountant');
  assert.equal(data.members[0].status, 'Actif');
  assert.equal(data.members[0].activityAssignments?.[0].role, 'manager');
  assert.deepEqual(data.members[0].customDeniedModules.sort(), ['Rapports', 'Transactions'].sort());
  assert.equal(data.invitations[0].email, 'new@example.com');
  assert.equal(data.invitations[0].activityAssignments[0].activityId, 'activity-1');
});

test('authenticated team repository creates invitations and calls guarded management endpoints', async () => {
  const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
  const api = {
    request: async (path: string, options: { method?: string; body?: unknown }) => {
      calls.push({ path, ...options });
      return {
        invitationId: 'invite-1', invitationUrl: 'https://app.example/invite/accept?token=secret',
        emailSent: true, expiresAt: '2027-01-06T00:00:00Z',
      };
    },
    post: async (path: string, body: unknown) => {
      calls.push({ path, method: 'POST', body });
      return { workspace_id: 'workspace-1', role: 'member' };
    },
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessTeamRepository(api);
  const invitation = await repository.createInvitation({
    workspaceId: 'workspace-1', email: 'new@example.com', role: 'member',
    activityAssignments: [{ activityId: 'activity-1', role: 'member' }],
  });
  assert.equal(invitation.emailSent, true);
  assert.equal(invitation.invitationUrl.includes('token='), true);
  await repository.acceptInvitation('opaque-invite-token');
  await repository.revokeInvitation('workspace-1', 'invite-1');
  await repository.setMemberStatus('workspace-1', 'user-1', 'suspended');
  await repository.setMemberRole('workspace-1', 'user-1', 'accountant');
  await repository.setActivityRole('workspace-1', 'user-1', 'activity-1', 'manager');
  await repository.setActivityRole('workspace-1', 'user-1', 'activity-1', null);
  await repository.setPermissionOverrides('workspace-1', 'user-1', 'activity-1', { 'transactions.read': false });
  assert.equal(calls[0].path, '/api/business/invitations');
  assert.equal(calls[1].path, '/api/business/invitations/accept');
  assert.equal(calls.some((call) => call.path.includes('/permissions')), true);
});

test('demo team repository supports local role, status, activity and invitation flows without sending email', async () => {
  const repository = new DemoBusinessTeamRepository([member]);
  const invitation = await repository.createInvitation({
    workspaceId: 'workspace-1', email: 'new@example.com', role: 'member',
    activityAssignments: [{ activityId: 'activity-1', role: 'member' }],
  });
  assert.equal(invitation.emailSent, false);
  assert.equal(invitation.invitationUrl, '');
  await repository.setMemberStatus('workspace-1', 'user-1', 'suspended');
  await repository.setMemberRole('workspace-1', 'user-1', 'accountant');
  await repository.setActivityRole('workspace-1', 'user-1', 'activity-1', 'manager');
  await repository.setPermissionOverrides('workspace-1', 'user-1', 'activity-1', { 'transactions.read': false });
  const data = await repository.load('workspace-1');
  assert.equal(data.members[0].status, 'Suspendu');
  assert.equal(data.members[0].role, 'Accountant');
  assert.equal(data.members[0].activityAssignments?.[0].role, 'manager');
  assert.equal(data.members[0].customDeniedModules.includes('Transactions'), true);
  assert.equal(data.invitations.length, 1);
  await repository.revokeInvitation('workspace-1', invitation.invitationId);
  assert.equal((await repository.load('workspace-1')).invitations[0].status, 'revoked');
  await assert.rejects(repository.acceptInvitation('demo-token'), /mode démonstration/);
});
