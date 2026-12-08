const router = require('express').Router();
const c = require('../controllers/bulkAttendanceController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const { BULK_WRITERS } = require('../lib/roles');

// El registro masivo de asistencia oficial esta reservado a Coordinacion y roles autorizados.
router.use(auth, requireRole(...BULK_WRITERS));
router.get('/', c.list);
router.post('/eligible', c.eligible);
router.post('/', c.createDraft);
router.get('/export/history', c.exportHistory);
router.get('/:id', c.detail);
router.get('/:id/export', c.exportBatch);
router.put('/:id', c.updateDraft);
router.delete('/:id', c.discardDraft);
router.post('/:id/preview', c.preview);
router.post('/:id/confirm', c.confirm);
router.post('/:id/revert', c.revert);

module.exports = router;
