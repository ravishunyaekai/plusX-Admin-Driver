import moment from 'moment';
import db from '../../config/db.js';
import { mergeParam, formatDateTimeInQuery, formatDateInQuery, asyncHandler, deleteFile } from '../../utils.js';
import validateFields from '../../validation.js';
import { queryDB, getPaginatedData, insertRecord, updateRecord } from '../../dbUtils.js';
import { tryCatchErrorHandler } from '../../middleware/errorHandler.js';
import {
    ensurePartnerExtendedSchema, resolveStationCountry, validateStationExtras, yesNoLabel,
    loadValetDrivers, syncValetDrivers, deactivateValetDrivers,
    validateChargerExtras, hasFreeAccessFields, replaceChargerSensors, enrichPartnerChargerRecord,
    SIM_PROVIDERS,
} from '../../utils/partnerChargerSchema.js';

const TIME_LIMIT_KEYS = [
    'time_limit', 'timeLimit', 'time_limit_minutes', 'timeLimitMinutes', 'free_time_limit',
];
const KW_LIMIT_KEYS = [
    'kw_limit', 'kwLimit', 'kwh_limit', 'kwhLimit', 'free_kw_limit', 'free_kwh_limit',
];

let chargerLimitColumnsReady = null;

const columnExists = async (table, column) => {
    const row = await queryDB(
        `SELECT 1 AS ok FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
        [table, column]
    );
    return Boolean(row);
};

const addColumnIfMissing = async (table, column, definition) => {
    if (await columnExists(table, column)) return;
    try {
        await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    } catch (error) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
};

/** Free-charger session caps used to auto-stop charging. Safe on existing DBs. */
export const ensurePartnerChargerLimitColumns = () => {
    if (!chargerLimitColumnsReady) {
        chargerLimitColumnsReady = (async () => {
            await addColumnIfMissing(
                'partner_chargers',
                'time_limit',
                "DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Free charger session time limit in minutes; charging stops when reached'"
            );
            await addColumnIfMissing(
                'partner_chargers',
                'kw_limit',
                "DECIMAL(10, 3) NULL DEFAULT NULL COMMENT 'Free charger session energy limit in kWh; charging stops when reached'"
            );
        })().catch((error) => {
            chargerLimitColumnsReady = null;
            throw error;
        });
    }
    return chargerLimitColumnsReady;
};

const firstPresentField = (body, keys) => {
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(body, key)) {
            return { present: true, value: body[key] };
        }
    }
    return { present: false, value: undefined };
};

const STATION_TYPES = ['Public Station', 'Private Station', 'Private Stations'];
const INVESTED_BY_OPTIONS = ['Client', 'PlusX Electric'];
const AVAILABLE_FOR_OPTIONS = ['Open for all', 'Residents only'];
const PARKING_FREE_OPTIONS = ['Yes', 'No'];

const OPERATING_HOUR_WEEKDAYS = [
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
];

const STATION_STATUSES = ['Active', 'Inactive', 'Under Maintenance'];
const SHOW_ON_PUBLIC_LIST_OPTIONS = ['Yes', 'No'];
const PARTNER_STATION_IMAGE_FOLDER = 'partner-station-images';

const CHARGING_TYPES = ['Free', 'Paid'];
const CHARGING_MODES = ['auto', 'manual', 'Automatic', 'Manual', 'Open', 'Userbase', 'User-Based'];
const CHARGING_MODES_STORED = ['auto', 'manual'];
const IOT_TYPES = ['Occupancy Sensor', 'Metering Sensor'];
const CONNECTION_TYPES = ['WiFi', 'Sim', 'Ethernet'];

/** Open / Automatic → auto; User-Based / Manual → manual (legacy Open/Userbase kept readable). */
const normalizeChargingModeForStorage = (value) => {
    const key = String(value ?? '').trim().toLowerCase();
    if (key === 'automatic' || key === 'auto' || key === 'open') return 'auto';
    if (
        key === 'manual'
        || key === 'userbase'
        || key === 'user base'
        || key === 'user-base'
        || key === 'user-based'
        || key === 'user based'
    ) return 'manual';
    return String(value ?? '').trim();
};
const CHARGER_STATUSES = ['Active', 'Inactive', 'Available', 'Faulty', 'Connection Pending', 'Charging'];

const normalizeStationStatus = (value) => {
    let v = String(value ?? '').trim();
    if (v === 'In-active') v = 'Inactive';
    if (v.toLowerCase() === 'under maintenance' || v === 'Under maintenance') v = 'Under Maintenance';
    return v;
};

const normalizeChargerStatus = (value) => {
    let v = String(value ?? '').trim();
    if (v.toLowerCase() === 'active') v = 'Active';
    if (v.toLowerCase() === 'in-active' || v.toLowerCase() === 'inactive') v = 'Inactive';
    if (v === 'Pending Connection' || v === 'Pending connection') v = 'Connection Pending';
    if (v === 'Pending approval') v = 'Connection Pending';
    return v;
};

const CHARGER_TYPES = ['AC', 'DC'];

const CONNECTOR_TYPES = ['Type 2', 'CCS2', 'CHAdeMO', 'GB/T', 'Type 1', 'NACS'];

const INPUT_SUPPLY_OPTIONS = [
    'Single Phase',
    'Three Phase',
    'Industrial',
];

/** List APIs: `start_date` / `end_date` → `created_at` bounds (same TZ adjustment as other admin lists). */
export const resolvePartnerListCreatedAtRange = (start_date, end_date) => {
    if (!start_date || !end_date) return null;
    const startDay = moment(start_date, ['YYYY-MM-DD', 'DD-MM-YYYY'], true);
    const endDay = moment(end_date, ['YYYY-MM-DD', 'DD-MM-YYYY'], true);
    if (!startDay.isValid() || !endDay.isValid()) return null;
    const start = moment(`${startDay.format('YYYY-MM-DD')} 00:00:01`, 'YYYY-MM-DD HH:mm:ss')
        .subtract(4, 'hours')
        .format('YYYY-MM-DD HH:mm:ss');
    const end = `${endDay.format('YYYY-MM-DD')} 19:59:59`;
    return { start, end };
};

export const appendCreatedAtRangeWhere = (whereField, whereValue, whereOperator, start_date, end_date, column) => {
    const range = resolvePartnerListCreatedAtRange(start_date, end_date);
    if (!range) return;
    whereField.push(column, column);
    whereValue.push(range.start, range.end);
    whereOperator.push('>=', '<=');
};

const STATION_DETAIL_COLUMNS = `
    station_id, station_name, station_type, emirates, address, latitude, longitude,
    country, city, postal_code, valet_charging_available, valet_service_price,
    country_code,
    invested_by, invested_by_name, remarks, agreement_document, cover_image,
    plusx_revenue_share, customer_revenue_share,
    operated_by, amenities, description, available_for,
    parking_free, parking_fee_per_hour,
    operating_hours, station_status, show_on_public_list, status,
    ${formatDateTimeInQuery(['created_at', 'updated_at'])}
`;

const normalizeStationCountryCode = (value) => {
    const code = String(value ?? '').trim();
    if (!code) return '+971';
    return code.startsWith('+') ? code : `+${code}`;
};

/** Store local number only; strip leading country_code if the client sent a combined value. */
const normalizeStationContactNumber = (contactNumber, countryCode) => {
    let local = String(contactNumber ?? '').trim();
    if (!local) return null;

    const code = normalizeStationCountryCode(countryCode);
    const digitsOnly = code.replace(/\D/g, '');
    const localDigits = local.replace(/\D/g, '');

    if (digitsOnly && localDigits.startsWith(digitsOnly)) {
        local = localDigits.slice(digitsOnly.length);
    } else if (local.startsWith(code)) {
        local = local.slice(code.length).replace(/^[\s\-]+/, '');
    }

    local = local.replace(/^[\s\-]+/, '').trim();
    return local || null;
};

const CHARGER_DETAIL_COLUMNS = `
    charger_id, station_id, rated_power_kw, charging_type, unit_price, time_limit, kw_limit, charging_mode,
    overstay_charge_per_min, overstay_starts_in, latitude, longitude,
    manufacturer, model, serial_number, charger_type, connector_type, connector_count,
    input_supply, max_output_voltage_v, ${formatDateInQuery(['installation_date'])},
    iot_type, iot_device_id, ${formatDateInQuery(['iot_installation_date'])},
    connection_type, wifi_id, wifi_provider, mac_address, installed_by,
    sim_iccid, imei, charger_status, online, status,
    per_session_kwh_limit, per_session_time_limit,
    free_access_overstay_starts_in, free_access_overstay_charge_per_min, sim_provider, sim_number,
    ${formatDateTimeInQuery(['created_at', 'updated_at'])}
`;

const DAY_NAME_ALIASES = {
    mon: 'monday', monday: 'monday',
    tue: 'tuesday', tues: 'tuesday', tuesday: 'tuesday',
    wed: 'wednesday', wednesday: 'wednesday',
    thu: 'thursday', thur: 'thursday', thurs: 'thursday', thursday: 'thursday',
    fri: 'friday', friday: 'friday',
    sat: 'saturday', saturday: 'saturday',
    sun: 'sunday', sunday: 'sunday',
};

const toTruthy = (value) => value === true || value === 1 || value === '1'
    || String(value ?? '').trim().toLowerCase() === 'true';

const normalizeWeekdayKey = (raw) => {
    const key = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
    return DAY_NAME_ALIASES[key] ?? null;
};

const parseOperatingTime = (value) => {
    if (isBlank(value)) return { valid: true, value: null };
    const m = moment(String(value).trim(), ['HH:mm', 'H:mm', 'hh:mm A', 'h:mm A'], true);
    if (!m.isValid()) return { valid: false, value: null };
    return { valid: true, value: m.format('HH:mm') };
};

const emptyOperatingSchedule = () => {
    const schedule = {};
    for (const day of OPERATING_HOUR_WEEKDAYS) {
        schedule[day] = { open: null, close: null, closed: true };
    }
    return schedule;
};

const buildOperatingHoursStorage = (alwaysOpen, schedule) => JSON.stringify({
    always_open: Boolean(alwaysOpen),
    schedule: alwaysOpen ? {} : schedule,
});

const parseJsonObject = (input) => {
    if (input && typeof input === 'object' && !Array.isArray(input)) return input;
    if (typeof input === 'string' && input.trim()) {
        try {
            const parsed = JSON.parse(input);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
            return null;
        }
    }
    return null;
};

/** "monday 06:30-00:00, tuesday 06:30-00:00" from the admin station form. */
const applyOperatingHoursText = (text, schedule) => {
    const pattern = /\b([a-z]+)\s+(\d{1,2}:\d{2}(?:\s*[ap]m)?)\s*-\s*(\d{1,2}:\d{2}(?:\s*[ap]m)?)/gi;
    let match;
    while ((match = pattern.exec(text)) !== null) {
        const day = normalizeWeekdayKey(match[1]);
        if (!day) continue;
        const open = parseOperatingTime(match[2]);
        const close = parseOperatingTime(match[3]);
        if (!open.value && !close.value) continue;
        schedule[day] = {
            open: open.value,
            close: close.value,
            closed: false,
        };
    }
};

/** Accept always_open + per-day open/close (HH:mm) from admin UI. */
const parseOperatingHoursFromBody = (body) => {
    const alwaysOpen = toTruthy(body.always_open ?? body.alwaysOpen);

    const schedule = emptyOperatingSchedule();
    if (alwaysOpen) {
        return {
            always_open: true,
            schedule,
            storage: buildOperatingHoursStorage(true, schedule),
        };
    }

    let raw = body.operating_hours ?? body.operating_hour ?? body.operatingHours;
    const parsedObj = parseJsonObject(raw);
    if (parsedObj) {
        if (toTruthy(parsedObj.always_open ?? parsedObj.alwaysOpen)) {
            return {
                always_open: true,
                schedule: emptyOperatingSchedule(),
                storage: buildOperatingHoursStorage(true, {}),
            };
        }
        raw = parsedObj;
    }

    const listSource = Array.isArray(body.weekly_schedule)
        ? body.weekly_schedule
        : (Array.isArray(body.operating_hours_schedule) ? body.operating_hours_schedule : null);

    if (listSource) {
        for (const row of listSource) {
            if (!row || typeof row !== 'object') continue;
            const day = normalizeWeekdayKey(row.day ?? row.weekday ?? row.name);
            if (!day) continue;
            const open = parseOperatingTime(row.open ?? row.open_time ?? row.start);
            const close = parseOperatingTime(row.close ?? row.close_time ?? row.end);
            const closed = toTruthy(row.closed ?? row.is_closed) || (isBlank(row.open) && isBlank(row.close));
            schedule[day] = {
                open: open.value,
                close: close.value,
                closed,
            };
        }
    } else if (parsedObj || (raw && typeof raw === 'object')) {
        const source = parsedObj?.schedule ?? parsedObj ?? raw;
        if (source && typeof source === 'object') {
            for (const [key, val] of Object.entries(source)) {
                if (key === 'always_open' || key === 'alwaysOpen') continue;
                const day = normalizeWeekdayKey(key);
                if (!day || !val || typeof val !== 'object') continue;
                const open = parseOperatingTime(val.open ?? val.open_time ?? val.start);
                const close = parseOperatingTime(val.close ?? val.close_time ?? val.end);
                const closed = toTruthy(val.closed ?? val.is_closed)
                    || (isBlank(val.open) && isBlank(val.close));
                schedule[day] = {
                    open: open.value,
                    close: close.value,
                    closed,
                };
            }
        }
    } else if (typeof raw === 'string' && raw.trim()) {
        applyOperatingHoursText(raw, schedule);
    }

    for (const day of OPERATING_HOUR_WEEKDAYS) {
        const openRaw = body[`${day}_open`] ?? body[`${day}Open`]
            ?? body[`${day}_open_time`] ?? body[`${day}OpenTime`];
        const closeRaw = body[`${day}_close`] ?? body[`${day}Close`]
            ?? body[`${day}_close_time`] ?? body[`${day}CloseTime`];
        const closedRaw = body[`${day}_closed`] ?? body[`${day}Closed`];
        if (openRaw === undefined && closeRaw === undefined && closedRaw === undefined) continue;

        const open = parseOperatingTime(openRaw);
        const close = parseOperatingTime(closeRaw);
        const closed = toTruthy(closedRaw) || (isBlank(openRaw) && isBlank(closeRaw));
        schedule[day] = {
            open: open.value,
            close: close.value,
            closed,
        };
    }

    return {
        always_open: false,
        schedule,
        storage: buildOperatingHoursStorage(false, schedule),
    };
};

const validateOperatingHoursPayload = (payload) => {
    const errors = [];
    if (payload.always_open) {
        return { isValid: true, errors, storage: payload.storage };
    }

    let hasOpenDay = false;
    for (const day of OPERATING_HOUR_WEEKDAYS) {
        const slot = payload.schedule[day];
        if (!slot || slot.closed) continue;

        if (isBlank(slot.open) && isBlank(slot.close)) continue;

        const open = parseOperatingTime(slot.open);
        const close = parseOperatingTime(slot.close);

        if (!open.valid) {
            errors.push(`${day.charAt(0).toUpperCase()}${day.slice(1)} open time is invalid (use HH:mm).`);
        }
        if (!close.valid) {
            errors.push(`${day.charAt(0).toUpperCase()}${day.slice(1)} close time is invalid (use HH:mm).`);
        }
        if (isBlank(slot.open) || isBlank(slot.close)) {
            errors.push(`${day.charAt(0).toUpperCase()}${day.slice(1)} requires both open and close time.`);
            continue;
        }

        hasOpenDay = true;
    }

    if (!hasOpenDay) {
        errors.push('Operating Hours is required (enable Always Open or set hours for at least one day).');
    }

    return { isValid: errors.length === 0, errors, storage: payload.storage };
};

export const formatStationOperatingHours = (stored) => {
    if (stored === null || stored === undefined) {
        return { always_open: false, schedule: emptyOperatingSchedule() };
    }

    if (typeof stored === 'object' && !Buffer.isBuffer(stored)) {
        const root = stored;
        const always_open = toTruthy(root.always_open ?? root.alwaysOpen);
        const schedule = emptyOperatingSchedule();
        const source = root.schedule && typeof root.schedule === 'object' ? root.schedule : {};
        for (const day of OPERATING_HOUR_WEEKDAYS) {
            const slot = source[day];
            if (!slot || typeof slot !== 'object') continue;
            schedule[day] = {
                open: slot.open ?? null,
                close: slot.close ?? null,
                closed: toTruthy(slot.closed) || (isBlank(slot.open) && isBlank(slot.close)),
            };
        }
        return { always_open, schedule };
    }

    const text = String(stored).trim();
    if (!text) return { always_open: false, schedule: emptyOperatingSchedule() };

    const parsed = parseJsonObject(text);
    if (parsed) return formatStationOperatingHours(parsed);

    const legacyAlwaysOpen = /24\s*x\s*7|24\/7|always\s*open/i.test(text);
    return {
        always_open: legacyAlwaysOpen,
        schedule: emptyOperatingSchedule(),
        legacy_label: text,
    };
};

const formatShowOnPublicList = (value) => {
    if (value === 1 || value === '1' || value === true) return 'Yes';
    if (value === 0 || value === '0' || value === false) return 'No';
    const key = String(value ?? '').trim().toLowerCase();
    if (key === 'yes') return 'Yes';
    if (key === 'no') return 'No';
    return value;
};

const formatParkingFree = formatShowOnPublicList;

export const enrichPartnerStationRecord = (row) => {
    if (!row || typeof row !== 'object') return row;
    const formatted = formatStationOperatingHours(row.operating_hours);
    return {
        ...row,
        always_open: formatted.always_open,
        operating_hours: formatted,
        ...(formatted.legacy_label ? { operating_hours_legacy: formatted.legacy_label } : {}),
        ...(row.show_on_public_list !== undefined
            ? { show_on_public_list: formatShowOnPublicList(row.show_on_public_list) }
            : {}),
        ...(row.parking_free !== undefined
            ? { parking_free: formatParkingFree(row.parking_free) }
            : {}),
        ...(row.operated_by !== undefined
            ? { operator_name: row.operated_by }
            : {}),
        ...(row.cover_image !== undefined ? { station_image: row.cover_image } : {}),
        ...(row.country !== undefined
            ? { country: resolveStationCountry(row.country, row.emirates), state_emirate: row.emirates }
            : {}),
        ...(row.valet_charging_available !== undefined
            ? { valet_charging_available: yesNoLabel(row.valet_charging_available) }
            : {}),
    };
};

const stationEnumPayload = () => ({
    stationTypes: STATION_TYPES,
    operatingHourWeekdays: OPERATING_HOUR_WEEKDAYS,
    /** @deprecated — use weekly schedule in operating_hours */
    operatingHours: [],
    stationStatuses: STATION_STATUSES,
    showOnPublicListOptions: SHOW_ON_PUBLIC_LIST_OPTIONS,
    availableForOptions: AVAILABLE_FOR_OPTIONS,
    parkingFreeOptions: PARKING_FREE_OPTIONS,
    /** @deprecated use stationStatuses */
    administrativeStatuses: STATION_STATUSES,
    adminStatuses: STATION_STATUSES,
});

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';

const parseDmsToDecimal = (raw) => {
    const s = String(raw).trim();
    const dms = s.match(
        /^([+-]?\d+(?:\.\d+)?)\s*°\s*(\d+(?:\.\d+)?)\s*['′]\s*(\d+(?:\.\d+)?)\s*(?:["″]\s*)?([NSEW])?\s*$/i
    );
    if (!dms) return null;

    const degrees = parseFloat(dms[1]);
    const minutes = parseFloat(dms[2]);
    const seconds = parseFloat(dms[3]);
    const hemi = (dms[4] || '').toUpperCase();

    if (minutes >= 60 || seconds >= 60) return null;

    let decimal = Math.abs(degrees) + minutes / 60 + seconds / 3600;
    if (hemi === 'S' || hemi === 'W') decimal *= -1;
    else if (degrees < 0) decimal *= -1;

    return decimal;
};

const parseStationCoord = (value, kind = 'lat') => {
    if (isBlank(value)) return { empty: true, valid: false, num: null };

    let num = parseDmsToDecimal(value);
    if (num === null) {
        const parsed = Number(String(value).trim());
        if (Number.isFinite(parsed)) num = parsed;
    }

    if (num === null || !Number.isFinite(num)) {
        return { empty: false, valid: false, num: null };
    }

    const min = kind === 'lat' ? -90 : -180;
    const max = kind === 'lat' ? 90 : 180;
    if (num < min || num > max) {
        return { empty: false, valid: false, num: null };
    }

    num = Math.round(num * 1e6) / 1e6;
    return { empty: false, valid: true, num };
};

const parsePartnerStationBody = (body) => {
    return {
        station_id: String(body.station_id ?? '').trim(),
        station_name: String(body.station_name ?? '').trim(),
        station_type: String(body.station_type ?? '').trim(),
        emirates: String(body.emirates ?? body.state_emirate ?? '').trim(),
        address: String(body.address ?? '').trim(),
        latitude: body.latitude,
        longitude: body.longitude,
        operating_hours: null,
        station_status: normalizeStationStatus(
            body.station_status ?? body.admin_status ?? body.administrative_status ?? ''
        ) || 'Active',
        invested_by: String(body.invested_by ?? '').trim(),
        invested_by_name: String(body.invested_by_name ?? '').trim(),
        remarks: String(body.remarks ?? '').trim(),
        plusx_revenue_share: body.plusx_revenue_share,
        customer_revenue_share: body.customer_revenue_share,
        show_on_public_list: body.show_on_public_list,
        operated_by: String(body.operated_by ?? body.operator_name ?? '').trim(),
        amenities: String(body.amenities ?? body.station_amenities ?? '').trim(),
        description: String(body.description ?? body.station_description ?? '').trim(),
        available_for: normalizeAvailableFor(body.available_for),
        parking_free: body.parking_free ?? body.is_parking_free,
        parking_fee_per_hour: body.parking_fee_per_hour ?? body.parking_fee,
        _rawBody: body,
    };
};

const normalizeAvailableFor = (value) => {
    const key = String(value ?? '').trim().toLowerCase();
    if (key === 'open for all') return 'Open for all';
    if (key === 'residents only' || key === 'resident only') return 'Residents only';
    return String(value ?? '').trim();
};

/** Yes/No dropdown stored as 1/0. Also accepts 1/0 and true/false. */
const parseShowOnPublicList = (value) => {
    if (isBlank(value)) return { empty: true, valid: false, value: null };
    const key = String(value).trim().toLowerCase();
    if (key === 'yes' || key === '1' || key === 'true') {
        return { empty: false, valid: true, value: 1 };
    }
    if (key === 'no' || key === '0' || key === 'false') {
        return { empty: false, valid: true, value: 0 };
    }
    return { empty: false, valid: false, value: null };
};

/** Yes = free parking (1). No = paid parking (0) and requires parking_fee_per_hour. */
const parseParkingFree = parseShowOnPublicList;

const parseRevenueShare = (value) => {
    if (isBlank(value)) return { empty: true, valid: false, num: null };
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return { empty: false, valid: false, num: null };
    return { empty: false, valid: true, num: Math.round(num * 100) / 100 };
};

const parseParkingFeePerHour = (value) => {
    if (isBlank(value)) return { empty: true, valid: false, num: null };
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return { empty: false, valid: false, num: null };
    return { empty: false, valid: true, num: Math.round(num * 100) / 100 };
};

const agreementFilename = (req) => req.files?.agreement_document?.[0]?.filename
    || req.files?.agreementDocs?.[0]?.filename
    || null;

const coverImageFilename = (req) => req.files?.cover_image?.[0]?.filename || null;

const galleryFilenames = (req) => (req.files?.shop_gallery || [])
    .map((file) => file.filename)
    .filter(Boolean);

const stationImageBaseUrl = () => `${process.env.DIR_UPLOADS || ''}${PARTNER_STATION_IMAGE_FOLDER}/`;

async function insertStationGallery(stationId, filenames) {
    if (!filenames.length) return;
    const values = filenames.map((filename) => [stationId, filename]);
    const placeholders = values.map(() => '(?, ?)').join(', ');
    await db.execute(
        `INSERT INTO partner_charging_station_gallery (station_id, image_name) VALUES ${placeholders}`,
        values.flat()
    );
}

async function stationGalleryPayload(stationId) {
    const [gallery] = await db.execute(
        `SELECT id, image_name
         FROM partner_charging_station_gallery
         WHERE station_id = ?
         ORDER BY id DESC`,
        [stationId]
    );
    return {
        gallery_data: gallery.map((row) => row.image_name),
        gallery_id: gallery.map((row) => row.id),
        base_url: stationImageBaseUrl(),
    };
}

const parseGalleryIds = (raw) => {
    if (raw == null || raw === '') return [];
    let values = raw;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return [];
        try {
            const parsed = JSON.parse(trimmed);
            values = Array.isArray(parsed) ? parsed : trimmed.split(',');
        } catch {
            values = trimmed.split(',');
        }
    } else if (!Array.isArray(raw)) {
        values = [raw];
    }
    return [...new Set(values.map((id) => String(id).trim()).filter(Boolean))];
};

const parseStringList = parseGalleryIds;

const isRemoveFlag = (value) => (
    value === true || value === 1 || value === '1' || String(value ?? '').trim().toLowerCase() === 'true'
);

const existingImageFilename = (value) => {
    const name = String(value ?? '').trim();
    if (!name || name === 'null' || name === 'undefined') return '';
    return name.split('?')[0].split('/').pop();
};

const resolveStationCoverImage = (req, body = {}, existingCover = null) => {
    const uploaded = coverImageFilename(req);
    if (uploaded) return uploaded;
    const fromBody = existingImageFilename(body.cover_image);
    if (fromBody) return fromBody;
    if (isRemoveFlag(body.remove_cover_image)) return null;
    return existingCover || null;
};

const uniqueFilenames = (names = []) => [...new Set(
    names.map((name) => existingImageFilename(name)).filter(Boolean)
)];

async function loadStationGalleryRows(stationId) {
    const [rows] = await db.execute(
        `SELECT id, image_name FROM partner_charging_station_gallery WHERE station_id = ?`,
        [stationId]
    );
    return rows || [];
}

async function deleteStationGalleryByIds(rawIds, stationId = null) {
    const ids = parseGalleryIds(rawIds);
    for (const galleryId of ids) {
        const params = [galleryId];
        let sql = `SELECT image_name FROM partner_charging_station_gallery WHERE id = ?`;
        if (stationId) {
            sql += ` AND station_id = ?`;
            params.push(stationId);
        }
        const galleryData = await queryDB(`${sql} LIMIT 1`, params);
        if (!galleryData) continue;
        if (galleryData.image_name) deleteFile(PARTNER_STATION_IMAGE_FOLDER, galleryData.image_name);
        await db.execute(`DELETE FROM partner_charging_station_gallery WHERE id = ?`, [galleryId]);
    }
}

async function syncStationGalleryOnEdit({ stationId, body, req, oldCover, newCover }) {
    const originalRows = await loadStationGalleryRows(stationId);
    const deletedIds = new Set(parseGalleryIds(
        body.deleted_gallery_ids || body.remove_gallery_ids || body.gallery_ids_to_delete
    ));
    const galleryImagesProvided = Object.prototype.hasOwnProperty.call(body, 'gallery_images');
    const keepNames = uniqueFilenames(parseStringList(body.gallery_images)).filter((name) => name !== newCover);
    const uploadedGallery = uniqueFilenames(galleryFilenames(req)).filter((name) => name !== newCover);
    const coverCameFromGallery = Boolean(newCover && originalRows.some((row) => row.image_name === newCover));

    let remainingExisting = galleryImagesProvided
        ? keepNames
        : originalRows
            .filter((row) => !deletedIds.has(String(row.id)) && row.image_name !== newCover)
            .map((row) => row.image_name);

    // Promoting a gallery image to cover should keep the previous cover in the gallery.
    if (
        !galleryImagesProvided
        && coverCameFromGallery
        && oldCover
        && oldCover !== newCover
        && !remainingExisting.includes(oldCover)
    ) {
        remainingExisting.push(oldCover);
    }

    remainingExisting = uniqueFilenames(remainingExisting).filter((name) => name !== newCover);

    for (const row of originalRows) {
        const keepRow = remainingExisting.includes(row.image_name) && row.image_name !== newCover;
        if (keepRow) continue;
        await db.execute(`DELETE FROM partner_charging_station_gallery WHERE id = ?`, [row.id]);
    }

    const currentRows = await loadStationGalleryRows(stationId);
    const currentNames = new Set(currentRows.map((row) => row.image_name));
    const toInsert = [];
    [...remainingExisting, ...uploadedGallery].forEach((name) => {
        if (!name || name === newCover || currentNames.has(name) || toInsert.includes(name)) return;
        toInsert.push(name);
        currentNames.add(name);
    });
    await insertStationGallery(stationId, toInsert);

    const finalRows = await loadStationGalleryRows(stationId);
    const filesToKeep = new Set([
        ...finalRows.map((row) => row.image_name),
        ...(newCover ? [newCover] : []),
    ]);
    uniqueFilenames([
        ...originalRows.map((row) => row.image_name),
        oldCover,
    ]).forEach((name) => {
        if (!filesToKeep.has(name)) deleteFile(PARTNER_STATION_IMAGE_FOLDER, name);
    });
}

const resolveAgreementDocument = (req, body) => {
    const uploaded = agreementFilename(req);
    if (uploaded) return uploaded;
    if (Object.prototype.hasOwnProperty.call(body, 'agreement_document')) {
        const value = String(body.agreement_document ?? '').trim();
        return value || null;
    }
    return undefined;
};

const validatePartnerStationForm = (fields, { isEdit = false } = {}) => {
    const errors = [];
    const requireField = (value, label) => {
        if (isBlank(value)) errors.push(`${label} is required.`);
    };

    if (isEdit) {
        requireField(fields.station_id, 'Station ID');
    }
    requireField(fields.station_name, 'Station Name');
    requireField(fields.station_type, 'Station Type');
    requireField(fields.address, 'Address');
    requireField(fields.emirates, 'State / Emirate');

    const lat = parseStationCoord(fields.latitude, 'lat');
    const lng = parseStationCoord(fields.longitude, 'lng');
    if (lat.empty) errors.push('Latitude is required.');
    else if (!lat.valid) errors.push('Latitude is invalid.');
    if (lng.empty) errors.push('Longitude is required.');
    else if (!lng.valid) errors.push('Longitude is invalid.');

    requireField(fields.invested_by, 'Invested By');
    if (!isBlank(fields.invested_by) && !INVESTED_BY_OPTIONS.includes(fields.invested_by)) {
        errors.push('Invested By is invalid.');
    }
    requireField(fields.invested_by_name, 'Name');
    requireField(fields.remarks, 'Remarks');

    const plusxShare = parseRevenueShare(fields.plusx_revenue_share);
    const customerShare = parseRevenueShare(fields.customer_revenue_share);
    if (plusxShare.empty) errors.push('PlusX Electric Revenue Share is required.');
    else if (!plusxShare.valid) errors.push('PlusX Electric Revenue Share is invalid.');
    if (customerShare.empty) errors.push('Customer Revenue Share is required.');
    else if (!customerShare.valid) errors.push('Customer Revenue Share is invalid.');

    if (!isBlank(fields.station_type) && !STATION_TYPES.includes(fields.station_type)) {
        errors.push('Station Type is invalid.');
    }
    requireField(fields.station_status, 'Station Status');
    if (!isBlank(fields.station_status) && !STATION_STATUSES.includes(fields.station_status)) {
        errors.push('Station Status is invalid.');
    }

    const showOnPublicList = parseShowOnPublicList(fields.show_on_public_list);
    if (showOnPublicList.empty) errors.push('Show on Public Charging Station List is required.');
    else if (!showOnPublicList.valid) errors.push('Show on Public Charging Station List is invalid.');

    requireField(fields.operated_by, 'Operated By');
    requireField(fields.amenities, 'Amenities');
    requireField(fields.description, 'Description');
    requireField(fields.available_for, 'Available For');
    if (!isBlank(fields.available_for) && !AVAILABLE_FOR_OPTIONS.includes(fields.available_for)) {
        errors.push('Available For is invalid.');
    }

    const parkingFree = parseParkingFree(fields.parking_free);
    if (parkingFree.empty) errors.push('Parking Free is required.');
    else if (!parkingFree.valid) errors.push('Parking Free is invalid.');

    let parkingFeePerHour = null;
    if (parkingFree.valid && parkingFree.value === 0) {
        const fee = parseParkingFeePerHour(fields.parking_fee_per_hour);
        if (fee.empty) errors.push('Parking Fee per Hour is required.');
        else if (!fee.valid) errors.push('Parking Fee per Hour is invalid.');
        else parkingFeePerHour = fee.num;
    }

    const operatingPayload = parseOperatingHoursFromBody(fields._rawBody ?? {});
    const operatingValidation = validateOperatingHoursPayload(operatingPayload);
    if (!operatingValidation.isValid) {
        errors.push(...operatingValidation.errors);
    }

    const extras = validateStationExtras(fields._rawBody ?? {});
    errors.push(...extras.errors);

    return {
        isValid: errors.length === 0,
        errors,
        extras,
        latitude: lat.num,
        longitude: lng.num,
        operating_hours: operatingValidation.storage,
        plusx_revenue_share: plusxShare.valid ? plusxShare.num : null,
        customer_revenue_share: customerShare.valid ? customerShare.num : null,
        show_on_public_list: showOnPublicList.valid ? showOnPublicList.value : null,
        parking_free: parkingFree.valid ? parkingFree.value : null,
        parking_fee_per_hour: parkingFree.valid && parkingFree.value === 1 ? null : parkingFeePerHour,
    };
};

const parsePartnerChargerBody = (body) => ({
    charger_id: String(body.charger_id ?? '').trim(),
    station_id: String(body.station_id ?? body.station ?? '').trim(),
    rated_power_kw: body.rated_power_kw ?? body.rated_power ?? body.ratedPowerKw,
    charging_type: String(body.charging_type ?? body.chargingType ?? 'Free').trim(),
    unit_price: body.unit_price ?? body.unitPrice ?? body.unit_price_aed,
    time_limit: firstPresentField(body, TIME_LIMIT_KEYS).value,
    kw_limit: firstPresentField(body, KW_LIMIT_KEYS).value,
    _time_limit_present: firstPresentField(body, TIME_LIMIT_KEYS).present,
    _kw_limit_present: firstPresentField(body, KW_LIMIT_KEYS).present,
    overstay_charge_per_min: body.overstay_charge_per_min ?? body.overstayCharges,
    overstay_starts_in: body.overstay_starts_in ?? body.overstayStart,
    latitude: body.latitude ?? body.lat,
    longitude: body.longitude ?? body.long ?? body.lng,
    charging_mode: normalizeChargingModeForStorage(
        body.charging_mode ?? body.chargingMode ?? ''
    ),
    manufacturer: String(body.manufacturer ?? '').trim(),
    model: String(body.model ?? '').trim(),
    serial_number: String(body.serial_number ?? '').trim(),
    charger_type: String(body.charger_type ?? '').trim(),
    connector_type: String(body.connector_type ?? '').trim(),
    connector_count:
        body.connector_count ?? body.no_of_connector ?? body.no_of_connectors
        ?? body.number_of_connectors ?? body.numberOfConnectors,
    input_supply: String(body.input_supply ?? '').trim(),
    max_output_voltage_v:
        body.max_output_voltage_v ?? body.maximum_output_voltage ?? body.output_voltage ?? body.outputVoltage,
    installation_date: body.installation_date ?? body.installationDate,
    sim_iccid: String(body.sim_iccid ?? body.simIccid ?? '').trim() || null,
    imei: String(body.imei ?? body.imei_number ?? body.imeiNumber ?? '').trim() || null,
    iot_type: String(body.iot_type ?? '').trim() || null,
    iot_device_id: String(body.iot_device_id ?? body.device_id ?? '').trim() || null,
    iot_installation_date: body.iot_installation_date ?? body.iotInstDate ?? null,
    connection_type: String(body.connection_type ?? '').trim() || null,
    wifi_id: String(body.wifi_id ?? '').trim() || null,
    wifi_provider: String(body.wifi_provider ?? '').trim() || null,
    mac_address: String(body.mac_address ?? '').trim() || null,
    installed_by: String(body.installed_by ?? '').trim() || null,
    _rawBody: body,
    charger_status: normalizeChargerStatus(
        body.charger_status ?? body.admin_status ?? body.initial_administrative_status ?? ''
    ) || 'Available',
});

const parseInstallationDate = (value) => {
    if (isBlank(value)) return { empty: true, valid: false, sqlDate: null };

    const trimmed = String(value).trim();
    let m = moment(trimmed, 'DD-MM-YYYY', true);
    if (!m.isValid()) m = moment(trimmed, 'YYYY-MM-DD', true);
    if (!m.isValid()) return { empty: false, valid: false, sqlDate: null };

    return { empty: false, valid: true, sqlDate: m.format('YYYY-MM-DD') };
};

const validatePartnerChargerForm = (fields, { isEdit = false } = {}) => {
    const errors = [];
    const requireField = (value, label) => {
        if (isBlank(value)) errors.push(`${label} is required.`);
    };

    requireField(fields.charger_id, 'Charger ID');
    requireField(fields.station_id, 'Station');
    requireField(fields.manufacturer, 'Manufacturer');
    requireField(fields.model, 'Model');
    requireField(fields.serial_number, 'Serial Number');
    requireField(fields.charger_type, 'Charger Type');
    requireField(fields.connector_type, 'Connector Type');
    requireField(fields.input_supply, 'Input Supply');
    requireField(fields.charger_status, 'Charger Status');
    requireField(fields.charging_type, 'Charging Type');
    requireField(fields.charging_mode, 'Charging Mode');

    if (fields.rated_power_kw === undefined || fields.rated_power_kw === null
        || String(fields.rated_power_kw).trim() === '') {
        errors.push('Rated Power is required.');
    } else {
        const power = Number(fields.rated_power_kw);
        if (!Number.isFinite(power) || power <= 0) {
            errors.push('Rated Power is invalid.');
        }
    }

    if (fields.max_output_voltage_v === undefined || fields.max_output_voltage_v === null
        || String(fields.max_output_voltage_v).trim() === '') {
        errors.push('Output Voltage is required.');
    } else {
        const voltage = Number(fields.max_output_voltage_v);
        if (!Number.isFinite(voltage) || voltage <= 0) {
            errors.push('Output Voltage is invalid.');
        }
    }

    if (fields.connector_count === undefined || fields.connector_count === null
        || String(fields.connector_count).trim() === '') {
        errors.push('Number Of Connector is required.');
    } else {
        const count = Number(fields.connector_count);
        if (!Number.isInteger(count) || count < 1) {
            errors.push('Number Of Connector must be at least 1.');
        }
    }

    const installation = parseInstallationDate(fields.installation_date);
    if (installation.empty) errors.push('Installation Date is required.');
    else if (!installation.valid) errors.push('Installation Date is invalid.');

    if (!isBlank(fields.charger_type) && !CHARGER_TYPES.includes(fields.charger_type)) {
        errors.push('Charger Type is invalid.');
    }
    if (!isBlank(fields.connector_type) && !CONNECTOR_TYPES.includes(fields.connector_type)) {
        errors.push('Connector Type is invalid.');
    }
    if (!isBlank(fields.input_supply) && !INPUT_SUPPLY_OPTIONS.includes(fields.input_supply)) {
        errors.push('Input Supply is invalid.');
    }
    if (!isBlank(fields.charging_type) && !CHARGING_TYPES.includes(fields.charging_type)) {
        errors.push('Charging Type is invalid.');
    }
    const chargingModeStored = normalizeChargingModeForStorage(fields.charging_mode);
    fields.charging_mode = chargingModeStored;
    if (!isBlank(fields.charging_mode) && !CHARGING_MODES_STORED.includes(fields.charging_mode)) {
        errors.push('Charging Mode is invalid.');
    }
    if (!isBlank(fields.iot_type) && !IOT_TYPES.includes(fields.iot_type)) {
        errors.push('IoT Type is invalid.');
    }
    if (!isBlank(fields.connection_type) && !CONNECTION_TYPES.includes(fields.connection_type)) {
        errors.push('Connection is invalid.');
    }

    const parseOptionalNumber = (value, label) => {
        if (isBlank(value)) return { empty: true, valid: true, num: null };
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0) {
            errors.push(`${label} is invalid.`);
            return { empty: false, valid: false, num: null };
        }
        return { empty: false, valid: true, num };
    };

    const rawBody = fields._rawBody ?? {};
    const withFreeAccess = hasFreeAccessFields(rawBody);
    const extras = validateChargerExtras(rawBody, String(fields.charging_type || '').trim(), fields.connection_type);
    errors.push(...extras.errors);

    // Paid chargers have no separate overstay, so the free access overstay is enforced.
    const overstayFromFreeAccess = withFreeAccess && fields.charging_type === 'Paid';
    const overstayCharge = overstayFromFreeAccess
        ? { empty: false, valid: true, num: extras.columns.free_access_overstay_charge_per_min }
        : parseOptionalNumber(fields.overstay_charge_per_min, 'Overstay Charge per Min');
    const overstayStart = overstayFromFreeAccess
        ? { empty: false, valid: true, num: extras.columns.free_access_overstay_starts_in }
        : parseOptionalNumber(fields.overstay_starts_in, 'Overstay Starts In');
    if (!withFreeAccess && fields.charging_type === 'Paid') {
        extras.columns.free_access_overstay_charge_per_min = overstayCharge.num;
        extras.columns.free_access_overstay_starts_in = overstayStart.num;
    }
    if (overstayCharge.empty) errors.push('Overstay Charge per Min is required.');
    if (overstayStart.empty) errors.push('Overstay Starts In is required.');

    const lat = parseStationCoord(fields.latitude, 'lat');
    const lng = parseStationCoord(fields.longitude, 'lng');
    if (lat.empty) errors.push('Latitude is required.');
    else if (!lat.valid) errors.push('Latitude is invalid.');
    if (lng.empty) errors.push('Longitude is required.');
    else if (!lng.valid) errors.push('Longitude is invalid.');

    const iotInstallation = isBlank(fields.iot_installation_date)
        ? { empty: true, valid: true, sqlDate: null }
        : parseInstallationDate(fields.iot_installation_date);
    if (!iotInstallation.empty && !iotInstallation.valid) {
        errors.push('IoT Installation Date is invalid.');
    }
    if (!isBlank(fields.charger_status) && !CHARGER_STATUSES.includes(fields.charger_status)) {
        errors.push('Charger Status is invalid.');
    }

    let unit_price = null;
    const chargingType = String(fields.charging_type || '').trim();
    if (chargingType === 'Paid') {
        if (fields.unit_price === undefined || fields.unit_price === null
            || String(fields.unit_price).trim() === '') {
            errors.push('Unit Price is required when Charging Type is Paid.');
        } else {
            unit_price = Number(fields.unit_price);
            if (!Number.isFinite(unit_price) || unit_price < 0) {
                errors.push('Unit Price is invalid.');
            }
        }
    }

    const parseFreeLimit = (value, label) => {
        if (isBlank(value)) return { empty: true, valid: true, num: null };
        const num = Number(value);
        if (!Number.isFinite(num) || num <= 0) {
            errors.push(`${label} is invalid.`);
            return { empty: false, valid: false, num: null };
        }
        return { empty: false, valid: true, num };
    };

    // Free access session limits apply to both charging types.
    const storesFreeLimits = chargingType === 'Free' || withFreeAccess;
    let time_limit = null;
    let kw_limit = null;
    if (storesFreeLimits) {
        const parsedTime = parseFreeLimit(fields.time_limit, 'Time Limit');
        const parsedKw = parseFreeLimit(fields.kw_limit, 'kW Limit');
        if (parsedTime.valid) time_limit = parsedTime.num;
        if (parsedKw.valid) kw_limit = parsedKw.num;
        if (time_limit != null) time_limit = Math.round(time_limit * 100) / 100;
        if (kw_limit != null) kw_limit = Math.round(kw_limit * 1000) / 1000;
    }

    const rated_power_kw = Number(fields.rated_power_kw);
    const max_output_voltage_v = Number(fields.max_output_voltage_v);
    const connector_count = Number(fields.connector_count);

    return {
        isValid: errors.length === 0,
        errors,
        extras,
        storesFreeLimits,
        rated_power_kw: Number.isFinite(rated_power_kw) ? rated_power_kw : null,
        max_output_voltage_v: Number.isFinite(max_output_voltage_v) ? max_output_voltage_v : null,
        connector_count: Number.isInteger(connector_count) ? connector_count : null,
        installation_date: installation.sqlDate,
        unit_price: chargingType === 'Paid' ? unit_price : null,
        charging_type: chargingType || 'Free',
        time_limit: storesFreeLimits ? time_limit : null,
        kw_limit: storesFreeLimits ? kw_limit : null,
        overstay_charge_per_min: overstayCharge.valid ? overstayCharge.num : null,
        overstay_starts_in: overstayStart.valid ? overstayStart.num : null,
        latitude: lat.valid ? lat.num : null,
        longitude: lng.valid ? lng.num : null,
        iot_installation_date: iotInstallation.valid ? iotInstallation.sqlDate : null,
    };
};

const chargerEnumPayload = () => ({
    chargerTypes: CHARGER_TYPES,
    connectorTypes: CONNECTOR_TYPES,
    inputSupplyOptions: INPUT_SUPPLY_OPTIONS,
    chargingTypes: CHARGING_TYPES,
    chargingModes: CHARGING_MODES,
    chargerStatuses: CHARGER_STATUSES,
    simProviders: SIM_PROVIDERS,
    /** @deprecated use chargerStatuses */
    initialAdministrativeStatuses: CHARGER_STATUSES,
});

async function assertStationExists(station_id, resp) {
    const row = await queryDB(
        `SELECT station_id FROM partner_charging_stations WHERE station_id = ? AND status = 1 LIMIT 1`,
        [station_id]
    );
    if (!row) {
        resp.json({ status: 0, code: 404, message: ['Station not found.'] });
        return false;
    }
    return true;
}

async function checkDuplicateStation(station_id, excludeStationId = null) {
    let sql = `
        SELECT 'station_id' AS field FROM partner_charging_stations
        WHERE station_id = ? AND status = 1`;
    const params = [station_id];

    if (excludeStationId) {
        sql += ` AND station_id != ?`;
        params.push(excludeStationId);
    }

    const [rows] = await db.execute(sql, params);
    return rows.map((r) => r.field);
}

async function checkDuplicateCharger(charger_id, excludeChargerId = null) {
    let sql = `SELECT charger_id FROM partner_chargers WHERE charger_id = ? AND status = 1`;
    const params = [charger_id];
    if (excludeChargerId) {
        sql += ` AND charger_id != ?`;
        params.push(excludeChargerId);
    }
    const [rows] = await db.execute(sql, params);
    return rows.length > 0;
}

/** Next business id: ST-01, ST-02, … ST-10 (minimum 2-digit suffix) */
async function generateNextStationId() {
    const row = await queryDB(
        `SELECT MAX(CAST(SUBSTRING(station_id, 4) AS UNSIGNED)) AS max_num
         FROM partner_charging_stations
         WHERE station_id REGEXP '^ST-[0-9]+$'`
    );
    const next = (row?.max_num ?? 0) + 1;
    return `ST-${String(next).padStart(2, '0')}`;
}

export async function activeStationsForDropdown() {
    const [rows] = await db.execute(`
        SELECT station_id, station_name
        FROM partner_charging_stations
        WHERE status = 1
        ORDER BY station_name ASC
    `);
    return rows;
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

const dashboardCount = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

const dashboardMoney = (value) => Math.round(dashboardCount(value) * 100) / 100;

/** Dubai-day bounds, same adjustment as partner list date filters. */
const dashboardPeriodRange = (startDay, endDay) => resolvePartnerListCreatedAtRange(
    startDay.format('YYYY-MM-DD'),
    endDay.format('YYYY-MM-DD'),
);

export const partnerChargersDashboard = asyncHandler(async (req, resp) => {
    const now = moment();
    const dayRange = dashboardPeriodRange(now.clone().startOf('day'), now.clone().startOf('day'));
    const monthRange = dashboardPeriodRange(now.clone().startOf('month'), now.clone().endOf('month'));

    const [countRows] = await db.execute(`
        SELECT
            COUNT(*) AS total_chargers,
            SUM(charger_status = 'Available') AS available_chargers,
            SUM(charger_status = 'Connection Pending') AS connection_pending,
            SUM(charger_status = 'Faulty') AS faulty_chargers,
            SUM(charger_status = 'Charging') AS currently_charging
        FROM partner_chargers
        WHERE status = 1
    `);

    const sessionCountSql = `
        SELECT COUNT(*) AS total
        FROM (
            SELECT sh.charger_id, sh.session_id, MIN(sh.created_at) AS start_time
            FROM partner_charger_session_history AS sh
            GROUP BY sh.charger_id, sh.session_id
        ) AS g
        WHERE g.start_time >= ? AND g.start_time <= ?
    `;
    const revenueSql = `
        SELECT COALESCE(SUM(subtotal), 0) AS revenue
        FROM partner_charger_charging_session
        WHERE status = 'C'
          AND created_at >= ? AND created_at <= ?
    `;

    const [[[daySessions]], [[monthSessions]], [[dayRevenue]], [[monthRevenue]]] = await Promise.all([
        db.execute(sessionCountSql, [dayRange.start, dayRange.end]),
        db.execute(sessionCountSql, [monthRange.start, monthRange.end]),
        db.execute(revenueSql, [dayRange.start, dayRange.end]),
        db.execute(revenueSql, [monthRange.start, monthRange.end]),
    ]);

    const [stationRows] = await db.execute(`
        SELECT ps.station_id, ps.station_name, ps.emirates, ps.station_status,
            ps.latitude, ps.longitude,
            (SELECT COUNT(*) FROM partner_chargers AS pc
                WHERE pc.station_id = ps.station_id AND pc.status = 1) AS charger_count
        FROM partner_charging_stations AS ps
        WHERE ps.status = 1
        ORDER BY ps.station_name ASC
    `);

    const rawCounts = countRows[0] || {};
    const counts = {
        total_chargers: dashboardCount(rawCounts.total_chargers),
        available_chargers: dashboardCount(rawCounts.available_chargers),
        connection_pending: dashboardCount(rawCounts.connection_pending),
        faulty_chargers: dashboardCount(rawCounts.faulty_chargers),
        currently_charging: dashboardCount(rawCounts.currently_charging),
        total_session_per_day: dashboardCount(daySessions?.total),
        total_session_per_month: dashboardCount(monthSessions?.total),
        total_revenue_per_day: dashboardMoney(dayRevenue?.revenue),
        total_revenue_per_month: dashboardMoney(monthRevenue?.revenue),
    };

    const stations = stationRows
        .filter((row) => row.latitude != null && row.longitude != null)
        .map((row) => {
            const lat = Number(row.latitude);
            const lng = Number(row.longitude);
            return {
                station_id: row.station_id,
                station_name: row.station_name,
                emirates: row.emirates,
                station_status: row.station_status,
                charger_count: Number(row.charger_count) || 0,
                latitude: lat,
                longitude: lng,
                location: { lat, lng },
            };
        });

    return resp.json({
        status: 1,
        code: 200,
        message: ['Partner chargers dashboard fetched successfully!'],
        data: {
            counts,
            count_cards: [
                { key: 'total_chargers', label: 'Total Chargers', count: counts.total_chargers },
                { key: 'available_chargers', label: 'Available Chargers', count: counts.available_chargers },
                { key: 'currently_charging', label: 'Currently Charging', count: counts.currently_charging },
                { key: 'faulty_chargers', label: 'Faulty Chargers', count: counts.faulty_chargers },
                { key: 'total_session_per_day', label: 'Total session per day', count: counts.total_session_per_day },
                { key: 'total_session_per_month', label: 'Total session per month', count: counts.total_session_per_month },
                { key: 'total_revenue_per_day', label: 'Total Revenue per day', count: counts.total_revenue_per_day },
                { key: 'total_revenue_per_month', label: 'Total Revenue per month', count: counts.total_revenue_per_month },
            ],
            stations,
        },
    });
});

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

export const partnerStationList = async (req, resp) => {
    try {
        await ensurePartnerExtendedSchema();
        const {
            page_no = 1,
            search_text = '',
            admin_status = '',
            station_status = '',
            status = '',
            invested_by = '',
            start_date = '',
            end_date = '',
        } = mergeParam(req);
        const stationStatusFilter = String(station_status || admin_status || status || '').trim();
        const investedByFilter = String(invested_by ?? '').trim();

        const whereField = ['ps.status'];
        const whereValue = [1];
        const whereOperator = ['='];
        if (stationStatusFilter) {
            whereField.push('ps.station_status');
            whereValue.push(stationStatusFilter);
            whereOperator.push('=');
        }
        if (investedByFilter) {
            whereField.push('ps.invested_by');
            whereValue.push(investedByFilter);
            whereOperator.push('=');
        }
        appendCreatedAtRangeWhere(whereField, whereValue, whereOperator, start_date, end_date, 'ps.created_at');

        const params = {
            tableName: ' partner_charging_stations AS ps',
            columns: `ps.station_id, ps.station_name, ps.station_type, ps.emirates, ps.country_code,
                ps.country, ps.city, ps.postal_code,
                ps.station_status, ps.show_on_public_list, ps.invested_by, ps.invested_by_name,
                (SELECT COUNT(*) FROM partner_chargers AS pc
                    WHERE pc.station_id = ps.station_id AND pc.status = 1) AS charger_count`,
            sortColumn: 'ps.id',
            sortOrder: 'DESC',
            page_no,
            limit: 10,
            liveSearchFields: ['ps.station_id', 'ps.station_name', 'ps.emirates', 'ps.city', 'ps.country'],
            liveSearchTexts: [search_text, search_text, search_text, search_text, search_text],
            whereField,
            whereValue,
            whereOperator,
        };
        const result = await getPaginatedData(params);
        const data = (result.data || []).map((row) => ({
            ...row,
            show_on_public_list: formatShowOnPublicList(row.show_on_public_list),
            country: resolveStationCountry(row.country, row.emirates),
            state_emirate: row.emirates,
        }));
        return resp.json({
            status: 1,
            code: 200,
            message: ['Station list fetched successfully!'],
            data,
            total_page: result.totalPage,
            total: result.total,
        });
    } catch (error) {
        console.error('partnerStationList:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
};

export const partnerStationFormData = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const { station_id } = mergeParam(req);
    const payload = { ...stationEnumPayload(), stations: await activeStationsForDropdown() };

    if (station_id) {
        const station = await queryDB(
            `SELECT ${STATION_DETAIL_COLUMNS} FROM partner_charging_stations WHERE station_id = ? AND status = 1`,
            [station_id]
        );
        if (!station) {
            return resp.json({ status: 0, code: 404, message: ['Station not found.'] });
        }
        const gallery = await stationGalleryPayload(station_id);
        payload.stationData = {
            ...enrichPartnerStationRecord(station),
            valet_drivers: await loadValetDrivers(station_id),
            gallery_data: gallery.gallery_data,
            gallery_id: gallery.gallery_id,
        };
        Object.assign(payload, gallery);
    } else {
        payload.nextStationId = await generateNextStationId();
    }

    return resp.json({ status: 1, code: 200, message: ['Station form data fetched successfully!'], data: payload });
});

export const partnerStationDetail = asyncHandler(async (req, resp) => {
    await ensurePartnerExtendedSchema();
    const { station_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), { station_id: ['required'] });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const station = await queryDB(
        `SELECT ${STATION_DETAIL_COLUMNS},
            (SELECT COUNT(*) FROM partner_chargers WHERE station_id = ? AND status = 1) AS charger_count,
            (SELECT COUNT(*) FROM partner_chargers WHERE station_id = ? AND status = 1 AND charger_status = 'Available') AS available_chargers
         FROM partner_charging_stations WHERE station_id = ? AND status = 1`,
        [station_id, station_id, station_id]
    );
    if (!station) return resp.json({ status: 0, code: 404, message: ['Station not found.'] });

    const now = moment();
    const monthRange = dashboardPeriodRange(now.clone().startOf('month'), now.clone().endOf('month'));
    const [revenueRow, valetDrivers] = await Promise.all([
        queryDB(
            `SELECT COALESCE(SUM(s.subtotal), 0) AS revenue
             FROM partner_charger_charging_session AS s
             INNER JOIN partner_chargers AS pc ON pc.charger_id = s.charger_id
             WHERE pc.station_id = ? AND s.status = 'C'
               AND s.created_at >= ? AND s.created_at <= ?`,
            [station_id, monthRange.start, monthRange.end]
        ),
        loadValetDrivers(station_id),
    ]);

    return resp.json({
        status: 1,
        code: 200,
        message: ['Station details fetched successfully!'],
        data: {
            ...enrichPartnerStationRecord(station),
            current_month_revenue: dashboardMoney(revenueRow?.revenue),
            valet_drivers: valetDrivers,
        },
        ...(await stationGalleryPayload(station_id)),
        ...stationEnumPayload(),
    });
});

export const partnerStationAdd = asyncHandler(async (req, resp) => {
    try {
        await ensurePartnerExtendedSchema();
        const body = mergeParam(req);
        const fields = parsePartnerStationBody(body);
        const validation = validatePartnerStationForm(fields, { isEdit: false });
        if (!validation.isValid) {
            return resp.json({ status: 0, code: 422, message: validation.errors });
        }

        const {
            station_name,
            station_type,
            emirates,
            address,
            station_status,
            invested_by,
            invested_by_name,
            remarks,
            operated_by,
            amenities,
            description,
            available_for,
        } = fields;
        const {
            latitude, longitude, operating_hours, plusx_revenue_share, customer_revenue_share,
            show_on_public_list, parking_free, parking_fee_per_hour,
        } = validation;

        const station_id = await generateNextStationId();

        const dupFields = await checkDuplicateStation(station_id);
        if (dupFields.includes('station_id')) {
            return resp.json({ status: 0, code: 500, message: ['Could not allocate Station ID. Please try again.'] });
        }

        const insert = await insertRecord(
            'partner_charging_stations',
            [
                'station_id', 'station_name', 'station_type', 'emirates', 'address',
                'latitude', 'longitude', 'operating_hours', 'station_status', 'status',
                'invested_by', 'invested_by_name', 'remarks', 'agreement_document', 'cover_image',
                'plusx_revenue_share', 'customer_revenue_share', 'show_on_public_list',
                'operated_by', 'amenities', 'description', 'available_for',
                'parking_free', 'parking_fee_per_hour',
                ...Object.keys(validation.extras.columns),
            ],
            [
                station_id,
                station_name,
                station_type,
                emirates,
                address,
                latitude,
                longitude,
                operating_hours,
                station_status,
                1,
                invested_by,
                invested_by_name,
                remarks,
                resolveAgreementDocument(req, body) ?? null,
                resolveStationCoverImage(req, body) || galleryFilenames(req)[0] || null,
                plusx_revenue_share,
                customer_revenue_share,
                show_on_public_list,
                operated_by,
                amenities,
                description,
                available_for,
                parking_free,
                parking_fee_per_hour,
                ...Object.values(validation.extras.columns),
            ]
        );

        if (insert.affectedRows === 0) {
            return resp.json({ status: 0, code: 500, message: ['Failed to add station. Please try again.'] });
        }

        if (validation.extras.drivers) await syncValetDrivers(station_id, validation.extras.drivers);

        const savedCover = resolveStationCoverImage(req, body) || galleryFilenames(req)[0] || null;
        await insertStationGallery(
            station_id,
            galleryFilenames(req).filter((name) => name !== savedCover)
        );

        return resp.json({
            status: 1,
            code: 200,
            message: ['Station added successfully!'],
            data: { station_id },
        });
    } catch (error) {
        console.error('partnerStationAdd:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const partnerStationEdit = asyncHandler(async (req, resp) => {
    try {
        await ensurePartnerExtendedSchema();
        const body = mergeParam(req);
        const fields = parsePartnerStationBody(body);
        const validation = validatePartnerStationForm(fields, { isEdit: true });
        if (!validation.isValid) {
            return resp.json({ status: 0, code: 422, message: validation.errors });
        }

        const {
            station_id,
            station_name,
            station_type,
            emirates,
            address,
            station_status,
            invested_by,
            invested_by_name,
            remarks,
            operated_by,
            amenities,
            description,
            available_for,
        } = fields;
        const {
            latitude, longitude, operating_hours, plusx_revenue_share, customer_revenue_share,
            show_on_public_list, parking_free, parking_fee_per_hour,
        } = validation;

        const exists = await queryDB(
            `SELECT id, cover_image FROM partner_charging_stations WHERE station_id = ? AND status = 1`,
            [station_id]
        );
        if (!exists) return resp.json({ status: 0, code: 404, message: ['Station not found.'] });

        const newCover = resolveStationCoverImage(req, body, exists.cover_image);
        const updates = {
            station_name,
            station_type,
            emirates,
            address,
            latitude,
            longitude,
            operating_hours,
            station_status,
            invested_by,
            invested_by_name,
            remarks,
            plusx_revenue_share,
            customer_revenue_share,
            show_on_public_list,
            operated_by,
            amenities,
            description,
            available_for,
            parking_free,
            parking_fee_per_hour,
            cover_image: newCover,
            ...validation.extras.columns,
        };

        const agreement = resolveAgreementDocument(req, body);
        if (agreement !== undefined) updates.agreement_document = agreement;

        await updateRecord('partner_charging_stations', updates, ['station_id'], [station_id]);
        if (validation.extras.drivers) {
            await syncValetDrivers(station_id, validation.extras.drivers);
        } else if (validation.extras.columns.valet_charging_available === 0) {
            // Keep driver history when valet charging is switched off.
            await deactivateValetDrivers(station_id);
        }
        await syncStationGalleryOnEdit({
            stationId: station_id,
            body,
            req,
            oldCover: exists.cover_image || null,
            newCover,
        });

        return resp.json({ status: 1, code: 200, message: ['Station updated successfully!'] });
    } catch (error) {
        console.error('partnerStationEdit:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const deletePartnerStationGallery = asyncHandler(async (req, resp) => {
    const { gallery_id, station_id } = mergeParam(req);
    if (!gallery_id) {
        return resp.json({ status: 0, code: 422, message: ['Gallery Id is required'] });
    }

    const params = [gallery_id];
    let sql = `SELECT image_name FROM partner_charging_station_gallery WHERE id = ?`;
    if (station_id) {
        sql += ` AND station_id = ?`;
        params.push(station_id);
    }
    const galleryData = await queryDB(`${sql} LIMIT 1`, params);
    if (!galleryData) {
        return resp.json({ status: 0, code: 404, message: ['Gallery image not found'] });
    }

    if (galleryData.image_name) deleteFile(PARTNER_STATION_IMAGE_FOLDER, galleryData.image_name);
    await db.execute(`DELETE FROM partner_charging_station_gallery WHERE id = ?`, [gallery_id]);

    return resp.json({ status: 1, code: 200, message: ['Gallery image deleted successfully'] });
});

export const allPartnerStationList = asyncHandler(async (req, resp) => {
    const stations = await activeStationsForDropdown();
    return resp.json({
        status: 1,
        code: 200,
        message: ['Station list fetched successfully!'],
        data: stations,
    });
});

// ---------------------------------------------------------------------------
// Chargers
// ---------------------------------------------------------------------------

export const partnerChargerList = async (req, resp) => {
    try {
        await ensurePartnerChargerLimitColumns();
        await ensurePartnerExtendedSchema();
        const {
            page_no = 1,
            search_text = '',
            admin_status = '',
            status = '',
            start_date = '',
            end_date = '',
            station_id = '',
        } = mergeParam(req);
        const chargerStatusFilter = String(
            req.body.charger_status || admin_status || status || ''
        ).trim();
        const stationIdFilter = String(station_id ?? '').trim();

        const whereField = ['pc.status'];
        const whereValue = [1];
        const whereOperator = ['='];
        if (chargerStatusFilter) {
            whereField.push('pc.charger_status');
            whereValue.push(chargerStatusFilter);
            whereOperator.push('=');
        }
        if (stationIdFilter) {
            whereField.push('pc.station_id');
            whereValue.push(stationIdFilter);
            whereOperator.push('=');
        }
        appendCreatedAtRangeWhere(whereField, whereValue, whereOperator, start_date, end_date, 'pc.created_at');

        const params = {
            tableName: ' partner_chargers AS pc',
            joinTable: ' partner_charging_stations AS ps',
            joinCondition: 'pc.station_id = ps.station_id AND ps.status = 1',
            columns: `pc.charger_id, ps.station_name, pc.station_id, pc.charging_type, pc.unit_price,
                pc.time_limit, pc.kw_limit, pc.charging_mode,
                pc.per_session_kwh_limit, pc.per_session_time_limit,
                pc.charger_type, pc.rated_power_kw, pc.connector_type, pc.connector_count,
                pc.charger_status, pc.charger_status AS status, pc.online`,
            sortColumn: 'pc.id',
            sortOrder: 'DESC',
            page_no,
            limit: 10,
            liveSearchFields: ['pc.charger_id', 'ps.station_name', 'pc.serial_number'],
            liveSearchTexts: [search_text, search_text, search_text],
            whereField,
            whereValue,
            whereOperator,
        };
        const result = await getPaginatedData(params);
        return resp.json({
            status: 1,
            code: 200,
            message: ['Charger list fetched successfully!'],
            data: result.data,
            total_page: result.totalPage,
            total: result.total,
        });
    } catch (error) {
        console.error('partnerChargerList:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
};

export const partnerChargerFormData = asyncHandler(async (req, resp) => {
    await ensurePartnerChargerLimitColumns();
    await ensurePartnerExtendedSchema();
    const { charger_id } = mergeParam(req);
    const payload = {
        ...chargerEnumPayload(),
        stations: await activeStationsForDropdown(),
    };

    if (charger_id) {
        const charger = await queryDB(
            `SELECT ${CHARGER_DETAIL_COLUMNS} FROM partner_chargers WHERE charger_id = ? AND status = 1`,
            [charger_id]
        );
        if (!charger) {
            return resp.json({ status: 0, code: 404, message: ['Charger not found.'] });
        }
        payload.chargerData = await enrichPartnerChargerRecord(charger);
    }

    return resp.json({ status: 1, code: 200, message: ['Charger form data fetched successfully!'], data: payload });
});

export const partnerChargerDetail = asyncHandler(async (req, resp) => {
    await ensurePartnerChargerLimitColumns();
    await ensurePartnerExtendedSchema();
    const { charger_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), { charger_id: ['required'] });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const charger = await queryDB(
        `SELECT pc.charger_id, pc.station_id, ps.station_name, pc.rated_power_kw, pc.charging_type,
            pc.unit_price, pc.time_limit, pc.kw_limit, pc.charging_mode, pc.overstay_charge_per_min, pc.overstay_starts_in,
            pc.latitude, pc.longitude,
            pc.manufacturer, pc.model, pc.serial_number,
            pc.charger_type, pc.connector_type, pc.connector_count, pc.input_supply,
            pc.max_output_voltage_v, ${formatDateInQuery(['pc.installation_date'])},
            pc.iot_type, pc.iot_device_id, ${formatDateInQuery(['pc.iot_installation_date'])},
            pc.connection_type, pc.wifi_id, pc.wifi_provider, pc.mac_address, pc.installed_by,
            pc.sim_iccid, pc.imei, pc.charger_status, pc.online, pc.status,
            pc.per_session_kwh_limit, pc.per_session_time_limit,
            pc.free_access_overstay_starts_in, pc.free_access_overstay_charge_per_min,
            pc.sim_provider, pc.sim_number,
            ${formatDateTimeInQuery(['pc.created_at', 'pc.updated_at'])}
         FROM partner_chargers AS pc
         LEFT JOIN partner_charging_stations AS ps ON ps.station_id = pc.station_id AND ps.status = 1
         WHERE pc.charger_id = ? AND pc.status = 1`,
        [charger_id]
    );
    if (!charger) return resp.json({ status: 0, code: 404, message: ['Charger not found.'] });

    return resp.json({
        status: 1,
        code: 200,
        message: ['Charger details fetched successfully!'],
        data: await enrichPartnerChargerRecord(charger),
        ...chargerEnumPayload(),
    });
});

const insertChargerRecord = (extras, table, columns, values) => {
    const record = { ...Object.fromEntries(columns.map((column, i) => [column, values[i]])), ...extras };
    return insertRecord(table, Object.keys(record), Object.values(record));
};

export const partnerChargerAdd = asyncHandler(async (req, resp) => {
    try {
        await ensurePartnerChargerLimitColumns();
        await ensurePartnerExtendedSchema();
        const body = mergeParam(req);
        const fields = parsePartnerChargerBody(body);
        const validation = validatePartnerChargerForm(fields, { isEdit: false });
        if (!validation.isValid) {
            return resp.json({ status: 0, code: 422, message: validation.errors });
        }

        const { charger_id, station_id,
            manufacturer,
            model,
            serial_number,
            charger_type,
            connector_type,
            input_supply,
            sim_iccid,
            imei,
            charging_mode,
            charger_status,
            iot_type,
            iot_device_id,
            connection_type,
            wifi_id,
            wifi_provider,
            mac_address,
            installed_by,
        } = fields;
        const {
            rated_power_kw,
            max_output_voltage_v,
            connector_count,
            installation_date,
            unit_price,
            charging_type,
            time_limit,
            kw_limit,
            overstay_charge_per_min,
            overstay_starts_in,
            latitude,
            longitude,
            iot_installation_date,
        } = validation;

        if (!(await assertStationExists(station_id, resp))) return;

        if (await checkDuplicateCharger(charger_id)) {
            return resp.json({ status: 0, code: 422, message: ['Charger ID already exists.'] });
        }

        const insert = await insertChargerRecord(
            validation.extras.columns,
            'partner_chargers',
            [
                'charger_id', 'station_id', 'rated_power_kw', 'charging_type', 'unit_price',
                'time_limit', 'kw_limit', 'charging_mode',
                'overstay_charge_per_min', 'overstay_starts_in', 'latitude', 'longitude',
                'manufacturer', 'model', 'serial_number', 'charger_type', 'connector_type', 'connector_count',
                'input_supply', 'max_output_voltage_v', 'installation_date', 'sim_iccid', 'imei',
                'iot_type', 'iot_device_id', 'iot_installation_date',
                'connection_type', 'wifi_id', 'wifi_provider', 'mac_address', 'installed_by',
                'charger_status', 'status',
            ],
            [
                charger_id,
                station_id,
                rated_power_kw,
                charging_type,
                unit_price,
                time_limit,
                kw_limit,
                charging_mode,
                overstay_charge_per_min,
                overstay_starts_in,
                latitude,
                longitude,
                manufacturer,
                model,
                serial_number,
                charger_type,
                connector_type,
                connector_count,
                input_supply,
                max_output_voltage_v,
                installation_date,
                sim_iccid,
                imei,
                iot_type,
                iot_device_id,
                iot_installation_date,
                connection_type,
                wifi_id,
                wifi_provider,
                mac_address,
                installed_by,
                charger_status,
                1,
            ]
        );

        if (insert.affectedRows === 0) {
            return resp.json({ status: 0, code: 500, message: ['Failed to add charger. Please try again.'] });
        }

        if (validation.extras.sensors) await replaceChargerSensors(charger_id, validation.extras.sensors);

        return resp.json({
            status: 1,
            code: 200,
            message: ['Charger added successfully!'],
            data: { charger_id },
        });
    } catch (error) {
        console.error('partnerChargerAdd:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const partnerChargerEdit = asyncHandler(async (req, resp) => {
    try {
        await ensurePartnerChargerLimitColumns();
        await ensurePartnerExtendedSchema();
        const body = mergeParam(req);
        const fields = parsePartnerChargerBody(body);
        const validation = validatePartnerChargerForm(fields, { isEdit: true });
        if (!validation.isValid) {
            return resp.json({ status: 0, code: 422, message: validation.errors });
        }

        const {
            charger_id,
            station_id,
            manufacturer,
            model,
            serial_number,
            charger_type,
            connector_type,
            input_supply,
            sim_iccid,
            imei,
            charging_mode,
            charger_status,
            iot_type,
            iot_device_id,
            connection_type,
            wifi_id,
            wifi_provider,
            mac_address,
            installed_by,
        } = fields;
        const {
            rated_power_kw,
            max_output_voltage_v,
            connector_count,
            installation_date,
            unit_price,
            charging_type,
            time_limit,
            kw_limit,
            overstay_charge_per_min,
            overstay_starts_in,
            latitude,
            longitude,
            iot_installation_date,
        } = validation;

        const exists = await queryDB(
            `SELECT id, time_limit, kw_limit FROM partner_chargers WHERE charger_id = ? AND status = 1`,
            [charger_id]
        );
        if (!exists) return resp.json({ status: 0, code: 404, message: ['Charger not found.'] });

        if (!(await assertStationExists(station_id, resp))) return;

        const resolvedTimeLimit = validation.storesFreeLimits
            ? (fields._time_limit_present ? time_limit : (exists.time_limit ?? null))
            : null;
        const resolvedKwLimit = validation.storesFreeLimits
            ? (fields._kw_limit_present ? kw_limit : (exists.kw_limit ?? null))
            : null;

        const updates = {
            station_id,
            rated_power_kw,
            charging_type,
            unit_price,
            time_limit: resolvedTimeLimit,
            kw_limit: resolvedKwLimit,
            charging_mode,
            manufacturer,
            model,
            serial_number,
            charger_type,
            connector_type,
            connector_count,
            input_supply,
            max_output_voltage_v,
            installation_date,
            sim_iccid,
            imei,
            charger_status,
            overstay_charge_per_min,
            overstay_starts_in,
            latitude,
            longitude,
            iot_type,
            iot_device_id,
            iot_installation_date,
            connection_type,
            wifi_id,
            wifi_provider,
            mac_address,
            installed_by,
            ...validation.extras.columns,
        };

        await updateRecord('partner_chargers', updates, ['charger_id'], [charger_id]);
        if (validation.extras.sensors) await replaceChargerSensors(charger_id, validation.extras.sensors);

        return resp.json({ status: 1, code: 200, message: ['Charger updated successfully!'] });
    } catch (error) {
        console.error('partnerChargerEdit:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

/** Chargers at a station — customer add/edit multi-select dropdown */
export const partnerChargersByStation = asyncHandler(async (req, resp) => {
    await ensurePartnerChargerLimitColumns();
    const { station_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), { station_id: ['required'] });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const [rows] = await db.execute(`
        SELECT charger_id AS value, charger_id AS label, charger_status, rated_power_kw, charging_type,
            time_limit, kw_limit
        FROM partner_chargers
        WHERE station_id = ? AND status = 1
        ORDER BY charger_id ASC
    `, [station_id]);

    return resp.json({
        status: 1,
        code: 200,
        message: ['Chargers fetched successfully!'],
        data: rows,
    });
});