import Link from 'next/link';
import { Asterisk, CalendarDays, CalendarPlus, ListTree } from 'lucide-react';
import './navigation.css';

export function FlowBrand() {
  return <span className="tf-brand"><Asterisk aria-hidden strokeWidth={2.6} />Treatment Flow</span>;
}

export function FlowNav({ active, canManageSlots, canPlan = true }: {
  active: 'calendar' | 'slots' | 'plans';
  canManageSlots: boolean;
  canPlan?: boolean;
}) {
  return <nav className="tf-nav" aria-label="Treatment Flow">
    <FlowBrand />
    <div>
      {canPlan && <Link aria-current={active === 'plans' ? 'page' : undefined} href="/treatment-plans"><ListTree />Kezelések</Link>}
      <Link aria-current={active === 'calendar' ? 'page' : undefined} href="/calendar"><CalendarDays />Naptár</Link>
      {canManageSlots && <Link aria-current={active === 'slots' ? 'page' : undefined} href="/time-slots"><CalendarPlus />Időablakok</Link>}
    </div>
  </nav>;
}
