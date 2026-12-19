const express = require('express');
const apiController = require('../controllers/apiController');
const { upload } = require('../middleware/uploadMiddleware');
const {
    requireJwtAuth,
    requireJwtRole
} = require('../middleware/authMiddleware');

const router = express.Router();

router.post('/auth/register', apiController.register);
router.post('/auth/login', apiController.login);
router.post('/auth/logout', apiController.logout);
router.post('/auth/forgot-password', apiController.forgotPassword);
router.post('/auth/reset-password', apiController.resetPassword);
router.get('/auth/me', requireJwtAuth, apiController.me);

router.post('/items', requireJwtAuth, upload.single('image'), apiController.createItem);
router.get('/items/search', apiController.searchItems);
router.get('/search', apiController.searchItems);
router.get('/items/:id', requireJwtAuth, apiController.getItemById);
router.put('/items/:id', requireJwtAuth, apiController.updateItem);
router.delete('/items/:id', requireJwtAuth, apiController.deleteItem);

router.get('/claims', requireJwtAuth, apiController.listClaims);
router.post('/claims', requireJwtAuth, apiController.requestClaim);
router.post('/claims/:id/verify', requireJwtAuth, apiController.verifyClaimByFinder);
router.post('/claims/:id/return', requireJwtAuth, apiController.confirmClaimReturn);
router.put('/claims/:id/cancel', requireJwtAuth, apiController.cancelClaim);
router.post('/matches/run', requireJwtAuth, apiController.runMatching);
router.get('/matches', requireJwtAuth, apiController.listMatches);
router.post('/matches/:id/feedback', requireJwtAuth, apiController.submitMatchFeedback);
router.get('/notifications', requireJwtAuth, apiController.listNotifications);
router.patch('/notifications/:id/read', requireJwtAuth, apiController.markNotificationRead);

router.post(
    '/claims/:id/review',
    requireJwtAuth,
    apiController.reviewClaim
);

router.get('/admin/stats', requireJwtAuth, requireJwtRole('admin'), apiController.adminStats);
router.get('/admin/audit-logs', requireJwtAuth, requireJwtRole('admin'), apiController.listAdminAuditLogs);
router.get('/admin/moderation', requireJwtAuth, requireJwtRole('admin'), apiController.listModerationReports);
router.patch('/admin/users/:id/role', requireJwtAuth, requireJwtRole('admin'), apiController.updateUserRole);
router.patch('/admin/users/:id/status', requireJwtAuth, requireJwtRole('admin'), apiController.updateUserStatus);
router.delete('/admin/users/:id', requireJwtAuth, requireJwtRole('admin'), apiController.deleteUser);

module.exports = router;
