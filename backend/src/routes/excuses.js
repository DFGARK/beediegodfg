const router = require('express').Router();
const { getExcuses, createExcuse, deleteExcuse } = require('../controllers/excusesController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');

// Los docentes no aprueban excusas: solo Coordinacion/administracion (decision del colegio).
const canApprove = requireRole('ADMIN', 'DIRECTOR', 'SECRETARY');

router.use(auth);
router.get('/', getExcuses);
router.post('/', canApprove, createExcuse);
router.delete('/:id', canApprove, deleteExcuse);

module.exports = router;
