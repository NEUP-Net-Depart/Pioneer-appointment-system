import type { ReactNode } from 'react';

const paths: Record<string, string> = {
  desk: 'M3 10h18v10H3z M6 10V5h12v5 M7 15h10',
  repair: 'm14 6 4 4 M20 4a6 6 0 0 1-7 8L6 19a2 2 0 0 1-3-3l7-7a6 6 0 0 1 8-7l-4 4 4 4z',
  records: 'M6 3h12v18H6z M9 7h6 M9 11h6 M9 15h4',
  chart: 'M4 3v17h17 M8 15v-4 M13 15V7 M18 15V4',
  calendar: 'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 14h2 M14 14h2 M8 17h2',
  check: 'M9 3H4v18h16V3h-5 M9 2h6v4H9z m-1 12 3 3 5-6',
  download: 'M12 3v12 m-5-5 5 5 5-5 M4 16v5h16v-5',
  people:
    'M15 21v-3a5 5 0 0 0-10 0v3 M18 14a4 4 0 0 1 3 4v3 M10 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M17 3a4 4 0 0 1 0 8',
  shield: 'm12 2 8 3v6c0 5-8 11-8 11S4 16 4 11V5z m-4 10 3 3 5-6',
  settings: 'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',
  person: 'M4 21v-3a8 8 0 0 1 16 0v3 M12 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14 m5 12 6 6',
  more: 'M4 4h5v5H4z M15 4h5v5h-5z M4 15h5v5H4z M15 15h5v5h-5z'
};

const customIcons: Record<string, ReactNode> = {
  notice: (
    <>
      <rect x="4" y="15" width="40" height="26" rx="2" />
      <path d="M24 7L16 15H32L24 7Z" />
      <path d="M12 24h18M12 32h8" />
    </>
  ),
  clock: (
    <>
      <circle cx="24" cy="24" r="20" />
      <path d="M24.0084 12.0001L24.0072 24.0089L32.4866 32.4883" />
    </>
  ),
  pausedCalendar: (
    <>
      <rect x="4" y="4" width="40" height="40" rx="2" />
      <path d="M4 14H44M4 11V23M44 11V23" />
      <path d="M28 22V36H36V22H28ZM12 22H20V36H12M20 29H14" />
    </>
  ),
  location: (
    <>
      <path d="M9.85786 32.7574C6.23858 33.8432 4 35.3432 4 37C4 40.3137 12.9543 43 24 43C35.0457 43 44 40.3137 44 37C44 35.3432 41.7614 33.8432 38.1421 32.7574" />
      <path d="M24 35C24 35 37 26.504 37 16.6818C37 9.67784 31.1797 4 24 4C16.8203 4 11 9.67784 11 16.6818C11 26.504 24 35 24 35Z" />
      <circle cx="24" cy="17" r="5" />
    </>
  ),
  capacity: (
    <>
      <ellipse cx="24" cy="11" rx="20" ry="6" />
      {[0, 9, 18].map((offset) => (
        <path
          key={offset}
          transform={`translate(0 ${offset})`}
          d="M10.7709 15.5C6.61878 16.5994 4 18.208 4 20C4 23.3137 12.9543 26 24 26C35.0457 26 44 23.3137 44 20C44 18.208 41.3812 16.5994 37.2291 15.5C33.7035 16.4335 29.0722 17 24 17C18.9278 17 14.2965 16.4335 10.7709 15.5Z"
        />
      ))}
    </>
  ),
  template: (
    <>
      <path d="M8 44L8 6C8 4.89543 8.89543 4 10 4H38C39.1046 4 40 4.89543 40 6V44L24 35.7273L8 44Z" />
      <path d="M16 18h16" />
    </>
  ),
  dutyMine: (
    <>
      <rect x="6" y="6" width="36" height="36" rx="3" />
      <path d="M6 14H40M30 22H42M30 30H42M23 22H24M23 30H24M14 6V42" />
    </>
  ),
  dutyPlan: (
    <>
      <path d="M24 33V15" />
      <rect x="10" y="9" width="28" height="6" />
      <path d="M8 32L14 25H33.9743L40 32" />
      <rect x="4" y="33" width="8" height="8" />
      <rect x="20" y="33" width="8" height="8" />
      <rect x="36" y="33" width="8" height="8" />
    </>
  )
};

export function WorkspaceIcon({ name = 'records' }: { name?: string }) {
  const customIcon = customIcons[name];
  return (
    <svg
      className="workspace-icon"
      viewBox={customIcon ? '0 0 48 48' : '0 0 24 24'}
      fill="none"
      stroke="currentColor"
      strokeWidth={customIcon ? '3' : '1.6'}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {customIcon || <path d={paths[name] || paths.records} />}
    </svg>
  );
}
