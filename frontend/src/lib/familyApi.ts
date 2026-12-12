import axios from 'axios';
import { useFamilyStore } from '@/store/familyStore';

// Cliente HTTP del portal de padres: solo habla con /api/v1/family y usa el token del encargado.
const familyApi = axios.create({
  baseURL: `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1'}/family`,
  headers: { 'Content-Type': 'application/json' },
});

familyApi.interceptors.request.use((config) => {
  const token = useFamilyStore.getState().token;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

familyApi.interceptors.response.use(
  (r) => r,
  (error) => {
    const code = error.response?.data?.code;
    if (typeof window !== 'undefined' && error.response?.status === 401 && ['REVOKED', 'BAD_SESSION', 'NO_SESSION'].includes(code)) {
      useFamilyStore.getState().logout();
      if (!window.location.pathname.startsWith('/family/login')) window.location.href = `/family/login${code === 'REVOKED' ? '?revoked=1' : ''}`;
    }
    return Promise.reject(error);
  },
);

export const familyError = (e: unknown, fallback: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

export async function familyDownload(path: string, params: Record<string, string>) {
  const r = await familyApi.get(path, { params, responseType: 'blob' });
  const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] || 'ATTENDVO_Family.xlsx';
  const url = URL.createObjectURL(r.data as Blob);
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  // Safari y algunos Android cancelan la descarga si el enlace se libera en el mismo instante
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default familyApi;
