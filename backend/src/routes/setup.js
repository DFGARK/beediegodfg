const express = require('express');
const router = express.Router();
const c = require('../controllers/setupController');

router.get('/status', c.status);
router.post('/install', c.install);
router.post('/restore', express.raw({ type: 'application/octet-stream', limit: '200mb' }), c.restore);

module.exports = router;
