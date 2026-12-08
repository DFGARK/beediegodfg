const router = require('express').Router();
const { getGrades, createGrade, deleteGrade } = require('../controllers/gradesController');
const auth = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');

const canManage = requireRole('ADMIN', 'DIRECTOR');

router.use(auth);
router.get('/', getGrades);
router.post('/', canManage, createGrade);
router.delete('/:id', canManage, deleteGrade);

module.exports = router;
