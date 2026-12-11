require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { initSocket } = require('./lib/socket');
const { errorHandler, notFound } = require('./lib/errors');

// Sin secreto no hay sesiones seguras: se aborta en vez de arrancar con un valor por defecto.
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  console.error('JWT_SECRET no esta configurado (minimo 16 caracteres). Abortando.');
  process.exit(1);
}

// Soporta múltiples orígenes separados por coma en FRONTEND_URL
const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:3000')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    // Permitir peticiones sin origen: ESP32, Postman, health checks
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    const err = new Error(`Origen no permitido por CORS: ${origin}`);
    err.status = 403;
    err.expose = true;
    callback(err);
  },
  credentials: true,
  // El navegador necesita leer el nombre del archivo de las descargas de reportes.
  exposedHeaders: ['Content-Disposition'],
};

const app = express();
// Render pone un proxy delante: sin esto req.ip seria siempre la IP del proxy y el limite de
// intentos de login bloquearia a todos los usuarios juntos.
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: allowedOrigins, methods: ['GET', 'POST'], credentials: true },
});

app.use(cors(corsOptions));
// Solo el logo del colegio necesita un cuerpo grande; el resto de la API usa un limite pequeno.
app.use('/api/v1/settings/school', express.json({ limit: '4mb' }));
// El Excel de estudiantes viaja en base64 (hasta ~2000 filas).
app.use('/api/v1/students/import', express.json({ limit: '5mb' }));
app.use('/api/v1/guardians/import', express.json({ limit: '5mb' }));
app.use(express.json({ limit: '100kb' }));

initSocket(io);
app.set('io', io);

app.use('/api/v1/auth',       require('./routes/auth'));
app.use('/api/v1/grades',     require('./routes/grades'));
app.use('/api/v1/students',   require('./routes/students'));
app.use('/api/v1/attendance', require('./routes/attendance'));
app.use('/api/v1/excuses',    require('./routes/excuses'));
app.use('/api/v1/readers',    require('./routes/readers'));
app.use('/api/v1/reports',    require('./routes/reports'));
app.use('/api/v1/settings',   require('./routes/settings'));
app.use('/api/v1/calendar',   require('./routes/calendar'));
app.use('/api/v1/bulk-attendance', require('./routes/bulkAttendance'));
app.use('/api/v1/family',     require('./routes/family'));
app.use('/api/v1/guardians',  require('./routes/guardians'));
app.use('/api/v1/backups',    require('./routes/backups'));
// Instalacion inicial: solo responde con la base vacia y el codigo SETUP_TOKEN.
app.use('/api/v1/setup',      require('./routes/setup'));
// Despachador de notificaciones de ATTENDVO Family (sin envios reales hasta autorizarlos).
require('./lib/notify').startDispatcher();
// Respaldo automatico diario cifrado (solo si hay BACKUP_KEY y almacenamiento configurado).
require('./lib/backupService').startBackupScheduler();

app.get('/api/v1/health', (_, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`Servidor Beehive RFID corriendo en puerto ${PORT}`));
