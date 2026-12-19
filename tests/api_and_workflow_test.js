const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
require('dotenv').config();

const { app } = require('../app');
const connectDB = require('../config/db');
const matchingService = require('../services/matchingService');
const User = require('../models/user');
const Item = require('../models/item');
const Claim = require('../models/claim');
const Match = require('../models/match');
const Notification = require('../models/notification');
const ItemHistory = require('../models/itemHistory');
const ModerationReport = require('../models/moderationReport');
const AdminAuditLog = require('../models/adminAuditLog');

const PORT = 3456;
const BASE = `http://127.0.0.1:${PORT}`;

class CookieJar {
    constructor() {
        this.cookies = new Map();
    }
    capture(res) {
        const setCookies = typeof res.headers.getSetCookie === 'function'
            ? res.headers.getSetCookie()
            : [];
        for (const raw of setCookies) {
            const [pair] = raw.split(';');
            const eq = pair.indexOf('=');
            if (eq > 0) {
                this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
            }
        }
    }
    header() {
        return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
}

async function webFetch(jar, urlPath, options = {}) {
    const headers = new Headers(options.headers || {});
    const cookie = jar ? jar.header() : '';
    if (cookie) headers.set('Cookie', cookie);
    const res = await fetch(`${BASE}${urlPath}`, {
        ...options,
        headers,
        redirect: options.redirect || 'manual'
    });
    if (jar) jar.capture(res);
    return res;
}

function generateSampleImages(tmpDir) {
    fs.mkdirSync(tmpDir, { recursive: true });
    const pyScript = `
import os
from PIL import Image, ImageDraw
d = r'''${tmpDir}'''
img1 = Image.new('RGB', (200, 200), (230, 230, 235))
d1 = ImageDraw.Draw(img1)
d1.rounded_rectangle([55, 45, 145, 165], radius=18, fill=(25, 25, 30))
d1.rectangle([75, 105, 125, 145], fill=(45, 45, 50))
img1.save(os.path.join(d, 'lost_bp.jpg'), 'JPEG')

img2 = Image.new('RGB', (200, 200), (210, 205, 200))
d2 = ImageDraw.Draw(img2)
d2.rounded_rectangle([65, 55, 155, 170], radius=16, fill=(32, 32, 36))
d2.rectangle([85, 112, 132, 150], fill=(55, 55, 60))
img2.save(os.path.join(d, 'found_bp.png'), 'PNG')
`;
    execFileSync(process.env.MATCHING_PYTHON || 'python', ['-c', pyScript], { encoding: 'utf8' });
    return {
        lostImg: path.join(tmpDir, 'lost_bp.jpg'),
        foundImg: path.join(tmpDir, 'found_bp.png')
    };
}

async function run() {
    await connectDB();
    matchingService.warmup();
    const server = await new Promise((resolve) => {
        const s = app.listen(PORT, '127.0.0.1', () => resolve(s));
    });

    const createdUserIds = [];
    const createdItemIds = [];
    const uploadedPaths = [];
    const tmpDir = path.join(__dirname, '.tmp_test_assets');
    const tag = Date.now();
    const timings = {};

    try {
        const { lostImg, foundImg } = generateSampleImages(tmpDir);

        // 1. Public pages & CSP & static assets
        for (const route of ['/', '/login', '/register', '/forgot-password', '/about', '/terms', '/privacy', '/js/main.js', '/js/dashboard.js', '/js/settings.js', '/js/history.js']) {
            const res = await fetch(`${BASE}${route}`);
            assert.strictEqual(res.status, 200, `Expected 200 for ${route}, got ${res.status}`);
            if (route === '/') {
                const csp = res.headers.get('content-security-policy') || '';
                assert(csp.includes('blob:'), 'CSP must allow blob: for image previews');
                assert(csp.includes('cdn.tailwindcss.com'), 'CSP must allow Tailwind CDN');
            }
        }

        // Unauthenticated redirects
        for (const route of ['/dashboard', '/history', '/analytics', '/settings', '/admin']) {
            const res = await fetch(`${BASE}${route}`, { redirect: 'manual' });
            assert.strictEqual(res.status, 302, `Expected 302 redirect for unauthenticated ${route}`);
            assert(res.headers.get('location').includes('/login'));
        }

        // 2. API Auth, Password Hashing, JWT validation, NoSQL injection
        const userAEmail = `usera_${tag}@example.com`;
        const userBEmail = `userb_${tag}@example.com`;
        const adminEmail = `admin_${tag}@example.com`;

        // Weak password rejection
        let res = await fetch(`${BASE}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Bad', email: 'bad@example.com', password: '123' })
        });
        assert.strictEqual(res.status, 400);

        // Register User A via API
        res = await fetch(`${BASE}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'User A', email: userAEmail, password: 'Password123!' })
        });
        assert.strictEqual(res.status, 201);
        const regA = await res.json();
        assert(regA.token);
        createdUserIds.push(regA.user.id);

        // Verify password is bcrypt hashed in DB
        const userADoc = await User.findById(regA.user.id).lean();
        assert(userADoc.password.startsWith('$2'), 'Password must be bcrypt hashed');
        assert.notStrictEqual(userADoc.password, 'Password123!');

        // Duplicate registration -> 409
        res = await fetch(`${BASE}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'User A', email: userAEmail, password: 'Password123!' })
        });
        assert.strictEqual(res.status, 409);

        // NoSQL injection attempt in login
        res = await fetch(`${BASE}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { $ne: '' }, password: { $ne: '' } })
        });
        assert.strictEqual(res.status, 401);

        // JWT missing / invalid / expired
        res = await fetch(`${BASE}/api/auth/me`);
        assert.strictEqual(res.status, 401);

        res = await fetch(`${BASE}/api/auth/me`, {
            headers: { Authorization: 'Bearer invalid.token.here' }
        });
        assert.strictEqual(res.status, 401);

        const expiredToken = jwt.sign(
            { sub: regA.user.id, role: 'user' },
            process.env.JWT_SECRET,
            { expiresIn: -10, issuer: 'traceback-ai' }
        );
        res = await fetch(`${BASE}/api/auth/me`, {
            headers: { Authorization: `Bearer ${expiredToken}` }
        });
        assert.strictEqual(res.status, 401);
        const expBody = await res.json();
        assert(expBody.error.toLowerCase().includes('expired'));

        // Role protection check (User A cannot access admin)
        res = await fetch(`${BASE}/api/admin/stats`, {
            headers: { Authorization: `Bearer ${regA.token}` }
        });
        assert.strictEqual(res.status, 403);

        // 3. File upload validation & XSS protection
        const badForm = new FormData();
        badForm.append('type', 'lost');
        badForm.append('itemName', '<script>alert("xss")</script> Wallet');
        badForm.append('category', 'wallet');
        badForm.append('description', 'Black wallet');
        badForm.append('location', 'Library');
        badForm.append('eventDate', '2026-12-10');
        badForm.append('image', new Blob(['not an image payload'], { type: 'image/jpeg' }), 'fake.jpg');

        res = await fetch(`${BASE}/api/items`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${regA.token}` },
            body: badForm
        });
        assert.strictEqual(res.status, 400, 'Spoofed non-image file must be rejected');

        // Large file >5MB rejected
        const bigForm = new FormData();
        bigForm.append('type', 'lost');
        bigForm.append('itemName', 'Big test');
        bigForm.append('category', 'bag');
        bigForm.append('description', 'Large upload test');
        bigForm.append('location', 'Park');
        bigForm.append('eventDate', '2026-12-10');
        bigForm.append('image', new Blob([Buffer.alloc(5 * 1024 * 1024 + 1024)], { type: 'image/jpeg' }), 'huge.jpg');
        res = await fetch(`${BASE}/api/items`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${regA.token}` },
            body: bigForm
        });
        assert.strictEqual(res.status, 400, 'File > 5MB must be rejected');

        // 4. Complete 12-Step Real-World Workflow via Web Sessions & API!
        const jarA = new CookieJar();
        const jarB = new CookieJar();
        const jarAdmin = new CookieJar();

        // Step 1: User A logs in via web session
        res = await webFetch(jarA, '/user/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ email: userAEmail, password: 'Password123!' })
        });
        assert.strictEqual(res.status, 302);
        assert.strictEqual(res.headers.get('location'), '/dashboard');

        // CSRF cross-origin protection check
        res = await webFetch(jarA, '/logout', {
            method: 'POST',
            headers: { Origin: 'https://evil-attacker.example' }
        });
        assert.strictEqual(res.status, 403);

        // Step 2: User A reports a lost black backpack with photo, brand, category, location (+ XSS test in description)
        const tLostStart = performance.now();
        const lostForm = new FormData();
        lostForm.append('type', 'lost');
        lostForm.append('itemName', 'Black Samsonite Backpack');
        lostForm.append('category', 'Bags');
        lostForm.append('brand', 'Samsonite');
        lostForm.append('color', 'black');
        lostForm.append('location', 'Central Library 2nd Floor');
        lostForm.append('eventDate', '2026-12-15');
        lostForm.append('keywords', 'laptop sleeve, black zipper');
        lostForm.append('description', 'Black Samsonite backpack with padded laptop compartment <script>alert(1)</script>');
        lostForm.append('image', new Blob([fs.readFileSync(lostImg)], { type: 'image/jpeg' }), 'lost_bp.jpg');

        res = await webFetch(jarA, '/items', { method: 'POST', body: lostForm });
        timings.createLostWithImageMs = Math.round(performance.now() - tLostStart);
        assert.strictEqual(res.status, 302);
        assert.strictEqual(res.headers.get('location'), '/dashboard');

        const lostItem = await Item.findOne({ reportedBy: regA.user.id, type: 'lost' }).lean();
        assert(lostItem, 'Lost item should be saved in MongoDB');
        assert(lostItem.imageUrl.startsWith('/uploads/'), 'Lost image URL should be saved');
        assert(lostItem.imageHash && lostItem.imageEmbedding.length > 0, 'CV imageHash and imageEmbedding must be computed');
        createdItemIds.push(lostItem._id);
        uploadedPaths.push(path.join(__dirname, '..', 'public', lostItem.imageUrl));

        // Duplicate submission check via web
        const dupForm = new FormData();
        dupForm.append('type', 'lost');
        dupForm.append('itemName', 'Black Samsonite Backpack');
        dupForm.append('category', 'Bags');
        dupForm.append('brand', 'Samsonite');
        dupForm.append('color', 'black');
        dupForm.append('location', 'Central Library 2nd Floor');
        dupForm.append('eventDate', '2026-12-15');
        dupForm.append('description', 'Duplicate submit');
        res = await webFetch(jarA, '/items', { method: 'POST', body: dupForm });
        assert.strictEqual(res.headers.get('location'), '/#report');

        // XSS escaping check on home page search
        res = await fetch(`${BASE}/?keyword=Samsonite`);
        const homeHtml = await res.text();
        assert(!homeHtml.includes('<script>alert(1)</script>'), 'XSS script tag must be escaped in HTML');
        assert(homeHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

        // Step 3: User B registers and logs in via web
        res = await webFetch(jarB, '/user/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                firstName: 'User',
                lastName: 'B',
                email: userBEmail,
                password: 'Password123!'
            })
        });
        assert.strictEqual(res.status, 302);
        const userBDoc = await User.findOne({ email: userBEmail }).lean();
        assert(userBDoc);
        createdUserIds.push(userBDoc._id);

        // Step 4: User B reports finding a similar black backpack with photo
        const tFoundStart = performance.now();
        const foundForm = new FormData();
        foundForm.append('type', 'found');
        foundForm.append('itemName', 'Black laptop backpack');
        foundForm.append('category', 'backpack');
        foundForm.append('brand', 'Samsonite');
        foundForm.append('color', 'black');
        foundForm.append('location', 'Central Library');
        foundForm.append('eventDate', '2026-12-16');
        foundForm.append('keywords', 'laptop pocket');
        foundForm.append('description', 'Found black backpack with padded laptop pocket near study desks');
        foundForm.append('image', new Blob([fs.readFileSync(foundImg)], { type: 'image/png' }), 'found_bp.png');

        res = await webFetch(jarB, '/items', { method: 'POST', body: foundForm });
        timings.createFoundWithAIMatchMs = Math.round(performance.now() - tFoundStart);
        assert.strictEqual(res.status, 302);

        const foundItem = await Item.findOne({ reportedBy: userBDoc._id, type: 'found' }).lean();
        assert(foundItem);
        createdItemIds.push(foundItem._id);
        uploadedPaths.push(path.join(__dirname, '..', 'public', foundItem.imageUrl));

        // Step 5 & 6: Verify AI automatically matched both reports and stored Match record
        const storedMatch = await Match.findOne({ lostItem: lostItem._id, foundItem: foundItem._id }).lean();
        assert(storedMatch, 'AI Match record must be automatically stored in DB');
        assert(storedMatch.similarityScore >= 75, `Expected high similarity >= 75, got ${storedMatch.similarityScore}`);
        assert(storedMatch.componentScores.image >= 60, `Expected CV image score >= 60, got ${storedMatch.componentScores.image}`);
        assert(storedMatch.reasons.length >= 4, 'Match reasons must be stored');
        assert.strictEqual(storedMatch.calibratedProbability, null, 'Must distinguish similarity score from calibrated probability');

        // Step 7: Verify User A receives notification and sees match on dashboard
        const notifA = await Notification.findOne({ recipient: regA.user.id, type: 'match_found', lostItem: lostItem._id, foundItem: foundItem._id }).lean();
        assert(notifA, 'User A must receive match_found notification');

        res = await webFetch(jarA, '/dashboard');
        assert.strictEqual(res.status, 200);
        const dashAHtml = await res.text();
        assert(dashAHtml.includes('Black laptop backpack'), 'User A dashboard must show matched found item');
        assert(dashAHtml.includes('Possible item match found'), 'User A dashboard must show match notification');
        assert(dashAHtml.includes('Visual photo similarity detected'), 'User A dashboard must display AI matching reasons');

        // Step 8: User A submits a claim request
        res = await webFetch(jarA, '/claims/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                lostItemId: lostItem._id.toString(),
                foundItemId: foundItem._id.toString(),
                claimDetails: 'It has a blue luggage tag inside the front pocket and my laptop charger.'
            })
        });
        assert.strictEqual(res.status, 302);
        const claimDoc = await Claim.findOne({ lostItem: lostItem._id, foundItem: foundItem._id }).lean();
        assert(claimDoc && claimDoc.status === 'pending', 'Claim should be saved as pending');

        // Step 9: User B verifies the claim
        res = await webFetch(jarB, '/dashboard');
        const dashBHtml = await res.text();
        assert(dashBHtml.includes('Claims on Items You Found'), 'User B dashboard must show incoming claim');
        assert(dashBHtml.includes('blue luggage tag'), 'User B must see ownership proof');

        res = await webFetch(jarB, `/claims/${claimDoc._id}/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ finderNote: 'Confirmed blue luggage tag inside pocket.' })
        });
        assert.strictEqual(res.status, 302);
        const verifiedClaim = await Claim.findById(claimDoc._id).lean();
        assert.strictEqual(verifiedClaim.finderVerified, true);

        // Step 10: Admin approves the claim
        const adminUser = await User.create({
            name: 'Admin User',
            email: adminEmail,
            password: await bcrypt.hash('AdminPass123!', 10),
            role: 'admin'
        });
        createdUserIds.push(adminUser._id);

        res = await webFetch(jarAdmin, '/user/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ email: adminEmail, password: 'AdminPass123!' })
        });
        assert.strictEqual(res.status, 302);

        res = await webFetch(jarAdmin, `/claims/${claimDoc._id}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ reviewNote: 'Verified by finder and admin.' })
        });
        assert.strictEqual(res.status, 302);

        // Step 11: Verify approval sets claim_approved (NOT returned yet)
        const [approvedLost, approvedFound, approvedClaim] = await Promise.all([
            Item.findById(lostItem._id).lean(),
            Item.findById(foundItem._id).lean(),
            Claim.findById(claimDoc._id).lean()
        ]);
        assert.strictEqual(approvedClaim.status, 'approved');
        assert.strictEqual(approvedLost.status, 'claim_approved', 'Approval must NOT mark lost item Returned before physical handover');
        assert.strictEqual(approvedFound.status, 'claim_approved', 'Approval must NOT mark found item Returned before physical handover');

        // Confirm standalone /matches page renders match bands and reasons
        res = await webFetch(jarA, '/matches');
        assert.strictEqual(res.status, 200);
        const matchesPageHtml = await res.text();
        assert(matchesPageHtml.includes('AI Match Results'), '/matches page should render heading');

        // Confirm separate physical handover marks items Returned
        res = await webFetch(jarAdmin, `/claims/${claimDoc._id}/return`, { method: 'POST' });
        assert.strictEqual(res.status, 302);
        const [updatedLost, updatedFound] = await Promise.all([
            Item.findById(lostItem._id).lean(),
            Item.findById(foundItem._id).lean()
        ]);
        assert.strictEqual(updatedLost.status, 'returned');
        assert.strictEqual(updatedFound.status, 'returned');

        // Confirm ItemHistory and AdminAuditLog entries were recorded
        const [historyCount, auditCount] = await Promise.all([
            ItemHistory.countDocuments({ item: lostItem._id }),
            AdminAuditLog.countDocuments({ actor: adminUser._id })
        ]);
        assert(historyCount >= 4, `Expected >= 4 ItemHistory entries for lost item, got ${historyCount}`);
        assert(auditCount >= 1, `Expected >= 1 AdminAuditLog entries, got ${auditCount}`);

        // Confirm /admin page renders new moderation/audit sections
        res = await webFetch(jarAdmin, '/admin');
        assert.strictEqual(res.status, 200);
        const adminHtml = await res.text();
        assert(adminHtml.includes('Admin Audit Log') && adminHtml.includes('Recovery success rate'));

        // Confirm suspension blocks login and reactivation restores it
        res = await webFetch(jarAdmin, `/admin/users/${userBDoc._id}/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ accountStatus: 'suspended', reason: 'Test suspension' })
        });
        assert.strictEqual(res.status, 302);
        const suspendedLogin = await fetch(`${BASE}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: userBEmail, password: 'Password123!' })
        });
        assert.strictEqual(suspendedLogin.status, 403, 'Suspended user login must return 403');
        res = await webFetch(jarAdmin, `/admin/users/${userBDoc._id}/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ accountStatus: 'active' })
        });
        assert.strictEqual(res.status, 302);

        // Confirm API pagination metadata
        res = await fetch(`${BASE}/api/search?keyword=backpack&page=1&limit=5`);
        assert.strictEqual(res.status, 200);
        const pagedSearch = await res.json();
        assert(pagedSearch.pagination && pagedSearch.pagination.page === 1 && pagedSearch.pagination.limit === 5);

        // Step 12: Both User A and User B see Returned status in dashboards and history
        const [dashA2, histA, dashB2, histB] = await Promise.all([
            webFetch(jarA, '/dashboard').then((r) => r.text()),
            webFetch(jarA, '/history').then((r) => r.text()),
            webFetch(jarB, '/dashboard').then((r) => r.text()),
            webFetch(jarB, '/history').then((r) => r.text())
        ]);
        assert(dashA2.includes('Returned'), 'User A dashboard must show Returned status');
        assert(histA.includes('Returned'), 'User A history must show Returned status');
        assert(dashB2.includes('Returned'), 'User B dashboard must show Returned status');
        assert(histB.includes('Returned'), 'User B history must show Returned status');

        // 5. Forgot password / reset password flow
        res = await fetch(`${BASE}/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ email: userAEmail })
        });
        const forgotHtml = await res.text();
        const resetMatch = forgotHtml.match(/\/reset-password\/([a-f0-9]+)/);
        assert(resetMatch, 'Dev forgot-password should output a reset token URL');
        res = await fetch(`${BASE}/reset-password/${resetMatch[1]}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ password: 'NewPassword123!', confirmPassword: 'NewPassword123!' }),
            redirect: 'manual'
        });
        assert.strictEqual(res.status, 302);

        // 6. Concurrent request & performance test
        const tConcStart = performance.now();
        const concurrentResponses = await Promise.all(
            Array.from({ length: 12 }, (_, idx) =>
                idx % 2 === 0
                    ? fetch(`${BASE}/api/items/search?keyword=backpack`)
                    : fetch(`${BASE}/api/matches`, { headers: { Authorization: `Bearer ${regA.token}` } })
            )
        );
        timings.concurrent12RequestsMs = Math.round(performance.now() - tConcStart);
        for (const cr of concurrentResponses) {
            assert.strictEqual(cr.status, 200, 'Concurrent API requests must all succeed with 200');
        }

        // Benchmark API search & AI run
        const tSearch = performance.now();
        res = await fetch(`${BASE}/api/items/search?type=lost`);
        assert.strictEqual(res.status, 200);
        timings.apiSearchMs = Math.round(performance.now() - tSearch);

        const tMatchRun = performance.now();
        res = await fetch(`${BASE}/api/matches/run`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${regA.token}` }
        });
        assert.strictEqual(res.status, 200);
        timings.apiRunMatchingMs = Math.round(performance.now() - tMatchRun);

        console.log('ALL API, SECURITY, PERFORMANCE & 12-STEP WORKFLOW TESTS PASSED!');
        console.log('TIMINGS:', JSON.stringify(timings));
        console.log('MATCH_RESULT:', JSON.stringify({
            similarityScore: storedMatch.similarityScore,
            componentScores: storedMatch.componentScores,
            reasons: storedMatch.reasons
        }));
    } finally {
        // Cleanup test records and temp files
        await Promise.all([
            Claim.deleteMany({ $or: [{ claimant: { $in: createdUserIds } }, { finder: { $in: createdUserIds } }] }),
            Match.deleteMany({ $or: [{ lostItem: { $in: createdItemIds } }, { foundItem: { $in: createdItemIds } }] }),
            Notification.deleteMany({ recipient: { $in: createdUserIds } }),
            ItemHistory.deleteMany({ item: { $in: createdItemIds } }),
            ModerationReport.deleteMany({ reportedBy: { $in: createdUserIds } }),
            AdminAuditLog.deleteMany({ actor: { $in: createdUserIds } }),
            Item.deleteMany({ _id: { $in: createdItemIds } }),
            User.deleteMany({ _id: { $in: createdUserIds } })
        ]);
        for (const p of uploadedPaths) {
            if (fs.existsSync(p)) fs.unlinkSync(p);
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
        matchingService.shutdownWorker();
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await mongoose.disconnect();
    }
}

run()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('TEST FAILED:', err);
        process.exit(1);
    });
