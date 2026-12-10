// Padres y encargados (administracion desde el panel del personal).
const router = require('express').Router();
const c = require('../controllers/guardiansController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const { GUARDIAN_MANAGERS, FAMILY_ADMINS } = require('../lib/roles');

const canManage = requireRole(...GUARDIAN_MANAGERS);
const canAdmin = requireRole(...FAMILY_ADMINS);

router.use(auth);
router.get('/module', canManage, c.moduleStatus);
router.put('/module', canAdmin, c.setModule);
router.get('/notifications/stats', canAdmin, c.stats);
router.get('/import/template', canManage, c.importTemplate);
router.post('/import/analyze', canManage, c.importAnalyze);
router.post('/import/commit', canManage, c.importCommit);
router.get('/', canManage, c.list);
router.post('/', canManage, c.create);
router.put('/:id', canManage, c.update);
router.post('/:id/students', canManage, c.link);
router.delete('/:id/students/:studentId', canManage, c.unlink);
router.post('/:id/status', canManage, c.setActive);
router.post('/:id/invite', canManage, c.invite);

module.exports = router;
