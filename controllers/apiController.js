const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const User = require('../models/user');
const Item = require('../models/item');
const Claim = require('../models/claim');
const Notification = require('../models/notification');
const Match = require('../models/match');
const ItemHistory = require('../models/itemHistory');
const ModerationReport = require('../models/moderationReport');
const AdminAuditLog = require('../models/adminAuditLog');
const matchingService = require('../services/matchingService');
const { recordItemHistory, recordAdminAudit } = require('../services/historyService');
const { signUserToken } = require('../middleware/authMiddleware');
const { promisify } = require('util');

const isObjectId = (value) => mongoose.isValidObjectId(value);
const CLOSED_STATUSES = matchingService.CLOSED_STATUSES;
const parseOptionalCoord = (value, min, max) => {
    if (value === undefined || value === null || value === '') return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < min || num > max) return null;
    return num;
};

const removeUploadedFile = (filePath) => {
    if (filePath && fs.existsSync(filePath)) {
        try {
            fs.unlinkSync(filePath);
        } catch {
            // Ignore cleanup failure for temporary uploads.
        }
    }
};

exports.register = async (req, res) => {
    try {
        const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
        const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const password = typeof req.body.password === 'string' ? req.body.password : '';
        if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
            return res.status(400).json({ error: 'A name, valid email, and 8-character password are required.' });
        }
        if (await User.findOne({ email })) {
            return res.status(409).json({ error: 'An account with this email already exists.' });
        }
        const user = await User.create({
            name,
            email,
            password: await bcrypt.hash(password, 10)
        });
        res.status(201).json({
            token: signUserToken(user),
            user: { id: user._id, name: user.name, email: user.email, role: user.role }
        });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ error: 'An account with this email already exists.' });
        }
        console.error('API registration failed:', error);
        res.status(500).json({ error: 'Unable to register the account.' });
    }
};

exports.login = async (req, res) => {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = email ? await User.findOne({ email }) : null;
    if (!user || !(await bcrypt.compare(password, user.password))) {
        return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (user.accountStatus === 'suspended') {
        return res.status(403).json({ error: 'Your account has been suspended.' });
    }
    if (!req.is('application/json')) {
        await promisify(req.session.regenerate).bind(req.session)();
        req.session.userId = user._id.toString();
        req.session.userName = user.name;
        req.session.userRole = user.role;
        return res.redirect('/dashboard');
    }
    res.json({
        token: signUserToken(user),
        user: { id: user._id, name: user.name, email: user.email, role: user.role }
    });
};

exports.me = async (req, res) => {
    res.json({ user: req.apiUser });
};

exports.logout = async (req, res) => {
    if (req.session && req.session.userId) {
        await promisify(req.session.destroy).bind(req.session)();
        res.clearCookie('connect.sid');
    }
    res.json({ message: 'Logged out successfully.' });
};

exports.forgotPassword = async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const user = email ? await User.findOne({ email }) : null;
    if (user) {
        const resetToken = crypto.randomBytes(32).toString('hex');
        user.passwordResetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
        user.passwordResetExpires = new Date(Date.now() + 60 * 60 * 1000);
        await user.save();
        if (process.env.NODE_ENV !== 'production') {
            return res.json({
                message: 'If an account exists for that email, reset instructions have been issued.',
                devResetToken: resetToken
            });
        }
    }
    res.json({ message: 'If an account exists for that email, reset instructions have been issued.' });
};

exports.resetPassword = async (req, res) => {
    const { token, password, confirmPassword } = req.body || {};
    if (typeof token !== 'string' || !token || typeof password !== 'string' || password.length < 8) {
        return res.status(400).json({ error: 'A valid token and password of at least 8 characters are required.' });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
        return res.status(400).json({ error: 'Passwords do not match.' });
    }
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
        passwordResetTokenHash: tokenHash,
        passwordResetExpires: { $gt: new Date() }
    });
    if (!user) {
        return res.status(400).json({ error: 'Password reset token is invalid or expired.' });
    }
    user.password = await bcrypt.hash(password, 10);
    user.passwordResetTokenHash = null;
    user.passwordResetExpires = null;
    await user.save();
    res.json({ message: 'Password reset successful.' });
};

exports.createItem = async (req, res) => {
    const allowed = ['lost', 'found'];
    const {
        type,
        itemName,
        category,
        description,
        location,
        eventDate,
        brand,
        color,
        keywords,
        additionalDetails,
        latitude,
        longitude
    } = req.body || {};
    if (!allowed.includes(type) ||
        typeof itemName !== 'string' || !itemName.trim() || itemName.trim().length > 120 ||
        typeof category !== 'string' || !category.trim() || category.trim().length > 60 ||
        typeof description !== 'string' || !description.trim() || description.trim().length > 1000 ||
        typeof location !== 'string' || !location.trim() || location.trim().length > 120 ||
        typeof eventDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
        removeUploadedFile(req.file?.path);
        return res.status(400).json({ error: 'Valid item report fields are required.' });
    }
    const parsedDate = new Date(`${eventDate}T00:00:00.000Z`);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== eventDate) {
        removeUploadedFile(req.file?.path);
        return res.status(400).json({ error: 'eventDate must be a valid YYYY-MM-DD date.' });
    }

    try {
        let imageUrl = '';
        let imageHash = '';
        let imageEmbedding;
        if (req.file) {
            try {
                const imageResult = await matchingService.analyzeImage(req.file.path);
                imageHash = imageResult.imageHash;
                imageEmbedding = imageResult.imageEmbedding;
                imageUrl = `/uploads/${req.file.filename}`;
            } catch {
                removeUploadedFile(req.file.path);
                return res.status(400).json({ error: 'The uploaded file is not a valid JPEG, PNG, or WebP image.' });
            }
        }

        const fingerprint = crypto.createHash('sha256').update([
            type,
            itemName.trim().toLowerCase(),
            category.trim().toLowerCase(),
            typeof brand === 'string' ? brand.trim().toLowerCase() : '',
            typeof color === 'string' ? color.trim().toLowerCase() : '',
            location.trim().toLowerCase(),
            parsedDate.toISOString().slice(0, 10)
        ].join('|')).digest('hex');

        const duplicate = await Item.findOne({
            reportedBy: req.apiUser._id,
            duplicateFingerprint: fingerprint
        }).select('_id').lean();
        if (duplicate) {
            removeUploadedFile(req.file?.path);
            return res.status(409).json({ error: 'This item report has already been submitted.' });
        }

        const item = await Item.create({
            type,
            itemName: itemName.trim(),
            category: category.trim(),
            description: description.trim(),
            additionalDetails: typeof additionalDetails === 'string' ? additionalDetails.slice(0, 1000).trim() : '',
            location: location.trim(),
            latitude: parseOptionalCoord(latitude, -90, 90),
            longitude: parseOptionalCoord(longitude, -180, 180),
            eventDate: parsedDate,
            brand: typeof brand === 'string' ? brand.slice(0, 60).trim() : '',
            color: typeof color === 'string' ? color.slice(0, 60).trim() : '',
            keywords: typeof keywords === 'string' ? keywords.slice(0, 300).trim() : '',
            imageUrl,
            imageUrls: imageUrl ? [imageUrl] : [],
            imageHash,
            imageEmbedding,
            duplicateFingerprint: fingerprint,
            reportedBy: req.apiUser._id
        });
        await recordItemHistory({
            itemId: item._id,
            previousStatus: '',
            newStatus: item.status,
            updatedBy: req.apiUser._id,
            description: `${type === 'lost' ? 'Lost' : 'Found'} item report created via API.`
        });

        const oppositeType = type === 'lost' ? 'found' : 'lost';
        const opposite = await Item.find({
            type: oppositeType,
            status: { $nin: CLOSED_STATUSES }
        }).sort({ createdAt: -1 }).limit(200).lean();

        let matchesStored = 0;
        let matchingError = null;
        try {
            const matchSummary = await matchingService.persistMatches(
                type === 'lost' ? [item.toObject(), ...opposite] : [...opposite, item.toObject()],
                matchingService.defaultThreshold
            );
            matchesStored = matchSummary.stored || 0;
        } catch (matchErr) {
            matchingError = matchErr.message;
            console.error('MatchingAI failed during API item creation (report preserved):', matchErr.message);
        }

        res.status(201).json({
            item,
            matchesStored,
            matchingPending: Boolean(matchingError)
        });
    } catch (error) {
        removeUploadedFile(req.file?.path);
        if (error.code === 11000) {
            return res.status(409).json({ error: 'This item report has already been submitted.' });
        }
        console.error('API item creation failed:', error);
        res.status(500).json({ error: 'Unable to save the item report.' });
    }
};

exports.getItemById = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid item ID.' });
    }
    const item = await Item.findById(req.params.id).populate('reportedBy', 'name').lean();
    if (!item) {
        return res.status(404).json({ error: 'Item report not found.' });
    }
    res.json({ item });
};

exports.updateItem = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid item ID.' });
    }
    const item = await Item.findOne({ _id: req.params.id, reportedBy: req.apiUser._id });
    if (!item) {
        return res.status(404).json({ error: 'Item report not found or unauthorized.' });
    }
    if (['claim_approved', 'claimed', 'returned', 'recovered', 'resolved'].includes(item.status)) {
        return res.status(409).json({ error: 'Approved or returned items cannot be edited.' });
    }
    const { itemName, category, description, location, brand, color, keywords, additionalDetails, latitude, longitude } = req.body || {};
    if (typeof itemName === 'string' && itemName.trim()) item.itemName = itemName.trim().slice(0, 120);
    if (typeof category === 'string' && category.trim()) item.category = category.trim().slice(0, 60);
    if (typeof description === 'string' && description.trim()) item.description = description.trim().slice(0, 1000);
    if (typeof location === 'string' && location.trim()) item.location = location.trim().slice(0, 120);
    if (typeof brand === 'string') item.brand = brand.trim().slice(0, 60);
    if (typeof color === 'string') item.color = color.trim().slice(0, 60);
    if (typeof keywords === 'string') item.keywords = keywords.trim().slice(0, 300);
    if (typeof additionalDetails === 'string') item.additionalDetails = additionalDetails.trim().slice(0, 1000);
    if (latitude !== undefined) item.latitude = parseOptionalCoord(latitude, -90, 90);
    if (longitude !== undefined) item.longitude = parseOptionalCoord(longitude, -180, 180);

    await item.save();
    await recordItemHistory({
        itemId: item._id,
        previousStatus: item.status,
        newStatus: item.status,
        updatedBy: req.apiUser._id,
        description: 'Report details updated via API.'
    });
    res.json({ item });
};

exports.deleteItem = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid item ID.' });
    }
    const item = await Item.findOne({ _id: req.params.id, reportedBy: req.apiUser._id }).lean();
    if (!item) {
        return res.status(404).json({ error: 'Item report not found or unauthorized.' });
    }
    if (['claim_approved', 'claimed', 'returned', 'recovered', 'resolved'].includes(item.status)) {
        return res.status(409).json({ error: 'Approved or returned items cannot be deleted.' });
    }
    if (item.imageUrl && item.imageUrl.startsWith('/uploads/')) {
        removeUploadedFile(path.join(__dirname, '..', 'public', item.imageUrl));
    }
    await Promise.all([
        Claim.deleteMany({ $or: [{ lostItem: item._id }, { foundItem: item._id }] }),
        Match.deleteMany({ $or: [{ lostItem: item._id }, { foundItem: item._id }] }),
        Notification.deleteMany({ $or: [{ lostItem: item._id }, { foundItem: item._id }] }),
        ItemHistory.deleteMany({ item: item._id }),
        Item.findByIdAndDelete(item._id)
    ]);
    res.status(204).send();
};

exports.searchItems = async (req, res) => {
    const filter = { status: { $nin: ['removed'] } };
    if (typeof req.query.type === 'string' && ['lost', 'found'].includes(req.query.type)) {
        filter.type = req.query.type;
    } else if (req.query.type) {
        return res.status(400).json({ error: 'type must be lost or found.' });
    }
    if (req.query.status === 'returned') {
        filter.status = { $in: ['returned', 'recovered', 'resolved'] };
    } else if (req.query.status === 'claimed') {
        filter.status = { $in: ['claim_approved', 'claimed'] };
    } else if (req.query.status === 'active') {
        filter.status = { $nin: CLOSED_STATUSES };
    } else if (req.query.status === 'matched' || req.query.status === 'unmatched') {
        const activeMatches = await Match.find({ status: { $in: ['potential', 'confirmed', 'claimed'] } })
            .select('lostItem foundItem')
            .lean();
        const matchedIds = activeMatches.flatMap((m) => [m.lostItem, m.foundItem]);
        filter._id = req.query.status === 'matched' ? { $in: matchedIds } : { $nin: matchedIds };
    }
    if (typeof req.query.category === 'string' && req.query.category.trim()) {
        filter.category = new RegExp(req.query.category.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    if (typeof req.query.location === 'string' && req.query.location.trim()) {
        filter.location = new RegExp(req.query.location.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    if (typeof req.query.keyword === 'string' && req.query.keyword.trim()) {
        const keyword = new RegExp(req.query.keyword.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        filter.$or = [
            { itemName: keyword },
            { description: keyword },
            { brand: keyword },
            { color: keyword },
            { keywords: keyword }
        ];
    }
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;
    try {
        const [items, totalCount] = await Promise.all([
            Item.find(filter).sort({ eventDate: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
            Item.countDocuments(filter)
        ]);
        res.json({
            items,
            count: items.length,
            pagination: {
                page,
                limit,
                totalCount,
                totalPages: Math.max(1, Math.ceil(totalCount / limit))
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'Unable to search item reports.' });
    }
};

exports.runMatching = async (req, res) => {
    try {
        const items = await Item.find({
            status: { $nin: CLOSED_STATUSES }
        }).sort({ createdAt: -1 }).lean();
        const result = await matchingService.persistMatches(items, matchingService.defaultThreshold);
        res.json({
            message: 'MatchingAI weighted similarity analysis completed.',
            scoreType: 'weighted_similarity',
            calibratedProbabilityAvailable: false,
            matchesStored: result.stored
        });
    } catch (error) {
        res.status(500).json({ error: 'MatchingAI analysis failed.' });
    }
};

exports.listMatches = async (req, res) => {
    const userItems = await Item.find({ reportedBy: req.apiUser._id }).select('_id type').lean();
    const lostIds = userItems.filter((i) => i.type === 'lost').map((i) => i._id);
    const foundIds = userItems.filter((i) => i.type === 'found').map((i) => i._id);
    const orClauses = [];
    if (lostIds.length) orClauses.push({ lostItem: { $in: lostIds } });
    if (foundIds.length) orClauses.push({ foundItem: { $in: foundIds } });

    const matches = orClauses.length
        ? await Match.find({ $or: orClauses, status: { $in: ['potential', 'confirmed'] } })
            .populate('lostItem', 'itemName category location eventDate status')
            .populate('foundItem', 'itemName category location eventDate imageUrl status')
            .sort({ similarityScore: -1 })
            .limit(50)
            .lean()
        : [];
    res.json({
        scoreType: 'weighted_similarity',
        calibratedProbabilityAvailable: false,
        matches
    });
};

exports.submitMatchFeedback = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid match ID.' });
    }
    const { feedback, reason } = req.body || {};
    if (!['incorrect', 'confirmed'].includes(feedback)) {
        return res.status(400).json({ error: 'feedback must be incorrect or confirmed.' });
    }
    const match = await Match.findById(req.params.id).populate('lostItem foundItem', 'reportedBy').lean();
    if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
    }
    const userId = String(req.apiUser._id);
    const authorized = String(match.lostItem?.reportedBy) === userId ||
        String(match.foundItem?.reportedBy) === userId ||
        req.apiUser.role === 'admin';
    if (!authorized) {
        return res.status(403).json({ error: 'You are not authorized to provide feedback for this match.' });
    }
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
    const updated = await Match.findByIdAndUpdate(
        match._id,
        {
            $set: {
                feedback,
                feedbackReason: cleanReason,
                feedbackBy: req.apiUser._id,
                feedbackAt: new Date(),
                ...(feedback === 'incorrect' ? { status: 'dismissed' } : {})
            }
        },
        { returnDocument: 'after' }
    ).lean();
    if (feedback === 'incorrect') {
        await ModerationReport.create({
            reportedBy: req.apiUser._id,
            targetType: 'match',
            targetId: match._id,
            reason: 'Reported incorrect AI match',
            description: cleanReason || 'User flagged match via API.'
        });
    }
    res.json({ match: updated });
};

exports.listNotifications = async (req, res) => {
    const notifications = await Notification.find({ recipient: req.apiUser._id })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();
    res.json({ notifications });
};

exports.markNotificationRead = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid notification ID.' });
    }
    const notification = await Notification.findOneAndUpdate(
        { _id: req.params.id, recipient: req.apiUser._id },
        { read: true },
        { returnDocument: 'after' }
    ).lean();
    if (!notification) {
        return res.status(404).json({ error: 'Notification not found.' });
    }
    res.json({ notification });
};

exports.listClaims = async (req, res) => {
    const query = ['admin', 'claim_verifier'].includes(req.apiUser.role)
        ? {}
        : { $or: [{ claimant: req.apiUser._id }, { finder: req.apiUser._id }] };
    const claims = await Claim.find(query)
        .populate('lostItem', 'itemName category location status')
        .populate('foundItem', 'itemName category location status')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();
    const isPrivileged = ['admin', 'claim_verifier'].includes(req.apiUser.role);
    const sanitizedClaims = claims.map((claim) => {
        if (isPrivileged || claim.status === 'approved') {
            return claim;
        }
        return {
            ...claim,
            claimantContact: claim.claimantContact ? { name: claim.claimantContact.name } : {},
            finderContact: claim.finderContact ? { name: claim.finderContact.name } : {}
        };
    });
    res.json({ claims: sanitizedClaims });
};

exports.requestClaim = async (req, res) => {
    const { lostItemId, foundItemId, claimDetails } = req.body || {};
    if (!isObjectId(lostItemId) || !isObjectId(foundItemId)) {
        return res.status(400).json({ error: 'Valid lostItemId and foundItemId values are required.' });
    }
    if (typeof claimDetails !== 'string' || claimDetails.trim().length < 10) {
        return res.status(400).json({ error: 'claimDetails must contain at least 10 characters.' });
    }

    const [lostItem, foundItem] = await Promise.all([
        Item.findOne({ _id: lostItemId, reportedBy: req.apiUser._id, type: 'lost' }).lean(),
        Item.findOne({ _id: foundItemId, type: 'found', status: { $nin: CLOSED_STATUSES } }).lean()
    ]);
    if (!lostItem || !foundItem || CLOSED_STATUSES.includes(lostItem.status)) {
        return res.status(404).json({ error: 'The lost or found report is unavailable.' });
    }
    if (String(foundItem.reportedBy) === String(req.apiUser._id)) {
        return res.status(403).json({ error: 'You cannot claim your own found item report.' });
    }

    const persistedMatch = await Match.findOne({ lostItem: lostItemId, foundItem: foundItemId }).select('_id similarityScore').lean();
    let matchPercentage = persistedMatch ? persistedMatch.similarityScore : null;
    if (matchPercentage === null) {
        const grouped = await matchingService.findMatches([lostItem, foundItem], matchingService.defaultThreshold);
        const match = (grouped[lostItemId] || []).find((candidate) => String(candidate.report_id) === foundItemId);
        if (match) matchPercentage = match.match_percentage;
    }
    if (matchPercentage === null || matchPercentage < 60) {
        return res.status(422).json({ error: 'A verified match of at least 60% is required.' });
    }
    const match = { match_percentage: matchPercentage };

    const existingClaim = await Claim.findOne({
        lostItem: lostItemId,
        foundItem: foundItemId,
        claimant: req.apiUser._id
    }).lean();
    if (existingClaim && ['approved', 'pending', 'under_review'].includes(existingClaim.status)) {
        return res.status(existingClaim.status === 'approved' ? 409 : 200).json({
            claim: existingClaim,
            message: existingClaim.status === 'approved'
                ? 'This claim has already been approved.'
                : `This claim request is already ${existingClaim.status}.`
        });
    }

    const [finder, matchedDoc] = await Promise.all([
        User.findById(foundItem.reportedBy).select('name email').lean(),
        Match.findOne({ lostItem: lostItemId, foundItem: foundItemId }).select('_id').lean()
    ]);
    const claim = await Claim.findOneAndUpdate(
        { lostItem: lostItemId, foundItem: foundItemId, claimant: req.apiUser._id },
        {
            $set: {
                lostItem: lostItemId,
                foundItem: foundItemId,
                matchId: matchedDoc ? matchedDoc._id : null,
                claimant: req.apiUser._id,
                finder: foundItem.reportedBy,
                matchPercentage: match.match_percentage,
                claimDetails: claimDetails.trim(),
                status: 'pending',
                cancelledAt: null,
                finderVerified: false,
                finderVerifiedAt: null,
                finderNote: '',
                reviewedBy: null,
                reviewedAt: null,
                reviewNote: '',
                claimantContact: { name: req.apiUser.name, email: req.apiUser.email },
                finderContact: finder ? { name: finder.name, email: finder.email } : {}
            }
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    await Promise.all([
        recordItemHistory({
            itemId: lostItemId,
            previousStatus: lostItem.status,
            newStatus: 'claim_requested',
            updatedBy: req.apiUser._id,
            description: `Claim submitted via API against found item "${foundItem.itemName}".`
        }),
        recordItemHistory({
            itemId: foundItemId,
            previousStatus: foundItem.status,
            newStatus: 'claim_requested',
            updatedBy: req.apiUser._id,
            description: 'Claim request received via API.'
        })
    ]);

    await Notification.findOneAndUpdate(
        {
            recipient: foundItem.reportedBy,
            type: 'claim_submitted',
            lostItem: lostItemId,
            foundItem: foundItemId
        },
        {
            $set: {
                recipient: foundItem.reportedBy,
                type: 'claim_submitted',
                title: 'A claim was submitted',
                message: `A claim was submitted for ${foundItem.itemName}.`,
                lostItem: lostItemId,
                foundItem: foundItemId,
                claim: claim._id,
                matchPercentage: match.match_percentage,
                read: false
            }
        },
        { upsert: true }
    );
    res.status(201).json({ claim });
};

exports.verifyClaimByFinder = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid claim ID.' });
    }
    const finderNote = typeof req.body?.finderNote === 'string'
        ? req.body.finderNote.slice(0, 1000).trim()
        : '';
    const claim = await Claim.findOneAndUpdate(
        {
            _id: req.params.id,
            finder: req.apiUser._id,
            claimant: { $ne: req.apiUser._id },
            status: { $in: ['pending', 'under_review'] }
        },
        { $set: { status: 'under_review', finderVerified: true, finderVerifiedAt: new Date(), finderNote } },
        { returnDocument: 'after' }
    );
    if (!claim) {
        return res.status(404).json({ error: 'Pending claim not found, unauthorized, or self-verification blocked.' });
    }
    res.json({ claim });
};

exports.reviewClaim = async (req, res) => {
    const { action, reviewNote } = req.body || {};
    if (!isObjectId(req.params.id) || !['approve', 'reject'].includes(action)) {
        return res.status(400).json({ error: 'Valid claim ID and action are required.' });
    }
    const existingClaim = await Claim.findById(req.params.id).lean();
    if (!existingClaim) {
        return res.status(404).json({ error: 'Claim not found.' });
    }
    const userId = String(req.apiUser._id);
    const isClaimant = String(existingClaim.claimant) === userId;
    const isFinder = String(existingClaim.finder) === userId;
    const isPrivileged = ['claim_verifier', 'admin'].includes(req.apiUser.role);
    if (isClaimant) {
        return res.status(403).json({ error: 'You cannot verify or approve your own claim.' });
    }
    if (!isFinder && !isPrivileged) {
        return res.status(403).json({ error: 'Only the finder or an administrator can review this claim.' });
    }
    const claim = await Claim.findOneAndUpdate(
        { _id: req.params.id, claimant: { $ne: req.apiUser._id }, status: { $in: ['pending', 'under_review'] } },
        {
            $set: {
                status: action === 'approve' ? 'approved' : 'rejected',
                ...(isFinder ? { finderVerified: action === 'approve', finderVerifiedAt: new Date() } : {}),
                reviewedBy: req.apiUser._id,
                reviewedAt: new Date(),
                reviewNote: typeof reviewNote === 'string' ? reviewNote.slice(0, 1000).trim() : ''
            }
        },
        { returnDocument: 'after' }
    );
    if (!claim) {
        return res.status(409).json({ error: 'This claim has already been reviewed.' });
    }

    if (claim.status === 'approved') {
        await Promise.all([
            Item.findByIdAndUpdate(claim.lostItem, { status: 'claim_approved' }),
            Item.findByIdAndUpdate(claim.foundItem, { status: 'claim_approved' }),
            recordItemHistory({
                itemId: claim.lostItem,
                previousStatus: 'under_review',
                newStatus: 'claim_approved',
                updatedBy: req.apiUser._id,
                description: 'Claim approved via API. Awaiting physical handover confirmation.'
            }),
            recordItemHistory({
                itemId: claim.foundItem,
                previousStatus: 'under_review',
                newStatus: 'claim_approved',
                updatedBy: req.apiUser._id,
                description: 'Claim approved via API. Awaiting physical handover confirmation.'
            }),
            recordAdminAudit({
                actor: req.apiUser._id,
                action: 'claim_approved',
                targetType: 'claim',
                targetId: claim._id,
                details: `Approved claim ${claim._id} via API.`
            })
        ]);
        await Match.updateMany(
            { lostItem: claim.lostItem, foundItem: claim.foundItem },
            { $set: { status: 'claimed' } }
        );
        await Match.updateMany(
            { lostItem: claim.lostItem, foundItem: { $ne: claim.foundItem }, status: { $in: ['potential', 'confirmed'] } },
            { $set: { status: 'rejected' } }
        );
        await Claim.updateMany(
            { _id: { $ne: claim._id }, foundItem: claim.foundItem, status: { $in: ['pending', 'under_review'] } },
            { $set: { status: 'rejected', reviewedBy: req.apiUser._id, reviewedAt: new Date(), reviewNote: 'Rejected because the item was assigned to another approved claim.' } }
        );
    } else {
        await recordAdminAudit({
            actor: req.apiUser._id,
            action: 'claim_rejected',
            targetType: 'claim',
            targetId: claim._id,
            details: claim.reviewNote || 'Rejected claim request via API.'
        });
    }

    const notifType = claim.status === 'approved' ? 'claim_approved' : 'claim_rejected';
    await Promise.all([
        Notification.findOneAndUpdate(
            { recipient: claim.claimant, type: notifType, lostItem: claim.lostItem, foundItem: claim.foundItem },
            {
                $set: {
                    recipient: claim.claimant,
                    type: notifType,
                    title: claim.status === 'approved' ? 'Claim approved — arrange handover' : 'Claim rejected',
                    message: claim.status === 'approved'
                        ? 'Your claim was approved! Confirm return after the physical handover.'
                        : 'Your claim was rejected by the verification team.',
                    lostItem: claim.lostItem,
                    foundItem: claim.foundItem,
                    claim: claim._id,
                    matchPercentage: claim.matchPercentage,
                    read: false
                }
            },
            { upsert: true }
        ),
        Notification.findOneAndUpdate(
            { recipient: claim.finder, type: notifType, lostItem: claim.lostItem, foundItem: claim.foundItem },
            {
                $set: {
                    recipient: claim.finder,
                    type: notifType,
                    title: claim.status === 'approved' ? 'Found item claim approved — arrange handover' : 'Claim rejected',
                    message: claim.status === 'approved'
                        ? 'The claim on your found item was approved. Confirm return after the physical handover.'
                        : 'A claim on your found item was rejected by the verification team.',
                    lostItem: claim.lostItem,
                    foundItem: claim.foundItem,
                    claim: claim._id,
                    matchPercentage: claim.matchPercentage,
                    read: false
                }
            },
            { upsert: true }
        )
    ]);
    res.json({ claim });
};

exports.confirmClaimReturn = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid claim ID.' });
    }
    const claim = await Claim.findById(req.params.id);
    if (!claim) {
        return res.status(404).json({ error: 'Claim not found.' });
    }
    const userId = String(req.apiUser._id);
    const isAllowed = String(claim.claimant) === userId ||
        String(claim.finder) === userId ||
        ['admin', 'claim_verifier'].includes(req.apiUser.role);
    if (!isAllowed) {
        return res.status(403).json({ error: 'Unauthorized to confirm return for this claim.' });
    }
    if (claim.status !== 'approved') {
        return res.status(409).json({ error: 'Only approved claims can be marked Returned.' });
    }
    claim.handoverConfirmedBy = req.apiUser._id;
    claim.handoverConfirmedAt = new Date();
    await claim.save();
    await Promise.all([
        Item.findByIdAndUpdate(claim.lostItem, { status: 'returned' }),
        Item.findByIdAndUpdate(claim.foundItem, { status: 'returned' }),
        Match.updateMany({ lostItem: claim.lostItem, foundItem: claim.foundItem }, { $set: { status: 'resolved' } }),
        recordItemHistory({
            itemId: claim.lostItem,
            previousStatus: 'claim_approved',
            newStatus: 'returned',
            updatedBy: req.apiUser._id,
            description: 'Physical handover confirmed via API; item marked RETURNED.'
        }),
        recordItemHistory({
            itemId: claim.foundItem,
            previousStatus: 'claim_approved',
            newStatus: 'returned',
            updatedBy: req.apiUser._id,
            description: 'Physical handover confirmed via API; item marked RETURNED.'
        }),
        Notification.findOneAndUpdate(
            { recipient: claim.claimant, type: 'item_returned', lostItem: claim.lostItem, foundItem: claim.foundItem },
            {
                $set: {
                    recipient: claim.claimant,
                    type: 'item_returned',
                    title: 'Item marked Returned',
                    message: 'Physical handover has been confirmed. Your item is now marked Returned.',
                    lostItem: claim.lostItem,
                    foundItem: claim.foundItem,
                    claim: claim._id,
                    matchPercentage: claim.matchPercentage,
                    read: false
                }
            },
            { upsert: true }
        ),
        Notification.findOneAndUpdate(
            { recipient: claim.finder, type: 'item_returned', lostItem: claim.lostItem, foundItem: claim.foundItem },
            {
                $set: {
                    recipient: claim.finder,
                    type: 'item_returned',
                    title: 'Handover confirmed — Item Returned',
                    message: 'Physical handover is complete and the item is now marked Returned.',
                    lostItem: claim.lostItem,
                    foundItem: claim.foundItem,
                    claim: claim._id,
                    matchPercentage: claim.matchPercentage,
                    read: false
                }
            },
            { upsert: true }
        )
    ]);
    res.json({ claim, itemStatus: 'returned' });
};

exports.cancelClaim = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid claim ID.' });
    }
    const claim = await Claim.findOneAndUpdate(
        { _id: req.params.id, claimant: req.apiUser._id, status: { $in: ['pending', 'under_review'] } },
        { $set: { status: 'cancelled', cancelledAt: new Date() } },
        { returnDocument: 'after' }
    );
    if (!claim) {
        return res.status(404).json({ error: 'Cancellable claim not found.' });
    }
    res.json({ claim });
};

exports.adminStats = async (req, res) => {
    const [users, suspendedUsers, items, eligibleLost, returnedLost, claims, pendingClaims, matches, returned, suspiciousReports] = await Promise.all([
        User.countDocuments(),
        User.countDocuments({ accountStatus: 'suspended' }),
        Item.countDocuments(),
        Item.countDocuments({ type: 'lost', status: { $nin: ['cancelled', 'removed'] } }),
        Item.countDocuments({ type: 'lost', status: { $in: ['returned', 'recovered', 'resolved'] } }),
        Claim.countDocuments(),
        Claim.countDocuments({ status: { $in: ['pending', 'under_review'] } }),
        Match.countDocuments(),
        Item.countDocuments({ status: { $in: ['returned', 'recovered', 'resolved'] } }),
        ModerationReport.countDocuments({ moderationStatus: { $in: ['open', 'under_review'] } })
    ]);
    res.json({
        stats: {
            users,
            suspendedUsers,
            items,
            claims,
            pendingClaims,
            matches,
            returned,
            suspiciousReports,
            recoveryRate: eligibleLost ? Math.round((returnedLost / eligibleLost) * 100) : 0
        }
    });
};

exports.updateUserStatus = async (req, res) => {
    const { accountStatus, reason } = req.body || {};
    if (!isObjectId(req.params.id) || !['active', 'suspended'].includes(accountStatus)) {
        return res.status(400).json({ error: 'Valid user ID and accountStatus (active|suspended) are required.' });
    }
    if (String(req.apiUser._id) === String(req.params.id) && accountStatus === 'suspended') {
        return res.status(400).json({ error: 'An administrator cannot suspend their own account.' });
    }
    const update = accountStatus === 'suspended'
        ? { accountStatus, suspendedReason: String(reason || 'Suspended by administrator').slice(0, 500), suspendedAt: new Date() }
        : { accountStatus, suspendedReason: '', suspendedAt: null };
    const user = await User.findByIdAndUpdate(req.params.id, { $set: update }, { returnDocument: 'after', runValidators: true });
    if (!user) {
        return res.status(404).json({ error: 'User not found.' });
    }
    await recordAdminAudit({
        actor: req.apiUser._id,
        action: `user_${accountStatus}`,
        targetType: 'user',
        targetId: user._id,
        details: update.suspendedReason || 'Account reactivated via API.'
    });
    res.json({ user: { id: user._id, name: user.name, email: user.email, role: user.role, accountStatus: user.accountStatus } });
};

exports.listAdminAuditLogs = async (req, res) => {
    const logs = await AdminAuditLog.find({})
        .populate('actor', 'name email')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();
    res.json({ logs });
};

exports.listModerationReports = async (req, res) => {
    const reports = await ModerationReport.find({})
        .populate('reportedBy', 'name email')
        .sort({ moderationStatus: 1, createdAt: -1 })
        .limit(50)
        .lean();
    res.json({ reports });
};

exports.updateUserRole = async (req, res) => {
    const { role } = req.body || {};
    if (!isObjectId(req.params.id) || !['user', 'claim_verifier', 'admin'].includes(role)) {
        return res.status(400).json({ error: 'Valid user ID and role are required.' });
    }
    if (String(req.apiUser._id) === String(req.params.id) && role !== 'admin') {
        return res.status(400).json({ error: 'An administrator cannot remove their own admin role.' });
    }
    const user = await User.findByIdAndUpdate(req.params.id, { role }, { returnDocument: 'after', runValidators: true });
    if (!user) {
        return res.status(404).json({ error: 'User not found.' });
    }
    res.json({ user: { id: user._id, name: user.name, email: user.email, role: user.role } });
};

exports.deleteUser = async (req, res) => {
    if (!isObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid user ID.' });
    }
    if (String(req.apiUser._id) === String(req.params.id)) {
        return res.status(400).json({ error: 'An administrator cannot delete their own account through this endpoint.' });
    }
    const user = await User.findById(req.params.id);
    if (!user) {
        return res.status(404).json({ error: 'User not found.' });
    }

    const userItems = await Item.find({ reportedBy: user._id }).select('_id imageUrl').lean();
    const itemIds = userItems.map((i) => i._id);
    for (const item of userItems) {
        if (item.imageUrl && item.imageUrl.startsWith('/uploads/')) {
            removeUploadedFile(path.join(__dirname, '..', 'public', item.imageUrl));
        }
    }

    await Promise.all([
        Claim.deleteMany({ $or: [{ claimant: user._id }, { finder: user._id }] }),
        itemIds.length ? Match.deleteMany({ $or: [{ lostItem: { $in: itemIds } }, { foundItem: { $in: itemIds } }] }) : Promise.resolve(),
        Item.deleteMany({ reportedBy: user._id }),
        Notification.deleteMany({ recipient: user._id }),
        User.deleteOne({ _id: user._id })
    ]);
    res.status(204).send();
};
