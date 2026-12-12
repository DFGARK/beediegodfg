// Importacion masiva de estudiantes (Excel), plantilla y exportacion.
// El servidor valida todo dos veces: al analizar (vista previa) y al confirmar. Lo que la web envie
// al confirmar se vuelve a revisar contra la base de datos; nunca se confia en la vista previa.
const ExcelJS = require('exceljs');
const prisma = require('../lib/prisma');
const { serverError } = require('../lib/errors');
const { normalizeUid, isValidUid } = require('../lib/uid');
const { actor, writeAudit } = require('../lib/audit');
const { safe, customFileName } = require('../lib/reportNames');
const { schoolParts } = require('../lib/time');
const { parseGradeText, titleCaseName, splitFullName } = require('../lib/colplex');
// Crear grados al importar: mismos roles que administran grados.
const GRADE_CREATORS = ['ADMIN', 'DIRECTOR'];

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_ROWS = 2000;
const HEADERS = ['Codigo', 'Nombre', 'Apellidos', 'Grado', 'Seccion', 'Ciclo escolar', 'ID Colplex', 'UID RFID'];
const FIELDS = ['code', 'firstName', 'lastName', 'grade', 'section', 'year', 'colplexId', 'rfidUid'];

// Texto comparable: sin tildes, minusculas y espacios simples.
const norm = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Encabezados aceptados para cada campo (el archivo puede venir de otra plantilla).
const ALIASES = {
  code: ['codigo', 'codigo del estudiante', 'codigo estudiante', 'codigo institucional', 'carne', 'carnet', 'code', 'studentcode', 'student code'],
  firstName: ['nombre', 'nombres', 'firstname', 'first name'],
  lastName: ['apellido', 'apellidos', 'lastname', 'last name'],
  grade: ['grado', 'grade', 'curso'],
  section: ['seccion', 'section'],
  year: ['ciclo', 'ciclo escolar', 'ano', 'anio', 'year', 'school year'],
  colplexId: ['id colplex', 'colplex', 'identificador colplex', 'colplex id', 'colplexid', 'usuario colplex', 'usuario'],
  rfidUid: ['uid', 'uid rfid', 'rfid', 'tarjeta', 'uid tarjeta', 'rfiduid'],
};
// Columna con el nombre completo "APELLIDOS, NOMBRES" (Excel de Colplex).
const FULLNAME = ['estudiante', 'nombre completo', 'alumno', 'nombre del estudiante', 'nombres y apellidos'];
const REQUIRED = ['code', 'firstName', 'lastName', 'grade', 'section'];
const LABEL = { code: 'Codigo', firstName: 'Nombre', lastName: 'Apellidos', grade: 'Grado', section: 'Seccion' };

const cellText = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return '';
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map(t => t.text).join('');
    if (v.text != null) return String(v.text);
    if (v.result != null) return String(v.result);
    return '';
  }
  return String(v);
};

// Lee la primera hoja del Excel: devuelve { rows } o { error, missing }.
async function parseWorkbook(base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  if (!buf.length) return { error: 'Archivo vacio' };
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { return { error: 'No se pudo leer el archivo. Usa un Excel .xlsx (la plantilla de ATTENDVO).' }; }
  const ws = wb.worksheets[0];
  if (!ws) return { error: 'El archivo no tiene hojas' };
  // Fila de encabezados: la primera de las 10 primeras que tenga Grado y un codigo. Algunos Excel
  // exportados traen arriba el nombre del colegio o la fecha; antes solo se miraba la fila 1.
  const readHeader = (r) => {
    const col = {};
    let fullCol = 0;
    ws.getRow(r).eachCell((cell, n) => {
      const h = norm(cellText(cell.value));
      for (const [f, names] of Object.entries(ALIASES)) if (!col[f] && names.includes(h)) col[f] = n;
      if (!fullCol && FULLNAME.includes(h)) fullCol = n;
    });
    return { col, fullCol };
  };
  let headerRow = 1;
  let { col, fullCol } = readHeader(1);
  for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
    const h = readHeader(r);
    if (h.col.grade && (h.col.code || h.col.colplexId)) { headerRow = r; ({ col, fullCol } = h); break; }
  }
  // Excel de Colplex: nombre completo en una columna, grado y seccion juntos, y el usuario como codigo.
  const useFull = !col.firstName && !col.lastName && fullCol;
  const splitGrade = col.grade && !col.section;
  const codeCol = col.code || col.colplexId;
  const missing = [];
  if (!codeCol) missing.push(LABEL.code);
  if (!useFull && !col.firstName) missing.push(LABEL.firstName);
  if (!useFull && !col.lastName) missing.push(LABEL.lastName);
  if (!col.grade) missing.push(LABEL.grade);
  if (missing.length) return { error: `Faltan columnas: ${missing.join(', ')}`, missing };
  const rows = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const get = (n) => (n ? cellText(row.getCell(n).value).trim() : '');
    const o = { row: r };
    for (const f of FIELDS) o[f] = get(col[f]);
    if (useFull) Object.assign(o, splitFullName(get(fullCol)));
    else { o.firstName = titleCaseName(o.firstName); o.lastName = titleCaseName(o.lastName); }
    if (!col.code) o.code = o.colplexId;
    if (splitGrade && o.grade) Object.assign(o, parseGradeText(o.grade));
    if (FIELDS.every(f => !o[f])) continue; // fila vacia
    rows.push(o);
    if (rows.length > MAX_ROWS) return { error: `Maximo ${MAX_ROWS} filas por archivo` };
  }
  return { rows };
}

// Limpia las filas que manda la web (vista previa editada) a solo los campos conocidos.
function cleanRows(input) {
  if (!Array.isArray(input)) return { error: 'rows debe ser una lista' };
  if (input.length > MAX_ROWS) return { error: `Maximo ${MAX_ROWS} filas` };
  return {
    rows: input.map((x, i) => {
      const o = { row: Number.isInteger(x && x.row) ? x.row : i + 2 };
      for (const f of FIELDS) o[f] = typeof (x && x[f]) === 'string' || typeof (x && x[f]) === 'number' ? String(x[f]).trim() : '';
      return o;
    }),
  };
}

// Analiza filas contra la base de datos del colegio. No escribe nada.
async function analyze(rows, schoolId, { createGrades = false } = {}) {
  const grades = (await prisma.grade.findMany({ where: { schoolId }, select: { id: true, name: true, section: true, year: true } })) || [];
  const findGrade = (name, section, year) => {
    const c = grades.filter(g => norm(g.name) === norm(name) && norm(g.section) === norm(section) && (!year || g.year === Number(year)));
    return c.sort((a, b) => b.year - a.year)[0] || null;
  };
  const codes = [...new Set(rows.map(r => r.code).filter(Boolean))];
  const uids = [...new Set(rows.map(r => normalizeUid(r.rfidUid)).filter(Boolean))];
  const existing = codes.length ? ((await prisma.student.findMany({
    where: { studentCode: { in: codes } },
    select: { id: true, schoolId: true, studentCode: true, firstName: true, lastName: true, gradeId: true, rfidUid: true, isActive: true, colplexId: true },
  })) || []) : [];
  const holders = uids.length ? ((await prisma.student.findMany({
    where: { rfidUid: { in: uids } },
    select: { id: true, schoolId: true, studentCode: true, firstName: true, lastName: true, rfidUid: true },
  })) || []) : [];
  const byCode = new Map(existing.map(s => [s.studentCode, s]));
  const byUid = new Map(holders.map(s => [s.rfidUid, s]));

  const seenCode = new Map();
  const seenUid = new Map();
  const unknownGrades = new Set();
  const out = rows.map((r) => {
    const errors = [];
    const res = { ...r, status: 'new', errors, changes: [], gradeId: null, existingId: null };
    if (!r.code) errors.push('Falta el codigo');
    else if (r.code.length > 40) errors.push('Codigo muy largo (max. 40)');
    if (!r.firstName) errors.push('Falta el nombre');
    if (!r.lastName) errors.push('Faltan los apellidos');
    if (r.firstName.length > 80 || r.lastName.length > 80) errors.push('Nombre o apellidos muy largos');
    if (r.year && !/^\d{4}$/.test(r.year)) errors.push('Ciclo escolar invalido (ej. 2026)');
    if (!r.grade || !r.section) errors.push('Falta grado o seccion');
    else {
      const g = findGrade(r.grade, r.section, /^\d{4}$/.test(r.year) ? r.year : null);
      if (g) { res.gradeId = g.id; res.gradeLabel = `${g.name} ${g.section} (${g.year})`; }
      else {
        unknownGrades.add(`${r.grade} ${r.section}${r.year ? ` (${r.year})` : ''}`);
        // Con "crear grados" el grado se creara al confirmar; si no, la fila no se puede importar.
        if (createGrades && r.grade.length <= 40 && r.section.length <= 30) { res.newGrade = true; res.gradeLabel = `${r.grade} ${r.section} (nuevo)`; }
        else errors.push(`No existe el grado "${r.grade} ${r.section}"${r.year ? ` en ${r.year}` : ''}`);
      }
    }
    const uid = r.rfidUid ? normalizeUid(r.rfidUid) : '';
    res.rfidUid = uid;
    if (uid && !isValidUid(uid)) errors.push(`UID invalido "${r.rfidUid}" (hexadecimal de 8, 14 o 20 caracteres)`);
    if (r.colplexId && r.colplexId.length > 64) errors.push('ID Colplex muy largo');

    // Duplicados dentro del mismo archivo: se queda la primera aparicion.
    if (r.code) {
      if (seenCode.has(r.code)) { res.status = 'duplicate'; errors.push(`Codigo repetido en el archivo (fila ${seenCode.get(r.code)})`); }
      else seenCode.set(r.code, r.row);
    }
    if (uid && isValidUid(uid)) {
      if (seenUid.has(uid)) errors.push(`Tarjeta repetida en el archivo (fila ${seenUid.get(uid)})`);
      else seenUid.set(uid, r.row);
    }

    const ex = r.code ? byCode.get(r.code) : null;
    if (ex && ex.schoolId !== schoolId) errors.push('Ese codigo ya lo usa otro colegio');
    if (uid) {
      const h = byUid.get(uid);
      if (h && (!ex || h.id !== ex.id)) errors.push(h.schoolId === schoolId ? `La tarjeta ya es de ${h.firstName} ${h.lastName} (${h.studentCode})` : 'La tarjeta ya esta registrada en otro colegio');
    }
    if (ex && ex.schoolId === schoolId) {
      res.existingId = ex.id;
      if (uid && !ex.isActive) errors.push('Estudiante inactivo: no se le puede asignar tarjeta');
      if (res.status !== 'duplicate') res.status = 'existing';
      if (r.firstName && r.firstName !== ex.firstName) res.changes.push('nombre');
      if (r.lastName && r.lastName !== ex.lastName) res.changes.push('apellidos');
      if ((res.gradeId && res.gradeId !== ex.gradeId) || res.newGrade) res.changes.push('grado');
      if (r.colplexId && r.colplexId !== (ex.colplexId || '')) res.changes.push('Colplex');
      if (uid && uid !== ex.rfidUid) res.changes.push(ex.rfidUid ? 'reemplaza tarjeta' : 'tarjeta');
      res.hasCard = Boolean(uid || ex.rfidUid);
    } else res.hasCard = Boolean(uid);
    if (errors.length && res.status !== 'duplicate') res.status = 'error';
    return res;
  });
  const count = (st) => out.filter(x => x.status === st).length;
  const summary = {
    total: out.length,
    new: count('new'),
    existing: count('existing'),
    unchanged: out.filter(x => x.status === 'existing' && !x.changes.length).length,
    errors: count('error'),
    duplicates: count('duplicate'),
    withoutCard: out.filter(x => (x.status === 'new' || x.status === 'existing') && !x.hasCard).length,
  };
  return { rows: out, summary, unknownGrades: [...unknownGrades] };
}

// POST /students/import/analyze  { fileBase64 } | { rows }
const analyzeImport = async (req, res) => {
  try {
    const b = req.body || {};
    const parsed = b.fileBase64 ? await parseWorkbook(b.fileBase64) : cleanRows(b.rows);
    if (parsed.error) return res.status(400).json({ error: parsed.error, missing: parsed.missing });
    if (!parsed.rows.length) return res.status(400).json({ error: 'El archivo no tiene estudiantes' });
    res.json(await analyze(parsed.rows, req.user.schoolId, { createGrades: b.createGrades === true && GRADE_CREATORS.includes(req.user.role) }));
  } catch (err) { serverError(res, err); }
};

// POST /students/import/commit  { rows, updateExisting }
const commitImport = async (req, res) => {
  try {
    const b = req.body || {};
    const parsed = cleanRows(b.rows);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (!parsed.rows.length) return res.status(400).json({ error: 'No hay filas para importar' });
    const updateExisting = b.updateExisting === true;
    const schoolId = req.user.schoolId;
    let gradesCreated = 0;
    if (b.createGrades === true) {
      if (!GRADE_CREATORS.includes(req.user.role)) return res.status(403).json({ error: 'Solo Administracion o Direccion pueden crear grados', code: 'GRADES_FORBIDDEN' });
      // Se crean los grados/secciones que faltan y luego se importa como siempre.
      const pre = await analyze(parsed.rows, schoolId, { createGrades: true });
      const wanted = new Map();
      for (const r of pre.rows.filter(x => x.newGrade && !x.errors.length)) {
        const year = /^\d{4}$/.test(r.year) ? Number(r.year) : schoolParts().year;
        wanted.set(`${r.grade.trim()}|${r.section.trim()}|${year}`, { name: r.grade.trim(), section: r.section.trim(), year });
      }
      for (const g of wanted.values()) {
        await prisma.grade.upsert({ where: { name_section_year_schoolId: { ...g, schoolId } }, update: {}, create: { ...g, schoolId } });
        gradesCreated++;
      }
    }
    const { rows } = await analyze(parsed.rows, schoolId);
    const now = new Date();
    const result = { created: 0, updated: 0, skipped: 0, failed: [] , cardsAssigned: 0 };
    const cardAudit = [];
    const who = actor(req.user);

    const toCreate = rows.filter(r => r.status === 'new');
    const createData = (r) => ({
      studentCode: r.code, firstName: r.firstName, lastName: r.lastName, gradeId: r.gradeId, schoolId,
      colplexId: r.colplexId || null,
      ...(r.rfidUid ? { rfidUid: r.rfidUid, rfidAssignedAt: now } : {}),
    });
    for (let i = 0; i < toCreate.length; i += 200) {
      const chunk = toCreate.slice(i, i + 200);
      try {
        await prisma.student.createMany({ data: chunk.map(createData) });
        result.created += chunk.length;
      } catch {
        // Si el lote falla (p. ej. alguien creo el mismo codigo mientras tanto) se intenta fila por fila.
        for (const r of chunk) {
          try { await prisma.student.create({ data: createData(r) }); result.created++; }
          catch (e) { result.failed.push({ row: r.row, code: r.code, error: e && e.code === 'P2002' ? 'Codigo o tarjeta ya registrados' : 'No se pudo crear' }); }
        }
      }
    }
    const createdCodes = toCreate.filter(r => r.rfidUid).map(r => r.code);
    if (createdCodes.length) {
      const made = (await prisma.student.findMany({ where: { schoolId, studentCode: { in: createdCodes } }, select: { id: true, rfidUid: true } })) || [];
      for (const s of made) if (s.rfidUid) { result.cardsAssigned++; cardAudit.push({ entityId: s.id, rfidUid: s.rfidUid, previousCard: null }); }
    }

    for (const r of rows.filter(x => x.status === 'existing')) {
      if (!updateExisting || !r.changes.length) { result.skipped++; continue; }
      const data = { firstName: r.firstName, lastName: r.lastName, gradeId: r.gradeId };
      if (r.colplexId) data.colplexId = r.colplexId;
      const prev = await prisma.student.findUnique({ where: { id: r.existingId }, select: { rfidUid: true } });
      if (r.rfidUid && r.rfidUid !== (prev && prev.rfidUid)) Object.assign(data, { rfidUid: r.rfidUid, rfidAssignedAt: now, rfidBlocked: false });
      try {
        await prisma.student.update({ where: { id: r.existingId }, data });
        result.updated++;
        if (data.rfidUid) { result.cardsAssigned++; cardAudit.push({ entityId: r.existingId, rfidUid: data.rfidUid, previousCard: (prev && prev.rfidUid) || null }); }
      } catch (e) { result.failed.push({ row: r.row, code: r.code, error: e && e.code === 'P2002' ? 'La tarjeta ya esta asignada' : 'No se pudo actualizar' }); }
    }
    for (const r of rows.filter(x => x.status === 'error' || x.status === 'duplicate')) result.failed.push({ row: r.row, code: r.code, error: r.errors.join('; ') });

    if (cardAudit.length) {
      await prisma.auditLog.createMany({
        data: cardAudit.map(c => ({ schoolId, entity: 'Student', entityId: c.entityId, action: 'IMPORT_CARD', ...who, details: { rfidUid: c.rfidUid, previousCard: c.previousCard } })),
      }).catch(e => console.error('[import] auditoria de tarjetas', e.message));
    }
    await writeAudit(schoolId, 'Student', 'import', 'IMPORT', req.user, { gradesCreated, created: result.created, updated: result.updated, skipped: result.skipped, failed: result.failed.length, cardsAssigned: result.cardsAssigned });
    const withoutCard = await prisma.student.count({ where: { schoolId, isActive: true, rfidUid: null } });
    res.json({ ...result, gradesCreated, studentsWithoutCard: withoutCard || 0 });
  } catch (err) { serverError(res, err); }
};

// Hoja con estilo comun para plantilla y exportacion.
function sheetWithHeader(wb, name) {
  const ws = wb.addWorksheet(name);
  ws.columns = HEADERS.map((h, i) => ({ header: h, key: FIELDS[i], width: [14, 20, 24, 16, 10, 14, 14, 16][i] }));
  const head = ws.getRow(1);
  head.font = { bold: true };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5C400' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  // Codigos y UID como texto: Excel no debe quitar ceros a la izquierda ni convertirlos en numeros.
  ws.getColumn('code').numFmt = '@';
  ws.getColumn('rfidUid').numFmt = '@';
  ws.getColumn('colplexId').numFmt = '@';
  return ws;
}

// GET /students/import/template
const importTemplate = async (req, res) => {
  try {
    const grades = (await prisma.grade.findMany({ where: { schoolId: req.user.schoolId }, orderBy: [{ year: 'desc' }, { name: 'asc' }, { section: 'asc' }] })) || [];
    const wb = new ExcelJS.Workbook();
    wb.creator = 'ATTENDVO';
    const ws = sheetWithHeader(wb, 'Estudiantes');
    const g = grades[0] || { name: 'Primero', section: 'A', year: new Date().getFullYear() };
    ws.addRow({ code: 'EJEMPLO-001', firstName: 'Andrea', lastName: 'Lopez Garcia', grade: g.name, section: g.section, year: String(g.year), colplexId: '', rfidUid: '' });
    ws.addRow({ code: 'EJEMPLO-002', firstName: 'Carlos', lastName: 'Martinez Perez', grade: g.name, section: g.section, year: String(g.year), colplexId: '', rfidUid: 'D0CB8A5F' });
    const gs = wb.addWorksheet('Grados disponibles');
    gs.columns = [{ header: 'Grado', key: 'name', width: 18 }, { header: 'Seccion', key: 'section', width: 10 }, { header: 'Ciclo escolar', key: 'year', width: 14 }];
    gs.getRow(1).font = { bold: true };
    for (const x of grades) gs.addRow({ name: x.name, section: x.section, year: x.year });
    const info = wb.addWorksheet('Instrucciones');
    info.getColumn(1).width = 100;
    [
      'IMPORTAR ESTUDIANTES A ATTENDVO',
      '1. Llena la hoja "Estudiantes" (una fila por estudiante). Borra las filas de ejemplo.',
      '2. Obligatorio: Codigo, Nombre, Apellidos, Grado y Seccion. El Codigo identifica al estudiante (no el nombre).',
      '3. Grado y Seccion deben escribirse igual que en la hoja "Grados disponibles".',
      '4. Ciclo escolar es opcional (ej. 2026). Si se deja vacio se usa el ciclo mas reciente de ese grado.',
      '5. UID RFID es opcional. Si no lo tienes, despues usa "Registro rapido RFID" para escanear los carnets.',
      '6. Si un Codigo ya existe, ATTENDVO lo mostrara como "existente" y solo lo actualizara si lo confirmas.',
    ].forEach((t, i) => { const r = info.addRow([t]); if (i === 0) r.font = { bold: true }; });
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', 'attachment; filename="ATTENDVO_Plantilla_Estudiantes.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (err) { serverError(res, err); }
};

// GET /students/export?gradeId=&card=none|assigned&isActive=true&filename=
const exportStudents = async (req, res) => {
  try {
    const { gradeId, card, isActive, grade, section } = req.query;
    const students = (await prisma.student.findMany({
      where: {
        schoolId: req.user.schoolId,
        ...(gradeId && { gradeId: String(gradeId) }),
        ...((grade || section) && { grade: { ...(grade && { name: String(grade) }), ...(section && { section: String(section) }) } }),
        ...(isActive !== undefined && { isActive: isActive === 'true' }),
        ...(card === 'none' && { rfidUid: null }),
        ...(card === 'assigned' && { rfidUid: { not: null } }),
      },
      include: { grade: true },
      orderBy: [{ grade: { name: 'asc' } }, { grade: { section: 'asc' } }, { lastName: 'asc' }, { firstName: 'asc' }],
    })) || [];
    const wb = new ExcelJS.Workbook();
    wb.creator = 'ATTENDVO';
    const ws = sheetWithHeader(wb, 'Estudiantes');
    ws.columns = [...ws.columns, { header: 'Tarjeta bloqueada', key: 'blocked', width: 16 }, { header: 'Estado', key: 'state', width: 10 }];
    ws.getRow(1).font = { bold: true };
    for (const s of students) {
      ws.addRow({
        code: s.studentCode, firstName: s.firstName, lastName: s.lastName, grade: s.grade.name, section: s.grade.section,
        year: String(s.grade.year), colplexId: s.colplexId || '', rfidUid: s.rfidUid || '', blocked: s.rfidBlocked ? 'Si' : '', state: s.isActive ? 'Activo' : 'Inactivo',
      });
    }
    const today = new Date().toISOString().slice(0, 10);
    const base = card === 'none' ? `ATTENDVO_Estudiantes_Sin_Tarjeta_${today}` : `ATTENDVO_Estudiantes_${today}`;
    const name = (req.query.filename && customFileName ? customFileName(req.query.filename) : null) || `${safe(base)}.xlsx`;
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) { serverError(res, err); }
};

module.exports = { analyzeImport, commitImport, importTemplate, exportStudents, _analyze: analyze, _parseWorkbook: parseWorkbook };
