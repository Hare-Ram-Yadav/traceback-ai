const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { requireAuth, requireAdmin } = require('../middleware/authMiddleware');

router.get('/about', authController.getAboutPage);
router.get('/terms', authController.getTermsPage);
router.get('/privacy', authController.getPrivacyPage);
router.get('/contact', authController.getContactPage);

router.get('/login', authController.getLoginPage);
router.post('/login', authController.loginUser);
router.get('/forgot-password', authController.getForgotPasswordPage);
router.post('/forgot-password', authController.requestPasswordReset);
router.get('/reset-password/:token', authController.getResetPasswordPage);
router.post('/reset-password/:token', authController.resetPassword);

router.get('/register', authController.getRegisterPage);
router.post('/register', authController.registerUser);
router.get('/user/register', authController.getRegisterPage);
router.post('/user/register', authController.registerUser);
router.get('/user/login', authController.getLoginPage);
router.post('/user/login', authController.loginUser);

router.get('/dashboard', requireAuth, authController.getDashboardPage);
router.get('/matches', requireAuth, authController.getMatchesPage);
router.post('/matches/run', requireAuth, authController.runMatching);
router.post('/notifications/:id/read', requireAuth, authController.markNotificationRead);
router.post('/notifications/read-all', requireAuth, authController.markAllNotificationsRead);
router.get('/history', requireAuth, authController.getHistoryPage);
router.get('/analytics', requireAuth, authController.getAnalyticsPage);
router.get('/settings', requireAuth, authController.getSettingsPage);
router.post('/user/settings', requireAuth, authController.updateSettings);
router.post('/user/delete', requireAuth, authController.deleteAccount);

router.get('/admin', requireAdmin, authController.getAdminPage);
router.post('/admin/users/:id/role', requireAdmin, authController.adminUpdateUserRole);
router.post('/admin/users/:id/status', requireAdmin, authController.adminUpdateUserStatus);
router.post('/admin/users/:id/delete', requireAdmin, authController.adminDeleteUser);
router.post('/admin/items/:id/verify', requireAdmin, authController.adminVerifyItem);
router.post('/admin/items/:id/delete', requireAdmin, authController.adminDeleteItem);
router.post('/admin/matches/:id/review', requireAdmin, authController.adminReviewMatch);
router.post('/admin/moderation/:id/review', requireAdmin, authController.adminReviewModeration);

router.get('/profile', requireAuth, authController.getSettingsPage);
router.get('/pricing', requireAuth, authController.getUpgradePage);
router.get('/upgrade-payment', requireAuth, authController.getUpgradePage);
router.post('/user/upgrade-payment', requireAuth, authController.updatePlan);
router.post('/logout', requireAuth, authController.logoutUser);

module.exports = router;
