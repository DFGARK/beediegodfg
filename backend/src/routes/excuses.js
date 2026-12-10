const router = require('express').Router();
const c = require('../controllers/excusesController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const { EXCUSE_WRITERS, EXCUSE_APPROVERS } = require('../lib/roles');

const canWrite = requireRole(...EXCUSE_WRITERS);
// Los docentes no aprueban excusas: solo Coordinacion (decision del colegio).
const canReview = requireRole(...EXCUSE_APPROVERS);

router.use(auth);
router.get('/', c.getExcuses);
router.get('/:id', c.getExcuse);
router.post('/', canWrite, c.createExcuse);
router.put('/:id', canWrite, c.updateExcuse);
router.post('/:id/approve', canReview, c.approveExcuse);
router.post('/:id/reject', canReview, c.rejectExcuse);
router.post('/:id/request-info', canReview, c.requestInfo);
router.delete('/:id', canWrite, c.deleteExcuse);

module.exports = router;
