import { useEffect, useLayoutEffect, useRef } from 'react';
import '../vendor/qyin-glass/glass.css';
import '../vendor/qyin-glass/core.js';
import '../vendor/qyin-glass/surface.js';
import '../vendor/qyin-glass/button.js';
import '../vendor/qyin-glass/tabs.js';
import '../vendor/qyin-glass/track.js';
import '../vendor/qyin-glass/slider.js';
import '../vendor/qyin-glass/switch.js';

export type GlassTone = 'light' | 'dark';

export interface QyinGlassHandle {
  update: (options: Record<string, unknown>) => void;
  sync?: () => void;
  refresh?: () => void;
  destroy: () => void;
}

export interface QyinGlassApi {
  version: string;
  configure: (options: Record<string, unknown>) => void;
  refresh: () => void;
  get: (el: Element | null) => QyinGlassHandle | undefined;
  surface: (el: Element, options?: Record<string, unknown>) => QyinGlassHandle;
  button: (el: Element, options?: Record<string, unknown>) => QyinGlassHandle;
  tabs: (el: Element, options?: Record<string, unknown>) => QyinGlassHandle;
  slider: (el: Element, options?: Record<string, unknown>) => QyinGlassHandle;
  switch: (el: Element, options?: Record<string, unknown>) => QyinGlassHandle;
  destroy: () => void;
}

declare global {
  interface Window {
    QyinGlass?: QyinGlassApi;
  }
}

function getGlass(): QyinGlassApi | null {
  if (typeof window === 'undefined') return null;
  return window.QyinGlass ?? null;
}

/**
 * Calibrated Qyin Liquid Glass 3.0.1 surface presets:
 * Floating glass must stay crystalline and see-through so behind content remains gently perceptible.
 */
export function makeFloatingBarGlassOpts(tone: GlassTone): Record<string, unknown> {
  return {
    material: 0.34,
    frost: 0.9,
    opacity: tone === 'light' ? 0.62 : 0.72,
    reflection: 'soft',
    shine: 0.92,
    glint: true,
    theme: tone,
    darkInk: tone === 'light',
  };
}

export function makeFloatingDialogGlassOpts(tone: GlassTone): Record<string, unknown> {
  return {
    material: 0.44,
    frost: 0.96,
    opacity: tone === 'light' ? 0.72 : 0.82,
    reflection: 'soft',
    shine: 0.86,
    glint: true,
    theme: tone,
    darkInk: tone === 'light',
  };
}

export function makeChromePopoverGlassOpts(tone: GlassTone): Record<string, unknown> {
  return {
    material: 0.48,
    frost: 1.0,
    opacity: tone === 'light' ? 0.78 : 0.88,
    reflection: 'soft',
    shine: 0.84,
    glint: false,
    theme: tone,
    darkInk: tone === 'light',
  };
}

/**
 * Configure global Qyin Liquid Glass 3.0.1 defaults for translucent editorial clarity.
 * Refreshes on the next animation frame after root theme attributes settle so QyinGlass.tabs
 * never captures stale pre-theme ink colors.
 */
export function configureQyinGlassTheme(isDark: boolean): void {
  const glass = getGlass();
  if (!glass) return;
  glass.configure({
    reflection: 'soft',
    theme: isDark ? 'dark' : 'light',
    quality: 'auto',
    dark: { opacity: 0.86, reflection: 'soft' },
    light: { opacity: 0.72, reflection: 'soft' },
    components: {
      tabs: {
        reflection: 'soft',
        tabMode: 'smooth',
        tabIconScale: 1.12,
        tabTextScale: 1.04,
        inset: 3,
      },
      surface: {
        material: 0.38,
        frost: 0.92,
        reflection: 'soft',
        shine: 0.9,
        glint: true,
      },
      button: {
        reflection: 'soft',
        contentMotion: 'subtle',
      },
    },
  });
  glass.refresh();
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      getGlass()?.refresh();
    });
  }
}

export function refreshQyinGlass(): void {
  const glass = getGlass();
  if (!glass) return;
  glass.refresh();
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      getGlass()?.refresh();
    });
  }
}

export function useGlassSurface<T extends HTMLElement>(
  options: Record<string, unknown>,
  enabled = true
) {
  const ref = useRef<T | null>(null);
  const handleRef = useRef<QyinGlassHandle | null>(null);
  const optsJson = JSON.stringify(options);

  useLayoutEffect(() => {
    const el = ref.current;
    const glass = getGlass();
    if (!enabled || !el || !glass) return;
    try {
      const handle = glass.surface(el, JSON.parse(optsJson));
      handleRef.current = handle;
      return () => {
        handle.destroy();
        if (handleRef.current === handle) handleRef.current = null;
      };
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (handleRef.current) {
      try {
        handleRef.current.update(JSON.parse(optsJson));
      } catch {
        // ignore transient update error
      }
    }
  }, [optsJson]);

  return ref;
}

export function useGlassButton<T extends HTMLElement>(
  options: Record<string, unknown> = {},
  enabled = true
) {
  const ref = useRef<T | null>(null);
  const handleRef = useRef<QyinGlassHandle | null>(null);
  const optsJson = JSON.stringify(options);

  useLayoutEffect(() => {
    const el = ref.current;
    const glass = getGlass();
    if (!enabled || !el || !glass) return;
    try {
      const handle = glass.button(el, JSON.parse(optsJson));
      handleRef.current = handle;
      return () => {
        handle.destroy();
        if (handleRef.current === handle) handleRef.current = null;
      };
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (handleRef.current) {
      try {
        handleRef.current.update(JSON.parse(optsJson));
      } catch {
        // ignore
      }
    }
  }, [optsJson]);

  return ref;
}

export function useGlassTabs<T extends HTMLElement>(
  activeKey: string,
  options: Record<string, unknown> = {},
  enabled = true
) {
  const ref = useRef<T | null>(null);
  const handleRef = useRef<QyinGlassHandle | null>(null);
  const optsJson = JSON.stringify(options);

  useLayoutEffect(() => {
    const el = ref.current;
    const glass = getGlass();
    if (!enabled || !el || !glass) return;
    try {
      const handle = glass.tabs(el, JSON.parse(optsJson));
      handleRef.current = handle;
      return () => {
        handle.destroy();
        if (handleRef.current === handle) handleRef.current = null;
      };
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (handleRef.current) {
      try {
        handleRef.current.update(JSON.parse(optsJson));
        handleRef.current.sync?.();
      } catch {
        // ignore
      }
    }
  }, [optsJson]);

  useLayoutEffect(() => {
    if (handleRef.current?.sync) {
      handleRef.current.sync();
    }
  }, [activeKey]);

  return ref;
}

export function useGlassSlider(
  value: number,
  options: Record<string, unknown> = {},
  enabled = true
) {
  const ref = useRef<HTMLInputElement | null>(null);
  const handleRef = useRef<QyinGlassHandle | null>(null);
  const optsJson = JSON.stringify(options);

  useLayoutEffect(() => {
    const el = ref.current;
    const glass = getGlass();
    if (!enabled || !el || !el.parentNode || !glass) return;
    try {
      const handle = glass.slider(el, JSON.parse(optsJson));
      handleRef.current = handle;
      return () => {
        handle.destroy();
        if (handleRef.current === handle) handleRef.current = null;
      };
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (handleRef.current) {
      try {
        handleRef.current.update(JSON.parse(optsJson));
      } catch {
        // ignore
      }
    }
  }, [optsJson]);

  useLayoutEffect(() => {
    if (handleRef.current?.sync) {
      handleRef.current.sync();
    }
  }, [value]);

  return ref;
}

export function useGlassSwitch(
  checked: boolean,
  options: Record<string, unknown> = {},
  enabled = true
) {
  const ref = useRef<HTMLInputElement | null>(null);
  const handleRef = useRef<QyinGlassHandle | null>(null);
  const optsJson = JSON.stringify(options);

  useLayoutEffect(() => {
    const el = ref.current;
    const glass = getGlass();
    if (!enabled || !el || !el.parentNode || !glass) return;
    try {
      const handle = glass.switch(el, JSON.parse(optsJson));
      handleRef.current = handle;
      return () => {
        handle.destroy();
        if (handleRef.current === handle) handleRef.current = null;
      };
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (handleRef.current) {
      try {
        handleRef.current.update(JSON.parse(optsJson));
      } catch {
        // ignore
      }
    }
  }, [optsJson]);

  useLayoutEffect(() => {
    if (handleRef.current?.sync) {
      handleRef.current.sync();
    }
  }, [checked]);

  return ref;
}
