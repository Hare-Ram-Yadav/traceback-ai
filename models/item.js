const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['lost', 'found'],
        required: true,
        index: true
    },
    itemName: {
        type: String,
        required: true,
        trim: true,
        maxlength: 120
    },
    category: {
        type: String,
        required: true,
        trim: true,
        maxlength: 60,
        index: true
    },
    description: {
        type: String,
        required: true,
        trim: true,
        maxlength: 1000
    },
    brand: { type: String, trim: true, maxlength: 60, default: '' },
    color: { type: String, trim: true, maxlength: 60, default: '' },
    keywords: { type: String, trim: true, maxlength: 300, default: '' },
    additionalDetails: { type: String, trim: true, maxlength: 1000, default: '' },
    imageHash: { type: String, trim: true, default: '' },
    imageEmbedding: { type: [Number], default: undefined },
    imageUrl: { type: String, trim: true, default: '' },
    imageUrls: { type: [String], default: [] },
    duplicateFingerprint: { type: String, default: '', select: false, index: true },
    location: {
        type: String,
        required: true,
        trim: true,
        maxlength: 120,
        index: true
    },
    latitude: { type: Number, default: null, min: -90, max: 90 },
    longitude: { type: Number, default: null, min: -180, max: 180 },
    eventDate: {
        type: Date,
        required: true,
        index: true
    },
    status: {
        type: String,
        enum: [
            'lost',
            'found',
            'reported',
            'matched',
            'claim_requested',
            'under_review',
            'claim_approved',
            'recovered',
            'resolved',
            'claimed',
            'returned',
            'cancelled',
            'expired',
            'removed'
        ],
        default: function () {
            return this.type === 'lost' ? 'lost' : 'found';
        }
    },
    verified: { type: Boolean, default: false, index: true },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt: { type: Date, default: null },
    reportedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    }
}, { timestamps: true });

itemSchema.index(
    { reportedBy: 1, duplicateFingerprint: 1 },
    { unique: true, partialFilterExpression: { duplicateFingerprint: { $gt: '' } } }
);
itemSchema.index({ type: 1, status: 1, eventDate: -1 });
itemSchema.index({ category: 1, location: 1, status: 1 });

module.exports = mongoose.model('Item', itemSchema);
