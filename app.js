const express = require('express');
const router = express.Router();
const path = require('path');
const connectDB = require('./config/db');

// Connect to the database
connectDB();
const app = express();
const PORT = 3000;

// 2 middleware to parse incoming request bodies
app.use(express.json());
app.use(express.urlencoded({ extended: true }));


// Set the view engine to EJS
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));

// Import routes
const authRoutes = require('./routes/authRoutes');

// Use routes
app.use('/', authRoutes);

//get request to display the registration form
app.get('/register', (req, res) => {
    res.render('user/register');
});

// Start the server
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});