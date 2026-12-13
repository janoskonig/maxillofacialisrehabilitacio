'use client';

/**
 * Minimális, függőség nélküli popover: gomb + lebegő panel. Kívülre
 * kattintás és Escape zár. Nem portálozik — a hívó adja a pozicionáló
 * (relative) wrappert, így a DnD-vel sem ütközik.
 *
 * Viewport-őr: a panel a gombhoz igazodik (align), ami keskeny (mobil)
 * képernyőn kilóghat a bal/jobb szélen — pl. egy jobbra igazított, w-80 panel
 * a kártya bal oldalán ülő gombon. Nyitáskor megmérjük, és ha kilóg, annyival
 * toljuk vissza, hogy VIEWPORT_MARGIN_PX margóval a képernyőn maradjon; a
 * szélessége sosem több a képernyőnél (max-w).
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';

const VIEWPORT_MARGIN_PX = 8;

export interface PopoverProps {
  /** A nyitó gomb tartalma. */
  trigger: ReactNode;
  triggerClassName?: string;
  triggerTitle?: string;
  triggerAriaLabel?: string;
  disabled?: boolean;
  /** A panel igazítása a gombhoz. */
  align?: 'left' | 'right';
  widthClass?: string;
  /** Render-prop: a close-t a menüpontok hívják. */
  children: (close: () => void) => ReactNode;
  /** Vezérelt nyitás (opcionális). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Extra attribútumok a nyitó gombra (pl. dnd-kit listeners/attributes). */
  triggerProps?: ButtonHTMLAttributes<HTMLButtonElement> & Record<string, unknown>;
  triggerRef?: Ref<HTMLButtonElement>;
}

/**
 * Mennyivel kell vízszintesen eltolni a panelt, hogy a képernyőn belül maradjon
 * (0 = elfér). Külön függvény, hogy a mérés nélkül is tesztelhető legyen.
 */
export function viewportShiftX(rect: { left: number; right: number }, viewportWidth: number): number {
  if (rect.left < VIEWPORT_MARGIN_PX) return Math.round(VIEWPORT_MARGIN_PX - rect.left);
  const maxRight = viewportWidth - VIEWPORT_MARGIN_PX;
  if (rect.right > maxRight) return Math.round(maxRight - rect.right);
  return 0;
}

export function Popover({
  trigger, triggerClassName, triggerTitle, triggerAriaLabel, disabled,
  align = 'right', widthClass = 'w-64', children, open: controlledOpen, onOpenChange,
  triggerProps, triggerRef,
}: PopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (v: boolean) => {
    setUncontrolledOpen(v);
    onOpenChange?.(v);
  };
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [shiftX, setShiftX] = useState(0);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        rootRef.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Viewport-őr: nyitáskor (még eltolás nélkül) megmérjük a panelt. Zárásnál
  // nullázunk, hogy a következő nyitás tiszta lappal mérjen.
  useLayoutEffect(() => {
    if (!open) {
      setShiftX(0);
      return;
    }
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0) return; // nincs layout (pl. teszt-DOM) — nincs mit igazítani
    setShiftX(viewportShiftX(rect, window.innerWidth));
  }, [open]);

  return (
    <div className="relative inline-block max-w-full" ref={rootRef}>
      <button
        type="button"
        {...triggerProps}
        ref={triggerRef}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={triggerAriaLabel}
        title={triggerTitle}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={panelRef}
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={shiftX !== 0 ? { transform: `translateX(${shiftX}px)` } : undefined}
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} z-30 mt-1 ${widthClass} max-w-[calc(100vw-1rem)] max-h-80 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg p-1 text-left`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  onClick, children, tone = 'default', disabled,
}: {
  onClick: () => void;
  children: ReactNode;
  tone?: 'default' | 'danger' | 'primary';
  disabled?: boolean;
}) {
  const toneClass =
    tone === 'danger'
      ? 'text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40'
      : tone === 'primary'
        ? 'text-medical-primary font-medium hover:bg-medical-primary/10'
        : 'text-gray-800 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800';
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={`w-full text-left px-2 py-1.5 rounded text-sm transition-colors inline-flex items-center gap-1.5 disabled:opacity-50 ${toneClass}`}
    >
      {children}
    </button>
  );
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return (
    <p className="px-2 pt-1.5 pb-0.5 text-[11px] uppercase tracking-wide text-gray-400 dark:text-gray-500">
      {children}
    </p>
  );
}
