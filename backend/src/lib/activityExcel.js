// Excel de actividades/registros masivos y del calendario escolar. Misma identidad visual y
// convenciones de nombre que los reportes de asistencia.
const { newWorkbook, banner, headerRow, FILL, CODE_FILL, STATUS_LABEL, generatedAt } = require('./reportExcel');
const { safe } = require('./reportNames');
const { TYPE_LABEL: DAY_TYPE } = require('./calendarRules');
const { SOURCE_LABEL } = require('./source');

const KIND_FILE = { VOLUNTEERING: 'Voluntariado', EXCURSION: 'Excursion', SPORTS: 'Actividad_Deportiva', INSTITUTIONAL: 'Actividad_Institucional', VIRTUAL: 'Clases_Virtuales', CUSTOM: 'Actividad' };
const STATUS_FILE = { PRESENT: 'Presentes', ABSENT: 'Ausentes', EXCUSED: 'Justificados', LATE: 'Tardanzas' };
const CODE = { PRESENT: 'P', LATE: 'T', ABSENT: 'A', EXCUSED: 'E' };

// Grado + seccion para actividades: "Todos_Grados_Todas_Secciones", "11mo_HS_Seccion_A", ...
function activityScopeLabel(grade, section) {
  if (grade && section) return `${safe(grade)}_Seccion_${safe(section)}`;
  if (grade) return `${safe(grade)}_Todas_Secciones`;
  if (section) return `Todos_Grados_Seccion_${safe(section)}`;
  return 'Todos_Grados_Todas_Secciones';
}

function activityFileName({ type, status, grade, section, date }) {
  const kind = KIND_FILE[type] || 'Registro_Masivo';
  return `ATTENDVO_${kind}${status ? '_' + STATUS_FILE[status] : ''}_${activityScopeLabel(grade, section)}_${date}.xlsx`;
}

const calendarFileName = (year) => `ATTENDVO_Calendario_Escolar_${year}.xlsx`;
const historyFileName = (from, to) => `ATTENDVO_Historial_Actividades_${from}_al_${to}.xlsx`;

const countsOf = (rows) => {
  const c = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 };
  rows.forEach(r => { c[r.status]++; });
  const attended = c.PRESENT + c.LATE, base = rows.length - c.EXCUSED;
  return { ...c, total: rows.length, rate: base > 0 ? Math.round((attended / base) * 1000) / 10 : null };
};

/** Libro de un registro masivo: hoja de participantes (con los filtros aplicados) + resumen. */
async function batchWorkbook({ school, batch, activity, rows, all, filters }) {
  const wb = newWorkbook();
  const c = countsOf(rows), cAll = countsOf(all);
  const dateText = batch.date.toISOString().slice(0, 10);
  const target = activity && activity.separateAttendance ? 'Asistencia a actividad (no es asistencia escolar oficial)' : 'Asistencia escolar oficial';

  const ws = wb.addWorksheet('Participantes');
  banner(ws, 7, [
    `${school.name} — ${activity ? activity.name : batch.name}`,
    `Fecha: ${dateText}   ·   ${target}   ·   Estado del registro: ${{ DRAFT: 'Borrador', CONFIRMED: 'Confirmado', REVERTED: 'Revertido' }[batch.status]}`,
    `Grado: ${filters.grade || 'Todos los grados'}   ·   Seccion: ${filters.section || 'Todas las secciones'}   ·   Estado: ${filters.status ? STATUS_LABEL[filters.status] : 'Todos'}`,
    `Participantes mostrados: ${rows.length}   ·   Generado: ${generatedAt()}`,
  ]);
  ws.addRow([]);
  headerRow(ws, ['#', 'Codigo', 'Nombre Completo', 'Grado', 'Seccion', 'Estado', 'Origen']);
  rows.forEach((r, i) => {
    const row = ws.addRow([i + 1, r.student.studentCode, `${r.student.lastName}, ${r.student.firstName}`, r.student.grade.name, r.student.grade.section, STATUS_LABEL[r.status], SOURCE_LABEL[r.source] || 'Masivo']);
    row.getCell(6).fill = FILL(CODE_FILL[CODE[r.status]]);
    row.getCell(6).alignment = { horizontal: 'center' };
  });
  [6, 12, 34, 14, 10, 14, 22].forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  const sm = wb.addWorksheet('Resumen');
  banner(sm, 3, [`${school.name} — Resumen del registro`, `${activity ? activity.name : batch.name} · ${dateText}`, target]);
  sm.addRow([]);
  headerRow(sm, ['Concepto', 'Cantidad', '']);
  [['Participantes registrados', cAll.total], ['Presentes', cAll.PRESENT], ['Tardanzas', cAll.LATE], ['Ausentes', cAll.ABSENT], ['Justificados', cAll.EXCUSED],
    ['Asistencia (justificados no cuentan)', cAll.rate === null ? '—' : `${cAll.rate}%`]].forEach(r => sm.addRow(r));
  if (batch.reason) sm.addRow(['Motivo / observaciones', batch.reason]);
  if (batch.status !== 'DRAFT') sm.addRow(['Confirmado por', batch.confirmedBy || '—']);
  if (batch.status === 'REVERTED') sm.addRow(['Revertido', `${batch.revertedBy || ''}: ${batch.revertReason || ''}`]);
  sm.getColumn(1).width = 38; sm.getColumn(2).width = 40;
  return wb;
}

/** Historial de registros masivos / actividades en un periodo. */
function historyWorkbook({ school, from, to, batches }) {
  const wb = newWorkbook();
  const ws = wb.addWorksheet('Historial');
  banner(ws, 9, [`${school.name} — Historial de actividades y registros masivos`, `Periodo: ${from} al ${to}`, `Registros: ${batches.length}   ·   Generado: ${generatedAt()}`]);
  ws.addRow([]);
  headerRow(ws, ['Fecha', 'Nombre', 'Actividad', 'Tipo de registro', 'Estado', 'Presentes', 'Ausentes', 'Justificados', 'Confirmado por']);
  batches.forEach(b => ws.addRow([
    b.date.toISOString().slice(0, 10), b.name, b.activityName || '—', b.target === 'ACTIVITY' ? 'Actividad' : 'Escolar oficial',
    { DRAFT: 'Borrador', CONFIRMED: 'Confirmado', REVERTED: 'Revertido' }[b.status], b.counts.PRESENT + b.counts.LATE, b.counts.ABSENT, b.counts.EXCUSED, b.confirmedBy || '—',
  ]));
  [12, 34, 28, 16, 12, 11, 11, 13, 22].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return wb;
}

const scopeText = (e) => e.scope === 'SCHOOL' ? 'Todo el colegio'
  : e.scope === 'GRADES' ? 'Grados: ' + (e.scopes || []).map(s => s.gradeName).join(', ')
  : e.scope === 'SECTIONS' ? `Secciones: ${(e.scopes || []).length}` : `Estudiantes: ${(e.scopes || []).length}`;

/** Calendario escolar del anio: una fila por regla. */
function calendarWorkbook({ school, year, items }) {
  const wb = newWorkbook();
  const ws = wb.addWorksheet(`Calendario ${year}`);
  banner(ws, 11, [`${school.name} — Calendario escolar ${year}`, `Reglas y excepciones registradas: ${items.length}   ·   Generado: ${generatedAt()}`, 'Cuenta asistencia oficial: "No" = el dia no entra en estadisticas ni genera ausencias.']);
  ws.addRow([]);
  headerRow(ws, ['Desde', 'Hasta', 'Nombre', 'Tipo', 'Alcance', 'Cuenta asistencia oficial', 'Asistencia propia', 'Obligatoria', 'Hora limite', 'Horario', 'Motivo']);
  items.forEach(e => ws.addRow([
    e.dateFrom.toISOString().slice(0, 10), e.dateTo.toISOString().slice(0, 10), e.name, e.type === 'CUSTOM' ? (e.customType || DAY_TYPE.CUSTOM) : DAY_TYPE[e.type], scopeText(e),
    e.countsAttendance ? 'Si' : 'No', e.separateAttendance ? 'Si' : 'No', e.mandatory ? 'Si' : 'No', e.lateTime || '—',
    e.startTime || e.endTime ? `${e.startTime || ''} - ${e.endTime || ''}` : '—', e.reason || '',
  ]));
  [12, 12, 30, 24, 28, 16, 14, 12, 12, 14, 36].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return wb;
}

module.exports = { activityFileName, activityScopeLabel, calendarFileName, historyFileName, batchWorkbook, historyWorkbook, calendarWorkbook, countsOf };
