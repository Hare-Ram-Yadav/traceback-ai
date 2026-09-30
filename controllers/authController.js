const User = require('../models/user');
//home page controller
exports.getHomePage = (req, res) => {
    res.render('index', {
        pageTitle: 'Home',
        welcomeMessage: 'Welcome to Our Website'
    });
};
// Controller to handle user registration
exports.registerUser = async (req, res) => {
    try {
        const { name, email, password } = req.body;
        //new user instance
        const newUser = new User({ name, email, password });
        await newUser.save();
        //success response
        res.render('success', { name });
    } catch (error) {
        res.status(500).send('Error registering user: ' + error.message);
    }
};

exports.getAboutPage = (req, res) => {
    res.render('about', {
        pageTitle: 'About',
        aboutMessage: 'This is the about page.'
    });
};