import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// Sesion de ATTENDVO Family. Separada de la del personal (otra clave y otro token).
export interface FamilyChild { id: string; firstName: string; lastName: string; grade: { name: string; section: string } | null }
export interface FamilyGuardian {
  id: string; email: string; firstName: string; lastName?: string | null; phone?: string | null; isDemo?: boolean;
  preferences: { push: boolean; email: boolean; whatsapp: boolean; whatsappConsent: boolean; phoneVerified?: boolean };
}
interface FamilyState {
  token: string | null;
  guardian: FamilyGuardian | null;
  children: FamilyChild[];
  childId: string | null;
  unread: number;
  setSession: (token: string, guardian: FamilyGuardian) => void;
  setMe: (guardian: FamilyGuardian, children: FamilyChild[], unread: number) => void;
  setChild: (id: string) => void;
  setUnread: (n: number) => void;
  logout: () => void;
}
export const useFamilyStore = create<FamilyState>()(
  persist(
    (set) => ({
      token: null, guardian: null, children: [], childId: null, unread: 0,
      setSession: (token, guardian) => set({ token, guardian }),
      setMe: (guardian, children, unread) => set(s => ({ guardian, children, unread, childId: children.some(c => c.id === s.childId) ? s.childId : children[0]?.id || null })),
      setChild: (childId) => set({ childId }),
      setUnread: (unread) => set({ unread }),
      logout: () => set({ token: null, guardian: null, children: [], childId: null, unread: 0 }),
    }),
    { name: 'attendvo-family-auth', partialize: (s) => ({ token: s.token, guardian: s.guardian, childId: s.childId }) },
  ),
);
