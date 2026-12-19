const express = require('express');
const path = require('path');
const session = require('express-session');
const MongoStoreModule = require('connect-mongo');
const MongoStore = MongoStoreModule.default || MongoStoreModule;
const { randomBytes } = require('crypto');
require('dotenv').config();
const connectDB = require('./config/db');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const matchingService = require('./services/matchingService');

const app = express();
const PORT = process.env.PORT || 3000;
const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/traceBack-ai';
const sessionSecret = process.env.SESSION_SECRET ||
    (process.env.NODE_ENV === 'production' ? null : randomBytes(32).toString('hex'));
process.env.JWT_SECRET ||= process.env.SESSION_SECRET || sessionSecret;

if (!sessionSecret) {
    throw new Error('SESSION_SECRET must be configured in production.');
}
if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
}

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'same-origin' },
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", 'https://cdn.tailwindcss.com', 'https://cdn.jsdelivr.net'],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdn.jsdelivr.net'],
            fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
            imgSrc: ["'self'", 'data:', 'blob:'],
            connectSrc: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'self'"],
            upgradeInsecureRequests: null
        }
    }
}));

app.use((req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        if (elapsedMs > 500) {
            console.warn(`Slow request ${req.method} ${req.originalUrl}: ${elapsedMs.toFixed(1)}ms`);
        }
    });
    next();
});

const getAllowedRequestHosts = (req) => {
    const hosts = new Set();
    const addHost = (value) => {
        if (!value) return;
        const normalized = value.split(',')[0].trim().toLowerCase();
        if (normalized) hosts.add(normalized);
    };

    addHost(req.get('host'));
    addHost(req.get('x-forwarded-host'));

    for (const value of (process.env.ALLOWED_ORIGINS || '').split(',')) {
        try {
            const url = new URL(value.trim());
            addHost(url.host);
        } catch {
            // Ignore empty or malformed optional allowed-origin entries.
        }
    }

    try {
        if (process.env.APP_URL) addHost(new URL(process.env.APP_URL).host);
    } catch {
        // APP_URL is optional and will be ignored when malformed.
    }

    return hosts;
};

app.locals.getAllowedRequestHosts = getAllowedRequestHosts;

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: process.env.NODE_ENV === 'production' ? 30 : 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many authentication requests. Try again later.' }
});
app.use([
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/login',
    '/user/login',
    '/register',
    '/user/register',
    '/forgot-password',
    '/reset-password'
], authLimiter);

const mutationLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: process.env.NODE_ENV === 'production' ? 60 : 200,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait and try again.' }
});
app.use(['/api/items', '/api/claims', '/api/matches', '/items', '/claims'], mutationLimiter);

app.use(session({
    secret: sessionSecret,
    store: MongoStore.create({
        mongoUrl: mongoUri,
        collectionName: 'sessions',
        ttl: 60 * 60 * 24
    }),
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 24 * 60 * 60 * 1000
    }
}));

// Cross-site request origin verification for session-authenticated state changes.
app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/api/')) {
        return next();
    }
    const secFetchSite = (req.get('sec-fetch-site') || '').toLowerCase();
    if (secFetchSite === 'cross-site') {
        return res.status(403).send('Cross-site request blocked.');
    }
    const originHeader = req.get('origin') || req.get('referer');
    if (!originHeader || (originHeader === 'null' && secFetchSite === 'same-origin')) {
        return next();
    }
    try {
        const originHost = new URL(originHeader).host.toLowerCase();
        const allowedHosts = getAllowedRequestHosts(req);
        if (!allowedHosts.has(originHost)) {
            return res.status(403).send('Cross-site request blocked.');
        }
    } catch {
        return res.status(403).send('Invalid request origin.');
    }
    next();
});

app.use((req, res, next) => {
    res.locals.currentUser = req.session.userId
        ? { id: req.session.userId, name: req.session.userName, role: req.session.userRole || 'user' }
        : null;
    next();
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));

const authRoutes = require('./routes/authRoutes');
const itemRoutes = require('./routes/itemRoutes');
const apiRoutes = require('./routes/apiRoutes');
app.use('/', authRoutes);
app.use('/', itemRoutes);
app.use('/api', apiRoutes);

app.use((error, req, res, next) => {
    if (error && error.name === 'MulterError') {
        const message = error.code === 'LIMIT_FILE_SIZE'
            ? 'The item photo must be 5 MB or smaller.'
            : 'Please upload a valid JPEG, PNG, or WebP image.';
        if (req.path.startsWith('/api/')) {
            return res.status(400).json({ error: message });
        }
        if (req.session) {
            req.session.reportNotice = { type: 'error', message };
            return res.redirect('/#report');
        }
        return res.status(400).send(message);
    }
    next(error);
});

const startServer = async () => {
    await connectDB();
    matchingService.warmup();
    const server = app.listen(PORT, () => {
        console.log(`Server is running on http://localhost:${PORT}`);
    });
    return server;
};

if (require.main === module) {
    startServer().catch((error) => {
        console.error('Unable to start the server:', error.message);
        process.exitCode = 1;
    });
}

module.exports = { app, startServer };
