const router = require('express').Router();
const c = require('../controllers/backupsController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');

router.use(auth, requireRole('ADMIN'));
router.get('/', c.status);
router.post('/run', c.runNow);
router.get('/download', c.download);

module.exports = router;
