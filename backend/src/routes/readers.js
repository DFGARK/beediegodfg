const router = require('express').Router();
const c = require('../controllers/readersController');
const auth = require('../middleware/auth');
const readerAuth = require('../middleware/readerAuth');
const requireRole = require('../middleware/requireRole');

const canManage = requireRole('ADMIN', 'DIRECTOR');
const canLink = requireRole('ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR');
const canResolveUids = requireRole('ADMIN', 'DIRECTOR', 'SECRETARY', 'COORDINATOR');

router.get('/unknown-uids', auth, c.getUnknownUids);
router.delete('/unknown-uids/:uid', auth, canResolveUids, c.deleteUnknownUid);
router.get('/link-sessions/:sid', auth, canLink, c.getLink);
router.post('/link-sessions/:sid/discard', auth, canLink, c.discardLink);
router.post('/link-sessions/:sid/cancel', auth, canLink, c.cancelLink);
router.post('/link-sessions/:sid/confirm', auth, canLink, c.confirmLink);
router.get('/', auth, c.getReaders);
router.post('/', auth, canManage, c.createReader);
router.put('/:id', auth, canManage, c.updateReader);
router.delete('/:id', auth, canManage, c.deleteReader);
router.post('/:id/credential', auth, canManage, c.rotateCredential);
router.delete('/:id/credential', auth, canManage, c.revokeCredential);
router.get('/:id/link-session', auth, canLink, c.activeLink);
router.post('/:id/link-sessions', auth, canLink, c.startLink);
router.post('/:id/heartbeat', readerAuth, c.heartbeat);
router.post('/:id/capture', readerAuth, c.captureUid);

module.exports = router;
