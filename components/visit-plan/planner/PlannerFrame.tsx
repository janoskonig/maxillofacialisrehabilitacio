import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import './planner.css';

export function PlannerFrame({ children, actions, demoDark }: {
  children: ReactNode;
  actions: ReactNode;
  demoDark?: boolean;
}) {
  return <div className={demoDark === undefined ? 'vp-frame' : 'vp-frame vp-demo'} data-dark={demoDark}>
    <header className="max-md:mobile-safe-top">
      <div>
        <div className="vp-brand">
          <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect width="32" height="32" rx="9" fill="#285BE6" />
            <path d="M7 23V10a1 1 0 0 1 1.8-.6L16 18.5l7.2-9.1A1 1 0 0 1 25 10v13" stroke="white" strokeWidth="3" strokeLinejoin="round" />
            <path d="M16 5v8M12 9h8" stroke="#90E9D1" strokeWidth="2.3" />
          </svg>
          <strong>MaxRehab</strong>
        </div>
        <ChevronRight className="vp-divider" size={16} /><h1>Kezeléstervező</h1>
        {actions}
      </div>
    </header>
    <main id="main-content">{children}</main>
  </div>;
}
