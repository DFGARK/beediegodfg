// Nombres de archivo descriptivos: ATTENDVO_<Tipo>_<Grado>_<Seccion>_<Periodo>.xlsx
// Solo caracteres seguros (sin tildes, espacios ni simbolos) para que funcionen en cualquier sistema.

function safe(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_').replace(/^_|_$/g, '');
}

const TYPE_LABEL = { daily: 'Diario', weekly: 'Semanal', monthly: 'Mensual', range: 'Personalizado' };

// Parte "grado + seccion" segun el filtro (null = todos).
function scopeLabel(grade, section) {
  if (grade && section) return `${safe(grade)}_Seccion_${safe(section)}`;
  if (grade) return `${safe(grade)}_Todas_Secciones`;
  if (section) return `Todos_Grados_Seccion_${safe(section)}`;
  return 'Todos_Grados';
}

// Periodo legible: dia, mes (AAAA-MM) o "desde_al_hasta".
function periodLabel(type, from, to) {
  const f = from.toISOString().slice(0, 10);
  const t = to.toISOString().slice(0, 10);
  if (type === 'daily') return f;
  if (type === 'monthly') return f.slice(0, 7);
  return `${f}_al_${t}`;
}

function reportFileName({ type, grade, section, from, to, ext = 'xlsx' }) {
  return `ATTENDVO_${TYPE_LABEL[type]}_${scopeLabel(grade, section)}_${periodLabel(type, from, to)}.${ext}`;
}

function studentFileName({ student, from, to }) {
  const who = safe(`${student.studentCode}_${student.lastName}_${student.firstName}`);
  return `ATTENDVO_Estudiante_${who}_${periodLabel('range', from, to)}.xlsx`;
}

// Nombre elegido por el usuario: se limpia (sin tildes ni caracteres invalidos), se quita cualquier
// extension escrita y se fuerza la correcta. Devuelve null si no queda nada usable (se usa el automatico).
function customFileName(input, ext = 'xlsx') {
  if (typeof input !== 'string') return null;
  const base = safe(input.trim().replace(/\.(xlsx|xls|zip|csv)$/i, '')).slice(0, 120).replace(/^[._-]+|[._-]+$/g, '');
  return base ? `${base}.${ext}` : null;
}

// Respaldos semanales: ATTENDVO_Respaldo_Semanal_<lunes>_al_<domingo>.<ext>
function backupFileName({ kind = 'Semanal', from, to, ext = 'zip' }) {
  return `ATTENDVO_Respaldo_${safe(kind)}_${periodLabel('range', from, to)}.${ext}`;
}

// Nombre de hoja de Excel: max 31 caracteres, sin []:*?/\ y unico dentro del libro.
function sheetName(base, used) {
  let name = String(base).replace(/[\[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Hoja';
  let n = 2;
  const root = name;
  while (used.has(name.toLowerCase())) name = `${root.slice(0, 28)} ${n++}`;
  used.add(name.toLowerCase());
  return name;
}

module.exports = { customFileName, safe, scopeLabel, periodLabel, reportFileName, studentFileName, backupFileName, sheetName, TYPE_LABEL };
