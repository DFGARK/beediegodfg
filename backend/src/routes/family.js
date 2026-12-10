// ATTENDVO Family (portal de padres). Sesion propia de encargado; nunca la del personal.
const router = require('express').Router();
const c = require('../controllers/familyController');
const guardianAuth = require('../middleware/guardianAuth');

router.get('/status', c.status);
router.post('/auth/login', c.login);
router.post('/auth/activate', c.activate);
router.post('/auth/forgot', c.forgot);
router.post('/auth/reset', c.reset);

router.use(guardianAuth);
router.get('/me', c.me);
router.put('/password', c.changePassword);
router.get('/students/:id/today', c.today);
router.get('/students/:id/calendar', c.calendar);
router.get('/students/:id/report', c.report);
router.get('/excuses', c.listExcuses);
router.post('/excuses', c.createExcuse);
router.post('/excuses/:id/respond', c.respondExcuse);
router.get('/notifications', c.notifications);
router.post('/notifications/read-all', c.markRead);
router.post('/notifications/:id/read', c.markRead);
router.put('/preferences', c.updatePreferences);
router.get('/push/config', c.pushConfig);
router.post('/push/subscribe', c.pushSubscribe);
router.post('/push/unsubscribe', c.pushUnsubscribe);

module.exports = router;
