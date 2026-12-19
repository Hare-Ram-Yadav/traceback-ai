const ItemHistory = require('../models/itemHistory');
const AdminAuditLog = require('../models/adminAuditLog');

exports.recordItemHistory = async ({ itemId, previousStatus = '', newStatus, updatedBy = null, description = '' }) => {
    if (!itemId || !newStatus) return null;
    try {
        return await ItemHistory.create({
            item: itemId,
            previousStatus,
            newStatus,
            updatedBy,
            description: String(description || '').slice(0, 500)
        });
    } catch (error) {
        console.error('Failed to record item history:', error.message);
        return null;
    }
};

exports.recordAdminAudit = async ({ actor, action, targetType, targetId = null, details = '' }) => {
    if (!actor || !action || !targetType) return null;
    try {
        return await AdminAuditLog.create({
            actor,
            action: String(action).slice(0, 120),
            targetType,
            targetId,
            details: String(details || '').slice(0, 1000)
        });
    } catch (error) {
        console.error('Failed to record admin audit log:', error.message);
        return null;
    }
};
