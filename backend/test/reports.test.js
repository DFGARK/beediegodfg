const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { recordingPrisma, stubPrisma, startApp, token } = require('./helpers');
const names = require('../src/lib/reportNames');

// ---------- Datos: 800 estudiantes en 8 grupos (grado x seccion) del colegio A ----------
const GRADES = ['8vo BYS', '10mo BYS', '11mo HS', '9no BYS'];
const SECTIONS = ['A', 'B'];
const students = [];
let n = 0;
for (const g of GRADES) for (const s of SECTIONS) for (let i = 0; i < 100; i++, n++) {
  students.push({ id: `s${n}`, studentCode: `C${String(n).padStart(4, '0')}`, firstName: `Nombre${n}`, lastName: `Apellido${(n * 7) % 100}`, isActive: true, schoolId: 'A', grade: { id: `${g}|${s}`, name: g, section: s }, idx: n });
}
const D = (s) => new Date(`${s}T00:00:00Z`);
const SCHOOL_DAYS = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11']; // el 8 es feriado
const attendances = [];
for (const st of students) for (const day of SCHOOL_DAYS) {
  if (st.idx % 10 === 0) continue; // sin registro => ausente
  const status = st.idx % 13 === 0 ? 'EXCUSED' : st.idx % 7 === 0 ? 'LATE' : 'PRESENT';
  attendances.push({ studentId: st.id, date: D(day), status, checkInTime: new Date(`${day}T13:00:00Z`), student: st });
}
const approvedExcuses = [{ studentId: 's0', dateFrom: D('2026-12-01'), dateTo: D('2026-12-02'), student: students[0] }]; // s0 era ausente

const HOLIDAY = { id: 'cx1', name: 'Feriado', type: 'HOLIDAY', scope: 'SCHOOL', scopes: [], dateFrom: D('2026-12-08'), dateTo: D('2026-12-08'), countsAttendance: false, separateAttendance: false, createdAt: new Date('2026-01-01') };
let exceptions = [HOLIDAY];
const matchStudent = (st, w) => (w.schoolId === undefined || st.schoolId === w.schoolId) &&
  (w.isActive === undefined || st.isActive === w.isActive) &&
  (!w.grade || ((!w.grade.name || st.grade.name === w.grade.name) && (!w.grade.section || st.grade.section === w.grade.section)));
const prisma = recordingPrisma({
  'school.findUnique': { id: 'A', name: 'Beehive International School' },
  'calendarException.findMany': () => exceptions,
  'student.findMany': (a) => students.filter(s => matchStudent(s, a.where)),
  'attendance.findMany': (a) => a.distinct
    // dias con algun registro en el colegio (salvaguarda de calendario incompleto)
    ? [...new Set(attendances.filter(x => x.student.schoolId === a.where.student.schoolId && x.date >= a.where.date.gte && x.date <= a.where.date.lte).map(x => +x.date))].map(t => ({ date: new Date(t) }))
    : attendances.filter(x => {
    const w = a.where;
    if (w.studentId) return x.studentId === w.studentId && x.date >= w.date.gte && x.date <= w.date.lte;
    return x.date >= w.date.gte && x.date <= w.date.lte && matchStudent(x.student, w.student);
  }),
  // Excusas aprobadas que solapan el rango pedido (dateFrom <= fin y dateTo >= inicio).
  'excuse.findMany': (a) => approvedExcuses.filter(e => e.dateFrom <= a.where.dateFrom.lte && e.dateTo >= a.where.dateTo.gte && (!a.where.studentId || e.studentId === a.where.studentId)),
  'student.findFirst': (a) => students.find(s => s.id === a.where.id && s.schoolId === a.where.schoolId) && { ...students.find(s => s.id === a.where.id), school: { name: 'Beehive International School' } },
});
stubPrisma(prisma);
const reports = require('../src/routes/reports');

let app;
test.before(async () => { app = await startApp({ '/reports': reports }); });
test.after(() => app.close());
test.beforeEach(() => { prisma.calls.length = 0; exceptions = [HOLIDAY]; });

const user = { id: 'u1', role: 'TEACHER', schoolId: 'A' };
const get = (path, u = user) => fetch(app.url + path, { headers: { authorization: `Bearer ${token(u)}` } });
const json = async (path, u) => { const r = await get(path, u); return { status: r.status, body: await r.json() }; };
const xlsx = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb; };
const sheetRows = (ws) => { const out = []; ws.eachRow(r => out.push(r.values.slice(1))); return out; };
const studentRows = (ws) => sheetRows(ws).filter(r => typeof r[0] === 'number' && /^C\d{4}$/.test(String(r[1])));
const today = (t, iso = '2026-12-11T18:00:00Z') => t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) });

test('nombres de archivo: exactamente los ejemplos del documento', () => {
  const f = (type, grade, section, from, to) => names.reportFileName({ type, grade, section, from: D(from), to: D(to) });
  assert.strictEqual(f('daily', '11mo HS', 'A', '2026-12-08', '2026-12-08'), 'ATTENDVO_Diario_11mo_HS_Seccion_A_2026-12-08.xlsx');
  assert.strictEqual(f('monthly', '11mo HS', 'B', '2026-12-01', '2026-12-31'), 'ATTENDVO_Mensual_11mo_HS_Seccion_B_2026-12.xlsx');
  assert.strictEqual(f('weekly', '8vo BYS', 'A', '2026-12-07', '2026-12-11'), 'ATTENDVO_Semanal_8vo_BYS_Seccion_A_2026-12-07_al_2026-12-11.xlsx');
  assert.strictEqual(f('daily', '10mo BYS', null, '2026-12-08', '2026-12-08'), 'ATTENDVO_Diario_10mo_BYS_Todas_Secciones_2026-12-08.xlsx');
  assert.strictEqual(f('monthly', null, null, '2026-12-01', '2026-12-31'), 'ATTENDVO_Mensual_Todos_Grados_2026-12.xlsx');
  assert.strictEqual(f('range', null, 'A', '2026-12-01', '2026-12-15'), 'ATTENDVO_Personalizado_Todos_Grados_Seccion_A_2026-12-01_al_2026-12-15.xlsx');
});

test('nombres: sin tildes ni caracteres peligrosos; hojas unicas y validas; respaldos semanales', () => {
  assert.strictEqual(names.safe('Educación Física/x'), 'Educacion_Fisica_x');
  assert.ok(!/[\\/:*?"<>|\s]/.test(names.reportFileName({ type: 'daily', grade: 'Año: 1/2', section: 'Ñ', from: D('2026-12-01'), to: D('2026-12-01') })));
  const used = new Set();
  const a = names.sheetName('11mo HS A', used); const b = names.sheetName('11mo HS A', used);
  assert.notStrictEqual(a.toLowerCase(), b.toLowerCase());
  assert.ok(names.sheetName('x'.repeat(50) + '[]:*?/\\', new Set()).length <= 31);
  assert.strictEqual(names.backupFileName({ from: D('2026-12-07'), to: D('2026-12-13') }), 'ATTENDVO_Respaldo_Semanal_2026-12-07_al_2026-12-13.zip');
  assert.strictEqual(names.studentFileName({ student: { studentCode: 'C0001', lastName: 'Pérez', firstName: 'Ana María' }, from: D('2026-01-01'), to: D('2026-12-11') }), 'ATTENDVO_Estudiante_C0001_Perez_Ana_Maria_2026-01-01_al_2026-12-11.xlsx');
});

test('vista previa: 800 estudiantes sin duplicados, paginada, con totales coherentes', async (t) => {
  today(t);
  const t0 = process.hrtime.bigint();
  const r = await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=1');
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.total, 800);
  assert.strictEqual(r.body.pages, 4);
  assert.strictEqual(r.body.stats.students, 800);
  assert.strictEqual(r.body.groups.length, 8);
  const ids = new Set();
  for (let p = 1; p <= 4; p++) for (const row of (await json(`/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=${p}`)).body.rows) ids.add(row.id);
  assert.strictEqual(ids.size, 800, 'ningun estudiante repetido ni omitido entre paginas');
  const s = r.body.stats;
  assert.strictEqual(s.present + s.late + s.absent + s.excused, 800 * r.body.days.length);
  assert.ok(ms < 5000, `preview de 800 estudiantes tardo ${ms.toFixed(0)} ms`);
  console.log(`      (preview 800 estudiantes: ${ms.toFixed(0)} ms)`);
});

test('dias escolares: sin fines de semana, sin feriado (8-dic) y sin fechas futuras (hoy 11-dic)', async (t) => {
  today(t, '2026-12-10T18:00:00Z');
  const r = await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=1');
  assert.deepStrictEqual(r.body.days.map(d => d.date), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-10']);
});

test('diario en fin de semana, feriado o futuro: aviso en la vista previa y 422 al exportar', async (t) => {
  today(t, '2026-12-11T18:00:00Z');
  for (const date of ['2026-12-05', '2026-12-08', '2026-12-20']) {
    const p = await json(`/reports/preview?type=daily&date=${date}`);
    assert.strictEqual(p.status, 200);
    assert.ok(p.body.notSchoolDay, date);
    assert.strictEqual((await get(`/reports/export?type=daily&date=${date}`)).status, 422, date);
  }
});

test('filtros solos y combinados: grado, seccion y estado', async (t) => {
  today(t);
  const base = '/reports/preview?type=daily&date=2026-12-10&pageSize=200';
  assert.strictEqual((await json(`${base}&grade=11mo%20HS`)).body.total, 200);
  assert.strictEqual((await json(`${base}&section=A`)).body.total, 400);
  const both = (await json(`${base}&grade=11mo%20HS&section=B`)).body;
  assert.strictEqual(both.total, 100);
  assert.ok(both.rows.every(r => r.grade === '11mo HS' && r.section === 'B'));
  assert.strictEqual((await json(`${base}&grade=all&section=all`)).body.total, 800);
  const late = (await json(`${base}&grade=11mo%20HS&section=B&status=LATE`)).body;
  assert.ok(late.total > 0 && late.rows.every(r => r.cells[0] === 'T' && r.grade === '11mo HS' && r.section === 'B'));
  assert.strictEqual(late.stats.students, late.total);
});

test('parametros invalidos: 400 y nada de detalles tecnicos', async () => {
  for (const q of ['type=anual', 'status=XX', 'date=ayer&type=daily', 'type=range&from=2026-12-10&to=2026-12-01', 'type=range&from=2020-01-01&to=2026-12-01', 'type=monthly&month=13', 'type=range']) {
    const r = await json(`/reports/preview?${q}`);
    assert.strictEqual(r.status, 400, q);
    assert.ok(typeof r.body.error === 'string' && !/prisma|stack|at /i.test(r.body.error));
  }
  assert.strictEqual((await get('/reports/export?type=daily&mode=otro')).status, 400);
});

test('semanal: toma lunes a domingo de la fecha dada; personalizado respeta el rango', async (t) => {
  today(t);
  const w = (await json('/reports/preview?type=weekly&date=2026-12-09&pageSize=1')).body;
  assert.deepStrictEqual([w.from, w.to], ['2026-12-07', '2026-12-13']);
  assert.deepStrictEqual(w.days.map(d => d.date), ['2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11']);
  const c = (await json('/reports/preview?type=range&from=2026-12-02&to=2026-12-04&pageSize=1')).body;
  assert.deepStrictEqual(c.days.map(d => d.date), ['2026-12-02', '2026-12-03', '2026-12-04']);
});

test('excusa aprobada convierte ausente en excusado y no cuenta en el porcentaje', async (t) => {
  today(t);
  const r = (await json('/reports/preview?type=range&from=2026-12-01&to=2026-12-02&grade=8vo%20BYS&section=A&pageSize=200')).body;
  const s0 = r.rows.find(x => x.id === 's0');
  assert.deepStrictEqual(s0.cells, ['E', 'E']);
  assert.strictEqual(s0.rate, null);
});

test('descarga individual: nombre correcto y contenido solo del grado y seccion elegidos', async (t) => {
  today(t);
  const res = await get('/reports/export?type=daily&date=2026-12-10&grade=11mo%20HS&section=A&mode=selection');
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /filename="ATTENDVO_Diario_11mo_HS_Seccion_A_2026-12-10\.xlsx"/);
  const wb = await xlsx(Buffer.from(await res.arrayBuffer()));
  assert.strictEqual(wb.worksheets.length, 1);
  const rows = sheetRows(wb.worksheets[0]);
  const text = JSON.stringify(rows);
  for (const must of ['Beehive International School', '11mo HS', 'Seccion: A', '10/12/2026']) assert.ok(text.includes(must), must);
  const data = studentRows(wb.worksheets[0]);
  assert.strictEqual(data.length, 100);
  assert.ok(data.every(r => r[3] === '11mo HS' && r[4] === 'A'));
  assert.strictEqual(new Set(data.map(r => r[1])).size, 100);
});

test('libro general: una hoja por grado y seccion + resumen, sin duplicar estudiantes', async (t) => {
  today(t);
  const res = await get('/reports/export?type=monthly&month=12&year=2026&mode=workbook');
  assert.match(res.headers.get('content-disposition'), /ATTENDVO_Mensual_Todos_Grados_2026-12\.xlsx/);
  const wb = await xlsx(Buffer.from(await res.arrayBuffer()));
  assert.strictEqual(wb.worksheets.length, 9);
  assert.strictEqual(wb.worksheets[0].name, 'Resumen');
  const all = new Set(); let total = 0;
  for (const ws of wb.worksheets.slice(1)) {
    const data = studentRows(ws);
    assert.strictEqual(data.length, 100, ws.name);
    assert.strictEqual(new Set(data.map(r => `${r[3]}|${r[4]}`)).size, 1, `${ws.name} mezcla grupos`);
    data.forEach(r => all.add(r[1])); total += data.length;
  }
  assert.strictEqual(total, 800);
  assert.strictEqual(all.size, 800);
});

test('ZIP: un Excel por grado y seccion con el nombre correcto y solo sus estudiantes', async (t) => {
  today(t);
  const res = await get('/reports/export?type=monthly&month=12&year=2026&mode=zip');
  assert.strictEqual(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /ATTENDVO_Mensual_Todos_Grados_2026-12\.zip/);
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const files = Object.keys(zip.files).sort();
  assert.strictEqual(files.length, 8);
  assert.ok(files.includes('ATTENDVO_Mensual_11mo_HS_Seccion_B_2026-12.xlsx'));
  assert.ok(files.includes('ATTENDVO_Mensual_8vo_BYS_Seccion_A_2026-12.xlsx'));
  let total = 0;
  for (const f of files) {
    const [, grado, seccion] = /ATTENDVO_Mensual_(.+)_Seccion_(\w)_/.exec(f);
    const wb = await xlsx(await zip.files[f].async('nodebuffer'));
    const data = studentRows(wb.worksheets[0]);
    assert.strictEqual(data.length, 100, f);
    assert.ok(data.every(r => r[3].replace(' ', '_') === grado && r[4] === seccion), `${f} contiene estudiantes de otro grupo`);
    total += data.length;
  }
  assert.strictEqual(total, 800);
});

test('ZIP de un solo grado con todas las secciones: solo esas secciones', async (t) => {
  today(t);
  const res = await get('/reports/export?type=daily&date=2026-12-10&grade=10mo%20BYS&mode=zip');
  assert.match(res.headers.get('content-disposition'), /ATTENDVO_Diario_10mo_BYS_Todas_Secciones_2026-12-10\.zip/);
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  assert.deepStrictEqual(Object.keys(zip.files).sort(), ['ATTENDVO_Diario_10mo_BYS_Seccion_A_2026-12-10.xlsx', 'ATTENDVO_Diario_10mo_BYS_Seccion_B_2026-12-10.xlsx']);
});

test('la vista previa coincide exactamente con lo exportado (mismos estudiantes y estados)', async (t) => {
  today(t);
  const q = 'type=range&from=2026-12-01&to=2026-12-11&grade=11mo%20HS&section=A&status=LATE';
  const p = (await json(`/reports/preview?${q}&pageSize=200`)).body;
  const wb = await xlsx(Buffer.from(await (await get(`/reports/export?${q}&mode=selection`)).arrayBuffer()));
  const data = studentRows(wb.worksheets[0]);
  assert.deepStrictEqual(data.map(r => r[1]), p.rows.map(r => r.studentCode));
  assert.deepStrictEqual(data.map(r => r.slice(5, 5 + p.days.length).join('')), p.rows.map(r => r.cells.join('')));
});

test('sin coincidencias: 422 claro, no un Excel vacio', async (t) => {
  today(t);
  const r = await get('/reports/export?type=daily&date=2026-12-10&grade=Inexistente');
  assert.strictEqual(r.status, 422);
});

test('otro colegio: no ve estudiantes ajenos y el reporte de estudiante responde 404', async (t) => {
  today(t);
  const other = { id: 'ux', role: 'ADMIN', schoolId: 'B' };
  const p = await json('/reports/preview?type=daily&date=2026-12-10', other);
  assert.strictEqual(p.body.total, 0);
  assert.strictEqual((await get('/reports/student/s0', other)).status, 404);
  assert.strictEqual((await get('/reports/student/s0/preview', other)).status, 404);
});

test('reporte de un estudiante: dias escolares, nombre propio y contenido', async (t) => {
  today(t);
  const p = (await json('/reports/student/s1/preview?from=2026-12-01&to=2026-12-11')).body;
  assert.strictEqual(p.rows.length, 8);
  assert.strictEqual(p.fileName, 'ATTENDVO_Estudiante_C0001_Apellido7_Nombre1_2026-12-01_al_2026-12-11.xlsx');
  const res = await get('/reports/student/s1?from=2026-12-01&to=2026-12-11');
  assert.match(res.headers.get('content-disposition'), /ATTENDVO_Estudiante_C0001_Apellido7_Nombre1_2026-12-01_al_2026-12-11\.xlsx/);
  const wb = await xlsx(Buffer.from(await res.arrayBuffer()));
  assert.ok(JSON.stringify(sheetRows(wb.worksheets[0])).includes('Beehive International School'));
});

test('rutas anteriores /daily y /monthly siguen funcionando con nombre descriptivo', async (t) => {
  today(t);
  const d = await get('/reports/daily?date=2026-12-10');
  assert.strictEqual(d.status, 200);
  assert.match(d.headers.get('content-disposition'), /ATTENDVO_Diario_Todos_Grados_2026-12-10\.xlsx/);
  const m = await get('/reports/monthly?month=12&year=2026');
  assert.match(m.headers.get('content-disposition'), /ATTENDVO_Mensual_Todos_Grados_2026-12\.xlsx/);
});

test('exportar 800 estudiantes en tres modalidades en tiempo razonable', async (t) => {
  today(t);
  for (const mode of ['selection', 'workbook', 'zip']) {
    const t0 = process.hrtime.bigint();
    const r = await get(`/reports/export?type=monthly&month=12&year=2026&mode=${mode}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.strictEqual(r.status, 200);
    assert.ok(ms < 15000, `${mode} tardo ${ms.toFixed(0)} ms`);
    console.log(`      (${mode}, 800 estudiantes: ${ms.toFixed(0)} ms, ${(buf.length / 1024).toFixed(0)} KB)`);
  }
});

test('dia laborable sin NINGUN registro en el colegio no cuenta (calendario incompleto) y se informa', async (t) => {
  today(t);
  // 5-dic-2026 es sabado; 25 y 26-nov no tienen registros en el conjunto de datos.
  const r = (await json('/reports/preview?type=range&from=2026-11-23&to=2026-12-04&pageSize=1')).body;
  assert.deepStrictEqual(r.days.map(d => d.date), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
  assert.deepStrictEqual(r.skippedDays, ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30']);
  // ningun estudiante queda con ausencias en esos dias omitidos
  const row = (await json('/reports/preview?type=range&from=2026-11-23&to=2026-12-04&grade=8vo%20BYS&section=A&pageSize=200')).body.rows.find(x => x.id === 's1');
  assert.strictEqual(row.cells.length, 4);
});

test('periodo laborable sin registros en todo el colegio: aviso especifico y 422 al exportar', async (t) => {
  today(t);
  const p = (await json('/reports/preview?type=daily&date=2026-11-25')).body;
  assert.match(p.notSchoolDay, /ningun registro de asistencia/);
  assert.strictEqual((await get('/reports/export?type=daily&date=2026-11-25')).status, 422);
});

test('reporte de estudiante tampoco cuenta dias sin registros y los informa', async (t) => {
  today(t);
  const r = (await json('/reports/student/s1/preview?from=2026-01-01&to=2026-12-11')).body;
  assert.strictEqual(r.rows.length, 8); // solo los 8 dias con registros en el colegio, no ~245 dias laborables
  assert.ok(r.skippedDays.length > 200);
});

// ---------- Calendario por grado/seccion ----------
let k = 0;
const rule = (o) => ({ id: `r${++k}`, name: 'Regla', type: 'SUSPENSION', scope: 'SCHOOL', scopes: [], countsAttendance: false, separateAttendance: false, createdAt: new Date(2026, 0, 1, 0, 0, k), dateFrom: D('2026-12-09'), dateTo: D('2026-12-09'), ...o });
const rowOf = (body, id) => body.rows.find(r => r.id === id);

test('suspension de UN grado: sus estudiantes no tienen ese dia; los demas si; el porcentaje no baja', async (t) => {
  today(t);
  exceptions = [HOLIDAY, rule({ name: 'Suspension 8vo', scope: 'GRADES', scopes: [{ gradeName: '8vo BYS' }] })];
  // Orden del reporte: 8vo, 9no, 10mo, 11mo (200 estudiantes cada uno) => 8vo es la pagina 1 y 10mo la 3.
  const r = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=1')).body;
  const r10 = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=3')).body;
  const i9 = r.days.findIndex(d => d.date === '2026-12-09');
  assert.ok(i9 >= 0, 'el dia sigue existiendo para los demas grados');
  const s8 = rowOf(r, 's1'), s10 = rowOf(r10, 's201'); // s1 = 8vo BYS A, s201 = 10mo BYS A
  assert.strictEqual(s8.cells[i9], '-');
  assert.notStrictEqual(s10.cells[i9], '-');
  const d8 = s8.counts.P + s8.counts.T + s8.counts.A + s8.counts.E;
  assert.strictEqual(d8, r.days.length - 1, 'el dia de suspension no suma ni resta');
  assert.strictEqual(s8.rate, 100); // s1 asistio todos sus dias escolares
  assert.ok(r.calendarNotes.some(n => /Suspension 8vo/.test(n) && /8vo BYS/.test(n)));
});

test('suspension de un grado: reporte diario de ese grado avisa; el de otro grado funciona', async (t) => {
  today(t);
  exceptions = [HOLIDAY, rule({ scope: 'GRADES', scopes: [{ gradeName: '8vo BYS' }] })];
  const a = (await json('/reports/preview?type=daily&date=2026-12-09&grade=8vo%20BYS')).body;
  assert.match(a.notSchoolDay, /no tiene dias escolares/);
  assert.strictEqual((await get('/reports/export?type=daily&date=2026-12-09&grade=8vo%20BYS')).status, 422);
  const b = (await json('/reports/preview?type=daily&date=2026-12-09&grade=10mo%20BYS')).body;
  assert.strictEqual(b.notSchoolDay, null);
  assert.strictEqual(b.stats.students, 200);
});

test('suspension de una seccion: solo esa seccion', async (t) => {
  today(t);
  exceptions = [HOLIDAY, rule({ scope: 'SECTIONS', scopes: [{ gradeId: '8vo BYS|A' }] })];
  const r = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=1')).body;
  const i9 = r.days.findIndex(d => d.date === '2026-12-09');
  assert.strictEqual(rowOf(r, 's1').cells[i9], '-');      // 8vo BYS A
  assert.notStrictEqual(rowOf(r, 's101').cells[i9], '-'); // 8vo BYS B
});

test('vacaciones de varios dias para todo el colegio: salen del reporte y del porcentaje', async (t) => {
  today(t);
  exceptions = [HOLIDAY, rule({ type: 'VACATION', name: 'Vacaciones', dateFrom: D('2026-12-02'), dateTo: D('2026-12-03') })];
  const r = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=1')).body;
  assert.deepStrictEqual(r.days.map(d => d.date), ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11']);
  assert.ok(r.calendarNotes.some(n => /Vacaciones/.test(n)));
});

test('sabado de recuperacion de un grado: cuenta para ese grado y no para los demas', async (t) => {
  today(t);
  const extra = students.filter(s => s.grade.name === '11mo HS').map(s => ({ studentId: s.id, date: D('2026-12-05'), status: 'PRESENT', checkInTime: new Date('2026-12-05T13:00:00Z'), student: s }));
  attendances.push(...extra);
  try {
    exceptions = [HOLIDAY, rule({ type: 'MAKEUP', name: 'Recuperacion', countsAttendance: true, scope: 'GRADES', scopes: [{ gradeName: '11mo HS' }], dateFrom: D('2026-12-05'), dateTo: D('2026-12-05') })];
    const r = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=4')).body; // 11mo HS
    const r8 = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=200&page=1')).body; // 8vo BYS
    const i5 = r.days.findIndex(d => d.date === '2026-12-05');
    assert.ok(i5 >= 0, 'el sabado habilitado aparece');
    const s11 = r.rows[0], s8 = r8.rows[0];
    assert.notStrictEqual(s11.cells[i5], '-');
    assert.strictEqual(s8.cells[r8.days.findIndex(d => d.date === '2026-12-05')], '-');
    // sin la regla, el sabado nunca cuenta
    exceptions = [HOLIDAY];
    assert.ok(!(await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=1')).body.days.some(d => d.date === '2026-12-05'));
  } finally {
    for (const e of extra) attendances.splice(attendances.indexOf(e), 1);
  }
});

test('actividad opcional (asistencia propia) no cambia el reporte oficial', async (t) => {
  today(t);
  const base = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=1')).body;
  exceptions = [HOLIDAY, rule({ type: 'VOLUNTEERING', mandatory: false, countsAttendance: true, separateAttendance: true })];
  const withAct = (await json('/reports/preview?type=monthly&month=12&year=2026&pageSize=1')).body;
  assert.deepStrictEqual(withAct.days, base.days);
  assert.deepStrictEqual(withAct.stats, base.stats);
  assert.deepStrictEqual(withAct.calendarNotes, base.calendarNotes);
});

test('el Excel indica los dias del calendario que no cuentan y marca "-" a quien no tuvo clases', async (t) => {
  today(t);
  exceptions = [HOLIDAY, rule({ name: 'Suspension 8vo', scope: 'GRADES', scopes: [{ gradeName: '8vo BYS' }] })];
  const res = await get('/reports/export?type=monthly&month=12&year=2026&grade=8vo%20BYS');
  assert.strictEqual(res.status, 200);
  const wb = await xlsx(Buffer.from(await res.arrayBuffer()));
  const rows = sheetRows(wb.worksheets[0]);
  assert.ok(rows.some(r => /Calendario escolar/.test(String(r[0])) && /Suspension 8vo/.test(String(r[0]))));
});

test('nombre de archivo editable: se limpia, conserva la extension y vuelve al automatico si queda vacio', async (t) => {
  today(t);
  const base = '/reports/export?type=daily&date=2026-12-10&grade=11mo%20HS&section=A&mode=selection';
  const cd = async (name) => (await get(`${base}&fileName=${encodeURIComponent(name)}`)).headers.get('content-disposition');
  assert.match(await cd('Mi reporte de Diciembre'), /filename="Mi_reporte_de_Diciembre\.xlsx"/);
  assert.match(await cd('Asistencia 11mo.xlsx'), /filename="Asistencia_11mo\.xlsx"/);          // no duplica la extension
  assert.match(await cd('Ñandú/..\\<>:"|?*'), /filename="Nandu\.xlsx"/);                     // sin tildes ni caracteres invalidos
  assert.match(await cd('   '), /filename="ATTENDVO_Diario_11mo_HS_Seccion_A_2026-12-10\.xlsx"/); // vacio: nombre automatico
  assert.match(await cd('../../etc/passwd'), /filename="etc_passwd\.xlsx"/);                  // sin rutas
});

test('nombre editable en ZIP: la extension siempre es .zip', async (t) => {
  today(t);
  const res = await get('/reports/export?type=monthly&month=12&year=2026&mode=zip&fileName=Entrega%20docentes.xlsx');
  assert.match(res.headers.get('content-disposition'), /filename="Entrega_docentes\.zip"/);
});
