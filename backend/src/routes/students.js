const router = require('express').Router();
const c = require('../controllers/studentsController');
const imp = require('../controllers/studentImportController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');

// Quien puede modificar estudiantes. La consulta es para todo el personal autenticado.
const canWrite = requireRole(...require('../lib/roles').STUDENT_WRITERS);

router.use(auth);
router.get('/', c.getStudents);
// Importacion / exportacion (antes de '/:id' para que no se confundan con un id).
router.get('/import/template', canWrite, imp.importTemplate);
router.post('/import/analyze', canWrite, imp.analyzeImport);
router.post('/import/commit', canWrite, imp.commitImport);
router.get('/export', canWrite, imp.exportStudents);
router.post('/', canWrite, c.createStudent);
router.get('/:id/stats', c.getStudentStats);
router.get('/:id/card-history', canWrite, c.cardHistory);
router.get('/:id', c.getStudent);
router.put('/:id', canWrite, c.updateStudent);
router.patch('/:id/rfid', canWrite, c.assignRfid);
router.patch('/:id/rfid-block', canWrite, c.blockRfid);
// Eliminar de forma permanente es mas delicado que desactivar: solo ADMIN y DIRECTOR.
const canPurge = requireRole('ADMIN', 'DIRECTOR');
router.get('/:id/delete-preview', canPurge, c.deletePreview);
router.delete('/:id/permanent', canPurge, c.deletePermanent);
router.delete('/:id', canWrite, c.deleteStudent);

module.exports = router;
