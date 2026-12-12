'use client';
import { useState } from 'react';
import api from '@/lib/axios';
import Modal from '@/components/ui/Modal';

/** Cambio de la contrasena propia. Pide la actual y la nueva dos veces. */
export default function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const close = () => {
    setCurrent(''); setNext(''); setRepeat(''); setError(''); setDone(false);
    onClose();
  };

  const save = async () => {
    setError('');
    if (next.length < 8) return setError('La nueva contrasena debe tener al menos 8 caracteres');
    if (next !== repeat) return setError('Las contrasenas nuevas no coinciden');
    setSaving(true);
    try {
      await api.put('/auth/password', { currentPassword: current, newPassword: next });
      setDone(true);
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } } };
      setError(err.response?.data?.error || 'No se pudo cambiar la contrasena');
    }
    setSaving(false);
  };

  const input = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-300';

  return (
    <Modal open={open} onClose={close} title="Cambiar mi contrasena" size="sm">
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-gray-700">Listo, tu contrasena se cambio.</p>
          <div className="flex justify-end">
            <button onClick={close} className="px-4 py-2 text-sm bg-black text-white rounded-lg hover:bg-gray-800 transition">Cerrar</button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Contrasena actual</label>
            <input type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} className={input} />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Nueva contrasena (minimo 8)</label>
            <input type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} className={input} />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Repite la nueva contrasena</label>
            <input type="password" autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} className={input} />
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex justify-end gap-3">
            <button onClick={close} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg transition">Cancelar</button>
            <button onClick={save} disabled={saving || !current || !next} className="px-4 py-2 text-sm bg-black text-white rounded-lg hover:bg-gray-800 transition disabled:opacity-50">
              {saving ? 'Guardando...' : 'Cambiar'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
