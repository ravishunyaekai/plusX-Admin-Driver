import moment from 'moment';
import db from '../../config/db.js';
import { mergeParam, formatDateTimeInQuery, formatDateInQuery, asyncHandler } from '../../utils.js';
import { queryDB, getPaginatedData, insertRecord, updateRecord } from '../../dbUtils.js';
import {
    ensurePartnerExtendedSchema, withTransaction, text, parseYesNo, yesNoLabel, parseSqlDate,
    parseAmount, findActiveStation, VALET_DRIVER_COLUMNS, formatValetDriver,
} from '../../utils/partnerChargerSchema.js';

const MAINTENANCE_REASONS = ['Error', 'Preventive', 'Complaint'];
const MAINTENANCE_STATUSES = ['Scheduled', 'Resolved'];
const ALL_CHARGERS = 'ALL';
const MAX_TEXT = 2000;

const fail = (resp, code, message) => resp.json({
    status: 0, code, message: Array.isArray(message) ? message : [message],
});
const ok = (resp, message, extra = {}) => resp.json({ status: 1, code: 200, message: [message], ...extra });

const pageNumber = (value) => Math.max(parseInt(value, 10) || 1, 1);

const MAINTENANCE_COLUMNS = `
    m.ticket_id, m.station_id, ps.station_name, m.charger_id, m.all_chargers,
    ${formatDateInQuery(['m.maintenance_date', 'm.next_maintenance_date'])},
    m.reason, m.issue, m.solution, m.fault_found, m.covered_under_warranty, m.maintenance_amount,
    m.schedule_next_maintenance, m.maintenance_done_by, m.maintenance_status,
    ${formatDateTimeInQuery(['m.created_at', 'm.updated_at'])}
`;

const formatMaintenance = (row) => ({
    ...row,
    all_chargers: Number(row.all_chargers) === 1 ? 1 : 0,
    charger_label: Number(row.all_chargers) === 1 ? 'All chargers' : row.charger_id,
    fault_found: yesNoLabel(row.fault_found),
    covered_under_warranty: yesNoLabel(row.covered_under_warranty),
    schedule_next_maintenance: yesNoLabel(row.schedule_next_maintenance),
});

const findMaintenance = (ticketId) => queryDB(
    `SELECT ${MAINTENANCE_COLUMNS}
     FROM partner_charger_maintenance AS m
     LEFT JOIN partner_charging_stations AS ps ON ps.station_id = m.station_id
     WHERE m.ticket_id = ? AND m.status = 1 LIMIT 1`,
    [ticketId]
);

/** Outcome fields are optional while a ticket is Scheduled and required once Resolved. */
const validateMaintenance = (body) => {
    const errors = [];
    const record = {
        station_id: text(body.station_id),
        charger_id: null,
        all_chargers: 0,
        maintenance_date: parseSqlDate(body.maintenance_date),
        reason: text(body.reason),
        issue: null,
        solution: null,
        fault_found: null,
        covered_under_warranty: null,
        maintenance_amount: null,
        schedule_next_maintenance: null,
        next_maintenance_date: null,
        maintenance_done_by: text(body.maintenance_done_by),
        maintenance_status: text(body.maintenance_status),
    };

    if (!record.station_id) errors.push('Station is required.');

    const chargerId = text(body.charger_id);
    if (parseYesNo(body.all_chargers) === 1 || chargerId === ALL_CHARGERS) record.all_chargers = 1;
    else if (!chargerId) errors.push('Charger is required.');
    else record.charger_id = chargerId;

    if (!text(body.maintenance_date)) errors.push('Maintenance Date is required.');
    else if (!record.maintenance_date) errors.push('Maintenance Date is invalid.');

    if (!record.reason) errors.push('Reason of Maintenance is required.');
    else if (!MAINTENANCE_REASONS.includes(record.reason)) errors.push('Reason of Maintenance is invalid.');

    if (!record.maintenance_done_by) errors.push('Maintenance Done By is required.');
    else if (record.maintenance_done_by.length > 150) errors.push('Maintenance Done By is too long.');

    if (!record.maintenance_status) {
        const today = moment.utc().add(4, 'hours').format('YYYY-MM-DD');
        record.maintenance_status = record.maintenance_date && record.maintenance_date > today ? 'Scheduled' : 'Resolved';
    } else if (!MAINTENANCE_STATUSES.includes(record.maintenance_status)) {
        errors.push('Status is invalid.');
    }
    const resolved = record.maintenance_status === 'Resolved';

    const readText = (key, label, required) => {
        const value = text(body[key]);
        if (!value && required) errors.push(`${label} is required.`);
        else if (value.length > MAX_TEXT) errors.push(`${label} must be at most ${MAX_TEXT} characters.`);
        record[key] = value || null;
    };
    const readYesNo = (key, label) => {
        const value = parseYesNo(body[key]);
        if (value === undefined) errors.push(`${label} is invalid.`);
        else if (value === null && resolved) errors.push(`${label} is required.`);
        record[key] = value ?? null;
        return record[key];
    };

    if (record.reason === 'Error') {
        readText('issue', 'What was the error', true);
        readText('solution', 'What was the solution', resolved);
        if (readYesNo('schedule_next_maintenance', 'Schedule Next Maintenance') === 1) {
            const next = parseSqlDate(body.next_maintenance_date);
            if (!text(body.next_maintenance_date)) errors.push('Next Maintenance Date is required.');
            else if (!next) errors.push('Next Maintenance Date is invalid.');
            else if (record.maintenance_date && next <= record.maintenance_date) {
                errors.push('Next Maintenance Date must be after the Maintenance Date.');
            }
            record.next_maintenance_date = next;
        }
    } else if (record.reason === 'Complaint') {
        readText('issue', 'Issue', true);
        if (readYesNo('covered_under_warranty', 'Covered Under Warranty') === 0) {
            record.maintenance_amount = parseAmount(body.maintenance_amount);
            if (!text(body.maintenance_amount)) errors.push('Maintenance Amount is required.');
            else if (record.maintenance_amount === null) errors.push('Maintenance Amount is invalid.');
        }
    } else if (record.reason === 'Preventive') {
        const fault = readYesNo('fault_found', 'Any Error or Fault Found');
        if (fault === 1) {
            readText('issue', 'What was the problem', true);
            readText('solution', 'What was the solution', resolved);
        } else {
            readText('issue', 'Issue', false);
        }
    }

    return { errors, record };
};

const checkMaintenanceScope = async (record, resp) => {
    if (!(await findActiveStation(record.station_id))) {
        fail(resp, 404, 'Station not found.');
        return false;
    }
    if (record.charger_id) {
        const charger = await queryDB(
            'SELECT charger_id FROM partner_chargers WHERE charger_id = ? AND station_id = ? AND status = 1 LIMIT 1',
            [record.charger_id, record.station_id]
        );
        if (!charger) {
            fail(resp, 422, 'Charger does not belong to this station.');
            return false;
        }
    }
    return true;
};

export const partnerMaintenanceList = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const { page_no, search_text, station_id, charger_id, maintenance_status, reason } = mergeParam(req);

    const whereField = ['m.status'];
    const whereValue = [1];
    const filters = {
        'm.station_id': station_id,
        'm.charger_id': charger_id,
        'm.maintenance_status': maintenance_status,
        'm.reason': reason,
    };
    Object.entries(filters).forEach(([column, value]) => {
        if (!text(value)) return;
        whereField.push(column);
        whereValue.push(text(value));
    });

    const searchFields = [
        'm.ticket_id', "IF(m.all_chargers = 1, 'All chargers', m.charger_id)", 'm.issue', 'm.reason',
        'm.maintenance_done_by', 'm.maintenance_status', 'ps.station_name',
    ];
    const result = await getPaginatedData({
        tableName: 'partner_charger_maintenance AS m',
        joinTable: 'partner_charging_stations AS ps',
        joinCondition: 'ps.station_id = m.station_id AND ps.status = 1',
        columns: MAINTENANCE_COLUMNS,
        sortColumn: 'm.id',
        sortOrder: 'DESC',
        page_no: pageNumber(page_no),
        limit: 10,
        liveSearchFields: searchFields,
        liveSearchTexts: searchFields.map(() => text(search_text)),
        whereField,
        whereValue,
        whereOperator: whereField.map(() => '='),
    });

    return ok(resp, 'Maintenance list fetched successfully!', {
        data: (result.data || []).map(formatMaintenance),
        total: result.total,
        total_page: result.totalPage,
    });
});

export const partnerMaintenanceDetail = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const ticketId = text(mergeParam(req).ticket_id);
    if (!ticketId) return fail(resp, 422, 'Ticket ID is required.');
    const row = await findMaintenance(ticketId);
    if (!row) return fail(resp, 404, 'Maintenance ticket not found.');
    return ok(resp, 'Maintenance details fetched successfully!', { data: formatMaintenance(row) });
});

export const partnerMaintenanceAdd = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const { errors, record } = validateMaintenance(mergeParam(req));
    if (errors.length) return fail(resp, 422, errors);
    if (!(await checkMaintenanceScope(record, resp))) return;

    const ticket_id = await withTransaction(async (connection) => {
        const { insertId } = await insertRecord(
            'partner_charger_maintenance', Object.keys(record), Object.values(record), connection
        );
        const id = `MT-${String(insertId).padStart(4, '0')}`;
        await updateRecord('partner_charger_maintenance', { ticket_id: id }, ['id'], [insertId], connection);
        return id;
    });

    return ok(resp, 'Maintenance added successfully!', { data: { ticket_id } });
});

export const partnerMaintenanceEdit = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const body = mergeParam(req);
    const ticketId = text(body.ticket_id);
    if (!ticketId) return fail(resp, 422, 'Ticket ID is required.');

    const existing = await findMaintenance(ticketId);
    if (!existing) return fail(resp, 404, 'Maintenance ticket not found.');

    const { errors, record } = validateMaintenance({
        ...body,
        station_id: text(body.station_id) || existing.station_id,
        maintenance_status: text(body.maintenance_status) || existing.maintenance_status,
    });
    if (errors.length) return fail(resp, 422, errors);
    if (!(await checkMaintenanceScope(record, resp))) return;

    await updateRecord('partner_charger_maintenance', record, ['ticket_id'], [ticketId]);
    return ok(resp, 'Maintenance updated successfully!', { data: { ticket_id: ticketId } });
});

// ---------------------------------------------------------------------------
// Valet drivers (added and edited through the station form)
// ---------------------------------------------------------------------------

export const partnerValetDriverList = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const { page_no, search_text, station_id } = mergeParam(req);
    if (!text(station_id)) return fail(resp, 422, 'Station ID is required.');

    const searchFields = ['driver_name', 'contact_number', 'email'];
    const result = await getPaginatedData({
        tableName: 'partner_station_valet_drivers',
        columns: VALET_DRIVER_COLUMNS,
        sortColumn: 'id',
        sortOrder: 'ASC',
        page_no: pageNumber(page_no),
        limit: 10,
        liveSearchFields: searchFields,
        liveSearchTexts: searchFields.map(() => text(search_text)),
        whereField: ['status', 'station_id'],
        whereValue: [1, text(station_id)],
        whereOperator: ['=', '='],
    });

    return ok(resp, 'Valet drivers fetched successfully!', {
        data: (result.data || []).map(formatValetDriver),
        total: result.total,
        total_page: result.totalPage,
    });
});

export const partnerValetDriverStatus = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const body = mergeParam(req);
    const driverId = Number(body.driver_id ?? body.id);
    const stationId = text(body.station_id);
    const active = parseYesNo(body.is_active ?? body.driver_status);

    if (!Number.isInteger(driverId) || driverId <= 0) return fail(resp, 422, 'Driver ID is required.');
    if (!stationId) return fail(resp, 422, 'Station ID is required.');
    if (active !== 0 && active !== 1) return fail(resp, 422, 'Driver status is invalid.');

    const driver = await queryDB(
        `SELECT d.id, d.is_active, ps.valet_charging_available
         FROM partner_station_valet_drivers AS d
         INNER JOIN partner_charging_stations AS ps ON ps.station_id = d.station_id AND ps.status = 1
         WHERE d.id = ? AND d.station_id = ? AND d.status = 1 LIMIT 1`,
        [driverId, stationId]
    );
    if (!driver) return fail(resp, 404, 'Valet driver not found.');
    if (active === 1 && Number(driver.valet_charging_available) !== 1) {
        return fail(resp, 422, 'Enable valet charging for this station before activating a driver.');
    }

    if (Number(driver.is_active) !== active) {
        await db.execute(
            `UPDATE partner_station_valet_drivers
             SET is_active = ?, inactive_since = ${active ? 'NULL' : 'NOW()'} WHERE id = ?`,
            [active, driverId]
        );
    }

    const updated = await queryDB(
        `SELECT ${VALET_DRIVER_COLUMNS} FROM partner_station_valet_drivers WHERE id = ?`, [driverId]
    );
    return ok(resp, `Driver marked ${active ? 'active' : 'inactive'}.`, { data: formatValetDriver(updated) });
});
