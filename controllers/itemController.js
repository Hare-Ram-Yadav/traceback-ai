const Item = require('../models/item');
const User = require('../models/user');
const Claim = require('../models/claim');
const Match = require('../models/match');
const Notification = require('../models/notification');
const ItemHistory = require('../models/itemHistory');
const ModerationReport = require('../models/moderationReport');
const matchingService = require('../services/matchingService');
const { recordItemHistory, recordAdminAudit } = require('../services/historyService');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const parseOptionalCoord = (value, min, max) => {
    if (value === undefined || value === null || value === '') return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < min || num > max) return null;
    return num;
};

class InvalidSearchError extends Error {}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CLOSED_STATUSES = matchingService.CLOSED_STATUSES;

const readQueryText = (value, label, maxLength) => {
    if (value === undefined || value === '') {
        return '';
    }
    if (typeof value !== 'string' || value.length > maxLength) {
        throw new InvalidSearchError(`${label} is invalid.`);
    }
    return value.trim();
};

const parseDate = (value, label) => {
    if (!value) {
        return null;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new InvalidSearchError(`${label} must be a valid date.`);
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new InvalidSearchError(`${label} must be a valid date.`);
    }
    return date;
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

exports.getHomePage = async (req, res) => {
    const search = {};

    try {
        search.keyword = readQueryText(req.query.keyword, 'Keyword', 120);
        search.category = readQueryText(req.query.category, 'Category', 60);
        search.location = readQueryText(req.query.location, 'Location', 120);
        search.type = readQueryText(req.query.type, 'Item type', 10);
        search.status = readQueryText(req.query.status, 'Status', 20);
        search.from = readQueryText(req.query.from, 'Start date', 10);
        search.to = readQueryText(req.query.to, 'End date', 10);

        if (search.type && !['lost', 'found'].includes(search.type)) {
            throw new InvalidSearchError('Choose either lost or found for the item type.');
        }
        if (search.status && !['active', 'returned', 'matched', 'unmatched', 'claimed'].includes(search.status)) {
            throw new InvalidSearchError('Choose a valid status filter.');
        }

        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 12));
        const skip = (page - 1) * limit;

        const fromDate = parseDate(search.from, 'Start date');
        const toDate = parseDate(search.to, 'End date');
        if (fromDate && toDate && fromDate > toDate) {
            throw new InvalidSearchError('Start date must be on or before end date.');
        }

        const filter = {};
        if (search.keyword) {
            const keyword = new RegExp(escapeRegex(search.keyword), 'i');
            filter.$or = [
                { itemName: keyword },
                { description: keyword },
                { brand: keyword },
                { color: keyword },
                { keywords: keyword }
            ];
        }
        if (search.category) {
            filter.category = new RegExp(escapeRegex(search.category), 'i');
        }
        if (search.location) {
            filter.location = new RegExp(escapeRegex(search.location), 'i');
        }
        if (search.type) {
            filter.type = search.type;
        }
        if (search.status === 'returned') {
            filter.status = { $in: ['returned', 'recovered', 'resolved'] };
        } else if (search.status === 'claimed') {
            filter.status = { $in: ['claim_approved', 'claimed'] };
        } else if (search.status === 'active') {
            filter.status = { $nin: CLOSED_STATUSES };
        } else if (search.status === 'matched' || search.status === 'unmatched') {
            const activeMatches = await Match.find({ status: { $in: ['potential', 'confirmed', 'claimed'] } })
                .select('lostItem foundItem')
                .lean();
            const matchedIds = activeMatches.flatMap((m) => [m.lostItem, m.foundItem]);
            filter._id = search.status === 'matched' ? { $in: matchedIds } : { $nin: matchedIds };
        } else {
            filter.status = { $nin: ['removed'] };
        }
        if (fromDate || toDate) {
            filter.eventDate = {};
            if (fromDate) {
                filter.eventDate.$gte = fromDate;
            }
            if (toDate) {
                filter.eventDate.$lte = new Date(`${search.to}T23:59:59.999Z`);
            }
        }

        const [
            items,
            filteredCount,
            totalItems,
            eligibleLostItems,
            returnedLostItems,
            totalMatches,
            returnedItems,
            showcaseMatch
        ] = await Promise.all([
            Item.find(filter).sort({ eventDate: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
            Item.countDocuments(filter),
            Item.countDocuments({ status: { $nin: ['removed'] } }),
            Item.countDocuments({ type: 'lost', status: { $nin: ['cancelled', 'removed'] } }),
            Item.countDocuments({ type: 'lost', status: { $in: ['returned', 'recovered', 'resolved'] } }),
            Match.countDocuments({ status: { $ne: 'dismissed' } }),
            Item.countDocuments({ status: { $in: ['returned', 'recovered', 'resolved'] } }),
            Match.findOne({ status: { $in: ['potential', 'confirmed', 'claimed'] } })
                .sort({ similarityScore: -1 })
                .populate('lostItem', 'itemName category location')
                .lean()
        ]);

        const reportNotice = req.session.reportNotice || null;
        delete req.session.reportNotice;

        const impact = {
            totalItems,
            totalMatches,
            returnedItems,
            successRate: eligibleLostItems ? Math.round((returnedLostItems / eligibleLostItems) * 100) : 0
        };

        const pagination = {
            page,
            limit,
            totalCount: filteredCount,
            totalPages: Math.max(1, Math.ceil(filteredCount / limit))
        };

        res.render('index', {
            pageTitle: 'Home',
            items,
            search,
            pagination,
            reportNotice,
            impact,
            showcaseMatch,
            hasSearch: Object.values(search).some(Boolean)
        });
    } catch (error) {
        if (error instanceof InvalidSearchError) {
            return res.status(400).send(error.message);
        }
        res.status(500).send('Unable to search items: ' + error.message);
    }
};

exports.createItem = async (req, res) => {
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

    if (!['lost', 'found'].includes(type) ||
        typeof itemName !== 'string' || !itemName.trim() || itemName.trim().length > 120 ||
        typeof category !== 'string' || !category.trim() || category.trim().length > 60 ||
        typeof description !== 'string' || !description.trim() || description.trim().length > 1000 ||
        typeof location !== 'string' || !location.trim() || location.trim().length > 120) {
        removeUploadedFile(req.file?.path);
        req.session.reportNotice = {
            type: 'error',
            message: 'Please complete each required field and check the maximum lengths.'
        };
        return res.redirect('/#report');
    }

    let parsedEventDate;
    try {
        parsedEventDate = parseDate(eventDate, 'Date');
        if (!parsedEventDate) {
            throw new Error('Date is required.');
        }
    } catch (error) {
        removeUploadedFile(req.file?.path);
        req.session.reportNotice = { type: 'error', message: error.message };
        return res.redirect('/#report');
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
                req.session.reportNotice = { type: 'error', message: 'The uploaded file is not a valid JPEG, PNG, or WebP image.' };
                return res.status(400).redirect('/#report');
            }
        }

        const fingerprintData = [
            type,
            itemName.trim().toLowerCase(),
            category.trim().toLowerCase(),
            brand && typeof brand === 'string' ? brand.trim().toLowerCase() : '',
            color && typeof color === 'string' ? color.trim().toLowerCase() : '',
            location.trim().toLowerCase(),
            parsedEventDate.toISOString().slice(0, 10)
        ].join('|');
        const duplicateFingerprint = crypto.createHash('sha256').update(fingerprintData).digest('hex');
        const existingDuplicate = await Item.findOne({
            reportedBy: req.session.userId,
            duplicateFingerprint
        }).select('_id').lean();
        if (existingDuplicate) {
            removeUploadedFile(req.file?.path);
            req.session.reportNotice = { type: 'error', message: 'This item report has already been submitted.' };
            return res.redirect('/#report');
        }

        const parsedLat = parseOptionalCoord(latitude, -90, 90);
        const parsedLon = parseOptionalCoord(longitude, -180, 180);

        const createdItem = await Item.create({
            type,
            itemName: itemName.trim(),
            category: category.trim(),
            description: description.trim(),
            additionalDetails: typeof additionalDetails === 'string' ? additionalDetails.slice(0, 1000).trim() : '',
            location: location.trim(),
            latitude: parsedLat,
            longitude: parsedLon,
            eventDate: parsedEventDate,
            brand: typeof brand === 'string' ? brand.slice(0, 60).trim() : '',
            color: typeof color === 'string' ? color.slice(0, 60).trim() : '',
            keywords: typeof keywords === 'string' ? keywords.slice(0, 300).trim() : '',
            imageUrl,
            imageUrls: imageUrl ? [imageUrl] : [],
            imageHash,
            imageEmbedding,
            duplicateFingerprint,
            reportedBy: req.session.userId
        });

        await recordItemHistory({
            itemId: createdItem._id,
            previousStatus: '',
            newStatus: createdItem.status,
            updatedBy: req.session.userId,
            description: `${type === 'lost' ? 'Lost' : 'Found'} item report submitted.`
        });

        const oppositeType = type === 'lost' ? 'found' : 'lost';
        const oppositeItems = await Item.find({
            type: oppositeType,
            status: { $nin: CLOSED_STATUSES }
        }).sort({ createdAt: -1 }).limit(200).lean();

        let matchCount = 0;
        try {
            const matchResult = await matchingService.persistMatches(
                type === 'lost' ? [createdItem.toObject(), ...oppositeItems] : [...oppositeItems, createdItem.toObject()],
                matchingService.defaultThreshold
            );
            matchCount = matchResult.stored || 0;
        } catch (matchError) {
            console.error('MatchingAI failed during report creation:', matchError.message);
        }

        req.session.reportNotice = {
            type: 'success',
            message: matchCount
                ? `Your item report was saved and AI found ${matchCount} potential match(es)!`
                : 'Your item report has been saved and is now searchable.'
        };
        res.redirect('/dashboard');
    } catch (error) {
        removeUploadedFile(req.file?.path);
        if (error.code === 11000) {
            req.session.reportNotice = { type: 'error', message: 'This item report has already been submitted.' };
            return res.redirect('/#report');
        }
        res.status(500).send('Unable to save the item report: ' + error.message);
    }
};

exports.getItemDetails = async (req, res) => {
    try {
        const item = await Item.findById(req.params.id)
            .populate('reportedBy', 'name')
            .lean();
        if (!item) {
            return res.status(404).send('Item report not found.');
        }

        const isOwner = String(item.reportedBy?._id || item.reportedBy) === req.session.userId;
        const isPrivileged = ['admin', 'claim_verifier'].includes(req.session.userRole);
        const matchQuery = item.type === 'lost' ? { lostItem: item._id } : { foundItem: item._id };
        const [relatedMatches, history] = await Promise.all([
            isOwner || isPrivileged
                ? Match.find(matchQuery)
                    .populate('lostItem', 'itemName location status')
                    .populate('foundItem', 'itemName location status')
                    .sort({ similarityScore: -1 })
                    .limit(10)
                    .lean()
                : [],
            isOwner || isPrivileged
                ? ItemHistory.find({ item: item._id })
                    .populate('updatedBy', 'name role')
                    .sort({ createdAt: 1 })
                    .lean()
                : []
        ]);

        const canModify = isOwner && !['claim_approved', 'claimed', 'returned', 'recovered', 'resolved'].includes(item.status);
        const itemNotice = req.session.itemNotice || null;
        delete req.session.itemNotice;

        res.render('item-details', {
            pageTitle: item.itemName,
            item,
            isOwner,
            canModify,
            relatedMatches,
            history,
            itemNotice
        });
    } catch (error) {
        if (error.name === 'CastError') {
            return res.status(404).send('Item report not found.');
        }
        res.status(500).send('Unable to load item details: ' + error.message);
    }
};

exports.updateItem = async (req, res) => {
    try {
        const item = await Item.findOne({ _id: req.params.id, reportedBy: req.session.userId });
        if (!item) {
            return res.status(404).send('Item report not found or unauthorized.');
        }
        if (['claim_approved', 'claimed', 'returned', 'recovered', 'resolved'].includes(item.status)) {
            req.session.itemNotice = { type: 'error', message: 'Closed or approved items can no longer be edited.' };
            return res.redirect(`/items/${item._id}`);
        }

        const { itemName, category, description, location, brand, color, keywords, additionalDetails, latitude, longitude } = req.body || {};
        if (typeof itemName !== 'string' || !itemName.trim() || itemName.trim().length > 120 ||
            typeof category !== 'string' || !category.trim() || category.trim().length > 60 ||
            typeof description !== 'string' || !description.trim() || description.trim().length > 1000 ||
            typeof location !== 'string' || !location.trim() || location.trim().length > 120) {
            req.session.itemNotice = { type: 'error', message: 'Please provide valid required item fields.' };
            return res.redirect(`/items/${item._id}`);
        }

        item.itemName = itemName.trim();
        item.category = category.trim();
        item.description = description.trim();
        item.location = location.trim();
        item.brand = typeof brand === 'string' ? brand.slice(0, 60).trim() : item.brand;
        item.color = typeof color === 'string' ? color.slice(0, 60).trim() : item.color;
        item.keywords = typeof keywords === 'string' ? keywords.slice(0, 300).trim() : item.keywords;
        item.additionalDetails = typeof additionalDetails === 'string' ? additionalDetails.slice(0, 1000).trim() : item.additionalDetails;
        if (latitude !== undefined) item.latitude = parseOptionalCoord(latitude, -90, 90);
        if (longitude !== undefined) item.longitude = parseOptionalCoord(longitude, -180, 180);

        item.duplicateFingerprint = crypto.createHash('sha256').update([
            item.type,
            item.itemName.toLowerCase(),
            item.category.toLowerCase(),
            item.brand.toLowerCase(),
            item.color.toLowerCase(),
            item.location.toLowerCase(),
            new Date(item.eventDate).toISOString().slice(0, 10)
        ].join('|')).digest('hex');

        await item.save();
        await recordItemHistory({
            itemId: item._id,
            previousStatus: item.status,
            newStatus: item.status,
            updatedBy: req.session.userId,
            description: 'Report details updated by owner.'
        });

        try {
            const oppositeType = item.type === 'lost' ? 'found' : 'lost';
            const oppositeItems = await Item.find({
                type: oppositeType,
                status: { $nin: CLOSED_STATUSES }
            }).sort({ createdAt: -1 }).limit(200).lean();
            await matchingService.persistMatches(
                item.type === 'lost' ? [item.toObject(), ...oppositeItems] : [...oppositeItems, item.toObject()],
                matchingService.defaultThreshold
            );
        } catch (err) {
            console.error('MatchingAI re-run after edit failed:', err.message);
        }

        req.session.itemNotice = { type: 'success', message: 'Report updated and AI matches refreshed.' };
        res.redirect(`/items/${item._id}`);
    } catch (error) {
        if (error.code === 11000) {
            req.session.itemNotice = { type: 'error', message: 'Another identical report already exists.' };
            return res.redirect(`/items/${req.params.id}`);
        }
        res.status(500).send('Unable to update item: ' + error.message);
    }
};

exports.deleteItem = async (req, res) => {
    try {
        const item = await Item.findOne({ _id: req.params.id, reportedBy: req.session.userId }).lean();
        if (!item) {
            return res.status(404).send('Item report not found or unauthorized.');
        }
        if (['claim_approved', 'claimed', 'returned', 'recovered', 'resolved'].includes(item.status)) {
            req.session.itemNotice = { type: 'error', message: 'Approved or returned items cannot be deleted.' };
            return res.redirect(`/items/${item._id}`);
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
        req.session.reportNotice = { type: 'success', message: 'Item report deleted.' };
        res.redirect('/history');
    } catch (error) {
        res.status(500).send('Unable to delete item: ' + error.message);
    }
};

exports.resolveItem = async (req, res) => {
    try {
        const existing = await Item.findOne({ _id: req.params.id, reportedBy: req.session.userId }).lean();
        if (!existing) return res.redirect('/history');

        const updated = await Item.findOneAndUpdate(
            { _id: req.params.id, reportedBy: req.session.userId },
            { status: 'returned' },
            { returnDocument: 'after' }
        );
        if (updated) {
            const matchFilter = updated.type === 'lost'
                ? { lostItem: updated._id, status: { $in: ['potential', 'confirmed', 'claimed'] } }
                : { foundItem: updated._id, status: { $in: ['potential', 'confirmed', 'claimed'] } };
            await Match.updateMany(matchFilter, { $set: { status: 'resolved' } });
            await recordItemHistory({
                itemId: updated._id,
                previousStatus: existing.status,
                newStatus: 'returned',
                updatedBy: req.session.userId,
                description: 'Marked as returned by item owner.'
            });
        }
        res.redirect('/history');
    } catch (error) {
        res.status(500).send('Unable to update item: ' + error.message);
    }
};

exports.requestClaim = async (req, res) => {
    const lostItemId = typeof req.body.lostItemId === 'string' ? req.body.lostItemId : '';
    const foundItemId = typeof req.body.foundItemId === 'string' ? req.body.foundItemId : '';
    const claimDetails = typeof req.body.claimDetails === 'string' ? req.body.claimDetails.trim() : '';

    if (!lostItemId || !foundItemId || claimDetails.length < 10) {
        req.session.claimNotice = { type: 'error', message: 'Add at least 10 characters describing ownership proof.' };
        return res.redirect('/dashboard');
    }

    try {
        const [lostItem, foundItem] = await Promise.all([
            Item.findOne({ _id: lostItemId, reportedBy: req.session.userId, type: 'lost' }).lean(),
            Item.findOne({ _id: foundItemId, type: 'found' }).lean()
        ]);

        if (!lostItem || !foundItem) {
            req.session.claimNotice = { type: 'error', message: 'The lost or found report is no longer available.' };
            return res.redirect('/dashboard');
        }
        if (String(foundItem.reportedBy) === String(req.session.userId)) {
            req.session.claimNotice = { type: 'error', message: 'You cannot claim your own found item report.' };
            return res.redirect('/dashboard');
        }
        if (CLOSED_STATUSES.includes(foundItem.status) || CLOSED_STATUSES.includes(lostItem.status)) {
            req.session.claimNotice = { type: 'error', message: 'This item has already been claimed or returned.' };
            return res.redirect('/dashboard');
        }

        const persistedMatch = await Match.findOne({ lostItem: lostItemId, foundItem: foundItemId }).select('_id similarityScore').lean();
        let matchPercentage = persistedMatch ? persistedMatch.similarityScore : null;
        if (matchPercentage === null) {
            const groupedMatches = await matchingService.findMatches([lostItem, foundItem], matchingService.defaultThreshold);
            const match = (groupedMatches[lostItemId] || [])
                .find((candidate) => String(candidate.report_id) === foundItemId);
            if (match) matchPercentage = match.match_percentage;
        }

        if (matchPercentage === null || matchPercentage < 60) {
            req.session.claimNotice = { type: 'error', message: 'A verified claim requires a similarity match of at least 60%.' };
            return res.redirect('/dashboard');
        }
        const match = { match_percentage: matchPercentage };

        const existing = await Claim.findOne({ lostItem: lostItemId, foundItem: foundItemId, claimant: req.session.userId });
        if (existing) {
            if (['rejected', 'cancelled'].includes(existing.status)) {
                existing.status = 'pending';
                existing.cancelledAt = null;
                existing.matchPercentage = match.match_percentage;
                existing.claimDetails = claimDetails;
                existing.finderVerified = false;
                existing.finderVerifiedAt = null;
                existing.finderNote = '';
                existing.reviewedBy = null;
                existing.reviewedAt = null;
                existing.reviewNote = '';
                await existing.save();
                await Notification.findOneAndUpdate(
                    { recipient: foundItem.reportedBy, type: 'claim_submitted', lostItem: lostItemId, foundItem: foundItemId },
                    {
                        $set: {
                            title: 'A claim was re-submitted',
                            message: `A claim was re-submitted for ${foundItem.itemName}.`,
                            claim: existing._id,
                            matchPercentage: match.match_percentage,
                            read: false
                        }
                    },
                    { upsert: true }
                );
                req.session.claimNotice = {
                    type: 'success',
                    message: 'Your claim was updated and submitted again for verification.'
                };
                return res.redirect('/dashboard');
            }
            req.session.claimNotice = { type: 'success', message: `Your claim is already ${existing.status}.` };
            return res.redirect('/dashboard');
        }

        const [claimant, finder] = await Promise.all([
            User.findById(req.session.userId).select('name email').lean(),
            User.findById(foundItem.reportedBy).select('name email').lean()
        ]);

        const matchedDoc = await Match.findOne({ lostItem: lostItemId, foundItem: foundItemId }).select('_id').lean();
        const claim = await Claim.create({
            lostItem: lostItemId,
            foundItem: foundItemId,
            matchId: matchedDoc ? matchedDoc._id : null,
            claimant: req.session.userId,
            finder: foundItem.reportedBy,
            matchPercentage: match.match_percentage,
            claimDetails,
            claimantContact: claimant ? { name: claimant.name, email: claimant.email } : {},
            finderContact: finder ? { name: finder.name, email: finder.email } : {}
        });

        await Promise.all([
            recordItemHistory({
                itemId: lostItemId,
                previousStatus: lostItem.status,
                newStatus: 'claim_requested',
                updatedBy: req.session.userId,
                description: `Claim submitted against found item "${foundItem.itemName}".`
            }),
            recordItemHistory({
                itemId: foundItemId,
                previousStatus: foundItem.status,
                newStatus: 'claim_requested',
                updatedBy: req.session.userId,
                description: 'Claim request received and awaiting verification.'
            })
        ]);

        await Promise.all([
            Notification.findOneAndUpdate(
                { recipient: foundItem.reportedBy, type: 'claim_submitted', lostItem: lostItemId, foundItem: foundItemId },
                {
                    $set: {
                        recipient: foundItem.reportedBy,
                        type: 'claim_submitted',
                        title: 'A claim was submitted for your found item',
                        message: `Someone submitted a claim for "${foundItem.itemName}". Please verify the ownership details.`,
                        lostItem: lostItemId,
                        foundItem: foundItemId,
                        claim: claim._id,
                        matchPercentage: match.match_percentage,
                        read: false
                    }
                },
                { upsert: true }
            ),
            Notification.findOneAndUpdate(
                { recipient: req.session.userId, type: 'claim_submitted', lostItem: lostItemId, foundItem: foundItemId },
                {
                    $set: {
                        recipient: req.session.userId,
                        type: 'claim_submitted',
                        title: 'Claim submitted',
                        message: `Your claim for "${foundItem.itemName}" is pending finder/admin verification.`,
                        lostItem: lostItemId,
                        foundItem: foundItemId,
                        claim: claim._id,
                        matchPercentage: match.match_percentage,
                        read: false
                    }
                },
                { upsert: true }
            )
        ]);

        req.session.claimNotice = {
            type: 'success',
            message: 'Claim submitted! The finder and verification team can now review it.'
        };
        res.redirect('/dashboard');
    } catch (error) {
        res.status(500).send('Unable to submit claim verification: ' + error.message);
    }
};

exports.claimItem = async (req, res) => {
    req.session.claimNotice = {
        type: 'error',
        message: 'Found items can only be claimed through a verified possible match.'
    };
    res.redirect('/dashboard');
};

exports.verifyClaimByFinder = async (req, res) => {
    try {
        const finderNote = typeof req.body.finderNote === 'string'
            ? req.body.finderNote.trim().slice(0, 1000)
            : '';
        const claim = await Claim.findOneAndUpdate(
            {
                _id: req.params.id,
                finder: req.session.userId,
                claimant: { $ne: req.session.userId },
                status: { $in: ['pending', 'under_review'] }
            },
            {
                $set: {
                    status: 'under_review',
                    finderVerified: true,
                    finderVerifiedAt: new Date(),
                    finderNote
                }
            },
            { returnDocument: 'after' }
        );
        if (!claim) {
            req.session.claimNotice = { type: 'error', message: 'Pending claim not found, unauthorized, or self-verification blocked.' };
            return res.redirect('/dashboard');
        }
        await recordItemHistory({
            itemId: claim.foundItem,
            previousStatus: 'claim_requested',
            newStatus: 'under_review',
            updatedBy: req.session.userId,
            description: 'Finder verified claimant ownership details; ready for approval.'
        });
        req.session.claimNotice = {
            type: 'success',
            message: 'Claim verified by finder! You or an admin can now approve or reject it.'
        };
        res.redirect('/dashboard');
    } catch (error) {
        res.status(500).send('Unable to verify claim: ' + error.message);
    }
};

exports.getClaimVerificationPage = async (req, res) => {
    try {
        const claims = await Claim.find({})
            .populate('lostItem', 'itemName category location eventDate description imageUrl status')
            .populate('foundItem', 'itemName category location eventDate description imageUrl status')
            .populate('claimant', 'name email')
            .populate('finder', 'name email')
            .sort({ status: 1, createdAt: -1 })
            .lean();
        res.render('user/claim-verification', {
            pageTitle: 'Claim verification',
            claims,
            currentUserId: req.session.userId
        });
    } catch (error) {
        res.status(500).send('Unable to load claim verification queue: ' + error.message);
    }
};

exports.reviewClaim = async (req, res) => {
    const action = req.params.action;
    if (!['approve', 'reject'].includes(action)) {
        return res.status(400).send('Invalid claim review action.');
    }

    try {
        const existingClaim = await Claim.findById(req.params.id).lean();
        if (!existingClaim) {
            return res.status(404).send('Claim not found.');
        }

        const userId = String(req.session.userId);
        const isClaimant = String(existingClaim.claimant) === userId;
        const isFinder = String(existingClaim.finder) === userId;
        const isPrivileged = ['claim_verifier', 'admin'].includes(req.session.userRole);

        if (isClaimant) {
            return res.status(403).send('You cannot verify or approve your own claim.');
        }
        if (!isFinder && !isPrivileged) {
            return res.status(403).send('Only the finder or an administrator can review this claim.');
        }

        const redirectTarget = isPrivileged && !isFinder ? '/claim-verification' : '/dashboard';
        const nextStatus = action === 'approve' ? 'approved' : 'rejected';
        const claim = await Claim.findOneAndUpdate(
            { _id: req.params.id, claimant: { $ne: req.session.userId }, status: { $in: ['pending', 'under_review'] } },
            {
                $set: {
                    status: nextStatus,
                    ...(isFinder ? { finderVerified: action === 'approve', finderVerifiedAt: new Date() } : {}),
                    reviewedBy: req.session.userId,
                    reviewedAt: new Date(),
                    reviewNote: typeof req.body.reviewNote === 'string'
                        ? req.body.reviewNote.trim().slice(0, 1000)
                        : ''
                }
            },
            { returnDocument: 'after' }
        );
        if (!claim) {
            return res.redirect(redirectTarget);
        }

        if (claim.status === 'approved') {
            // Separate approval from physical handover: set items to claim_approved, NOT returned yet.
            await Promise.all([
                Item.findByIdAndUpdate(claim.lostItem, { status: 'claim_approved' }),
                Item.findByIdAndUpdate(claim.foundItem, { status: 'claim_approved' }),
                recordItemHistory({
                    itemId: claim.lostItem,
                    previousStatus: 'under_review',
                    newStatus: 'claim_approved',
                    updatedBy: req.session.userId,
                    description: 'Claim approved. Awaiting safe handover and physical return confirmation.'
                }),
                recordItemHistory({
                    itemId: claim.foundItem,
                    previousStatus: 'under_review',
                    newStatus: 'claim_approved',
                    updatedBy: req.session.userId,
                    description: 'Claim approved. Awaiting safe handover and physical return confirmation.'
                }),
                recordAdminAudit({
                    actor: req.session.userId,
                    action: 'claim_approved',
                    targetType: 'claim',
                    targetId: claim._id,
                    details: `Approved claim on foundItem ${claim.foundItem}.`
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
                {
                    _id: { $ne: claim._id },
                    foundItem: claim.foundItem,
                    status: { $in: ['pending', 'under_review'] }
                },
                {
                    $set: {
                        status: 'rejected',
                        reviewedBy: req.session.userId,
                        reviewedAt: new Date(),
                        reviewNote: 'Rejected because the found item was assigned to another approved claim.'
                    }
                }
            );
        } else {
            await recordAdminAudit({
                actor: req.session.userId,
                action: 'claim_rejected',
                targetType: 'claim',
                targetId: claim._id,
                details: claim.reviewNote || 'Rejected claim request.'
            });
        }

        const notifType = claim.status === 'approved' ? 'claim_approved' : 'claim_rejected';
        await Promise.all([
            Notification.findOneAndUpdate(
                {
                    recipient: claim.claimant,
                    type: notifType,
                    lostItem: claim.lostItem,
                    foundItem: claim.foundItem
                },
                {
                    $set: {
                        recipient: claim.claimant,
                        type: notifType,
                        title: claim.status === 'approved' ? 'Claim approved — arrange handover' : 'Claim rejected',
                        message: claim.status === 'approved'
                            ? 'Your claim was approved! Please arrange a safe handover and confirm return after receiving your item.'
                            : (claim.reviewNote ? `Your claim was rejected: ${claim.reviewNote}` : 'Your claim was rejected by the verification team.'),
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
                {
                    recipient: claim.finder,
                    type: notifType,
                    lostItem: claim.lostItem,
                    foundItem: claim.foundItem
                },
                {
                    $set: {
                        recipient: claim.finder,
                        type: notifType,
                        title: claim.status === 'approved' ? 'Found item claim approved — arrange handover' : 'Claim rejected',
                        message: claim.status === 'approved'
                            ? 'The claim on your found item was approved. Confirm return after completing the physical handover.'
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

        if (!isPrivileged && isFinder) {
            req.session.claimNotice = {
                type: 'success',
                message: claim.status === 'approved'
                    ? 'Claim approved! Please arrange handover and confirm physical return once delivered.'
                    : 'Claim rejected.'
            };
        }
        res.redirect(isPrivileged && !isFinder ? '/claim-verification' : '/dashboard');
    } catch (error) {
        res.status(500).send('Unable to review claim: ' + error.message);
    }
};

exports.confirmClaimReturn = async (req, res) => {
    try {
        const claim = await Claim.findById(req.params.id);
        if (!claim) {
            return res.status(404).send('Claim not found.');
        }
        const userId = String(req.session.userId);
        const isParticipant = String(claim.claimant) === userId || String(claim.finder) === userId;
        const isPrivileged = ['admin', 'claim_verifier'].includes(req.session.userRole);
        if (!isParticipant && !isPrivileged) {
            return res.status(403).send('You are not authorized to confirm return for this claim.');
        }
        if (claim.status !== 'approved') {
            req.session.claimNotice = { type: 'error', message: 'Only approved claims can be confirmed as physically returned.' };
            return res.redirect(isPrivileged && !isParticipant ? '/claim-verification' : '/dashboard');
        }

        claim.handoverConfirmedBy = req.session.userId;
        claim.handoverConfirmedAt = new Date();
        await claim.save();

        await Promise.all([
            Item.findByIdAndUpdate(claim.lostItem, { status: 'returned' }),
            Item.findByIdAndUpdate(claim.foundItem, { status: 'returned' }),
            Match.updateMany(
                { lostItem: claim.lostItem, foundItem: claim.foundItem },
                { $set: { status: 'resolved' } }
            ),
            recordItemHistory({
                itemId: claim.lostItem,
                previousStatus: 'claim_approved',
                newStatus: 'returned',
                updatedBy: req.session.userId,
                description: 'Physical handover confirmed; item marked as RETURNED.'
            }),
            recordItemHistory({
                itemId: claim.foundItem,
                previousStatus: 'claim_approved',
                newStatus: 'returned',
                updatedBy: req.session.userId,
                description: 'Physical handover confirmed; item marked as RETURNED.'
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
                        message: 'Thank you! The physical handover is complete and the item is now marked Returned.',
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

        if (isPrivileged) {
            await recordAdminAudit({
                actor: req.session.userId,
                action: 'item_return_confirmed',
                targetType: 'claim',
                targetId: claim._id,
                details: `Confirmed physical return for claim ${claim._id}.`
            });
        }

        req.session.claimNotice = { type: 'success', message: 'Physical return confirmed! Item status is now Returned.' };
        res.redirect(isPrivileged && !isParticipant ? '/claim-verification' : '/dashboard');
    } catch (error) {
        res.status(500).send('Unable to confirm return: ' + error.message);
    }
};

exports.cancelClaim = async (req, res) => {
    try {
        const claim = await Claim.findOneAndUpdate(
            { _id: req.params.id, claimant: req.session.userId, status: { $in: ['pending', 'under_review'] } },
            { $set: { status: 'cancelled', cancelledAt: new Date() } },
            { returnDocument: 'after' }
        );
        if (!claim) {
            req.session.claimNotice = { type: 'error', message: 'Claim cannot be cancelled.' };
            return res.redirect('/dashboard');
        }
        await recordItemHistory({
            itemId: claim.lostItem,
            previousStatus: 'claim_requested',
            newStatus: 'lost',
            updatedBy: req.session.userId,
            description: 'Claim request cancelled by claimant.'
        });
        req.session.claimNotice = { type: 'success', message: 'Claim request cancelled.' };
        res.redirect('/dashboard');
    } catch (error) {
        res.status(500).send('Unable to cancel claim: ' + error.message);
    }
};

exports.submitMatchFeedback = async (req, res) => {
    try {
        const { feedback, reason } = req.body || {};
        if (!['incorrect', 'confirmed'].includes(feedback)) {
            req.session.matchingNotice = { type: 'error', message: 'Invalid feedback option.' };
            return res.redirect('/matches');
        }
        const match = await Match.findById(req.params.id).populate('lostItem foundItem', 'reportedBy').lean();
        if (!match) {
            return res.status(404).send('Match not found.');
        }
        const userId = String(req.session.userId);
        const ownsLost = String(match.lostItem?.reportedBy) === userId;
        const ownsFound = String(match.foundItem?.reportedBy) === userId;
        const isAdmin = req.session.userRole === 'admin';
        if (!ownsLost && !ownsFound && !isAdmin) {
            return res.status(403).send('Unauthorized to submit feedback for this match.');
        }

        const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
        await Match.findByIdAndUpdate(match._id, {
            $set: {
                feedback,
                feedbackReason: cleanReason,
                feedbackBy: req.session.userId,
                feedbackAt: new Date(),
                ...(feedback === 'incorrect' ? { status: 'dismissed' } : {})
            }
        });
        if (feedback === 'incorrect') {
            await ModerationReport.create({
                reportedBy: req.session.userId,
                targetType: 'match',
                targetId: match._id,
                reason: 'Reported incorrect AI match',
                description: cleanReason || 'User flagged this AI match as incorrect.'
            });
        }
        req.session.matchingNotice = {
            type: 'success',
            message: feedback === 'incorrect' ? 'Match dismissed and feedback recorded.' : 'Thanks for confirming this match.'
        };
        res.redirect(req.get('referer')?.includes('/dashboard') ? '/dashboard' : '/matches');
    } catch (error) {
        res.status(500).send('Unable to submit match feedback: ' + error.message);
    }
};

exports.createModerationReport = async (req, res) => {
    try {
        const { targetType, targetId, reason, description } = req.body || {};
        if (!['item', 'match', 'claim', 'user'].includes(targetType) || !targetId || typeof reason !== 'string' || !reason.trim()) {
            return res.status(400).send('Valid moderation report fields are required.');
        }
        await ModerationReport.create({
            reportedBy: req.session.userId,
            targetType,
            targetId,
            reason: reason.trim().slice(0, 160),
            description: typeof description === 'string' ? description.trim().slice(0, 1000) : ''
        });
        req.session.itemNotice = { type: 'success', message: 'Report submitted for administrator review.' };
        res.redirect(req.get('referer') || '/dashboard');
    } catch (error) {
        res.status(500).send('Unable to submit moderation report: ' + error.message);
    }
};
