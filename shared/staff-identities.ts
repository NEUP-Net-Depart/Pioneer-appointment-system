import { roleLabels } from './constants.ts';
import type { IdentityLabel, MembershipContext } from './staff-types.ts';
import { activeMemberships, membershipLabel } from './staff-organization.ts';

export function isRetiredElder(context: Pick<MembershipContext, 'specialIdentities'> = {}) {
  return (context.specialIdentities || []).includes('retired_elder');
}

export function staffIdentities(context: MembershipContext): IdentityLabel[] {
  const identities: IdentityLabel[] = [];
  if (isRetiredElder(context)) identities.push({ code: 'retired_elder', label: '退休老登' });
  for (const post of activeMemberships(context)) {
    const code = post.assignmentType === 'primary' ? post.positionCode : post.assignmentType;
    const label = membershipLabel(post);
    if (!identities.some(item => item.code === code && item.label === label)) identities.push({ code, label });
  }
  if (context.actor?.role === 'superadmin') identities.push({ code: 'superadmin', label: roleLabels.superadmin });
  return identities;
}
