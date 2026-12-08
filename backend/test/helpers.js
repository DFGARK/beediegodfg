// Utilidades de prueba. Usan solo el test runner integrado de Node (node:test),
// sin dependencias nuevas. No requieren base de datos: Prisma se sustituye por un doble.
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-solo-para-pruebas';

// Usuarios "existentes" para las pruebas: token() registra el usuario y el doble de Prisma lo
// devuelve en user.findUnique (el middleware auth consulta la BD). Un test puede sobrescribirlo
// con su propio respondedor 'user.findUnique'.
const userStore = new Map();

function fakeRes() {
  const res = {
    statusCode: 200, body: undefined, headers: {},
    status(c) { res.statusCode = c; return res; },
    json(b) { res.body = b; return res; },
    setHeader(k, v) { res.headers[k] = v; },
  };
  return res;
}

/**
 * Doble de Prisma que registra cada llamada. `responders` asigna una respuesta por
 * 'modelo.metodo' (valor fijo o funcion de los argumentos). Sin respondedor devuelve null.
 */
function recordingPrisma(responders = {}) {
  const calls = [];
  const own = {
    calls,
    called: (name) => calls.filter(c => `${c.model}.${c.method}` === name),
  };
  const model = (modelName) => new Proxy({}, {
    get: (__, method) => async (args) => {
      calls.push({ model: modelName, method, args });
      const key = `${modelName}.${method}`;
      let r = responders[key];
      if (r === undefined && key === 'user.findUnique') {
        const u = userStore.get(args?.where?.id);
        return u ? { isActive: true, ...u } : null;
      }
      return typeof r === 'function' ? r(args) : (r === undefined ? null : r);
    },
  });
  // $transaction: forma de arreglo (operaciones ya iniciadas) o de funcion interactiva.
  own.$transaction = async (arg) => (Array.isArray(arg) ? Promise.all(arg) : arg(proxy));
  // `calls` y `called` son del doble; cualquier otro nombre se trata como un modelo de Prisma.
  const proxy = new Proxy({}, { get: (_, prop) => (prop in own ? own[prop] : model(prop)) });
  return proxy;
}

// Debe llamarse ANTES de cargar controladores o rutas.
function stubPrisma(fake) {
  const p = require.resolve('../src/lib/prisma');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: fake };
}

const token = (user) => {
  if (user && user.id) userStore.set(user.id, user);
  return jwt.sign(user, process.env.JWT_SECRET, { expiresIn: '1h' });
};

async function startApp(mounts, io) {
  const app = express();
  app.use(express.json());
  if (io) app.set('io', io);
  for (const [path, router] of Object.entries(mounts)) app.use(path, router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, close: () => new Promise(r => server.close(r)) };
}

async function call(base, method, path, { user, body, headers } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(user ? { authorization: `Bearer ${token(user)}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

module.exports = { userStore, fakeRes, recordingPrisma, stubPrisma, token, startApp, call };
