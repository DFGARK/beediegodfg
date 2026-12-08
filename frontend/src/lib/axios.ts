import axios from 'axios';

const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1',
});

// Si el servidor dice que la sesion ya no es valida (vencida, usuario desactivado), se cierra la
// sesion local y se vuelve al login. El propio intento de login no cuenta.
api.interceptors.response.use(
  (r) => r,
  (error) => {
    const url: string = error?.config?.url || '';
    if (error?.response?.status === 401 && !url.includes('/auth/login') && typeof window !== 'undefined') {
      try { window.localStorage.removeItem('beehive-auth'); } catch { /* sin almacenamiento */ }
      if (!window.location.pathname.startsWith('/login')) window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export default api;
