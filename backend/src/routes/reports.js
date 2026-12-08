const router = require('express').Router();
const c = require('../controllers/reportsController');
const auth = require('../middleware/auth');

router.use(auth);
router.get('/preview', c.previewReport);
router.get('/export', c.exportReport);
router.get('/student/:id/preview', c.studentPreview);
router.get('/student/:id', c.studentReport);
// Compatibilidad con clientes anteriores.
router.get('/daily', c.dailyReport);
router.get('/monthly', c.monthlyReport);

module.exports = router;
