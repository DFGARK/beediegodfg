const jwt = require('jsonwebtoken');
const prisma = require('./prisma');

// Cada colegio tiene su propia sala: los eventos en vivo solo llegan a su personal.
const schoolRoom = (schoolId) => `school:${schoolId}`;

// Solo se conecta quien presenta un JWT valido en el handshake (auth.token).
// Antes cualquier cliente, incluso sin sesion, recibia todos los eventos con datos de estudiantes.
const authenticateSocket = async (socket, next) => {
  const token = socket.handshake?.auth?.token;
  if (!token) return next(new Error('unauthorized'));
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    // Igual que en HTTP: el usuario debe seguir activo y el colegio/rol son los de la BD.
    const user = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { id: true, role: true, schoolId: true, isActive: true },
    });
    if (!user || !user.isActive) return next(new Error('unauthorized'));
    socket.user = { id: user.id, role: user.role, schoolId: user.schoolId };
    next();
  } catch {
    next(new Error('unauthorized'));
  }
};

const initSocket = (io) => {
  io.use(authenticateSocket);
  io.on('connection', (socket) => {
    socket.join(schoolRoom(socket.user.schoolId));
    console.log('Cliente conectado:', socket.id);
    socket.on('disconnect', () => console.log('Cliente desconectado:', socket.id));
  });
};

module.exports = { initSocket, authenticateSocket, schoolRoom };
