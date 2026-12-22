import { Link, useLocation } from 'react-router-dom';
import { NAV } from '../lib/registers';

/** Tab bar shared by every page of the Procedures app. */
export default function ComplianceNav() {
  const { pathname } = useLocation();
  const registerKey = pathname.match(/^\/compliance\/r\/([^/]+)/)?.[1];
  const isActive = (item: (typeof NAV)[number]) =>
    item.keys.length ? !!registerKey && item.keys.includes(registerKey)
    : item.to === '/compliance/log' ? pathname.startsWith('/compliance/log')
    : !registerKey && !pathname.startsWith('/compliance/log');

  return (
    <nav className="mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-border" aria-label="Procedures app">
      {NAV.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          aria-current={isActive(item) ? 'page' : undefined}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            isActive(item) ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
