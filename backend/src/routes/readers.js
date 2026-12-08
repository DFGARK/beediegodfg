const router = require('express').Router();
const c = require('../controllers/readersController');
const auth = require('../middleware/auth');
const apiKey = require('../middleware/apiKey');
const requireRole = require('../middleware/requireRole');

const canManage = requireRole('ADMIN', 'DIRECTOR');
const canResolveUids = requireRole('ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR');

router.get('/unknown-uids', auth, c.getUnknownUids);
router.delete('/unknown-uids/:uid', auth, canResolveUids, c.deleteUnknownUid);
router.get('/', auth, c.getReaders);
router.post('/', auth, canManage, c.createReader);
router.put('/:id', auth, canManage, c.updateReader);
router.delete('/:id', auth, canManage, c.deleteReader);
router.post('/:id/heartbeat', apiKey, c.heartbeat);

module.exports = router;
