'use client';

import { useEffect, useRef } from 'react';

/**
 * Only standalone chat pages fill the visual viewport. Keyboard clearance is
 * owned by the page, once, regardless of the composer or other focused input.
 * Keep pinch zoom native. The CSS fallback uses dvh when no viewport API exists.
 */
export function useChatViewport(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const page = ref.current;
    const viewport = window.visualViewport;
    if (!enabled || !page || !viewport) return;

    const reset = () => {
      page.style.removeProperty('--chat-height');
      page.style.removeProperty('--chat-top');
      delete page.dataset.keyboard;
    };
    const update = () => {
      if (viewport.scale > 1 || !viewport.height) {
        reset();
        return;
      }
      const editing = page.contains(document.activeElement) &&
        document.activeElement?.matches('textarea, input:not([type="file"])');
      // Some engines shrink both viewports. Short focused views also need
      // room for the editor even when their reported height difference is 0.
      const keyboard = editing && (window.innerHeight - viewport.height > 80 ||
        (viewport.height < 500 && window.matchMedia?.('(pointer: coarse)').matches));
      page.style.setProperty('--chat-height', `${viewport.height}px`);
      page.style.setProperty('--chat-top', `${viewport.offsetTop}px`);
      if (keyboard) page.dataset.keyboard = 'open';
      else delete page.dataset.keyboard;
    };

    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    page.addEventListener('focusin', update);
    page.addEventListener('focusout', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      page.removeEventListener('focusin', update);
      page.removeEventListener('focusout', update);
      reset();
    };
  }, [enabled]);

  return ref;
}
