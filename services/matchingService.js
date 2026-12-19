const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const Match = require('../models/match');
const Notification = require('../models/notification');

const servicePath = path.join(__dirname, '..', 'MatchingAi_service.py');
const pythonCommand = process.env.MATCHING_PYTHON || 'python';
const CLOSED_STATUSES = ['claim_approved', 'recovered', 'resolved', 'claimed', 'returned', 'cancelled', 'expired', 'removed'];
const ACTIVE_STATUSES_EXCLUDED_FROM_MATCH = [...CLOSED_STATUSES];

const classifyMatchBand = (score) => {
    if (score >= 85) return 'Very Strong Match';
    if (score >= 70) return 'Strong Match';
    if (score >= 50) return 'Possible Match';
    return 'Low Similarity';
};

const toMatchingReport = (item) => {
    const locationName = typeof item.location === 'string'
        ? item.location
        : item.location?.name || '';
    const hasCoords = Number.isFinite(item.latitude) && Number.isFinite(item.longitude);
    const location = hasCoords
        ? { name: locationName, lat: item.latitude, lon: item.longitude }
        : locationName;

    return {
        id: item._id ? item._id.toString() : undefined,
        item_name: item.itemName || '',
        category: item.category || '',
        description: item.description || '',
        additional_details: item.additionalDetails || '',
        location,
        date: item.eventDate,
        brand: item.brand || '',
        color: item.color || '',
        keywords: item.keywords || '',
        image_hash: item.imageHash || item.image_hash || '',
        image_embedding: Array.isArray(item.imageEmbedding) && item.imageEmbedding.length
            ? item.imageEmbedding
            : (Array.isArray(item.image_embedding) && item.image_embedding.length ? item.image_embedding : undefined)
    };
};

const configuredThreshold = Number.parseFloat(process.env.MATCHING_THRESHOLD);
const defaultThreshold = Number.isFinite(configuredThreshold)
    ? Math.min(1, Math.max(0, configuredThreshold))
    : 0.60;

// Persistent Python AI worker keeps scikit-learn + Pillow loaded in memory so API calls finish in ~10-30ms.
let worker = null;
let workerRl = null;
let nextRequestId = 1;
const pendingRequests = new Map();

const rejectAllPending = (error) => {
    for (const [id, entry] of pendingRequests.entries()) {
        clearTimeout(entry.timeout);
        entry.reject(error);
        pendingRequests.delete(id);
    }
};

const ensureWorker = () => {
    if (worker && !worker.killed && worker.exitCode === null) {
        return worker;
    }

    const child = spawn(pythonCommand, [servicePath, '--server'], {
        cwd: path.join(__dirname, '..'),
        stdio: ['pipe', 'pipe', 'pipe']
    });
    child.unref();

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
        if (!line.trim()) return;
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            return;
        }
        const entry = pendingRequests.get(msg.requestId);
        if (!entry) return;
        pendingRequests.delete(msg.requestId);
        clearTimeout(entry.timeout);
        if (msg.ok) {
            entry.resolve(msg.data);
        } else {
            entry.reject(new Error(msg.error || 'MatchingAI worker error'));
        }
    });

    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString();
        if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (error) => {
        worker = null;
        workerRl = null;
        rejectAllPending(error);
    });

    child.on('close', (code) => {
        if (worker === child) {
            worker = null;
            workerRl = null;
        }
        rejectAllPending(new Error(stderrBuf.trim() || `MatchingAI exited with code ${code}`));
    });

    worker = child;
    workerRl = rl;
    return worker;
};

const callWorker = (payload, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const child = ensureWorker();
    const requestId = nextRequestId++;
    const timeout = setTimeout(() => {
        if (!pendingRequests.has(requestId)) return;
        pendingRequests.delete(requestId);
        reject(new Error('MatchingAI timed out.'));
    }, timeoutMs);

    pendingRequests.set(requestId, { resolve, reject, timeout });
    child.stdin.write(JSON.stringify({ ...payload, requestId }) + '\n');
});

exports.CLOSED_STATUSES = CLOSED_STATUSES;
exports.ACTIVE_STATUSES_EXCLUDED_FROM_MATCH = ACTIVE_STATUSES_EXCLUDED_FROM_MATCH;
exports.classifyMatchBand = classifyMatchBand;
exports.defaultThreshold = defaultThreshold;

exports.warmup = () => {
    try {
        ensureWorker();
    } catch {
        // Warmup is best-effort; requests will retry spawning if needed.
    }
};

exports.shutdownWorker = () => {
    if (workerRl) {
        workerRl.close();
        workerRl = null;
    }
    if (worker && !worker.killed) {
        worker.kill();
        worker = null;
    }
};

exports.analyzeImage = async (filePath) => {
    const result = await callWorker({ action: 'image_hash', path: filePath }, 20000);
    if (!result || !result.imageHash || result.error) {
        throw new Error(result?.error || 'Invalid image file.');
    }
    return result;
};

exports.findMatches = async (items, threshold = defaultThreshold) => {
    const activeItems = items.filter((item) => !CLOSED_STATUSES.includes(item.status));
    const lostReports = activeItems
        .filter((item) => item.type === 'lost')
        .map(toMatchingReport);
    const foundReports = activeItems
        .filter((item) => item.type === 'found')
        .map(toMatchingReport);

    if (!lostReports.length || !foundReports.length) {
        return {};
    }

    return callWorker({ action: 'match', lostReports, foundReports, threshold }, 30000);
};

exports.persistMatches = async (items, threshold = defaultThreshold) => {
    const activeLost = items.filter((item) =>
        item.type === 'lost' && !CLOSED_STATUSES.includes(item.status)
    );
    const activeFound = items.filter((item) =>
        item.type === 'found' && !CLOSED_STATUSES.includes(item.status)
    );

    if (!activeLost.length || !activeFound.length) {
        return { grouped: {}, stored: 0 };
    }

    const grouped = await exports.findMatches([...activeLost, ...activeFound], threshold);
    const minPercentage = Math.round(threshold * 100);
    let stored = 0;

    const evaluatedLostIds = activeLost.map((item) => item._id);
    const evaluatedFoundIds = activeFound.map((item) => item._id);
    const matchedPairKeys = new Set();

    for (const lostItem of activeLost) {
        const lostId = lostItem._id.toString();
        const candidates = grouped[lostId] || [];

        for (const candidate of candidates.filter((match) => match.match_percentage >= minPercentage)) {
            const foundId = String(candidate.report_id);
            const foundItem = activeFound.find((item) => item._id.toString() === foundId);
            if (!foundItem) continue;
            // Never match a user's lost item with their own found item.
            if (lostItem.reportedBy && foundItem.reportedBy && String(lostItem.reportedBy) === String(foundItem.reportedBy)) {
                continue;
            }

            matchedPairKeys.add(`${lostId}:${foundId}`);

            const existing = await Match.findOne({ lostItem: lostId, foundItem: foundId }).select('status').lean();
            const nextStatus = existing && ['claimed', 'rejected', 'dismissed', 'confirmed'].includes(existing.status)
                ? existing.status
                : 'potential';

            const scoreVal = candidate.similarity_score ?? candidate.match_percentage;
            await Match.findOneAndUpdate(
                { lostItem: lostId, foundItem: foundId },
                {
                    $set: {
                        similarityScore: scoreVal,
                        matchBand: candidate.match_band || classifyMatchBand(scoreVal),
                        calibratedProbability: candidate.calibrated_probability,
                        componentScores: candidate.scores ? {
                            category: candidate.scores.category ?? 0,
                            text: candidate.scores.text ?? 0,
                            color: candidate.scores.color ?? 0,
                            brand: candidate.scores.brand ?? 0,
                            location: candidate.scores.location ?? 0,
                            date: candidate.scores.date ?? 0,
                            image: candidate.scores.image ?? 0
                        } : {},
                        reasons: candidate.reasons || [],
                        status: nextStatus
                    }
                },
                { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
            );
            stored += 1;

            if (nextStatus === 'potential') {
                await Notification.findOneAndUpdate(
                    {
                        recipient: lostItem.reportedBy,
                        type: 'match_found',
                        lostItem: lostId,
                        foundItem: foundId
                    },
                    {
                        $setOnInsert: {
                            recipient: lostItem.reportedBy,
                            type: 'match_found',
                            title: 'Possible item match found',
                            message: `${lostItem.itemName} may match ${foundItem.itemName}. Weighted similarity: ${candidate.match_percentage}% (not a calibrated probability).`,
                            lostItem: lostId,
                            foundItem: foundId,
                            matchPercentage: candidate.match_percentage
                        }
                    },
                    { upsert: true }
                );
            }
        }
    }

    // Only expire potential matches among the exact lost/found pairs re-evaluated in this batch.
    const existingPotential = await Match.find({
        lostItem: { $in: evaluatedLostIds },
        foundItem: { $in: evaluatedFoundIds },
        status: 'potential'
    }).select('_id lostItem foundItem').lean();

    const staleIds = existingPotential
        .filter((m) => !matchedPairKeys.has(`${m.lostItem.toString()}:${m.foundItem.toString()}`))
        .map((m) => m._id);

    if (staleIds.length) {
        await Match.updateMany({ _id: { $in: staleIds } }, { $set: { status: 'resolved' } });
    }

    return { grouped, stored };
};
