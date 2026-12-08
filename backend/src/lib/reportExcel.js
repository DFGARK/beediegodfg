const ExcelJS = require('exceljs');
const { schoolParts } = require('./time');
const { sheetName, TYPE_LABEL } = require('./reportNames');

const YELLOW = 'FFF5C400';
const BLACK = 'FF000000';
const WHITE = 'FFFFFFFF';
const CODE_FILL = { P: 'FFE6F4EA', T: 'FFFFF9E6', A: 'FFFCE4E4', E: 'FFE8F0FE', '-': 'FFEEEEEE' };
const CODE_LABEL = { P: 'Presente', T: 'Tarde', A: 'Ausente', E: 'Excusado', '-': 'Sin clases' };
const STATUS_LABEL = { PRESENT: 'Presente', LATE: 'Tarde', ABSENT: 'Ausente', EXCUSED: 'Excusado' };
const FILL = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const BORDER = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

const generatedAt = () => {
  const p = schoolParts();
  const z = (n) => String(n).padStart(2, '0');
  return `${z(p.day)}/${z(p.month)}/${p.year} ${z(p.hour)}:${z(p.minute)}`;
};

function banner(sheet, cols, lines) {
  lines.forEach((text, i) => {
    sheet.mergeCells(i + 1, 1, i + 1, cols);
    const c = sheet.getCell(i + 1, 1);
    c.value = text;
    if (i === 0) {
      c.font = { bold: true, size: 14, color: { argb: BLACK } };
      c.fill = FILL(YELLOW);
      sheet.getRow(1).height = 28;
    } else {
      c.font = { bold: i === 1, size: 10 };
    }
    c.alignment = { horizontal: i === 0 ? 'center' : 'left', vertical: 'middle' };
  });
}

function headerRow(sheet, values) {
  const row = sheet.addRow(values);
  row.eachCell(c => {
    c.fill = FILL(BLACK);
    c.font = { bold: true, color: { argb: WHITE }, size: 10 };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = BORDER;
  });
  row.height = 20;
  return row;
}

/**
 * Agrega una hoja con el reporte de UN grupo de filas. `scope` indica que grado/seccion aparecen
 * en el encabezado (los del filtro, o los del grupo en las hojas por grado y seccion).
 */
function addReportSheet(workbook, used, ctx, scope, rows, stats) {
  const { school, q, days, period } = ctx;
  const daily = days.length === 1;
  const ws = workbook.addWorksheet(sheetName(scope.sheet || `${scope.grade || 'Todos'} ${scope.section || ''}`, used));
  const fixed = ['#', 'Codigo', 'Nombre Completo', 'Grado', 'Seccion'];
  const tail = daily ? ['Estado', 'Hora Entrada'] : [];
  const cols = fixed.length + (daily ? tail.length : days.length + 5);

  banner(ws, cols, [
    `${school.name} — Reporte ${TYPE_LABEL[q.type]} de Asistencia`,
    `Periodo: ${period}`,
    `Grado: ${scope.grade || 'Todos los grados'}   ·   Seccion: ${scope.section || 'Todas las secciones'}`,
    `Estado: ${q.status ? STATUS_LABEL[q.status] + ' (estudiantes con al menos un dia en ese estado)' : 'Todos'}   ·   Estudiantes: ${stats.students}   ·   Generado: ${generatedAt()}` +
      (ctx.skippedDays && ctx.skippedDays.length ? `   ·   Dias sin registros omitidos: ${ctx.skippedDays.length}` : ''),
    ...(ctx.calendarNotes && ctx.calendarNotes.length ? [`Calendario escolar (dias que no cuentan): ${ctx.calendarNotes.slice(0, 6).join('  |  ')}${ctx.calendarNotes.length > 6 ? `  |  y ${ctx.calendarNotes.length - 6} mas` : ''}`] : []),
  ]);
  ws.addRow([]);

  if (daily) headerRow(ws, [...fixed, ...tail]);
  else headerRow(ws, [...fixed, ...days.map(d => d.getUTCDate()), 'P', 'T', 'A', 'E', '%']);
  const headerIndex = ws.rowCount;

  rows.forEach((r, i) => {
    const lead = [i + 1, r.studentCode, r.name, r.grade, r.section];
    let row;
    if (daily) {
      row = ws.addRow([...lead, CODE_LABEL[r.cells[0]], r.time || '—']);
      row.getCell(6).fill = FILL(CODE_FILL[r.cells[0]]);
      row.getCell(6).alignment = { horizontal: 'center' };
    } else {
      row = ws.addRow([...lead, ...r.cells, r.counts.P, r.counts.T, r.counts.A, r.counts.E, r.rate === null ? '—' : `${r.rate}%`]);
      r.cells.forEach((code, k) => {
        const cell = row.getCell(fixed.length + 1 + k);
        cell.fill = FILL(CODE_FILL[code]);
        cell.alignment = { horizontal: 'center' };
      });
    }
  });

  ws.addRow([]);
  const total = ws.addRow([`Total estudiantes: ${stats.students}   ·   Presentes: ${stats.present}   ·   Tarde: ${stats.late}   ·   Ausentes: ${stats.absent}   ·   Excusados: ${stats.excused}   ·   Asistencia: ${stats.rate === null ? '—' : stats.rate + '%'}`]);
  ws.mergeCells(total.number, 1, total.number, cols);
  total.font = { bold: true };

  ws.getColumn(1).width = 5;
  ws.getColumn(2).width = 13;
  ws.getColumn(3).width = 32;
  ws.getColumn(4).width = 14;
  ws.getColumn(5).width = 10;
  if (daily) { ws.getColumn(6).width = 14; ws.getColumn(7).width = 14; }
  else {
    for (let i = 6; i < 6 + days.length; i++) ws.getColumn(i).width = 4;
    for (let i = 6 + days.length; i <= cols; i++) ws.getColumn(i).width = 6;
  }
  ws.views = [{ state: 'frozen', xSplit: 3, ySplit: headerIndex }];
  return ws;
}

// Hoja "Resumen" con una linea por grado y seccion (libro con hojas separadas).
function addSummarySheet(workbook, used, ctx, groups, stats) {
  const { school, q, period } = ctx;
  const ws = workbook.addWorksheet(sheetName('Resumen', used));
  banner(ws, 8, [
    `${school.name} — Reporte ${TYPE_LABEL[q.type]} de Asistencia`,
    `Periodo: ${period}`,
    `Grado: ${q.grade || 'Todos los grados'}   ·   Seccion: ${q.section || 'Todas las secciones'}`,
    `Generado: ${generatedAt()}`,
  ]);
  ws.addRow([]);
  headerRow(ws, ['Grado', 'Seccion', 'Estudiantes', 'Presentes', 'Tarde', 'Ausentes', 'Excusados', '% Asistencia']);
  for (const g of groups) {
    ws.addRow([g.grade, g.section, g.stats.students, g.stats.present, g.stats.late, g.stats.absent, g.stats.excused, g.stats.rate === null ? '—' : `${g.stats.rate}%`]);
  }
  const t = ws.addRow(['TOTAL', '', stats.students, stats.present, stats.late, stats.absent, stats.excused, stats.rate === null ? '—' : `${stats.rate}%`]);
  t.font = { bold: true };
  [14, 10, 13, 12, 10, 12, 12, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return ws;
}

const newWorkbook = () => { const wb = new ExcelJS.Workbook(); wb.creator = 'ATTENDVO'; return wb; };

module.exports = { addReportSheet, addSummarySheet, newWorkbook, banner, headerRow, FILL, CODE_FILL, STATUS_LABEL, generatedAt };
