import { useEffect } from 'react';

/**
 * Guard keyboard Enter shortcuts against active CJK / IME composition sessions
 * (ui-ux-pro-max §8 ime-composition-enter).
 */
export function isImeComposing(e: React.KeyboardEvent): boolean {
  const native = e.nativeEvent as KeyboardEvent & { keyCode?: number };
  return Boolean(native.isComposing || native.keyCode === 229);
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Traps keyboard Tab / Shift+Tab inside a modal dialog while open,
 * and restores focus cleanly to the triggering opener on close
 * (ui-ux-pro-max Priority #1 Modal Dialog Focus).
 */
export function useDialogFocusTrap(
  containerRef: React.RefObject<HTMLElement | null>,
  active = true
): void {
  useEffect(() => {
    if (!active) return;
    const prevFocused = document.activeElement as HTMLElement | null;

    const getFocusable = (): HTMLElement[] => {
      const root = containerRef.current;
      if (!root) return [];
      return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null && !el.closest('[inert]')
      );
    };

    const raf = window.requestAnimationFrame(() => {
      const root = containerRef.current;
      if (!root) return;
      if (!root.contains(document.activeElement)) {
        const list = getFocusable();
        (list[0] ?? root).focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const list = getFocusable();
      if (list.length === 0) return;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      if (e.shiftKey) {
        if (document.activeElement === first || !containerRef.current?.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !containerRef.current?.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown, true);
      if (prevFocused && typeof prevFocused.focus === 'function' && document.contains(prevFocused)) {
        prevFocused.focus();
      }
    };
  }, [containerRef, active]);
}
