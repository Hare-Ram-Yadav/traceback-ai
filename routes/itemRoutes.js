const express = require('express');
const itemController = require('../controllers/itemController');
const { requireAuth, requireClaimVerifier } = require('../middleware/authMiddleware');
const { upload } = require('../middleware/uploadMiddleware');

const router = express.Router();

router.get('/', itemController.getHomePage);
router.post('/items', requireAuth, upload.single('image'), itemController.createItem);
router.get('/items/:id', requireAuth, itemController.getItemDetails);
router.post('/items/:id/edit', requireAuth, itemController.updateItem);
router.post('/items/:id/delete', requireAuth, itemController.deleteItem);
router.post('/items/:id/resolve', requireAuth, itemController.resolveItem);
router.post('/items/:id/claim', requireAuth, itemController.claimItem);
router.post('/matches/:id/feedback', requireAuth, itemController.submitMatchFeedback);
router.post('/moderation/report', requireAuth, itemController.createModerationReport);
router.post('/claims/request', requireAuth, itemController.requestClaim);
router.post('/claims/:id/verify', requireAuth, itemController.verifyClaimByFinder);
router.post('/claims/:id/return', requireAuth, itemController.confirmClaimReturn);
router.post('/claims/:id/cancel', requireAuth, itemController.cancelClaim);
router.get('/claim-verification', requireClaimVerifier, itemController.getClaimVerificationPage);
router.post('/claims/:id/:action', requireAuth, itemController.reviewClaim);

module.exports = router;
