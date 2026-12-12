import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '@/store/authStore';

let socket: Socket | null = null;

export const getSocket = (): Socket => {
  if (!socket) {
    socket = io(process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:4000', {
      autoConnect: true,
      reconnection: true,
      // El servidor exige sesion: se envia el token actual en cada (re)conexion.
      auth: (cb) => cb({ token: useAuthStore.getState().token }),
    });
    // Si el servidor rechaza la conexion (por ejemplo, arrancando en Render o con un token que
    // aun no estaba listo) socket.io no reintenta solo: se reintenta cada 10 s mientras haya sesion.
    const s = socket;
    s.on('connect_error', () => {
      if (s.active) return; // socket.io ya esta reintentando
      setTimeout(() => {
        if (socket === s && !s.connected && useAuthStore.getState().token) s.connect();
      }, 10_000);
    });
  }
  return socket;
};

export const disconnectSocket = () => {
  socket?.disconnect();
  socket = null;
};
