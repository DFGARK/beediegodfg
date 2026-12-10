// Cuenta de demostracion de ATTENDVO Family con DATOS FICTICIOS.
// Uso (solo en la base de PRUEBAS / Preview, nunca en la de produccion):
//   ALLOW_FAMILY_DEMO=true node scripts/family-demo.js [--con-asistencias]
// Crea: grado "DEMO Family" seccion "A", dos estudiantes ficticios (codigos DEMO-FAM-1/2) y el
// encargado demo.family@attendvo.test (isDemo=true) vinculado a ambos. Imprime la contrasena UNA vez.
// Se puede ejecutar de nuevo: reutiliza lo que ya existe y genera una contrasena nueva.
// SIN PROBAR contra una base real (en el entorno de desarrollo no hay motor de Prisma).
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

if (process.env.ALLOW_FAMILY_DEMO !== 'true') {
  console.error('Bloqueado: define ALLOW_FAMILY_DEMO=true y usa la base de PRUEBAS (no la de produccion).');
  process.exit(1);
}
const prisma = new PrismaClient();
(async () => {
  const school = await prisma.school.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!school) throw new Error('No hay colegio en la base');
  const year = new Date().getFullYear();
  const grade = await prisma.grade.upsert({
    where: { name_section_year_schoolId: { name: 'DEMO Family', section: 'A', year, schoolId: school.id } },
    update: {}, create: { name: 'DEMO Family', section: 'A', year, schoolId: school.id },
  });
  const kids = [];
  for (const [i, fn] of [[1, 'Valeria'], [2, 'Tomas']]) {
    const code = `DEMO-FAM-${i}`;
    kids.push(await prisma.student.upsert({
      where: { studentCode: code }, update: {},
      create: { studentCode: code, firstName: fn, lastName: 'Demo', gradeId: grade.id, schoolId: school.id },
    }));
  }
  const password = `Demo${crypto.randomInt(100000, 999999)}x`;
  const email = 'demo.family@attendvo.test';
  const g = await prisma.guardian.upsert({
    where: { email },
    update: { passwordHash: await bcrypt.hash(password, 10), isActive: true, tokenVersion: { increment: 1 } },
    create: { email, schoolId: school.id, firstName: 'Familia', lastName: 'Demo', isDemo: true, passwordHash: await bcrypt.hash(password, 10), activatedAt: new Date(), notifyEmail: false, notifyPush: false },
  });
  for (const k of kids) {
    await prisma.guardianStudent.upsert({
      where: { guardianId_studentId: { guardianId: g.id, studentId: k.id } },
      update: { isActive: true }, create: { schoolId: school.id, guardianId: g.id, studentId: k.id, relationship: 'Demo', createdBy: 'script demo' },
    });
  }
  if (process.argv.includes('--con-asistencias')) {
    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    for (let d = 1; d <= 20; d++) {
      const date = new Date(today.getTime() - d * 86400000);
      if ([0, 6].includes(date.getUTCDay())) continue;
      for (const k of kids) {
        if (d % 7 === 0 && k === kids[1]) continue; // alguna ausencia
        await prisma.attendance.upsert({
          where: { studentId_date: { studentId: k.id, date } }, update: {},
          create: { studentId: k.id, date, status: d % 5 === 0 ? 'LATE' : 'PRESENT', source: 'MANUAL', isManual: true, checkInTime: new Date(date.getTime() + 13.5 * 3600e3) },
        });
      }
    }
  }
  await prisma.school.update({ where: { id: school.id }, data: { familyEnabled: true } });
  console.log('\nCuenta demo lista (guarda la contrasena: no se vuelve a mostrar)');
  console.log(`  Correo:     ${email}`);
  console.log(`  Contrasena: ${password}`);
  console.log('  Recuerda: el servidor tambien necesita FAMILY_ENABLED=true.\n');
  await prisma.$disconnect();
})().catch(async (e) => { console.error(e.message); await prisma.$disconnect(); process.exit(1); });
