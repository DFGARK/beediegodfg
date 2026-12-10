'use client';
import { useCallback, useEffect, useState } from 'react';
import { LogIn, FileText, CheckCircle2, XCircle, HelpCircle } from 'lucide-react';
import familyApi from '@/lib/familyApi';
import { useFamilyStore } from '@/store/familyStore';

interface N { id: string; event: string; title: string; body: string; studentId: string | null; createdAt: string; readAt: string | null }
const ICON: Record<string, typeof LogIn> = { CHECK_IN: LogIn, EXCUSE_RECEIVED: FileText, EXCUSE_APPROVED: CheckCircle2, EXCUSE_REJECTED: XCircle, EXCUSE_NEEDS_INFO: HelpCircle };
const when = (s: string) => {
  const d = new Date(s); const diff = (Date.now() - d.getTime()) / 60000;
  if (diff < 60) return `hace ${Math.max(1, Math.round(diff))} min`;
  if (diff < 1440) return `hace ${Math.round(diff / 60)} h`;
  return d.toLocaleDateString('es-GT', { day: 'numeric', month: 'short' });
};

export default function FamilyNotifications() {
  const setUnread = useFamilyStore(s => s.setUnread);
  const [list, setList] = useState<N[] | null>(null);
  const load = useCallback(() => familyApi.get<N[]>('/notifications').then(r => setList(r.data)).catch(() => setList([])), []);
  useEffect(() => { load(); }, [load]);
  const readAll = async () => { await familyApi.post('/notifications/read-all').catch(() => {}); setUnread(0); load(); };
  const unread = (list || []).filter(n => !n.readAt).length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Avisos</h1>
        {unread > 0 && <button onClick={readAll} className="text-sm underline decoration-dotted text-gray-600">Marcar todo como leído</button>}
      </div>
      {list === null && <div className="h-24 rounded-3xl bg-white border border-gray-100 animate-pulse" />}
      {list && list.length === 0 && <p className="text-sm text-gray-500 text-center py-10">No tienes avisos todavía.</p>}
      <ul className="space-y-2">
        {(list || []).map(n => {
          const Icon = ICON[n.event] || LogIn;
          return (
            <li key={n.id} className={`flex gap-3 rounded-3xl border p-4 ${n.readAt ? 'bg-white border-gray-100' : 'bg-[#FFFBEA] border-[#F5C400]/40'}`}>
              <span className="w-10 h-10 shrink-0 rounded-2xl bg-white border border-gray-100 flex items-center justify-center"><Icon size={19} /></span>
              <div className="min-w-0">
                <p className="text-xs text-gray-500">{n.title} · {when(n.createdAt)}</p>
                <p className="text-sm text-gray-900">{n.body}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
