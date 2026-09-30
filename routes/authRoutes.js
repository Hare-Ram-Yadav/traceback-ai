const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');

router.get('/', authController.getHomePage);
router.get('/about', authController.getAboutPage);
// Route to handle user registration
router.post('/register', authController.registerUser);

module.exports = router;