'use client';

import { useLayoutEffect, useRef, useState } from 'react';

/** A chat panel and an embedded composer have different available widths.
 * Compare to the current root font size so the portal's accessibility scale
 * also increases the space needed for a second column and action labels. */
export function useChatWidth(minRem: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(panel.getBoundingClientRect().width >= minRem * rem);
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(panel);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [minRem]);

  return { ref, wide };
}
