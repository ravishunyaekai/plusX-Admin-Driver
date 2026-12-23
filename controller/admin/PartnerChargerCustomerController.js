import generateUniqueId from 'generate-unique-id';
import db from '../../config/db.js';
import { mergeParam, formatDateTimeInQuery, asyncHandler } from '../../utils.js';
import validateFields from '../../validation.js';
import { queryDB, getPaginatedData, insertRecord, updateRecord } from '../../dbUtils.js';
import { tryCatchErrorHandler } from '../../middleware/errorHandler.js';
import { appendCreatedAtRangeWhere, activeStationsForDropdown } from './PartnerChargerController.js';
import { sendAppDownloadWhatsApp } from '../../whatsappService.js';

const VEHICLE_SPECIFICATION_OPTIONS = ['GCC', 'Non-GCC'];

const VEHICLE_DETAIL_FIELDS = [
    'vehicle_id',
    'vehicle_type',
    'vehicle_make',
    'vehicle_model',
    'vehicle_specification',
    'vehicle_emirates',
    'vehicle_code',
    'vehicle_number',
];

const CUSTOMER_TABLE = 'partner_charger_customers';
const CHARGER_MAP_TABLE = 'partner_customer_charger_map';
const VEHICLE_TABLE = 'partner_customer_vehicles';

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';

const PARTNER_ADDED_FROM = 'Partner Charger';

const customerProfileReady = (fields) => !isBlank(fields.customer_name)
    && !isBlank(fields.mobile_number)
    && !isBlank(fields.email)
    && !isBlank(fields.emirates);

const resolveVehicleEmiratesCode = async (input) => {
    if (isBlank(input)) return null;
    const value = String(input).trim();
    const location = await queryDB(
        `SELECT plat_code FROM locations
         WHERE location_id = ? OR location_name = ? OR plat_code = ?
         LIMIT 1`,
        [value, value, value]
    );
    return location?.plat_code || value;
};

/** App login account. Reuse the rider for this mobile when the email matches. */
const findOrCreateRiderForCustomer = async (fields) => {
    const mobile = fields.mobile_number;
    const riderEmail = String(fields.email).trim();
    const existing = await queryDB(
        `SELECT rider_id, rider_email FROM riders WHERE rider_mobile = ? LIMIT 1`,
        [mobile]
    );

    const emailTaken = await queryDB(
        `SELECT rider_id FROM riders WHERE rider_email = ? AND rider_id != ? LIMIT 1`,
        [riderEmail, existing?.rider_id || '']
    );
    if (emailTaken?.rider_id) return { emailConflict: true };

    if (existing?.rider_id) {
        const existingEmail = String(existing.rider_email || '').trim();
        if (existingEmail && existingEmail.toLowerCase() !== riderEmail.toLowerCase()) {
            return { mobileConflict: true };
        }
        if (!existingEmail) {
            await updateRecord('riders', {
                rider_email: riderEmail,
                country_code: fields.country_code || '+971',
                emirates: fields.emirates,
            }, ['rider_id'], [existing.rider_id]);
        }
        return { rider_id: existing.rider_id, isNewRider: false };
    }

    const nameParts = String(fields.customer_name).trim().split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

    try {
        const insert = await insertRecord('riders', [
            'rider_id', 'rider_name', 'last_name', 'rider_email', 'country_code',
            'rider_mobile', 'emirates', 'status', 'added_from',
        ], [
            'ER', firstName, lastName, riderEmail, fields.country_code || '+971',
            mobile, fields.emirates, 0, PARTNER_ADDED_FROM,
        ]);
        if (!insert?.insertId) {
            return { failed: true };
        }
        const riderId = `ER${String(insert.insertId).padStart(4, '0')}`;
        await updateRecord('riders', { rider_id: riderId }, ['id'], [insert.insertId]);
        return { rider_id: riderId, isNewRider: true };
    } catch (error) {
        const raced = await queryDB(
            `SELECT rider_id, rider_email FROM riders WHERE rider_mobile = ? LIMIT 1`,
            [mobile]
        );
        if (raced?.rider_id) {
            const racedEmail = String(raced.rider_email || '').trim();
            if (racedEmail && racedEmail.toLowerCase() !== riderEmail.toLowerCase()) {
                return { mobileConflict: true };
            }
            return { rider_id: raced.rider_id, isNewRider: false };
        }
        throw error;
    }
};

const upsertRiderVehicle = async (rider_id, vehicle, setAsDefault) => {
    const emiratesCode = await resolveVehicleEmiratesCode(vehicle.vehicle_emirates);
    let vehicleId = vehicle.vehicle_id ? String(vehicle.vehicle_id).trim() : '';

    if (vehicleId) {
        const owned = await queryDB(
            `SELECT vehicle_id FROM riders_vehicles WHERE vehicle_id = ? AND rider_id = ? LIMIT 1`,
            [vehicleId, rider_id]
        );
        if (!owned?.vehicle_id) vehicleId = '';
    }

    if (!vehicleId && emiratesCode && vehicle.vehicle_code && vehicle.vehicle_number) {
        const byPlate = await queryDB(
            `SELECT vehicle_id FROM riders_vehicles
             WHERE rider_id = ? AND emirates = ? AND vehicle_code = ? AND vehicle_number = ?
             LIMIT 1`,
            [rider_id, emiratesCode, vehicle.vehicle_code, vehicle.vehicle_number]
        );
        vehicleId = byPlate?.vehicle_id || '';
    }

    if (setAsDefault) {
        await updateRecord('riders_vehicles', { default_vehicle: 0 }, ['rider_id'], [rider_id]);
    }

    const columns = {
        vehicle_type: vehicle.vehicle_type || '',
        vehicle_make: vehicle.vehicle_make || '',
        vehicle_model: vehicle.vehicle_model || '',
        vehicle_specification: vehicle.vehicle_specification || '',
        emirates: emiratesCode,
        vehicle_code: vehicle.vehicle_code || '',
        vehicle_number: vehicle.vehicle_number || '',
        default_vehicle: setAsDefault ? 1 : 0,
    };

    if (vehicleId) {
        await updateRecord('riders_vehicles', columns, ['vehicle_id'], [vehicleId]);
        return vehicleId;
    }

    const createdId = `RDV${generateUniqueId({ length: 13 })}`;
    await insertRecord('riders_vehicles', [
        'vehicle_id', 'rider_id', 'vehicle_type', 'vehicle_make', 'vehicle_model',
        'vehicle_specification', 'emirates', 'vehicle_code', 'vehicle_number', 'default_vehicle',
    ], [
        createdId, rider_id, columns.vehicle_type, columns.vehicle_make, columns.vehicle_model,
        columns.vehicle_specification, columns.emirates, columns.vehicle_code, columns.vehicle_number,
        columns.default_vehicle,
    ]);
    return createdId;
};

const syncRiderVehicles = async (rider_id, vehicles) => {
    if (!vehicles.length) return [];
    let defaultIndex = vehicles.findIndex((v) => v.default_vehicle);
    if (defaultIndex < 0) defaultIndex = 0;
    const ids = [];
    for (let i = 0; i < vehicles.length; i += 1) {
        ids.push(await upsertRiderVehicle(rider_id, vehicles[i], i === defaultIndex));
    }
    return ids;
};

const linkCustomerAppAccount = async (fields, vehicles) => {
    if (!customerProfileReady(fields)) return { rider_id: null, vehicleIds: [], isNewRider: false };

    const rider = await findOrCreateRiderForCustomer(fields);
    if (rider.emailConflict) {
        return { error: ['Email already exists on another app user.'] };
    }
    if (rider.mobileConflict) {
        return { error: ['Mobile number is already registered to a different email.'] };
    }
    if (!rider.rider_id) {
        return { error: ['Failed to create app login. Please try again.'] };
    }

    const vehicleIds = await syncRiderVehicles(rider.rider_id, vehicles);
    return { rider_id: rider.rider_id, vehicleIds, isNewRider: Boolean(rider.isNewRider) };
};

/**
 * WhatsApp for newly created partner-customer riders only.
 * Requires WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_ID and WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_MEDIA_PATH.
 * Never blocks customer add/edit — failures are logged and returned as status.
 */
const sendPartnerCustomerWhatsApp = async ({
    isNewRider,
    customer_id,
    customer_name,
    country_code,
    mobile_number,
    rider_id,
    logPrefix,
}) => {
    let whatsapp_status = 'not_applicable';
    let whatsapp_campaign_id = null;

    if (!isNewRider) {
        return { whatsapp_status, whatsapp_campaign_id };
    }

    const templateId = process.env.WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_ID;
    const mediaPath = process.env.WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_MEDIA_PATH;
    if (!templateId || !mediaPath) {
        console.warn(`[${logPrefix}] WhatsApp skipped: WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_ID or WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_MEDIA_PATH not configured`);
        return { whatsapp_status: 'not_configured', whatsapp_campaign_id: null };
    }

    try {
        const whatsappResult = await sendAppDownloadWhatsApp({
            customerName    : customer_name,
            countryCode     : country_code || '+971',
            mobile          : mobile_number,
            campaignName    : `Partner_Customer_${customer_id}`,
            templateId,
            mediaPathEnvKey : 'WHATSAPP_PARTNER_CUSTOMER_TEMPLATE_MEDIA_PATH',
        });

        whatsapp_status = 'accepted';
        whatsapp_campaign_id = whatsappResult?.campaignId ?? null;
    } catch (whatsappError) {
        whatsapp_status = 'failed';
        console.error(`[${logPrefix}] WhatsApp message failed:`, {
            customer_id,
            rider_id,
            error: whatsappError.response?.data || whatsappError.message,
        });
    }

    return { whatsapp_status, whatsapp_campaign_id };
};

const isVehicleFullyEmpty = (vehicle) => {
    if (!vehicle) return true;
    return VEHICLE_DETAIL_FIELDS.every((field) => isBlank(vehicle[field]));
};

const normalizeCountryCode = (value) => {
    const code = String(value ?? '').trim();
    if (!code) return '+971';
    return code.startsWith('+') ? code : `+${code}`;
};

const parseJsonArrayInput = (input) => {
    if (Array.isArray(input)) return input;
    if (typeof input === 'string' && input.trim()) {
        try {
            const parsed = JSON.parse(input);
            if (Array.isArray(parsed)) return parsed;
        } catch {
            return null;
        }
    }
    return null;
};

const normalizeCustomerVehicleInput = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const vehicle_emirates = raw.vehicle_emirates ?? raw.emirates ?? null;
    return {
        vehicle_id: raw.vehicle_id ? String(raw.vehicle_id).trim() : null,
        vehicle_type: raw.vehicle_type != null ? String(raw.vehicle_type).trim() : '',
        vehicle_make: raw.vehicle_make != null ? String(raw.vehicle_make).trim() : '',
        vehicle_model: raw.vehicle_model != null ? String(raw.vehicle_model).trim() : '',
        vehicle_specification: raw.vehicle_specification != null ? String(raw.vehicle_specification).trim() : '',
        vehicle_emirates: vehicle_emirates != null ? String(vehicle_emirates).trim() : '',
        vehicle_code: raw.vehicle_code != null ? String(raw.vehicle_code).trim() : '',
        vehicle_number: raw.vehicle_number != null ? String(raw.vehicle_number).trim() : '',
        default_vehicle: raw.default_vehicle === 1 || raw.default_vehicle === '1' || raw.default_vehicle === true,
    };
};

const parseCustomerVehiclesFromBody = (body) => {
    const parsedList = parseJsonArrayInput(body?.vehicles);
    if (parsedList) {
        return parsedList
            .map(normalizeCustomerVehicleInput)
            .filter((v) => v && !isVehicleFullyEmpty(v));
    }
    if (body?.vehicles === undefined || body?.vehicles === null || body?.vehicles === '') {
        const legacy = normalizeCustomerVehicleInput(body);
        if (legacy && !isVehicleFullyEmpty(legacy)) return [legacy];
        return [];
    }
    return [];
};

const validateCustomerVehicles = (vehicles) => {
    const kept = vehicles.filter((v) => !isVehicleFullyEmpty(v));
    const messages = [];
    kept.forEach((vehicle, index) => {
        const label = `Vehicle ${index + 1}`;
        if (vehicle.vehicle_specification
            && !VEHICLE_SPECIFICATION_OPTIONS.includes(vehicle.vehicle_specification)) {
            messages.push(`${label}: vehicle specification must be GCC or Non-GCC.`);
        }
    });
    if (messages.length) return { valid: false, message: messages };
    return { valid: true, vehicles: kept };
};

const parseChargerIds = (body) => {
    const raw = body.charger_ids ?? body.chargerIds ?? body.chargers ?? body.select_chargers;
    if (Array.isArray(raw)) {
        return raw.map((id) => String(id).trim()).filter(Boolean);
    }
    if (typeof raw === 'string' && raw.trim()) {
        if (raw.startsWith('[')) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    return parsed.map((id) => String(id).trim()).filter(Boolean);
                }
            } catch {
                // fall through
            }
        }
        return raw.split(',').map((id) => id.trim()).filter(Boolean);
    }
    return [];
};

const parseCustomerBody = (body) => ({
    customer_id: String(body.customer_id ?? '').trim(),
    customer_name: String(body.customer_name ?? '').trim(),
    country_code: normalizeCountryCode(body.country_code),
    mobile_number: String(body.mobile_number ?? body.mobile_no ?? '').trim(),
    email: String(body.customer_email ?? body.email_id ?? body.email ?? '').trim() || null,
    emirates: String(body.emirates ?? '').trim() || null,
    address: String(body.address ?? '').trim() || null,
    station_id: String(body.station_id ?? body.station ?? '').trim(),
    monthly_session_allocation: body.monthly_session_allocation ?? body.monthlySessionAllocation,
    allocated_time_minutes: body.allocated_time_minutes ?? body.allocated_time_in_minute
        ?? body.alloted_time ?? body.allocatedTimeMinutes,
    kwh_allocation_per_month: body.kwh_allocation_per_month ?? body.kwh_allocation_month
        ?? body.kwh_allocated ?? body.kwhAllocationPerMonth,
    session_time_limit: body.session_time_limit ?? body.sessionTimeLimit
        ?? body.per_session_time_limit,
    session_kwh_limit: body.session_kwh_limit ?? body.sessionkwhLimit
        ?? body.session_kwhLimit ?? body.per_session_kwh_limit,
    // extra_charge_per_min_aed: body.extra_charge_per_min_aed ?? body.extra_charge_per_min
    //     ?? body.extra_charge ?? body.extraChargePerMinAed,
});

const validateCustomerForm = (fields, { isEdit = false } = {}) => {
    const errors = [];
    const requireField = (value, label) => {
        if (isBlank(value)) errors.push(`${label} is required.`);
    };

    if (isEdit) requireField(fields.customer_id, 'Customer ID');
    requireField(fields.mobile_number, 'Mobile Number');
    requireField(fields.station_id, 'Station');

    const numericFields = [
        ['monthly_session_allocation', 'Monthly Session Allocation'],
        ['allocated_time_minutes', 'Allocated Time In Minute'],
        ['kwh_allocation_per_month', 'kWh Allocation/Month'],
        ['session_time_limit', 'Per Session Time Limit'],
        ['session_kwh_limit', 'Per Session KWh Limit'],
        // ['extra_charge_per_min_aed', 'Extra Charge/Min Over Allocated Time'],
    ];
    const integerFields = new Set([
        'monthly_session_allocation',
        'allocated_time_minutes',
        'session_time_limit',
    ]);
    const parsed = {};
    for (const [key, label] of numericFields) {
        if (fields[key] === undefined || fields[key] === null || String(fields[key]).trim() === '') {
            errors.push(`${label} is required.`);
        } else {
            const num = Number(fields[key]);
            if (!Number.isFinite(num) || num < 0) {
                errors.push(`${label} is invalid.`);
            } else {
                parsed[key] = integerFields.has(key) ? Math.trunc(num) : num;
            }
        }
    }

    if (!isBlank(fields.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
        errors.push('Please enter a valid Email Address.');
    }

    return { isValid: errors.length === 0, errors, ...parsed };
};

async function generateNextCustomerId() {
    const row = await queryDB(
        `SELECT MAX(CAST(SUBSTRING(customer_id, 5) AS UNSIGNED)) AS max_num
         FROM ${CUSTOMER_TABLE}
         WHERE customer_id REGEXP '^PCU-[0-9]+$'`
    );
    const next = (row?.max_num ?? 0) + 1;
    return `PCU-${String(next).padStart(3, '0')}`;
}

async function assertChargersBelongToStation(station_id, chargerIds) {
    if (!chargerIds.length) {
        return { ok: false, message: ['At least one charger must be selected.'] };
    }
    const placeholders = chargerIds.map(() => '?').join(', ');
    const [rows] = await db.execute(
        `SELECT charger_id FROM partner_chargers
         WHERE station_id = ? AND status = 1 AND charger_id IN (${placeholders})`,
        [station_id, ...chargerIds]
    );
    const found = new Set(rows.map((r) => r.charger_id));
    const missing = chargerIds.filter((id) => !found.has(id));
    if (missing.length) {
        return {
            ok: false,
            message: [`Charger(s) not linked to selected station: ${missing.join(', ')}`],
        };
    }
    return { ok: true };
}

async function syncCustomerChargers(customer_id, chargerIds) {
    await db.execute(`DELETE FROM ${CHARGER_MAP_TABLE} WHERE customer_id = ?`, [customer_id]);
    if (!chargerIds.length) return;
    const values = chargerIds.map((charger_id) => [customer_id, charger_id]);
    const placeholders = values.map(() => '(?, ?)').join(', ');
    await db.execute(
        `INSERT INTO ${CHARGER_MAP_TABLE} (customer_id, charger_id) VALUES ${placeholders}`,
        values.flat()
    );
}

async function syncCustomerVehicles(customer_id, vehicles, riderVehicleIds = []) {
    await db.execute(`UPDATE ${VEHICLE_TABLE} SET status = 0 WHERE customer_id = ?`, [customer_id]);
    let defaultIndex = vehicles.findIndex((v) => v.default_vehicle);
    if (defaultIndex < 0) defaultIndex = 0;

    for (let i = 0; i < vehicles.length; i += 1) {
        const v = vehicles[i];
        await insertRecord(
            VEHICLE_TABLE,
            [
                'customer_id', 'vehicle_id', 'vehicle_type', 'vehicle_make', 'vehicle_model', 'vehicle_specification',
                'vehicle_emirates', 'vehicle_code', 'vehicle_number', 'default_vehicle', 'status',
            ],
            [
                customer_id,
                riderVehicleIds[i] || null,
                v.vehicle_type || '',
                v.vehicle_make || '',
                v.vehicle_model || '',
                v.vehicle_specification || '',
                v.vehicle_emirates || '',
                v.vehicle_code || '',
                v.vehicle_number || '',
                i === defaultIndex ? 1 : 0,
                1,
            ]
        );
    }
}

async function loadCustomerChargers(customer_id) {
    const [rows] = await db.execute(
        `SELECT m.charger_id, c.charging_type, c.rated_power_kw, c.charger_status
         FROM ${CHARGER_MAP_TABLE} AS m
         INNER JOIN partner_chargers AS c ON c.charger_id = m.charger_id AND c.status = 1
         WHERE m.customer_id = ?`,
        [customer_id]
    );
    return rows;
}

async function loadCustomerVehicles(customer_id) {
    const [rows] = await db.execute(
        `SELECT vehicle_id, vehicle_type, vehicle_make, vehicle_model, vehicle_specification,
            vehicle_emirates, vehicle_code, vehicle_number, default_vehicle
         FROM ${VEHICLE_TABLE}
         WHERE customer_id = ? AND status = 1
         ORDER BY default_vehicle DESC, id ASC`,
        [customer_id]
    );
    return rows;
}

const CUSTOMER_LIST_COLUMNS = `
    c.customer_id, c.customer_name, c.country_code, c.mobile_number, c.email, c.emirates,
    c.station_id, ps.station_name, c.monthly_session_allocation, c.allocated_time_minutes,
    c.kwh_allocation_per_month, c.session_time_limit, c.session_kwh_limit,
    c.extra_charge_per_min_aed, ${formatDateTimeInQuery(['c.created_at'])},
    (
        SELECT v.vehicle_make
        FROM ${VEHICLE_TABLE} AS v
        WHERE v.customer_id = c.customer_id AND v.status = 1
        ORDER BY v.default_vehicle DESC, v.id ASC
        LIMIT 1
    ) AS vehicle_make
`;

export const partnerCustomerFormData = asyncHandler(async (req, resp) => {
    const { customer_id, station_id } = mergeParam(req);
    const payload = {
        stations: await activeStationsForDropdown(),
        vehicleSpecificationOptions: VEHICLE_SPECIFICATION_OPTIONS,
    };

    if (station_id) {
        const [chargers] = await db.execute(`
            SELECT charger_id AS value, charger_id AS label
            FROM partner_chargers WHERE station_id = ? AND status = 1 ORDER BY charger_id
        `, [station_id]);
        payload.chargers = chargers;
    }

    if (customer_id) {
        const customer = await queryDB(
            `SELECT c.customer_id, c.customer_name, c.country_code, c.mobile_number, c.email, c.emirates,
                c.address, c.station_id, c.monthly_session_allocation, c.allocated_time_minutes,
                c.kwh_allocation_per_month, c.session_time_limit, c.session_kwh_limit,
                c.extra_charge_per_min_aed
             FROM ${CUSTOMER_TABLE} AS c WHERE c.customer_id = ? AND c.status = 1`,
            [customer_id]
        );
        if (!customer) {
            return resp.json({ status: 0, code: 404, message: ['Customer not found.'] });
        }
        customer.chargers = await loadCustomerChargers(customer_id);
        customer.charger_ids = customer.chargers.map((row) => row.charger_id);
        customer.vehicles = await loadCustomerVehicles(customer_id);
        payload.customerData = customer;
        if (customer.station_id) {
            const [chargers] = await db.execute(`
                SELECT charger_id AS value, charger_id AS label
                FROM partner_chargers WHERE station_id = ? AND status = 1 ORDER BY charger_id
            `, [customer.station_id]);
            payload.chargers = chargers;
        }
    } else {
        payload.nextCustomerId = await generateNextCustomerId();
    }

    return resp.json({
        status: 1,
        code: 200,
        message: ['Customer form data fetched successfully!'],
        data: payload,
    });
});

export const partnerCustomerList = async (req, resp) => {
    try {
        const {
            page_no = 1,
            search_text = '',
            station_id = '',
            charger_id = '',
            start_date = '',
            end_date = '',
        } = mergeParam(req);
        const chargerIdFilter = String(charger_id ?? '').trim();

        const whereField = ['c.status'];
        const whereValue = [1];
        const whereOperator = ['='];

        if (station_id) {
            whereField.push('c.station_id');
            whereValue.push(String(station_id).trim());
            whereOperator.push('=');
        }
        if (chargerIdFilter) {
            whereField.push('pcm.charger_id');
            whereValue.push(chargerIdFilter);
            whereOperator.push('=');
        }
        appendCreatedAtRangeWhere(whereField, whereValue, whereOperator, start_date, end_date, 'c.created_at');

        const chargerJoin = chargerIdFilter
            ? ` INNER JOIN ${CHARGER_MAP_TABLE} AS pcm ON pcm.customer_id = c.customer_id`
            : '';

        const result = await getPaginatedData({
            tableName: ` ${CUSTOMER_TABLE} AS c`,
            joinTable: ' partner_charging_stations AS ps',
            joinCondition: `c.station_id = ps.station_id AND ps.status = 1${chargerJoin}`,
            columns: CUSTOMER_LIST_COLUMNS,
            sortColumn: 'c.id',
            sortOrder: 'DESC',
            page_no,
            limit: 10,
            liveSearchFields: ['c.customer_id', 'c.customer_name', 'c.mobile_number'],
            liveSearchTexts: [search_text, search_text, search_text],
            whereField,
            whereValue,
            whereOperator,
        });

        return resp.json({
            status: 1,
            code: 200,
            message: ['Customer list fetched successfully!'],
            data: result.data,
            total_page: result.totalPage,
            total: result.total,
        });
    } catch (error) {
        console.error('partnerCustomerList:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
};

export const partnerCustomerDetail = asyncHandler(async (req, resp) => {
    const { customer_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), { customer_id: ['required'] });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const customer = await queryDB(
        `SELECT c.customer_id, c.customer_name, c.country_code, c.mobile_number, c.email, c.emirates,
            c.address, c.station_id, ps.station_name, c.monthly_session_allocation, c.allocated_time_minutes,
            c.kwh_allocation_per_month, c.session_time_limit, c.session_kwh_limit,
            c.extra_charge_per_min_aed, c.status,
            ${formatDateTimeInQuery(['c.created_at', 'c.updated_at'])}
         FROM ${CUSTOMER_TABLE} AS c
         LEFT JOIN partner_charging_stations AS ps ON ps.station_id = c.station_id AND ps.status = 1
         WHERE c.customer_id = ? AND c.status = 1`,
        [customer_id]
    );
    if (!customer) return resp.json({ status: 0, code: 404, message: ['Customer not found.'] });

    customer.chargers = await loadCustomerChargers(customer_id);
    customer.charger_ids = customer.chargers.map((row) => row.charger_id);
    customer.vehicles = await loadCustomerVehicles(customer_id);

    return resp.json({
        status: 1,
        code: 200,
        message: ['Customer details fetched successfully!'],
        data: customer,
        vehicleSpecificationOptions: VEHICLE_SPECIFICATION_OPTIONS,
    });
});

export const partnerCustomerAdd = asyncHandler(async (req, resp) => {
    try {
        const fields = parseCustomerBody(mergeParam(req));
        const chargerIds = parseChargerIds(mergeParam(req));
        const vehicles = parseCustomerVehiclesFromBody(mergeParam(req));

        const formCheck = validateCustomerForm(fields, { isEdit: false });
        if (!formCheck.isValid) {
            return resp.json({ status: 0, code: 422, message: formCheck.errors });
        }

        const vehicleCheck = validateCustomerVehicles(vehicles);
        if (!vehicleCheck.valid) {
            return resp.json({ status: 0, code: 422, message: vehicleCheck.message });
        }

        const station = await queryDB(
            `SELECT station_id FROM partner_charging_stations WHERE station_id = ? AND status = 1`,
            [fields.station_id]
        );
        if (!station) {
            return resp.json({ status: 0, code: 404, message: ['Station not found.'] });
        }

        const chargerCheck = await assertChargersBelongToStation(fields.station_id, chargerIds);
        if (!chargerCheck.ok) {
            return resp.json({ status: 0, code: 422, message: chargerCheck.message });
        }

        const existingMobile = await queryDB(
            `SELECT customer_id FROM ${CUSTOMER_TABLE} WHERE mobile_number = ? AND status = 1 LIMIT 1`,
            [fields.mobile_number]
        );
        if (existingMobile) {
            return resp.json({ status: 0, code: 422, message: ['Mobile number already exists.'] });
        }

        const appAccount = await linkCustomerAppAccount(fields, vehicleCheck.vehicles);
        if (appAccount.error) {
            return resp.json({ status: 0, code: 422, message: appAccount.error });
        }

        const customer_id = await generateNextCustomerId();

        const insert = await insertRecord(
            CUSTOMER_TABLE,
            [
                'customer_id', 'rider_id', 'customer_name', 'country_code', 'mobile_number', 'email', 'emirates',
                'address', 'station_id', 'monthly_session_allocation', 'allocated_time_minutes',
                'kwh_allocation_per_month', 'session_time_limit', 'session_kwh_limit',
                /* 'extra_charge_per_min_aed', */ 'status',
            ],
            [
                customer_id,
                appAccount.rider_id,
                fields.customer_name || '',
                fields.country_code,
                fields.mobile_number,
                fields.email,
                fields.emirates,
                fields.address,
                fields.station_id,
                formCheck.monthly_session_allocation,
                formCheck.allocated_time_minutes,
                formCheck.kwh_allocation_per_month,
                formCheck.session_time_limit,
                formCheck.session_kwh_limit,
                // formCheck.extra_charge_per_min_aed,
                1,
            ]
        );

        if (insert.affectedRows === 0) {
            return resp.json({ status: 0, code: 500, message: ['Failed to add customer. Please try again.'] });
        }

        await syncCustomerChargers(customer_id, chargerIds);
        await syncCustomerVehicles(customer_id, vehicleCheck.vehicles, appAccount.vehicleIds);

        const { whatsapp_status, whatsapp_campaign_id } = await sendPartnerCustomerWhatsApp({
            isNewRider    : appAccount.isNewRider,
            customer_id,
            customer_name : fields.customer_name,
            country_code  : fields.country_code,
            mobile_number : fields.mobile_number,
            rider_id      : appAccount.rider_id,
            logPrefix     : 'partnerCustomerAdd',
        });

        return resp.json({
            status: 1,
            code: 200,
            message: ['Customer added successfully!'],
            data: { customer_id, rider_id: appAccount.rider_id, whatsapp_status, whatsapp_campaign_id },
        });
    } catch (error) {
        console.error('partnerCustomerAdd:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const partnerCustomerEdit = asyncHandler(async (req, resp) => {
    try {
        const fields = parseCustomerBody(mergeParam(req));
        const chargerIds = parseChargerIds(mergeParam(req));
        const vehicles = parseCustomerVehiclesFromBody(mergeParam(req));

        const formCheck = validateCustomerForm(fields, { isEdit: true });
        if (!formCheck.isValid) {
            return resp.json({ status: 0, code: 422, message: formCheck.errors });
        }

        const vehicleCheck = validateCustomerVehicles(vehicles);
        if (!vehicleCheck.valid) {
            return resp.json({ status: 0, code: 422, message: vehicleCheck.message });
        }

        const exists = await queryDB(
            `SELECT customer_id FROM ${CUSTOMER_TABLE} WHERE customer_id = ? AND status = 1`,
            [fields.customer_id]
        );
        if (!exists) {
            return resp.json({ status: 0, code: 404, message: ['Customer not found.'] });
        }

        const station = await queryDB(
            `SELECT station_id FROM partner_charging_stations WHERE station_id = ? AND status = 1`,
            [fields.station_id]
        );
        if (!station) {
            return resp.json({ status: 0, code: 404, message: ['Station not found.'] });
        }

        const chargerCheck = await assertChargersBelongToStation(fields.station_id, chargerIds);
        if (!chargerCheck.ok) {
            return resp.json({ status: 0, code: 422, message: chargerCheck.message });
        }

        const dupMobile = await queryDB(
            `SELECT customer_id FROM ${CUSTOMER_TABLE}
             WHERE mobile_number = ? AND customer_id != ? AND status = 1 LIMIT 1`,
            [fields.mobile_number, fields.customer_id]
        );
        if (dupMobile) {
            return resp.json({ status: 0, code: 422, message: ['Mobile number already exists.'] });
        }

        const appAccount = await linkCustomerAppAccount(fields, vehicleCheck.vehicles);
        if (appAccount.error) {
            return resp.json({ status: 0, code: 422, message: appAccount.error });
        }

        const updates = {
            customer_name: fields.customer_name || '',
            country_code: fields.country_code,
            mobile_number: fields.mobile_number,
            email: fields.email,
            emirates: fields.emirates,
            address: fields.address,
            station_id: fields.station_id,
            monthly_session_allocation: formCheck.monthly_session_allocation,
            allocated_time_minutes: formCheck.allocated_time_minutes,
            kwh_allocation_per_month: formCheck.kwh_allocation_per_month,
            session_time_limit: formCheck.session_time_limit,
            session_kwh_limit: formCheck.session_kwh_limit,
            // extra_charge_per_min_aed: formCheck.extra_charge_per_min_aed,
        };
        if (appAccount.rider_id) updates.rider_id = appAccount.rider_id;

        await updateRecord(CUSTOMER_TABLE, updates, ['customer_id'], [fields.customer_id]);

        await syncCustomerChargers(fields.customer_id, chargerIds);
        await syncCustomerVehicles(fields.customer_id, vehicleCheck.vehicles, appAccount.vehicleIds);

        const { whatsapp_status, whatsapp_campaign_id } = await sendPartnerCustomerWhatsApp({
            isNewRider    : appAccount.isNewRider,
            customer_id   : fields.customer_id,
            customer_name : fields.customer_name,
            country_code  : fields.country_code,
            mobile_number : fields.mobile_number,
            rider_id      : appAccount.rider_id,
            logPrefix     : 'partnerCustomerEdit',
        });

        return resp.json({
            status: 1,
            code: 200,
            message: ['Customer updated successfully!'],
            data: { customer_id: fields.customer_id, rider_id: appAccount.rider_id, whatsapp_status, whatsapp_campaign_id },
        });
    } catch (error) {
        console.error('partnerCustomerEdit:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

const RIDER_LOOKUP_COLUMNS =
    `rider_id, rider_name, last_name, rider_email, country_code, rider_mobile, emirates, area,
     vehicle_type, vehicle_make, vehicle_model, vehicle_specification, vehicle_code, vehicle_number`;

const isUsableText = (value) => {
    const text = String(value ?? '').trim();
    if (!text) return false;
    const lower = text.toLowerCase();
    return lower !== 'none' && lower !== 'null' && lower !== 'select emirate';
};

const buildRiderCustomerName = (rider) => {
    const name = [rider?.rider_name, rider?.last_name].filter((part) => isUsableText(part)).join(' ').trim();
    return name || null;
};

const resolveLocationName = async (input) => {
    if (!isUsableText(input)) return null;
    const value = String(input).trim();
    const location = await queryDB(
        `SELECT location_name, plat_code FROM locations
         WHERE plat_code = ? OR location_name = ? OR location_id = ?
         LIMIT 1`,
        [value, value, value]
    );
    return location?.location_name || value;
};

const formatRiderAddress = (addressRow) => {
    if (!addressRow) return null;
    const parts = [
        addressRow.unit_no,
        addressRow.building_name,
        addressRow.street_name,
        addressRow.area,
        addressRow.landmark,
        addressRow.emirate,
    ].filter((part) => isUsableText(part)).map((part) => String(part).trim());
    return parts.length ? parts.join(', ') : null;
};

const isRiderVehicleEmpty = (vehicle) => {
    if (!vehicle) return true;
    return ['vehicle_type', 'vehicle_make', 'vehicle_model', 'vehicle_specification',
        'vehicle_code', 'vehicle_number']
        .every((field) => !isUsableText(vehicle[field]));
};

const normalizeLookupVehicle = async (raw) => {
    if (!raw || isRiderVehicleEmpty(raw)) return null;
    const emiratesInput = raw.vehicle_emirates || raw.emirates;
    const resolvedCode = await resolveVehicleEmiratesCode(emiratesInput);
    const vehicleType = isUsableText(raw.vehicle_type) ? String(raw.vehicle_type).trim() : '';
    return {
        vehicle_id: raw.vehicle_id ? String(raw.vehicle_id).trim() : null,
        vehicle_type: vehicleType,
        vehicle_make: isUsableText(raw.vehicle_make) ? String(raw.vehicle_make).trim() : '',
        vehicle_model: isUsableText(raw.vehicle_model) ? String(raw.vehicle_model).trim() : '',
        vehicle_specification: isUsableText(raw.vehicle_specification) ? String(raw.vehicle_specification).trim() : '',
        vehicle_emirates: isUsableText(resolvedCode) ? String(resolvedCode).trim() : '',
        vehicle_code: isUsableText(raw.vehicle_code) ? String(raw.vehicle_code).trim() : '',
        vehicle_number: isUsableText(raw.vehicle_number) ? String(raw.vehicle_number).trim() : '',
        default_vehicle: raw.default_vehicle === 1 || raw.default_vehicle === '1' || raw.default_vehicle === true ? 1 : 0,
    };
};

const loadRiderVehiclesForLookup = async (rider) => {
    const [rows] = await db.execute(
        `SELECT vehicle_id, vehicle_type, vehicle_make, vehicle_model, vehicle_specification,
            emirates, vehicle_code, vehicle_number, default_vehicle
         FROM riders_vehicles
         WHERE rider_id = ?
         ORDER BY default_vehicle DESC, id ASC`,
        [rider.rider_id]
    );

    const vehicles = [];
    for (const row of rows) {
        const normalized = await normalizeLookupVehicle(row);
        if (normalized) vehicles.push(normalized);
    }
    if (vehicles.length) return vehicles;

    const fallback = await normalizeLookupVehicle({
        vehicle_type: rider.vehicle_type,
        vehicle_make: rider.vehicle_make,
        vehicle_model: rider.vehicle_model,
        vehicle_specification: rider.vehicle_specification,
        emirates: rider.emirates,
        vehicle_code: rider.vehicle_code,
        vehicle_number: rider.vehicle_number,
        default_vehicle: 1,
    });
    return fallback ? [fallback] : [];
};

const findRiderByMobileOrEmail = async (mobile, customerEmail) => {
    if (mobile) {
        const byMobile = await queryDB(
            `SELECT ${RIDER_LOOKUP_COLUMNS} FROM riders WHERE rider_mobile = ? LIMIT 1`,
            [mobile]
        );
        if (byMobile?.rider_id) return byMobile;
    }
    if (customerEmail) {
        return queryDB(
            `SELECT ${RIDER_LOOKUP_COLUMNS} FROM riders WHERE LOWER(rider_email) = LOWER(?) LIMIT 1`,
            [customerEmail]
        );
    }
    return null;
};

/**
 * Lookup an existing app rider by mobile and/or email so Add Customer can autofill
 * profile details and vehicles from the rider tables.
 */
export const partnerCustomerRiderLookup = asyncHandler(async (req, resp) => {
    const body = mergeParam(req);
    const mobile = String(body.mobile_number ?? body.mobile_no ?? '').replace(/\D/g, '').trim();
    const customerEmail = String(body.customer_email ?? body.email_id ?? body.rider_email ?? '').trim();

    if (!mobile && !customerEmail) {
        return resp.json({ status: 0, code: 422, message: ['mobile_number or customer_email is required.'] });
    }
    if (customerEmail) {
        const { isValid, errors } = validateFields(
            { customer_email: customerEmail },
            { customer_email: ['email'] }
        );
        if (!isValid) return resp.json({ status: 0, code: 422, message: errors });
    }

    const rider = await findRiderByMobileOrEmail(mobile, customerEmail);
    if (!rider?.rider_id) {
        return resp.json({
            status: 1,
            code: 200,
            message: ['Rider not found.'],
            found: 0,
            data: null,
        });
    }

    const [addressRows] = await db.execute(
        `SELECT emirate, area, building_name, unit_no, street_name, landmark, default_add
         FROM rider_address
         WHERE rider_id = ?
         ORDER BY default_add DESC, id DESC
         LIMIT 1`,
        [rider.rider_id]
    );
    const addressRow = addressRows[0] || null;
    const emirates = await resolveLocationName(rider.emirates)
        || await resolveLocationName(addressRow?.emirate)
        || null;
    const address = formatRiderAddress(addressRow)
        || (isUsableText(rider.area) ? String(rider.area).trim() : null);

    return resp.json({
        status: 1,
        code: 200,
        message: ['Rider found.'],
        found: 1,
        data: {
            rider_id: rider.rider_id,
            customer_name: buildRiderCustomerName(rider),
            country_code: rider.country_code || '+971',
            mobile_number: rider.rider_mobile || null,
            email: rider.rider_email || null,
            customer_email: rider.rider_email || null,
            emirates,
            address,
            vehicles: await loadRiderVehiclesForLookup(rider),
        },
    });
});