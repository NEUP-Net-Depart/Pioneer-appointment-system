import type { IdentityLabel } from '../../shared/staff-types.ts';

export function StaffIdentity({ identities = [] }: { identities?: IdentityLabel[] }) {
  return (
    <span className="staff-identities">
      {identities.map((identity) => (
        <span
          data-motion-item={identity.code}
          className="staff-identity"
          data-identity={identity.code}
          key={identity.code}
        >
          <span data-motion-value="text">{identity.label}</span>
        </span>
      ))}
      {!identities.length && (
        <span className="staff-identity-empty" data-motion-value="text">
          无有效身份
        </span>
      )}
    </span>
  );
}
