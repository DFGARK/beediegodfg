const router = require('express').Router();
const c = require('../controllers/calendarController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const { CALENDAR_MANAGERS } = require('../lib/roles');

router.use(auth);
router.get('/', c.list);
router.post('/', requireRole(...CALENDAR_MANAGERS), c.create);
router.delete('/:id', requireRole(...CALENDAR_MANAGERS), c.remove);

module.exports = router;
