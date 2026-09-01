const express = require('express');
const router = express.Router();
const auth = require('../middlewares/auth.middleware');
const { getWealthSummary } = require('../controllers/wealth.controller');

router.get('/summary', auth, getWealthSummary);

module.exports = router;
