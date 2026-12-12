const JSZip = require('jszip');
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { parseDateParam, schoolDate, schoolParts, formatSchoolTime } = require('../lib/time');
const { loadExceptions, studentCtx, schoolDaysFor, splitByRecords, iso, DAY_MS } = require('../lib/calendar');
const { parseReportQuery, loadReport, groupRows } = require('../lib/reportData');
const { reportFileName, studentFileName, customFileName } = require('../lib/reportNames');
const { addReportSheet, addSummarySheet, newWorkbook, banner, headerRow, FILL, CODE_FILL, STATUS_LABEL, generatedAt } = require('../lib/reportExcel');

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MODES = ['selection', 'workbook', 'zip'];
const MAX_PAGE_SIZE = 200;

const attachment = (res, mime, filename) => {
  res.setHeader('Content-Type', mime);
  // El nombre es ASCII seguro (ver reportNames.safe), asi no hace falta codificarlo.
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
};

// ---------- Vista previa ----------
const previewReport = async (req, res) => {
  try {
    const { q, error } = parseReportQuery(req.query);
    if (error) return res.status(400).json({ error });
    const report = await loadReport(req.user.schoolId, q);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
    const total = report.rows.length;
    // Con muchos dias la matriz de celdas es enorme: solo se envia hasta 31 dias.
    const withCells = report.days.length <= 31;
    const rows = report.rows.slice((page - 1) * pageSize, page * pageSize)
      .map(r => (withCells ? r : { ...r, cells: undefined }));
    res.json({
      school: report.school.name,
      type: q.type,
      period: report.period,
      from: iso(q.from), to: iso(q.to),
      filters: { grade: q.grade, section: q.section, status: q.status },
      days: report.days.map(d => ({ date: iso(d), day: d.getUTCDate() })),
      notSchoolDay: report.notSchoolDay || null,
      // Dias laborables omitidos por no tener ningun registro en el colegio (se informan, nunca se ocultan).
      skippedDays: report.skippedDays,
      // Dias que el calendario excluye (feriados, suspensiones por grado, etc.) dentro del periodo.
      calendarNotes: report.calendarNotes,
      stats: report.stats,
      groups: groupRows(report.rows).map(g => ({ grade: g.grade, section: g.section, students: g.stats.students })),
      fileName: reportFileName({ type: q.type, grade: q.grade, section: q.section, from: q.from, to: q.to }),
      rows, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (err) { serverError(res, err); }
};

// ---------- Descarga ----------
async function exportReport(req, res) {
  try {
    const { q, error } = parseReportQuery(req.query);
    if (error) return res.status(400).json({ error });
    const mode = req.query.mode || 'selection';
    if (!MODES.includes(mode)) return res.status(400).json({ error: 'Modalidad de descarga invalida' });

    const report = await loadReport(req.user.schoolId, q);
    if (report.notSchoolDay) return res.status(422).json({ error: report.notSchoolDay });
    if (!report.rows.length) return res.status(422).json({ error: 'No hay estudiantes que coincidan con los filtros seleccionados' });
    const groups = groupRows(report.rows);
    const name = (grade, section, ext) => reportFileName({ type: q.type, grade, section, from: q.from, to: q.to, ext });

    if (mode === 'selection') {
      const wb = newWorkbook();
      addReportSheet(wb, new Set(), report, { grade: q.grade, section: q.section, sheet: `${q.grade || 'Todos'} ${q.section || ''}` }, report.rows, report.stats);
      attachment(res, XLSX_MIME, customFileName(req.query.fileName, 'xlsx') || name(q.grade, q.section, 'xlsx'));
      return res.end(Buffer.from(await wb.xlsx.writeBuffer()));
    }

    if (mode === 'workbook') {
      const wb = newWorkbook();
      const used = new Set();
      addSummarySheet(wb, used, report, groups, report.stats);
      for (const g of groups) addReportSheet(wb, used, report, { grade: g.grade, section: g.section, sheet: `${g.grade} ${g.section}` }, g.rows, g.stats);
      attachment(res, XLSX_MIME, customFileName(req.query.fileName, 'xlsx') || name(q.grade, q.section, 'xlsx'));
      return res.end(Buffer.from(await wb.xlsx.writeBuffer()));
    }

    // zip: un Excel por grado y seccion
    const zip = new JSZip();
    for (const g of groups) {
      const wb = newWorkbook();
      addReportSheet(wb, new Set(), report, { grade: g.grade, section: g.section, sheet: `${g.grade} ${g.section}` }, g.rows, g.stats);
      zip.file(name(g.grade, g.section, 'xlsx'), await wb.xlsx.writeBuffer());
    }
    attachment(res, 'application/zip', customFileName(req.query.fileName, 'zip') || name(q.grade, q.section, 'zip'));
    return res.end(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  } catch (err) { serverError(res, err); }
}

// ---------- Reporte de un estudiante ----------
async function studentData(req) {
  const student = await prisma.student.findFirst({
    where: { id: req.params.id, schoolId: req.user.schoolId },
    include: { grade: true, school: true },
  });
  if (!student) return { status: 404, error: 'Estudiante no encontrado' };
  const today = schoolDate();
  const from = req.query.from ? parseDateParam(req.query.from) : new Date(Date.UTC(schoolParts().year, 0, 1));
  const to = req.query.to ? parseDateParam(req.query.to) : today;
  if (!from || !to) return { status: 400, error: 'Fecha invalida (usa AAAA-MM-DD)' };
  if (to < from) return { status: 400, error: 'El rango de fechas es invalido' };
  if ((to - from) / DAY_MS + 1 > 366) return { status: 400, error: 'El rango no puede superar 366 dias' };

  const exceptions = await loadExceptions(student.schoolId, from, to);
  const { kept: days, skipped } = await splitByRecords(student.schoolId, schoolDaysFor(studentCtx(student), from, to, exceptions));
  const [attendances, excuses] = await Promise.all([
    prisma.attendance.findMany({ where: { studentId: student.id, date: { gte: from, lte: to } }, include: { reader: { select: { id: true, name: true, location: true } } } }),
    prisma.excuse.findMany({
      where: { studentId: student.id, deletedAt: null, status: 'APPROVED', dateFrom: { lte: to }, dateTo: { gte: from } },
      select: { dateFrom: true, dateTo: true },
    }),
  ]);
  const att = new Map(attendances.map(a => [iso(a.date), a]));
  const ranges = excuses.map(e => [iso(e.dateFrom), iso(e.dateTo)]);
  const counts = { PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 };
  const rows = days.map(d => {
    const key = iso(d);
    const a = att.get(key);
    let status = a ? a.status : 'ABSENT';
    if (status === 'ABSENT' && ranges.some(([f, t]) => key >= f && key <= t)) status = 'EXCUSED';
    counts[status]++;
    return { date: key, status, time: a && a.checkInTime ? formatSchoolTime(a.checkInTime) : null, origin: a ? (a.reader?.name || (a.isManual ? 'Manual' : null)) : null };
  });
  const counted = counts.PRESENT + counts.LATE + counts.ABSENT;
  return { student, from, to, rows, counts, skippedDays: skipped.map(iso), rate: counted ? Math.round(((counts.PRESENT + counts.LATE) / counted) * 100) : null };
}

const studentPreview = async (req, res) => {
  try {
    const d = await studentData(req);
    if (d.error) return res.status(d.status).json({ error: d.error });
    res.json({
      student: { id: d.student.id, studentCode: d.student.studentCode, firstName: d.student.firstName, lastName: d.student.lastName, grade: d.student.grade.name, section: d.student.grade.section },
      from: iso(d.from), to: iso(d.to), counts: d.counts, rate: d.rate, rows: d.rows, skippedDays: d.skippedDays,
      fileName: studentFileName({ student: d.student, from: d.from, to: d.to }),
    });
  } catch (err) { serverError(res, err); }
};

const studentReport = async (req, res) => {
  try {
    const d = await studentData(req);
    if (d.error) return res.status(d.status).json({ error: d.error });
    const { student } = d;
    const wb = newWorkbook();
    const ws = wb.addWorksheet('Historial');
    banner(ws, 5, [
      `${student.school.name} — Historial de Asistencia`,
      `Estudiante: ${student.lastName}, ${student.firstName}   ·   Codigo: ${student.studentCode}`,
      `Grado: ${student.grade.name}   ·   Seccion: ${student.grade.section}`,
      `Periodo: ${iso(d.from)} al ${iso(d.to)}   ·   Dias escolares: ${d.rows.length}   ·   Generado: ${generatedAt()}` +
        (d.skippedDays.length ? `   ·   Dias sin registros omitidos: ${d.skippedDays.length}` : ''),
    ]);
    ws.addRow([]);
    headerRow(ws, ['#', 'Fecha', 'Estado', 'Hora Entrada', 'Lector / Origen']);
    const KEY = { PRESENT: 'P', LATE: 'T', ABSENT: 'A', EXCUSED: 'E' };
    d.rows.forEach((r, i) => {
      const row = ws.addRow([i + 1, r.date, STATUS_LABEL[r.status], r.time || '—', r.origin || '—']);
      row.getCell(3).fill = FILL(CODE_FILL[KEY[r.status]]);
      row.getCell(3).alignment = { horizontal: 'center' };
    });
    ws.addRow([]);
    const t = ws.addRow([`Presentes: ${d.counts.PRESENT}   ·   Tarde: ${d.counts.LATE}   ·   Ausentes: ${d.counts.ABSENT}   ·   Excusados: ${d.counts.EXCUSED}   ·   Asistencia: ${d.rate === null ? '—' : d.rate + '%'}`]);
    ws.mergeCells(t.number, 1, t.number, 5);
    t.font = { bold: true };
    [6, 16, 14, 14, 24].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    attachment(res, XLSX_MIME, customFileName(req.query.fileName, 'xlsx') || studentFileName({ student, from: d.from, to: d.to }));
    res.end(Buffer.from(await wb.xlsx.writeBuffer()));
  } catch (err) { serverError(res, err); }
};

// ---------- Rutas anteriores (se conservan; ahora con nombre descriptivo y dias escolares) ----------
const dailyReport = (req, res) => { req.query = { ...req.query, type: 'daily', mode: 'selection' }; return exportReport(req, res); };
const monthlyReport = (req, res) => { req.query = { ...req.query, type: 'monthly', mode: 'selection' }; return exportReport(req, res); };

module.exports = { previewReport, exportReport, studentPreview, studentReport, dailyReport, monthlyReport };
