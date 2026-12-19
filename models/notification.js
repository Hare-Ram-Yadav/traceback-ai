const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
    recipient: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true
    },
    type: {
        type: String,
        enum: [
            'match_found',
            'claim_submitted',
            'claim_approved',
            'claim_rejected',
            'item_status_changed',
            'item_returned',
            'report_verified'
        ],
        required: true
    },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    message: { type: String, required: true, trim: true, maxlength: 1000 },
    lostItem: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', default: null },
    foundItem: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', default: null },
    claim: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', default: null },
    matchPercentage: { type: Number, min: 0, max: 100, default: null },
    read: { type: Boolean, default: false, index: true }
}, { timestamps: true });

notificationSchema.index({ recipient: 1, read: 1, createdAt: -1 });
notificationSchema.index(
    { recipient: 1, type: 1, lostItem: 1, foundItem: 1 },
    { unique: true, partialFilterExpression: { lostItem: { $type: 'objectId' }, foundItem: { $type: 'objectId' } } }
);

module.exports = mongoose.model('Notification', notificationSchema);
