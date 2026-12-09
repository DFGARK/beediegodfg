const router = require('express').Router();
const c = require('../controllers/attendanceController');
const auth = require('../middleware/auth');
const readerAuth = require('../middleware/readerAuth');
const requireRole = require('../middleware/requireRole');

router.post('/register', readerAuth, c.registerAttendance);
router.get('/today', auth, c.getToday);
router.get('/stats', auth, c.getStats);
router.get('/stats-by-grade', auth, c.statsByGrade);
router.get('/date/:date', auth, c.getByDate);
router.get('/student/:id/history', auth, c.getStudentHistory);
router.post('/manual', auth, requireRole('ADMIN', 'DIRECTOR', 'SECRETARY', 'TEACHER', 'COORDINATOR'), c.manualAttendance);

module.exports = router;
