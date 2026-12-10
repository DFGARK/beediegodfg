// Formato unico de UID RFID: hexadecimal en MAYUSCULAS, sin espacios, ':' , '-' ni '_'.
// El lector puede enviar "40:c6:d8:1c" o "40c6d81c"; la base guarda "40C6D81C". Una tarjeta no debe
// parecer desconocida solo por la forma en que se escribio su UID.
const normalizeUid = (raw) => {
  if (typeof raw !== 'string') return raw;
  const s = raw.trim().replace(/[\s:_-]/g, '').toUpperCase();
  return s;
};
// Valores con los que buscar una tarjeta: tal cual llego y normalizado (por tarjetas guardadas antes
// de normalizar).
const uidCandidates = (raw) => [...new Set([raw, normalizeUid(raw)].filter(Boolean))];

// UID valido: hexadecimal de 4, 7 o 10 bytes (8, 14 o 20 caracteres), ya normalizado.
const isValidUid = (uid) => typeof uid === 'string' && /^(?:[0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/.test(uid);

module.exports = { normalizeUid, uidCandidates, isValidUid };
