'use client';
import { useEffect, useRef, useState } from 'react';

// Estado que sobrevive a ir a otra pagina y volver (sessionStorage, por pestana). Sirve para que
// los filtros, la pagina y el desplazamiento de una tabla se conserven al regresar de un perfil.
export function usePersistedState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void, boolean] {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(key);
      if (raw) setValue({ ...initial, ...JSON.parse(raw) });
    } catch { /* sin almacenamiento */ }
    loaded.current = true;
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!loaded.current) return;
    try { window.sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* sin almacenamiento */ }
  }, [key, value]);

  return [value, setValue, ready];
}

// Guarda y restaura la posicion de desplazamiento del contenedor principal.
export function useScrollRestore(key: string, ready: boolean, depKey: unknown) {
  const restored = useRef(false);
  useEffect(() => {
    const el = document.querySelector('main') || document.scrollingElement;
    if (!el) return;
    const save = () => { try { window.sessionStorage.setItem(key, String(el.scrollTop)); } catch { /* */ } };
    el.addEventListener('scroll', save, { passive: true });
    return () => el.removeEventListener('scroll', save);
  }, [key]);
  useEffect(() => {
    if (!ready || restored.current) return;
    const el = document.querySelector('main') || document.scrollingElement;
    const y = Number(window.sessionStorage.getItem(key) || 0);
    if (el && y) { el.scrollTop = y; }
    restored.current = true;
  }, [ready, depKey, key]);
}
