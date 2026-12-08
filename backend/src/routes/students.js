const router = require('express').Router();
const c = require('../controllers/studentsController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');

// Quien puede modificar estudiantes. La consulta es para todo el personal autenticado.
const canWrite = requireRole(...require('../lib/roles').STUDENT_WRITERS);

router.use(auth);
router.get('/', c.getStudents);
router.post('/', canWrite, c.createStudent);
router.get('/:id/stats', c.getStudentStats);
router.get('/:id', c.getStudent);
router.put('/:id', canWrite, c.updateStudent);
router.patch('/:id/rfid', canWrite, c.assignRfid);
router.delete('/:id', canWrite, c.deleteStudent);

module.exports = router;
