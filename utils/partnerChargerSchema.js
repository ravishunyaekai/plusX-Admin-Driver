import moment from 'moment';
import db, { startTransaction, commitTransaction, rollbackTransaction } from '../config/db.js';
import { queryDB, insertRecord, updateRecord } from '../dbUtils.js';
import { formatDateInQuery, formatDateTimeInQuery } from '../utils.js';

/**
 * Station location + valet, charger free-access / paid limits, IoT sensors and maintenance.
 * Mirrors sql/partner_charger_module.sql so existing DBs pick it up automatically.
 */

export const DEFAULT_STATION_COUNTRY = 'United Arab Emirates';
export const UAE_EMIRATES = [
    'Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah',
];
/** Countries without a general postal code system. */
const NO_POSTAL_CODE_COUNTRIES = ['united arab emirates', 'qatar'];

export const SIM_PROVIDERS = ['e& (Etisalat)', 'du', 'Other'];
const SENSOR_TYPES = ['Occupancy Sensor', 'Metering Sensor'];
const SENSOR_CONNECTIONS = ['WiFi', 'Sim', 'Ethernet'];

const NEW_COLUMNS = {
    partner_charging_stations: {
        country: "VARCHAR(100) NULL DEFAULT NULL COMMENT 'Station country; emirates holds State / Emirate'",
        city: 'VARCHAR(100) NULL DEFAULT NULL',
        postal_code: 'VARCHAR(20) NULL DEFAULT NULL',
        valet_charging_available: "TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1=Yes, 0=No'",
        valet_service_price: "DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'AED; required when valet_charging_available = 1'",
    },
    partner_chargers: {
        per_session_kwh_limit: "DECIMAL(10, 3) NULL DEFAULT NULL COMMENT 'Paid charger per-session energy limit in kWh'",
        per_session_time_limit: "DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Paid charger per-session time limit in minutes'",
        free_access_overstay_starts_in: "DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Free access users: minutes before overstay starts'",
        free_access_overstay_charge_per_min: "DECIMAL(10, 4) NULL DEFAULT NULL COMMENT 'Free access users: overstay charge per minute'",
        sim_provider: "VARCHAR(50) NULL DEFAULT NULL COMMENT 'Used when connection_type = Sim'",
        sim_number: "VARCHAR(30) NULL DEFAULT NULL COMMENT 'Used when connection_type = Sim'",
    },
    partner_charger_charging_session: {
        valet_amount: "DECIMAL(12, 4) NOT NULL DEFAULT 0.0000 COMMENT 'Valet charging amount for this session'",
    },
};

const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

const NEW_TABLES = {
    partner_station_valet_drivers: `CREATE TABLE IF NOT EXISTS partner_station_valet_drivers (
    id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
    station_id      VARCHAR(50)  NOT NULL,
    driver_name     VARCHAR(150) NOT NULL,
    contact_number  VARCHAR(30)  NOT NULL,
    email           VARCHAR(150) NOT NULL,
    is_active       TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=Active, 0=Inactive',
    inactive_since  DATETIME     NULL DEFAULT NULL,
    status          TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=active row, 0=soft deleted',
    created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_psvd_station (station_id, status)
) ${TABLE_OPTIONS}`,
    partner_charger_iot_sensors: `CREATE TABLE IF NOT EXISTS partner_charger_iot_sensors (
    id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
    charger_id        VARCHAR(50)  NOT NULL,
    iot_type          VARCHAR(40)  NOT NULL COMMENT 'Occupancy Sensor | Metering Sensor',
    device_id         VARCHAR(100) NOT NULL,
    installation_date DATE         NULL DEFAULT NULL,
    connection_type   VARCHAR(20)  NULL DEFAULT NULL COMMENT 'WiFi | Sim | Ethernet',
    wifi_id           VARCHAR(100) NULL DEFAULT NULL,
    wifi_provider     VARCHAR(100) NULL DEFAULT NULL,
    mac_address       VARCHAR(50)  NULL DEFAULT NULL,
    sim_provider      VARCHAR(50)  NULL DEFAULT NULL,
    sim_number        VARCHAR(30)  NULL DEFAULT NULL,
    sim_iccid         VARCHAR(30)  NULL DEFAULT NULL,
    imei              VARCHAR(20)  NULL DEFAULT NULL,
    created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_pcis_charger (charger_id)
) ${TABLE_OPTIONS}`,
    partner_charger_maintenance: `CREATE TABLE IF NOT EXISTS partner_charger_maintenance (
    id                        INT UNSIGNED NOT NULL AUTO_INCREMENT,
    ticket_id                 VARCHAR(50)  NULL DEFAULT NULL COMMENT 'e.g. MT-0001',
    station_id                VARCHAR(50)  NOT NULL,
    charger_id                VARCHAR(50)  NULL DEFAULT NULL COMMENT 'NULL when all_chargers = 1',
    all_chargers              TINYINT(1)   NOT NULL DEFAULT 0,
    maintenance_date          DATE         NOT NULL,
    reason                    VARCHAR(20)  NOT NULL COMMENT 'Error | Preventive | Complaint',
    issue                     TEXT         NULL COMMENT 'Error / problem / complaint description',
    solution                  TEXT         NULL,
    fault_found               TINYINT(1)   NULL DEFAULT NULL COMMENT 'Preventive only',
    covered_under_warranty    TINYINT(1)   NULL DEFAULT NULL COMMENT 'Complaint only',
    maintenance_amount        DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'AED; when not covered under warranty',
    schedule_next_maintenance TINYINT(1)   NULL DEFAULT NULL COMMENT 'Error only',
    next_maintenance_date     DATE         NULL DEFAULT NULL,
    maintenance_done_by       VARCHAR(150) NOT NULL,
    maintenance_status        VARCHAR(20)  NOT NULL DEFAULT 'Scheduled' COMMENT 'Scheduled | Resolved',
    status                    TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=active row, 0=soft deleted',
    created_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_pcm_ticket (ticket_id),
    KEY idx_pcm_station (station_id, status),
    KEY idx_pcm_charger (charger_id)
) ${TABLE_OPTIONS}`,
};

let schemaReady = null;

const applySchema = async () => {
    const tables = [...Object.keys(NEW_COLUMNS), ...Object.keys(NEW_TABLES)];
    const [rows] = await db.query(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)`,
        [tables]
    );
    const existing = new Map();
    rows.forEach(({ t, c }) => {
        if (!existing.has(t)) existing.set(t, new Set());
        existing.get(t).add(c);
    });

    for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
        const present = existing.get(table) || new Set();
        const missing = Object.keys(columns).filter((column) => !present.has(column));
        if (!missing.length) continue;
        try {
            await db.query(`ALTER TABLE ${table} ${missing.map((c) => `ADD COLUMN ${c} ${columns[c]}`).join(', ')}`);
        } catch (error) {
            if (error?.code === 'ER_DUP_FIELDNAME') continue;
            throw error;
        }
        // One-time backfill: existing overstay values were the free access overstay.
        if (missing.includes('free_access_overstay_starts_in')) {
            await db.query(`UPDATE partner_chargers
                SET free_access_overstay_starts_in = overstay_starts_in,
                    free_access_overstay_charge_per_min = overstay_charge_per_min,
                    updated_at = updated_at`);
        }
    }

    for (const [table, ddl] of Object.entries(NEW_TABLES)) {
        if (!existing.has(table)) await db.query(ddl);
    }
};

export const ensurePartnerExtendedSchema = () => {
    if (!schemaReady) {
        schemaReady = applySchema().catch((error) => {
            schemaReady = null;
            throw error;
        });
    }
    return schemaReady;
};

export const withTransaction = async (work) => {
    const connection = await startTransaction();
    try {
        const result = await work(connection);
        await commitTransaction(connection);
        return result;
    } catch (error) {
        await rollbackTransaction(connection);
        throw error;
    }
};

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

export const text = (value) => (value === undefined || value === null ? '' : String(value).trim());
export const hasField = (body, key) => Object.prototype.hasOwnProperty.call(body || {}, key);

/** Yes/No, 1/0, true/false → 1/0. Returns undefined when invalid, null when blank. */
export const parseYesNo = (value) => {
    const key = text(value).toLowerCase();
    if (!key) return null;
    if (['yes', '1', 'true', 'active'].includes(key)) return 1;
    if (['no', '0', 'false', 'inactive'].includes(key)) return 0;
    return undefined;
};

export const yesNoLabel = (value) => (value === null || value === undefined ? null : (Number(value) === 1 ? 'Yes' : 'No'));

export const parseSqlDate = (value) => {
    const m = moment(text(value), ['YYYY-MM-DD', 'DD-MM-YYYY'], true);
    return m.isValid() ? m.format('YYYY-MM-DD') : null;
};

/** Accepts an array (JSON body) or a JSON string (multipart body). Returns null when invalid. */
export const parseObjectList = (raw) => {
    let list = raw;
    if (typeof raw === 'string') {
        if (!raw.trim()) return [];
        try {
            list = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (list === null || list === undefined) return [];
    if (!Array.isArray(list)) return null;
    return list.every((item) => item && typeof item === 'object' && !Array.isArray(item)) ? list : null;
};

export const MAX_AMOUNT = 99999999;

export const parseAmount = (value, { allowZero = true, decimals = 2, max = MAX_AMOUNT } = {}) => {
    const num = Number(text(value));
    if (!text(value) || !Number.isFinite(num) || num > max) return null;
    if (allowZero ? num < 0 : num <= 0) return null;
    const factor = 10 ** decimals;
    return Math.round(num * factor) / factor;
};

// ---------------------------------------------------------------------------
// Station location + valet
// ---------------------------------------------------------------------------

export const resolveStationCountry = (country, emirate) => {
    if (text(country)) return text(country);
    const key = text(emirate).toLowerCase();
    return UAE_EMIRATES.some((e) => e.toLowerCase() === key) ? DEFAULT_STATION_COUNTRY : null;
};

const isValidContact = (value) => /^\+?[\d\s\-()]+$/.test(value)
    && value.length <= 30
    && /^\d{7,15}$/.test(value.replace(/\D/g, ''));

const isValidEmail = (value) => value.length <= 150 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/**
 * Only fields sent by the client are validated and stored, so older clients keep working.
 */
export const validateStationExtras = (body = {}) => {
    const errors = [];
    const columns = {};
    let drivers = null;

    if (hasField(body, 'country') || hasField(body, 'city')) {
        const country = text(body.country);
        const city = text(body.city);
        const postal = text(body.postal_code);
        if (!country) errors.push('Country is required.');
        else if (country.length > 100) errors.push('Country is too long.');
        if (!city) errors.push('City is required.');
        else if (city.length > 100) errors.push('City is too long.');
        if (text(body.emirates ?? body.state_emirate).length > 100) errors.push('State / Emirate is too long.');
        if (!postal) {
            if (country && !NO_POSTAL_CODE_COUNTRIES.includes(country.toLowerCase())) {
                errors.push('Postal Code is required.');
            }
        } else if (!/^[A-Za-z0-9][A-Za-z0-9\s-]{1,19}$/.test(postal)) {
            errors.push('Postal Code is invalid.');
        }
        Object.assign(columns, { country, city, postal_code: postal || null });
    }

    if (hasField(body, 'valet_charging_available')) {
        const available = parseYesNo(body.valet_charging_available);
        if (available === null) errors.push('Valet Charging Available is required.');
        else if (available === undefined) errors.push('Valet Charging Available is invalid.');

        columns.valet_charging_available = available === 1 ? 1 : 0;
        columns.valet_service_price = null;

        if (available === 1) {
            const price = parseAmount(body.valet_service_price, { allowZero: false });
            if (!text(body.valet_service_price)) errors.push('Valet Service Price is required.');
            else if (price === null) errors.push('Valet Service Price is invalid.');
            columns.valet_service_price = price;

            const list = parseObjectList(body.valet_drivers);
            if (!list) {
                errors.push('Valet Drivers is invalid.');
            } else if (!list.length) {
                errors.push('At least one valet driver is required.');
            } else {
                drivers = list.map((item, index) => {
                    const label = `Valet driver ${index + 1}`;
                    const driver = {
                        id: Number(item.id) || null,
                        driver_name: text(item.driver_name ?? item.name),
                        contact_number: text(item.contact_number ?? item.contact),
                        email: text(item.email),
                    };
                    if (!driver.driver_name) errors.push(`${label}: Driver Name is required.`);
                    else if (driver.driver_name.length > 150) errors.push(`${label}: Driver Name is too long.`);
                    if (!isValidContact(driver.contact_number)) errors.push(`${label}: Contact Number is invalid.`);
                    if (!isValidEmail(driver.email)) errors.push(`${label}: Email ID is invalid.`);
                    return driver;
                });
            }
        }
    }

    return { errors, columns, drivers };
};

export const VALET_DRIVER_COLUMNS = `id, station_id, driver_name, contact_number, email, is_active,
    ${formatDateTimeInQuery(['created_at', 'inactive_since'])}`;

export const formatValetDriver = (row) => ({
    ...row,
    is_active: Number(row.is_active) === 1 ? 1 : 0,
    driver_status: Number(row.is_active) === 1 ? 'Active' : 'Inactive',
    added_on: row.created_at,
});

export const loadValetDrivers = async (stationId) => {
    const [rows] = await db.execute(
        `SELECT ${VALET_DRIVER_COLUMNS} FROM partner_station_valet_drivers
         WHERE station_id = ? AND status = 1 ORDER BY id ASC`,
        [stationId]
    );
    return rows.map(formatValetDriver);
};

export const deactivateValetDrivers = (stationId) => db.execute(
    `UPDATE partner_station_valet_drivers SET is_active = 0, inactive_since = NOW()
     WHERE station_id = ? AND status = 1 AND is_active = 1`,
    [stationId]
);

/** Keeps Added On and status for drivers matched by id; removes drivers dropped from the form. */
export const syncValetDrivers = (stationId, drivers) => withTransaction(async (connection) => {
    const [rows] = await connection.execute(
        'SELECT id FROM partner_station_valet_drivers WHERE station_id = ? AND status = 1 FOR UPDATE',
        [stationId]
    );
    const remaining = new Set(rows.map((row) => Number(row.id)));

    for (const { id, ...fields } of drivers) {
        if (id && remaining.has(id)) {
            remaining.delete(id);
            await updateRecord('partner_station_valet_drivers', fields, ['id'], [id], connection);
        } else {
            const record = { station_id: stationId, ...fields };
            await insertRecord('partner_station_valet_drivers', Object.keys(record), Object.values(record), connection);
        }
    }
    for (const id of remaining) {
        await updateRecord('partner_station_valet_drivers', { status: 0 }, ['id'], [id], connection);
    }
});

// ---------------------------------------------------------------------------
// Charger limits, SIM and IoT sensors
// ---------------------------------------------------------------------------

const CONNECTION_LIMITS = {
    wifi_id: ['WiFi ID', 100],
    wifi_provider: ['WiFi Provider', 100],
    mac_address: ['MAC Address', 50],
    sim_provider: ['SIM Provider', 50],
    sim_number: ['SIM Number', 30],
    sim_iccid: ['SIM ICCID', 30],
    imei: ['IMEI', 20],
};

const CONNECTION_FIELDS = {
    WiFi: ['wifi_id', 'wifi_provider', 'mac_address'],
    Sim: ['sim_provider', 'sim_number', 'sim_iccid', 'imei'],
    Ethernet: ['mac_address'],
};

const parseConnectionFields = (source, connectionType, errors, prefix = '', keys = Object.keys(CONNECTION_LIMITS)) => {
    const allowed = CONNECTION_FIELDS[connectionType] || [];
    const result = {};
    keys.forEach((key) => {
        const value = allowed.includes(key) ? text(source[key]) : '';
        const [label, max] = CONNECTION_LIMITS[key];
        if (value.length > max) errors.push(`${prefix}${label} must be at most ${max} characters.`);
        result[key] = value || null;
    });
    if (result.sim_provider && !SIM_PROVIDERS.includes(result.sim_provider)) {
        errors.push(`${prefix}SIM Provider is invalid.`);
    }
    return result;
};

const parseSensors = (raw, errors) => {
    const list = parseObjectList(raw);
    if (!list) {
        errors.push('IoT Sensors is invalid.');
        return [];
    }
    return list.map((item, index) => {
        const prefix = `Sensor ${index + 1}: `;
        const iot_type = text(item.iot_type);
        const device_id = text(item.device_id ?? item.iot_device_id);
        const connection_type = text(item.connection_type);
        const rawDate = text(item.installation_date);
        const installation_date = rawDate ? parseSqlDate(rawDate) : null;

        if (!iot_type) errors.push(`${prefix}Sensor Type is required.`);
        else if (!SENSOR_TYPES.includes(iot_type)) errors.push(`${prefix}Sensor Type is invalid.`);
        if (!device_id) errors.push(`${prefix}Device ID is required.`);
        else if (device_id.length > 100) errors.push(`${prefix}Device ID must be at most 100 characters.`);
        if (rawDate && !installation_date) errors.push(`${prefix}Installation Date is invalid.`);
        if (connection_type && !SENSOR_CONNECTIONS.includes(connection_type)) {
            errors.push(`${prefix}Connection is invalid.`);
        }

        return {
            iot_type,
            device_id,
            installation_date,
            connection_type: connection_type || null,
            ...parseConnectionFields(item, connection_type, errors, prefix),
        };
    });
};

const FREE_ACCESS_KEYS = ['free_access_overstay_starts_in', 'free_access_overstay_charge_per_min'];

export const hasFreeAccessFields = (body) => FREE_ACCESS_KEYS.some((key) => hasField(body, key));

export const validateChargerExtras = (body = {}, chargingType, connectionType) => {
    const errors = [];
    const columns = {};
    const isPaid = chargingType === 'Paid';

    const numberField = (key, label, options, { required = false, enabled = true } = {}) => {
        if (!hasField(body, key)) {
            if (!enabled) columns[key] = null;
            return;
        }
        columns[key] = null;
        if (!enabled) return;
        if (!text(body[key])) {
            if (required) errors.push(`${label} is required.`);
            return;
        }
        const num = parseAmount(body[key], options);
        if (num === null) errors.push(`${label} is invalid.`);
        columns[key] = num;
    };

    numberField('per_session_kwh_limit', 'Per Session kWh Limit',
        { allowZero: false, decimals: 3, max: 9999999 }, { enabled: isPaid });
    numberField('per_session_time_limit', 'Per Session Time Limit',
        { allowZero: false }, { enabled: isPaid });

    if (hasFreeAccessFields(body)) {
        FREE_ACCESS_KEYS.forEach((key) => {
            if (!hasField(body, key)) body = { ...body, [key]: null };
        });
        numberField('free_access_overstay_starts_in', 'Free Access Overstay Starts In',
            {}, { required: isPaid });
        numberField('free_access_overstay_charge_per_min', 'Free Access Overstay Charge per Min',
            { decimals: 4, max: 999999 }, { required: isPaid });
    }

    const simKeys = ['sim_provider', 'sim_number'].filter((key) => hasField(body, key) || connectionType !== 'Sim');
    Object.assign(columns, parseConnectionFields(body, connectionType, errors, '', simKeys));

    const sensors = hasField(body, 'iot_sensors') ? parseSensors(body.iot_sensors, errors) : null;
    if (sensors) {
        // Legacy single-sensor columns mirror the first sensor for older readers.
        const first = sensors[0];
        Object.assign(columns, {
            iot_type: first?.iot_type ?? null,
            iot_device_id: first?.device_id ?? null,
            iot_installation_date: first?.installation_date ?? null,
        });
    }

    return { errors, columns, sensors };
};

export const replaceChargerSensors = (chargerId, sensors) => withTransaction(async (connection) => {
    await connection.execute('DELETE FROM partner_charger_iot_sensors WHERE charger_id = ?', [chargerId]);
    for (const sensor of sensors) {
        const record = { charger_id: chargerId, ...sensor };
        await insertRecord('partner_charger_iot_sensors', Object.keys(record), Object.values(record), connection);
    }
});

export const enrichPartnerChargerRecord = async (charger) => {
    const [rows] = await db.execute(
        `SELECT id, iot_type, device_id, ${formatDateInQuery(['installation_date'])}, connection_type,
            wifi_id, wifi_provider, mac_address, sim_provider, sim_number, sim_iccid, imei
         FROM partner_charger_iot_sensors WHERE charger_id = ? ORDER BY id ASC`,
        [charger.charger_id]
    );
    let iot_sensors = rows;
    if (!rows.length && (charger.iot_type || charger.iot_device_id)) {
        iot_sensors = [{
            id: null,
            iot_type: charger.iot_type,
            device_id: charger.iot_device_id,
            installation_date: charger.iot_installation_date,
            connection_type: null,
            ...Object.fromEntries(Object.keys(CONNECTION_LIMITS).map((key) => [key, null])),
        }];
    }

    const result = { ...charger, iot_sensors };
    if (charger.charging_type === 'Paid') {
        result.free_access_overstay_starts_in ??= charger.overstay_starts_in;
        result.free_access_overstay_charge_per_min ??= charger.overstay_charge_per_min;
    }
    return result;
};

export const findActiveStation = (stationId) => queryDB(
    'SELECT station_id, station_name FROM partner_charging_stations WHERE station_id = ? AND status = 1 LIMIT 1',
    [stationId]
);
