const User = require('../models/user');
const Item = require('../models/item');
const Claim = require('../models/claim');
const Match = require('../models/match');
const Notification = require('../models/notification');
const ItemHistory = require('../models/itemHistory');
const ModerationReport = require('../models/moderationReport');
const AdminAuditLog = require('../models/adminAuditLog');
const matchingService = require('../services/matchingService');
const { recordAdminAudit } = require('../services/historyService');
const bcrypt = require('bcrypt');
const { promisify } = require('util');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

const CLOSED_STATUSES = matchingService.CLOSED_STATUSES;

const removeUploadedFile = (imageUrl) => {
    if (imageUrl && imageUrl.startsWith('/uploads/')) {
        const fullPath = path.join(__dirname, '..', 'public', imageUrl);
        if (fs.existsSync(fullPath)) {
            try {
                fs.unlinkSync(fullPath);
            } catch {
                // Ignore cleanup failure for uploaded file.
            }
        }
    }
};

const getSafeNextPath = (value) => {
    if (typeof value !== 'string' || !value) {
        return '/';
    }

    try {
        const target = new URL(value, 'http://localhost');
        if (target.origin !== 'http://localhost' || !target.pathname.startsWith('/')) {
            return '/';
        }
        return `${target.pathname}${target.search}${target.hash}`;
    } catch {
        return '/';
    }
};

exports.getLoginPage = (req, res) => {
    res.render('user/login', {
        pageTitle: 'Login',
        next: getSafeNextPath(req.query.next)
    });
};

exports.getRegisterPage = (req, res) => {
    res.render('user/register', {
        pageTitle: 'Register'
    });
};

exports.registerUser = async (req, res) => {
    try {
        const { firstName, lastName, name, email, phone, password, confirmPassword } = req.body || {};
        const normalizedName = (typeof name === 'string' ? name.trim() : '') ||
            [firstName, lastName]
                .filter((part) => typeof part === 'string')
                .map((part) => part.trim())
                .filter(Boolean)
                .join(' ');
        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const normalizedPhone = typeof phone === 'string' ? phone.trim().slice(0, 30) : '';

        if (!normalizedName ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
            typeof password !== 'string' ||
            password.length < 8) {
            return res.status(400).render('user/register', {
                pageTitle: 'Register',
                message: 'Enter your name, a valid email address, and a password of at least 8 characters.'
            });
        }
        if (confirmPassword !== undefined && confirmPassword !== '' && password !== confirmPassword) {
            return res.status(400).render('user/register', {
                pageTitle: 'Register',
                message: 'Passwords do not match.'
            });
        }

        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser) {
            return res.status(409).render('user/register', {
                pageTitle: 'Register',
                message: 'An account with this email already exists.'
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const newUser = new User({
            name: normalizedName,
            email: normalizedEmail,
            phone: normalizedPhone,
            password: hashedPassword
        });
        await newUser.save();
        await promisify(req.session.regenerate).bind(req.session)();
        req.session.userId = newUser._id.toString();
        req.session.userName = newUser.name;
        req.session.userRole = newUser.role;
        res.redirect('/dashboard');
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).render('user/register', {
                pageTitle: 'Register',
                message: 'An account with this email already exists.'
            });
        }

        res.status(500).send('Error registering user: ' + error.message);
    }
};

exports.loginUser = async (req, res) => {
    try {
        const { email, password } = req.body || {};
        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const user = normalizedEmail && typeof password === 'string'
            ? await User.findOne({ email: normalizedEmail })
            : null;

        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).render('user/login', {
                pageTitle: 'Login',
                next: getSafeNextPath(req.body.next),
                message: 'Invalid email or password.'
            });
        }
        if (user.accountStatus === 'suspended') {
            return res.status(403).render('user/login', {
                pageTitle: 'Login',
                next: getSafeNextPath(req.body.next),
                message: 'Your account has been suspended. Please contact an administrator.'
            });
        }

        await promisify(req.session.regenerate).bind(req.session)();
        req.session.userId = user._id.toString();
        req.session.userName = user.name;
        req.session.userRole = user.role;
        const safeNext = getSafeNextPath(req.body.next);
        res.redirect(safeNext && safeNext !== '/' ? safeNext : '/dashboard');
    } catch (error) {
        res.status(500).send('Error logging in: ' + error.message);
    }
};

exports.getForgotPasswordPage = (req, res) => {
    res.render('user/forgot-password', {
        pageTitle: 'Forgot password',
        message: req.query.message || ''
    });
};

exports.requestPasswordReset = async (req, res) => {
    try {
        const normalizedEmail = typeof req.body.email === 'string'
            ? req.body.email.trim().toLowerCase()
            : '';
        const user = normalizedEmail ? await User.findOne({ email: normalizedEmail }) : null;

        if (user) {
            const resetToken = crypto.randomBytes(32).toString('hex');
            user.passwordResetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
            user.passwordResetExpires = new Date(Date.now() + 60 * 60 * 1000);
            await user.save();

            const allowedHosts = req.app.locals.getAllowedRequestHosts
                ? req.app.locals.getAllowedRequestHosts(req)
                : new Set();
            const reqHost = (req.get('host') || '').toLowerCase();
            const baseUrl = process.env.APP_URL || (allowedHosts.has(reqHost) ? `${req.protocol}://${reqHost}` : 'http://localhost:3000');
            const resetUrl = `${baseUrl.replace(/\/$/, '')}/reset-password/${resetToken}`;

            if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
                const transporter = nodemailer.createTransport({
                    host: process.env.SMTP_HOST,
                    port: Number(process.env.SMTP_PORT || 587),
                    secure: process.env.SMTP_SECURE === 'true',
                    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
                });
                await transporter.sendMail({
                    from: process.env.SMTP_FROM || process.env.SMTP_USER,
                    to: user.email,
                    subject: 'Reset your TraceBack AI password',
                    text: `Reset your password within 60 minutes: ${resetUrl}`,
                    html: `<p>Reset your password within 60 minutes:</p><p><a href="${resetUrl}">Reset password</a></p>`
                });
            } else if (process.env.NODE_ENV !== 'production') {
                return res.render('user/forgot-password', {
                    pageTitle: 'Forgot password',
                    message: 'Development reset link:',
                    resetUrl
                });
            }
        }

        res.render('user/forgot-password', {
            pageTitle: 'Forgot password',
            message: 'If an account exists for that email, password reset instructions have been sent.'
        });
    } catch (error) {
        res.status(500).send('Unable to request a password reset: ' + error.message);
    }
};

exports.getResetPasswordPage = async (req, res) => {
    const tokenHash = crypto.createHash('sha256').update(req.params.token).digest('hex');
    const user = await User.findOne({
        passwordResetTokenHash: tokenHash,
        passwordResetExpires: { $gt: new Date() }
    }).select('_id');

    if (!user) {
        return res.status(400).render('user/reset-password', {
            pageTitle: 'Reset password',
            token: req.params.token,
            error: 'This password reset link is invalid or has expired.',
            expired: true
        });
    }
    res.render('user/reset-password', {
        pageTitle: 'Reset password',
        token: req.params.token,
        error: null,
        expired: false
    });
};

exports.resetPassword = async (req, res) => {
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const confirmation = typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';
    if (password.length < 8) {
        return res.status(400).render('user/reset-password', {
            pageTitle: 'Reset password',
            token: req.params.token,
            error: 'Password must be at least 8 characters.',
            expired: false
        });
    }
    if (password !== confirmation) {
        return res.status(400).render('user/reset-password', {
            pageTitle: 'Reset password',
            token: req.params.token,
            error: 'Passwords do not match.',
            expired: false
        });
    }

    const tokenHash = crypto.createHash('sha256').update(req.params.token).digest('hex');
    const user = await User.findOne({
        passwordResetTokenHash: tokenHash,
        passwordResetExpires: { $gt: new Date() }
    });
    if (!user) {
        return res.status(400).render('user/reset-password', {
            pageTitle: 'Reset password',
            token: req.params.token,
            error: 'This password reset link is invalid or has expired.',
            expired: true
        });
    }

    user.password = await bcrypt.hash(password, 10);
    user.passwordResetTokenHash = null;
    user.passwordResetExpires = null;
    await user.save();
    await promisify(req.session.regenerate).bind(req.session)();
    req.session.userId = user._id.toString();
    req.session.userName = user.name;
    req.session.userRole = user.role;
    res.redirect('/dashboard');
};

exports.getDashboardPage = async (req, res) => {
    try {
        const user = await User.findById(req.session.userId);
        if (!user) {
            await promisify(req.session.destroy).bind(req.session)();
            res.clearCookie('connect.sid');
            return res.redirect('/login');
        }
        req.session.userRole = user.role;

        const [items, myClaims, incomingClaims, notifications] = await Promise.all([
            Item.find({ reportedBy: req.session.userId }).sort({ createdAt: -1 }).lean(),
            Claim.find({ claimant: req.session.userId })
                .populate('lostItem', 'itemName status')
                .populate('foundItem', 'itemName status location imageUrl')
                .sort({ createdAt: -1 })
                .lean(),
            Claim.find({ finder: req.session.userId })
                .populate('lostItem', 'itemName description location status')
                .populate('foundItem', 'itemName status location imageUrl')
                .populate('claimant', 'name')
                .sort({ createdAt: -1 })
                .lean(),
            Notification.find({ recipient: req.session.userId })
                .sort({ createdAt: -1 })
                .limit(20)
                .lean()
        ]);

        const lostItems = items.filter((item) => item.type === 'lost');
        const activeLostIds = lostItems
            .filter((item) => !CLOSED_STATUSES.includes(item.status))
            .map((item) => item._id);

        let persistedMatches = activeLostIds.length
            ? await Match.find({ lostItem: { $in: activeLostIds }, status: { $in: ['potential', 'confirmed'] } })
                .populate('lostItem', 'itemName status reportedBy')
                .populate('foundItem', 'itemName category description location eventDate imageUrl status brand color reportedBy')
                .sort({ similarityScore: -1 })
                .limit(20)
                .lean()
            : [];

        // Backfill matches once if user has active lost items with no stored matches yet and active found items exist.
        if (activeLostIds.length && !persistedMatches.length) {
            const activeFoundItems = await Item.find({
                type: 'found',
                reportedBy: { $ne: req.session.userId },
                status: { $nin: CLOSED_STATUSES }
            }).sort({ createdAt: -1 }).limit(100).lean();

            if (activeFoundItems.length) {
                try {
                    const activeLostDocs = lostItems.filter((item) => !CLOSED_STATUSES.includes(item.status));
                    await matchingService.persistMatches([...activeLostDocs, ...activeFoundItems], matchingService.defaultThreshold);
                    persistedMatches = await Match.find({ lostItem: { $in: activeLostIds }, status: { $in: ['potential', 'confirmed'] } })
                        .populate('lostItem', 'itemName status reportedBy')
                        .populate('foundItem', 'itemName category description location eventDate imageUrl status brand color reportedBy')
                        .sort({ similarityScore: -1 })
                        .limit(20)
                        .lean();
                } catch (error) {
                    console.error('MatchingAI backfill failed:', error.message);
                }
            }
        }

        const pendingOrApprovedClaimKeys = new Set(
            myClaims
                .filter((claim) => ['pending', 'under_review', 'approved'].includes(claim.status))
                .map((claim) => `${claim.lostItem?._id?.toString() || claim.lostItem}:${claim.foundItem?._id?.toString() || claim.foundItem}`)
        );

        const possibleMatches = persistedMatches
            .filter((m) =>
                m.lostItem &&
                m.foundItem &&
                String(m.foundItem.reportedBy) !== String(req.session.userId) &&
                !CLOSED_STATUSES.includes(m.foundItem.status) &&
                !pendingOrApprovedClaimKeys.has(`${m.lostItem._id.toString()}:${m.foundItem._id.toString()}`)
            )
            .map((m) => ({
                matchId: m._id.toString(),
                matchBand: m.matchBand || matchingService.classifyMatchBand(m.similarityScore),
                title: m.foundItem.itemName || 'Possible found item',
                status: `${Math.round(m.similarityScore)}% weighted similarity`,
                score: Math.round(m.similarityScore),
                componentScores: m.componentScores || {},
                description: m.foundItem.description || '',
                location: m.foundItem.location || '',
                imageUrl: m.foundItem.imageUrl || '',
                url: `/items/${m.foundItem._id}`,
                reasons: m.reasons || [],
                lostItemName: m.lostItem.itemName,
                lostItemId: m.lostItem._id.toString(),
                foundItemId: m.foundItem._id.toString(),
                isOwnFoundItem: String(m.foundItem.reportedBy) === String(req.session.userId)
            }))
            .slice(0, 10);

        const resolved = items.filter((item) => ['returned', 'recovered', 'resolved'].includes(item.status)).length;
        const pendingClaimsCount = myClaims.filter((c) => ['pending', 'under_review'].includes(c.status)).length +
            incomingClaims.filter((c) => ['pending', 'under_review'].includes(c.status)).length;
        const foundCount = items.filter((item) => item.type === 'found').length;

        const claimNotice = req.session.claimNotice || null;
        const reportNotice = req.session.reportNotice || null;
        const matchingNotice = req.session.matchingNotice || null;
        delete req.session.claimNotice;
        delete req.session.reportNotice;
        delete req.session.matchingNotice;

        const unreadNotifications = notifications.filter((n) => !n.read).length;

        const foundIds = items.filter((item) => item.type === 'found').map((item) => item._id);
        const activeFoundIds = items
            .filter((item) => item.type === 'found' && !CLOSED_STATUSES.includes(item.status))
            .map((item) => item._id);
        const foundMatchCount = activeFoundIds.length
            ? await Match.countDocuments({ foundItem: { $in: activeFoundIds }, status: { $in: ['potential', 'confirmed'] } })
            : 0;
        const totalMatchCount = possibleMatches.length + foundMatchCount;

        res.render('user/dashboard', {
            pageTitle: 'Dashboard',
            user,
            possibleMatches,
            myClaims,
            incomingClaims,
            claimNotice,
            reportNotice,
            matchingNotice,
            notifications,
            unreadNotifications,
            stats: {
                total: items.length,
                resolved,
                pending: items.length - resolved,
                pendingClaims: pendingClaimsCount,
                lost: lostItems.length,
                found: foundCount,
                foundMatchCount,
                response: totalMatchCount ? `${totalMatchCount} match(es)` : 'No matches'
            }
        });
    } catch (error) {
        res.status(500).send('Error loading dashboard: ' + error.message);
    }
};

exports.runMatching = async (req, res) => {
    try {
        const items = await Item.find({ status: { $nin: CLOSED_STATUSES } }).sort({ createdAt: -1 }).lean();
        const result = await matchingService.persistMatches(items, matchingService.defaultThreshold);
        req.session.matchingNotice = {
            type: 'success',
            message: `MatchingAI analysis completed. ${result.stored} active match(es) evaluated.`
        };
        res.redirect('/dashboard');
    } catch (error) {
        req.session.matchingNotice = {
            type: 'error',
            message: 'Unable to run MatchingAI right now: ' + error.message
        };
        res.redirect('/dashboard');
    }
};

exports.markNotificationRead = async (req, res) => {
    try {
        await Notification.findOneAndUpdate(
            { _id: req.params.id, recipient: req.session.userId },
            { read: true }
        );
        res.redirect('/dashboard');
    } catch {
        res.redirect('/dashboard');
    }
};

exports.markAllNotificationsRead = async (req, res) => {
    try {
        await Notification.updateMany(
            { recipient: req.session.userId, read: false },
            { $set: { read: true } }
        );
        res.redirect('/dashboard');
    } catch {
        res.redirect('/dashboard');
    }
};

exports.getMatchesPage = async (req, res) => {
    try {
        const userItems = await Item.find({ reportedBy: req.session.userId }).select('_id type').lean();
        const lostIds = userItems.filter((i) => i.type === 'lost').map((i) => i._id);
        const foundIds = userItems.filter((i) => i.type === 'found').map((i) => i._id);
        const orClauses = [];
        if (lostIds.length) orClauses.push({ lostItem: { $in: lostIds } });
        if (foundIds.length) orClauses.push({ foundItem: { $in: foundIds } });

        const rawMatches = orClauses.length
            ? await Match.find({ $or: orClauses, status: { $in: ['potential', 'confirmed', 'claimed'] } })
                .populate('lostItem', 'type itemName category brand color description location eventDate imageUrl status reportedBy')
                .populate('foundItem', 'type itemName category brand color description location eventDate imageUrl status reportedBy')
                .sort({ similarityScore: -1 })
                .limit(50)
                .lean()
            : [];

        const matches = rawMatches
            .filter((m) => m.lostItem && m.foundItem && String(m.lostItem.reportedBy) !== String(m.foundItem.reportedBy))
            .map((m) => {
                const isLostOwner = String(m.lostItem.reportedBy) === String(req.session.userId);
                const isFoundOwner = String(m.foundItem.reportedBy) === String(req.session.userId);
                return {
                    _id: m._id,
                    isLostOwner,
                    isFoundOwner,
                    score: Math.round(m.similarityScore),
                    matchBand: m.matchBand || matchingService.classifyMatchBand(m.similarityScore),
                    status: m.status,
                    componentScores: m.componentScores || {},
                    reasons: m.reasons || [],
                    item: isLostOwner ? m.lostItem : m.foundItem,
                    matchedItem: isLostOwner ? m.foundItem : m.lostItem
                };
            });

        const matchingNotice = req.session.matchingNotice || null;
        delete req.session.matchingNotice;

        res.render('user/matches', {
            pageTitle: 'AI Matches',
            matches,
            matchingNotice
        });
    } catch (error) {
        res.status(500).send('Unable to load matches: ' + error.message);
    }
};

exports.getHistoryPage = async (req, res) => {
    try {
        const [items, myClaims, incomingClaims] = await Promise.all([
            Item.find({ reportedBy: req.session.userId }).sort({ createdAt: -1 }).lean(),
            Claim.find({ claimant: req.session.userId })
                .populate('lostItem', 'itemName status')
                .populate('foundItem', 'itemName status location')
                .sort({ createdAt: -1 })
                .lean(),
            Claim.find({ finder: req.session.userId })
                .populate('lostItem', 'itemName status')
                .populate('foundItem', 'itemName status location')
                .sort({ createdAt: -1 })
                .lean()
        ]);

        res.render('user/history', {
            pageTitle: 'My History',
            reportedItems: items.filter((item) => item.type === 'lost'),
            foundItems: items.filter((item) => item.type === 'found'),
            myClaims,
            incomingClaims
        });
    } catch (error) {
        res.status(500).send('Unable to load history: ' + error.message);
    }
};

exports.getAnalyticsPage = async (req, res) => {
    try {
        const items = await Item.find({ reportedBy: req.session.userId }).lean();
        const lost = items.filter((item) => item.type === 'lost');
        const found = items.filter((item) => item.type === 'found');
        const eligibleLost = lost.filter((item) => !['cancelled', 'removed'].includes(item.status));
        const returnedLost = eligibleLost.filter((item) => ['returned', 'recovered', 'resolved'].includes(item.status));
        const resolved = items.filter((item) => ['returned', 'recovered', 'resolved'].includes(item.status));

        const itemIds = items.map((i) => i._id);
        const [matchCount, claimCount] = itemIds.length
            ? await Promise.all([
                Match.countDocuments({ $or: [{ lostItem: { $in: itemIds } }, { foundItem: { $in: itemIds } }] }),
                Claim.countDocuments({ $or: [{ claimant: req.session.userId }, { finder: req.session.userId }] })
            ])
            : [0, 0];

        const categoryCounts = new Map();
        const locationCounts = new Map();
        for (const item of items) {
            const cat = item.category || 'Uncategorized';
            const loc = item.location || 'Unspecified';
            categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
            locationCounts.set(loc, (locationCounts.get(loc) || 0) + 1);
        }

        const topCategories = [...categoryCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([pathLabel, views]) => ({ path: pathLabel, views }));
        const topLocations = [...locationCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([name, count]) => ({ name, count }));

        res.render('user/Analytics', {
            pageTitle: 'Analytics',
            website: { name: 'My Lost & Found Activity' },
            websites: [],
            analytics: {
                totalSessions: items.length,
                pageViews: matchCount,
                uniqueVisitors: resolved.length,
                bounceRate: eligibleLost.length ? Math.round((returnedLost.length / eligibleLost.length) * 100) : 0,
                claimCount,
                traffic: items.slice(0, 10).map((item) => ({
                    date: new Date(item.eventDate).toLocaleDateString('en-US', { timeZone: 'UTC' }),
                    itemName: item.itemName,
                    type: item.type,
                    status: CLOSED_STATUSES.includes(item.status) ? 'Returned' : item.status
                })),
                topPages: topCategories,
                sources: [
                    { name: 'Lost reports', count: lost.length },
                    { name: 'Found reports', count: found.length },
                    { name: 'Returned items', count: resolved.length },
                    { name: 'Claim requests', count: claimCount }
                ],
                countries: topLocations
            }
        });
    } catch (error) {
        res.status(500).send('Unable to load analytics: ' + error.message);
    }
};

exports.getSettingsPage = async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).lean();
        if (!user) {
            await promisify(req.session.destroy).bind(req.session)();
            return res.redirect('/login');
        }

        const settingsError = req.session.settingsError || null;
        delete req.session.settingsError;

        res.render('user/setting', {
            pageTitle: 'Settings',
            user,
            settingsError
        });
    } catch (error) {
        res.status(500).send('Unable to load settings: ' + error.message);
    }
};

exports.updateSettings = async (req, res) => {
    try {
        const user = await User.findById(req.session.userId);
        if (!user) {
            return res.redirect('/login');
        }

        const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
        const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const phone = typeof req.body.phone === 'string' ? req.body.phone.trim().slice(0, 30) : '';
        const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
        const bio = typeof req.body.bio === 'string' ? req.body.bio.trim() : '';
        const language = ['en', 'fr', 'es'].includes(req.body.language) ? req.body.language : 'en';
        const timezone = typeof req.body.timezone === 'string' ? req.body.timezone : 'UTC';
        const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : '';
        const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';

        if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            req.session.settingsError = 'Enter a valid name and email address.';
            return res.status(400).redirect('/settings');
        }
        if (username && !/^[A-Za-z0-9_.-]+$/.test(username)) {
            req.session.settingsError = 'Username contains invalid characters.';
            return res.status(400).redirect('/settings');
        }
        if (newPassword && (!currentPassword || !(await bcrypt.compare(currentPassword, user.password)))) {
            req.session.settingsError = 'Current password is incorrect.';
            return res.status(400).redirect('/settings');
        }
        if (newPassword && newPassword.length < 8) {
            req.session.settingsError = 'New password must be at least 8 characters.';
            return res.status(400).redirect('/settings');
        }

        user.name = name;
        user.email = email;
        user.phone = phone;
        user.username = username;
        user.bio = bio;
        user.language = language;
        user.timezone = timezone;
        user.emailNotifications = req.body.emailNotifications === 'on';
        user.securityAlerts = req.body.securityAlerts === 'on';
        user.productUpdates = req.body.productUpdates === 'on';
        if (newPassword) {
            user.password = await bcrypt.hash(newPassword, 10);
        }

        await user.save();
        req.session.userName = user.name;
        res.redirect('/settings?saved=1');
    } catch (error) {
        if (error.code === 11000) {
            req.session.settingsError = 'That email address is already in use.';
            return res.status(409).redirect('/settings');
        }
        res.status(500).send('Unable to save settings: ' + error.message);
    }
};

exports.deleteAccount = async (req, res) => {
    try {
        const userItems = await Item.find({ reportedBy: req.session.userId }).select('_id imageUrl').lean();
        const itemIds = userItems.map((i) => i._id);
        for (const item of userItems) {
            removeUploadedFile(item.imageUrl);
        }

        await Promise.all([
            Claim.deleteMany({ $or: [{ claimant: req.session.userId }, { finder: req.session.userId }] }),
            itemIds.length ? Match.deleteMany({ $or: [{ lostItem: { $in: itemIds } }, { foundItem: { $in: itemIds } }] }) : Promise.resolve(),
            itemIds.length ? ItemHistory.deleteMany({ item: { $in: itemIds } }) : Promise.resolve(),
            Notification.deleteMany({ recipient: req.session.userId }),
            Item.deleteMany({ reportedBy: req.session.userId }),
            User.findByIdAndDelete(req.session.userId)
        ]);
        await promisify(req.session.destroy).bind(req.session)();
        res.clearCookie('connect.sid');
        res.redirect('/');
    } catch (error) {
        res.status(500).send('Unable to delete account: ' + error.message);
    }
};

exports.getAdminPage = async (req, res) => {
    try {
        const [users, items, claims, matches, moderationReports, auditLogs] = await Promise.all([
            User.find({}).select('name email role accountStatus suspendedReason plan createdAt').sort({ createdAt: -1 }).lean(),
            Item.find({}).select('type status verified itemName category location eventDate createdAt reportedBy').populate('reportedBy', 'name email').sort({ createdAt: -1 }).lean(),
            Claim.find({})
                .populate('lostItem', 'itemName status')
                .populate('foundItem', 'itemName status')
                .populate('claimant', 'name email')
                .sort({ createdAt: -1 })
                .lean(),
            Match.find({})
                .populate('lostItem', 'itemName category status')
                .populate('foundItem', 'itemName category status')
                .sort({ similarityScore: -1, createdAt: -1 })
                .limit(30)
                .lean(),
            ModerationReport.find({})
                .populate('reportedBy', 'name email')
                .sort({ moderationStatus: 1, createdAt: -1 })
                .limit(30)
                .lean(),
            AdminAuditLog.find({})
                .populate('actor', 'name email')
                .sort({ createdAt: -1 })
                .limit(25)
                .lean()
        ]);
        const adminNotice = req.session.adminNotice || null;
        delete req.session.adminNotice;

        const eligibleLostCount = items.filter((i) => i.type === 'lost' && !['cancelled', 'removed'].includes(i.status)).length;
        const returnedLostCount = items.filter((i) => i.type === 'lost' && ['returned', 'recovered', 'resolved'].includes(i.status)).length;

        res.render('admin/dashboard', {
            pageTitle: 'Admin Dashboard',
            currentUserId: req.session.userId,
            adminNotice,
            stats: {
                users: users.length,
                suspendedUsers: users.filter((u) => u.accountStatus === 'suspended').length,
                items: items.length,
                lost: items.filter((item) => item.type === 'lost').length,
                found: items.filter((item) => item.type === 'found').length,
                returned: items.filter((item) => ['returned', 'recovered', 'resolved'].includes(item.status)).length,
                recoveryRate: eligibleLostCount ? Math.round((returnedLostCount / eligibleLostCount) * 100) : 0,
                matches: matches.length,
                claims: claims.length,
                pendingClaims: claims.filter((claim) => ['pending', 'under_review'].includes(claim.status)).length,
                approvedClaims: claims.filter((claim) => claim.status === 'approved').length,
                suspiciousReports: moderationReports.filter((r) => ['open', 'under_review'].includes(r.moderationStatus)).length
            },
            users,
            items,
            claims,
            matches,
            moderationReports,
            auditLogs
        });
    } catch (error) {
        res.status(500).send('Unable to load admin dashboard: ' + error.message);
    }
};

exports.adminUpdateUserStatus = async (req, res) => {
    try {
        const { accountStatus, reason } = req.body || {};
        if (!['active', 'suspended'].includes(accountStatus)) {
            req.session.adminNotice = { type: 'error', message: 'Invalid account status.' };
            return res.redirect('/admin');
        }
        if (String(req.params.id) === String(req.session.userId) && accountStatus === 'suspended') {
            req.session.adminNotice = { type: 'error', message: 'You cannot suspend your own admin account.' };
            return res.redirect('/admin');
        }
        const update = accountStatus === 'suspended'
            ? { accountStatus, suspendedReason: String(reason || 'Suspended by administrator').slice(0, 500), suspendedAt: new Date() }
            : { accountStatus, suspendedReason: '', suspendedAt: null };
        await User.findByIdAndUpdate(req.params.id, { $set: update }, { runValidators: true });
        await recordAdminAudit({
            actor: req.session.userId,
            action: `user_${accountStatus}`,
            targetType: 'user',
            targetId: req.params.id,
            details: update.suspendedReason || 'Account reactivated.'
        });
        req.session.adminNotice = { type: 'success', message: `User account marked ${accountStatus}.` };
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to update user status: ' + error.message);
    }
};

exports.adminVerifyItem = async (req, res) => {
    try {
        const item = await Item.findByIdAndUpdate(
            req.params.id,
            { $set: { verified: true, verifiedBy: req.session.userId, verifiedAt: new Date() } },
            { returnDocument: 'after' }
        );
        if (item) {
            await Promise.all([
                Notification.create({
                    recipient: item.reportedBy,
                    type: 'report_verified',
                    title: 'Your report has been verified',
                    message: `An administrator verified your ${item.type} item report "${item.itemName}".`,
                    lostItem: item.type === 'lost' ? item._id : null,
                    foundItem: item.type === 'found' ? item._id : null
                }),
                recordAdminAudit({
                    actor: req.session.userId,
                    action: 'item_verified',
                    targetType: 'item',
                    targetId: item._id,
                    details: `Verified ${item.type} item "${item.itemName}".`
                })
            ]);
            req.session.adminNotice = { type: 'success', message: 'Item report verified.' };
        }
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to verify item: ' + error.message);
    }
};

exports.adminReviewMatch = async (req, res) => {
    try {
        const { status, adminNote } = req.body || {};
        if (!['confirmed', 'dismissed'].includes(status)) {
            req.session.adminNotice = { type: 'error', message: 'Invalid match status.' };
            return res.redirect('/admin');
        }
        const match = await Match.findByIdAndUpdate(
            req.params.id,
            { $set: { status, adminNote: String(adminNote || '').slice(0, 500) } },
            { returnDocument: 'after' }
        );
        if (match) {
            await recordAdminAudit({
                actor: req.session.userId,
                action: `match_${status}`,
                targetType: 'match',
                targetId: match._id,
                details: String(adminNote || `Match marked ${status}.`).slice(0, 500)
            });
            req.session.adminNotice = { type: 'success', message: `AI match marked ${status}.` };
        }
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to review match: ' + error.message);
    }
};

exports.adminReviewModeration = async (req, res) => {
    try {
        const { moderationStatus, resolutionNote } = req.body || {};
        if (!['under_review', 'resolved', 'dismissed'].includes(moderationStatus)) {
            req.session.adminNotice = { type: 'error', message: 'Invalid moderation status.' };
            return res.redirect('/admin');
        }
        const report = await ModerationReport.findByIdAndUpdate(
            req.params.id,
            {
                $set: {
                    moderationStatus,
                    resolutionNote: String(resolutionNote || '').slice(0, 1000),
                    reviewedBy: req.session.userId,
                    reviewedAt: new Date()
                }
            },
            { returnDocument: 'after' }
        );
        if (report) {
            await recordAdminAudit({
                actor: req.session.userId,
                action: `moderation_${moderationStatus}`,
                targetType: 'moderation',
                targetId: report._id,
                details: String(resolutionNote || report.reason).slice(0, 500)
            });
            req.session.adminNotice = { type: 'success', message: `Moderation report marked ${moderationStatus}.` };
        }
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to review moderation report: ' + error.message);
    }
};

exports.adminUpdateUserRole = async (req, res) => {
    try {
        const { role } = req.body || {};
        if (!['user', 'claim_verifier', 'admin'].includes(role)) {
            req.session.adminNotice = { type: 'error', message: 'Invalid role selected.' };
            return res.redirect('/admin');
        }
        if (String(req.params.id) === String(req.session.userId) && role !== 'admin') {
            req.session.adminNotice = { type: 'error', message: 'You cannot remove your own admin role.' };
            return res.redirect('/admin');
        }
        await User.findByIdAndUpdate(req.params.id, { role }, { runValidators: true });
        await recordAdminAudit({
            actor: req.session.userId,
            action: 'user_role_updated',
            targetType: 'user',
            targetId: req.params.id,
            details: `Role changed to ${role}.`
        });
        req.session.adminNotice = { type: 'success', message: 'User role updated.' };
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to update user role: ' + error.message);
    }
};

exports.adminDeleteUser = async (req, res) => {
    try {
        if (String(req.params.id) === String(req.session.userId)) {
            req.session.adminNotice = { type: 'error', message: 'You cannot delete your own admin account here.' };
            return res.redirect('/admin');
        }
        const userItems = await Item.find({ reportedBy: req.params.id }).select('_id imageUrl').lean();
        const itemIds = userItems.map((i) => i._id);
        for (const item of userItems) {
            removeUploadedFile(item.imageUrl);
        }
        await Promise.all([
            Claim.deleteMany({ $or: [{ claimant: req.params.id }, { finder: req.params.id }] }),
            itemIds.length ? Match.deleteMany({ $or: [{ lostItem: { $in: itemIds } }, { foundItem: { $in: itemIds } }] }) : Promise.resolve(),
            itemIds.length ? ItemHistory.deleteMany({ item: { $in: itemIds } }) : Promise.resolve(),
            Notification.deleteMany({ recipient: req.params.id }),
            Item.deleteMany({ reportedBy: req.params.id }),
            User.findByIdAndDelete(req.params.id),
            recordAdminAudit({
                actor: req.session.userId,
                action: 'user_deleted',
                targetType: 'user',
                targetId: req.params.id,
                details: 'Removed user and associated reports/claims/matches.'
            })
        ]);
        req.session.adminNotice = { type: 'success', message: 'User and associated records removed.' };
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to delete user: ' + error.message);
    }
};

exports.adminDeleteItem = async (req, res) => {
    try {
        const item = await Item.findById(req.params.id).lean();
        if (item) {
            removeUploadedFile(item.imageUrl);
            await Promise.all([
                Claim.deleteMany({ $or: [{ lostItem: item._id }, { foundItem: item._id }] }),
                Match.deleteMany({ $or: [{ lostItem: item._id }, { foundItem: item._id }] }),
                Notification.deleteMany({ $or: [{ lostItem: item._id }, { foundItem: item._id }] }),
                ItemHistory.deleteMany({ item: item._id }),
                Item.findByIdAndDelete(item._id),
                recordAdminAudit({
                    actor: req.session.userId,
                    action: 'item_deleted',
                    targetType: 'item',
                    targetId: item._id,
                    details: `Removed ${item.type} item "${item.itemName}".`
                })
            ]);
            req.session.adminNotice = { type: 'success', message: 'Item report deleted.' };
        }
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send('Unable to delete item: ' + error.message);
    }
};

exports.getUpgradePage = async (req, res) => {
    const user = await User.findById(req.session.userId).select('plan').lean();
    res.render('user/upgradePayment', {
        pageTitle: 'Upgrade Plan',
        currentPlan: user?.plan || 'free'
    });
};

exports.updatePlan = async (req, res) => {
    try {
        if (!['monthly', 'yearly'].includes(req.body.plan)) {
            return res.status(400).send('Choose a valid plan.');
        }
        await User.findByIdAndUpdate(req.session.userId, { plan: req.body.plan });
        res.redirect('/dashboard');
    } catch (error) {
        res.status(500).send('Unable to update plan: ' + error.message);
    }
};

exports.logoutUser = async (req, res) => {
    try {
        await promisify(req.session.destroy).bind(req.session)();
        res.clearCookie('connect.sid');
        res.redirect('/');
    } catch (error) {
        res.status(500).send('Error logging out: ' + error.message);
    }
};

exports.getAboutPage = (req, res) => {
    res.render('about', {
        pageTitle: 'About',
        aboutMessage: 'TraceBack AI helps people report lost items, search found reports, and submit verified claims using NLP and computer-vision similarity matching.'
    });
};

exports.getTermsPage = (req, res) => {
    res.render('about', {
        pageTitle: 'Terms of Use',
        aboutMessage: 'By using TraceBack AI, you agree to submit accurate lost and found reports, respect privacy, and provide truthful ownership verification.'
    });
};

exports.getPrivacyPage = (req, res) => {
    res.render('about', {
        pageTitle: 'Privacy Policy',
        aboutMessage: 'TraceBack AI stores report details, uploaded photos, and account contact information solely to match lost and found items and verify claims.'
    });
};

exports.getContactPage = (req, res) => {
    res.redirect('/#contact');
};
