exports.requireAuth = async (req, res, next) => {
    if (!req.session.userId) {
        return res.redirect('/login');
    }

    const User = require('../models/user');
    const user = await User.findById(req.session.userId).select('accountStatus role').lean();
    if (!user) {
        req.session.destroy(() => {});
        res.clearCookie('connect.sid');
        return res.redirect('/login');
    }
    if (user.accountStatus === 'suspended') {
        req.session.destroy(() => {});
        res.clearCookie('connect.sid');
        return res.status(403).send('Your account has been suspended. Please contact an administrator.');
    }
    req.session.userRole = user.role;

    next();
};

exports.requireClaimVerifier = async (req, res, next) => {
    if (!req.session.userId) {
        return res.redirect('/login');
    }

    const User = require('../models/user');
    const user = await User.findById(req.session.userId).select('role accountStatus').lean();
    if (!user || user.accountStatus === 'suspended' || !['claim_verifier', 'admin'].includes(user.role)) {
        return res.status(403).send('Claim verification access is restricted to the verification team.');
    }

    next();
};

exports.requireAdmin = async (req, res, next) => {
    if (!req.session.userId) {
        return res.redirect('/login');
    }

    const User = require('../models/user');
    const user = await User.findById(req.session.userId).select('role accountStatus').lean();
    if (!user || user.accountStatus === 'suspended' || user.role !== 'admin') {
        return res.status(403).send('This page is restricted to administrators.');
    }

    next();
};

const jwt = require('jsonwebtoken');
const User = require('../models/user');

const getJwtSecret = () => process.env.JWT_SECRET || process.env.SESSION_SECRET;

exports.signUserToken = (user) => {
    const secret = getJwtSecret();
    if (!secret) {
        throw new Error('JWT_SECRET or SESSION_SECRET must be configured.');
    }
    return jwt.sign(
        { sub: user._id.toString(), role: user.role || 'user' },
        secret,
        { expiresIn: process.env.JWT_EXPIRES_IN || '8h', issuer: 'traceback-ai' }
    );
};

exports.requireJwtAuth = async (req, res, next) => {
    const authorization = req.get('authorization') || '';
    const [scheme, token] = authorization.split(' ');
    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ error: 'Bearer authentication is required.' });
    }

    try {
        const secret = getJwtSecret();
        if (!secret) {
            return res.status(500).json({ error: 'Authentication is not configured.' });
        }
        const payload = jwt.verify(token, secret, { issuer: 'traceback-ai' });
        const user = await User.findById(payload.sub).select('_id name email role plan accountStatus').lean();
        if (!user) {
            return res.status(401).json({ error: 'The authenticated account no longer exists.' });
        }
        if (user.accountStatus === 'suspended') {
            return res.status(403).json({ error: 'Your account has been suspended.' });
        }
        req.apiUser = user;
        next();
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({ error: 'Authentication token has expired.' });
        }
        return res.status(401).json({ error: 'Authentication token is invalid.' });
    }
};

exports.requireJwtRole = (...roles) => (req, res, next) => {
    if (!req.apiUser || !roles.includes(req.apiUser.role)) {
        return res.status(403).json({ error: 'You do not have permission to perform this operation.' });
    }
    next();
};