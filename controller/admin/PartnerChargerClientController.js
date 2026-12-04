import bcrypt from 'bcryptjs';
import db, { startTransaction, commitTransaction, rollbackTransaction } from '../../config/db.js';
import { mergeParam, formatDateTimeInQuery, asyncHandler } from '../../utils.js';
import validateFields from '../../validation.js';
import { queryDB, getPaginatedData, insertRecord, updateRecord } from '../../dbUtils.js';
import { tryCatchErrorHandler } from '../../middleware/errorHandler.js';
import { appendCreatedAtRangeWhere } from './PartnerChargerController.js';

const CLIENT_TABLE = 'partner_charging_clients';
const MAP_TABLE = 'partner_client_station_map';

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';

const parseStationIds = (value) => {
    let list = value;
    if (typeof list === 'string' && list.trim()) {
        try {
            const parsed = JSON.parse(list);
            list = parsed;
        } catch {
            list = list.split(',');
        }
    }
    if (!Array.isArray(list)) return [];
    return [...new Set(list.map((item) => {
        if (item && typeof item === 'object') {
            return String(item.station_id ?? item.value ?? item.id ?? '').trim();
        }
        return String(item ?? '').trim();
    }).filter(Boolean))];
};

const normalizeCountryCode = (value) => {
    const code = String(value ?? '').trim();
    if (!code) return '+971';
    return code.startsWith('+') ? code : `+${code}`;
};

const normalizeMobile = (contactNumber, countryCode) => {
    let local = String(contactNumber ?? '').trim();
    if (!local) return '';
    const digitsOnly = normalizeCountryCode(countryCode).replace(/\D/g, '');
    const localDigits = local.replace(/\D/g, '');
    if (digitsOnly && localDigits.startsWith(digitsOnly) && localDigits.length > digitsOnly.length) {
        local = localDigits.slice(digitsOnly.length);
    } else {
        local = localDigits || local;
    }
    return local.trim();
};

async function generateNextClientId(connection) {
    const [rows] = await connection.execute(
        `SELECT MAX(CAST(SUBSTRING(client_id, 4) AS UNSIGNED)) AS max_num
         FROM ${CLIENT_TABLE}
         WHERE client_id REGEXP '^CL-[0-9]+$'`
    );
    const next = (Number(rows[0]?.max_num) || 0) + 1;
    return `CL-${String(next).padStart(2, '0')}`;
}

async function loadClientStations(client_id) {
    const [rows] = await db.execute(
        `SELECT s.station_id, s.station_name
         FROM ${MAP_TABLE} AS m
         INNER JOIN partner_charging_stations AS s
            ON s.station_id = m.station_id AND s.status = 1
         WHERE m.client_id = ?
         ORDER BY s.station_name ASC`,
        [client_id]
    );
    return rows;
}

async function assertStationsExist(stationIds) {
    if (!stationIds.length) return false;
    const placeholders = stationIds.map(() => '?').join(', ');
    const [rows] = await db.execute(
        `SELECT station_id FROM partner_charging_stations
         WHERE status = 1 AND station_id IN (${placeholders})`,
        stationIds
    );
    return rows.length === stationIds.length;
}

async function replaceClientStations(connection, client_id, stationIds) {
    await connection.execute(`DELETE FROM ${MAP_TABLE} WHERE client_id = ?`, [client_id]);
    for (const station_id of stationIds) {
        await insertRecord(MAP_TABLE, ['client_id', 'station_id'], [client_id, station_id], connection);
    }
}

const parseClientBody = (body) => ({
    client_id: String(body.client_id ?? '').trim(),
    client_name: String(body.client_name ?? body.name ?? '').trim(),
    station_ids: parseStationIds(body.station_ids ?? body.stations ?? body.station_id),
    mobile_number: normalizeMobile(body.mobile_number ?? body.contact_number, body.country_code),
    country_code: normalizeCountryCode(body.country_code),
    client_email: String(body.client_email ?? '').trim(),
    password: String(body.password ?? ''),
    confirm_password: String(body.confirm_password ?? body.confirmPassword ?? ''),
});

const validateClientForm = (fields, { isEdit = false } = {}) => {
    const errors = [];
    const requireField = (value, label) => {
        if (isBlank(value)) errors.push(`${label} is required.`);
    };

    if (isEdit) requireField(fields.client_id, 'Client ID');
    requireField(fields.client_name, 'Client Name');
    if (!fields.station_ids.length) errors.push('Select at least one station.');
    requireField(fields.mobile_number, 'Mobile Number');
    if (!isBlank(fields.mobile_number) && fields.mobile_number.length < 9) {
        errors.push('Please enter a valid mobile number.');
    }

    if (isBlank(fields.client_email)) {
        errors.push('Email is required.');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.client_email)) {
        errors.push('Please enter a valid Email Address.');
    }

    const passwordRequired = !isEdit || !isBlank(fields.password) || !isBlank(fields.confirm_password);
    if (passwordRequired) {
        requireField(fields.password, 'Password');
        if (!isBlank(fields.password) && fields.password.length < 6) {
            errors.push('Password must be at least 6 characters');
        }
        requireField(fields.confirm_password, 'Confirm Password');
        if (!isBlank(fields.password) && !isBlank(fields.confirm_password)
            && fields.password !== fields.confirm_password) {
            errors.push('Passwords do not match.');
        }
    }

    return { isValid: errors.length === 0, errors };
};

async function findDuplicateClient(fields, excludeClientId = null) {
    const exclude = excludeClientId ? ' AND client_id != ?' : '';
    const params = excludeClientId
        ? [fields.client_email, excludeClientId, fields.mobile_number, excludeClientId]
        : [fields.client_email, fields.mobile_number];
    const [rows] = await db.execute(
        `SELECT 'email' AS field FROM ${CLIENT_TABLE}
         WHERE client_email = ? AND status = 1${exclude}
         UNION
         SELECT 'contact' AS field FROM ${CLIENT_TABLE}
         WHERE mobile_number = ? AND status = 1${exclude}`,
        params
    );
    return rows.map((row) => row.field);
}

const duplicateResponse = (resp, fields) => {
    const messages = [];
    if (fields.includes('email')) messages.push('Email already exist');
    if (fields.includes('contact')) messages.push('Contact number already exist');
    return resp.json({ status: 0, code: 422, message: messages });
};

const clientPayload = async (row) => {
    const stations = await loadClientStations(row.client_id);
    return {
        ...row,
        stations,
        station_ids: stations.map((station) => station.station_id),
        station_names: stations.map((station) => station.station_name).join(', '),
    };
};

export const partnerClientList = async (req, resp) => {
    try {
        const { page_no = 1, search_text = '', start_date = '', end_date = '' } = mergeParam(req);
        const whereField = ['status'];
        const whereValue = [1];
        const whereOperator = ['='];
        appendCreatedAtRangeWhere(whereField, whereValue, whereOperator, start_date, end_date, 'created_at');

        const result = await getPaginatedData({
            tableName: ` ${CLIENT_TABLE}`,
            columns: `client_id, client_name, country_code, mobile_number, client_email,
                ${formatDateTimeInQuery(['created_at'])}`,
            sortColumn: 'id',
            sortOrder: 'DESC',
            page_no,
            limit: 10,
            liveSearchFields: ['client_id', 'client_name', 'client_email', 'mobile_number'],
            liveSearchTexts: [search_text, search_text, search_text, search_text],
            whereField,
            whereValue,
            whereOperator,
        });

        return resp.json({
            status: 1,
            code: 200,
            message: ['Client list fetched successfully!'],
            data: result.data,
            total_page: result.totalPage,
            total: result.total,
        });
    } catch (error) {
        console.error('partnerClientList:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
};

export const partnerClientDetail = asyncHandler(async (req, resp) => {
    const { client_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), { client_id: ['required'] });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const client = await queryDB(
        `SELECT client_id, client_name, client_email, country_code, mobile_number, status,
            ${formatDateTimeInQuery(['created_at', 'updated_at'])}
         FROM ${CLIENT_TABLE}
         WHERE client_id = ? AND status = 1`,
        [client_id]
    );
    if (!client) return resp.json({ status: 0, code: 404, message: ['Client not found.'] });

    return resp.json({
        status: 1,
        code: 200,
        message: ['Client details fetched successfully!'],
        data: await clientPayload(client),
    });
});

export const partnerClientAdd = asyncHandler(async (req, resp) => {
    const fields = parseClientBody(mergeParam(req));
    const validation = validateClientForm(fields, { isEdit: false });
    if (!validation.isValid) {
        return resp.json({ status: 0, code: 422, message: validation.errors });
    }
    if (!(await assertStationsExist(fields.station_ids))) {
        return resp.json({ status: 0, code: 422, message: ['One or more stations are invalid.'] });
    }

    const dupFields = await findDuplicateClient(fields);
    if (dupFields.length) return duplicateResponse(resp, dupFields);

    const hashed = await bcrypt.hash(fields.password, 10);
    const connection = await startTransaction();
    try {
        const client_id = await generateNextClientId(connection);
        const insert = await insertRecord(
            CLIENT_TABLE,
            ['client_id', 'client_name', 'client_email', 'country_code', 'mobile_number', 'password', 'status'],
            [client_id, fields.client_name, fields.client_email, fields.country_code, fields.mobile_number, hashed, 1],
            connection
        );
        if (!insert.affectedRows) {
            await rollbackTransaction(connection);
            return resp.json({ status: 0, code: 500, message: ['Failed to add client. Please try again.'] });
        }
        await replaceClientStations(connection, client_id, fields.station_ids);
        await commitTransaction(connection);
        return resp.json({
            status: 1,
            code: 200,
            message: ['Client added successfully!'],
            data: { client_id },
        });
    } catch (error) {
        await rollbackTransaction(connection);
        console.error('partnerClientAdd:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const partnerClientEdit = asyncHandler(async (req, resp) => {
    const fields = parseClientBody(mergeParam(req));
    const validation = validateClientForm(fields, { isEdit: true });
    if (!validation.isValid) {
        return resp.json({ status: 0, code: 422, message: validation.errors });
    }

    const existing = await queryDB(
        `SELECT client_id FROM ${CLIENT_TABLE} WHERE client_id = ? AND status = 1`,
        [fields.client_id]
    );
    if (!existing) return resp.json({ status: 0, code: 404, message: ['Client not found.'] });

    if (!(await assertStationsExist(fields.station_ids))) {
        return resp.json({ status: 0, code: 422, message: ['One or more stations are invalid.'] });
    }

    const dupFields = await findDuplicateClient(fields, fields.client_id);
    if (dupFields.length) return duplicateResponse(resp, dupFields);

    const updates = {
        client_name: fields.client_name,
        client_email: fields.client_email,
        country_code: fields.country_code,
        mobile_number: fields.mobile_number,
    };
    if (!isBlank(fields.password)) {
        updates.password = await bcrypt.hash(fields.password, 10);
    }

    const connection = await startTransaction();
    try {
        await updateRecord(CLIENT_TABLE, updates, ['client_id'], [fields.client_id], connection);
        await replaceClientStations(connection, fields.client_id, fields.station_ids);
        await commitTransaction(connection);
        return resp.json({ status: 1, code: 200, message: ['Client updated successfully!'] });
    } catch (error) {
        await rollbackTransaction(connection);
        console.error('partnerClientEdit:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export async function findActiveClientByEmail(email) {
    const client = await queryDB(
        `SELECT id, client_id, client_name, client_email, country_code, mobile_number, password, status
         FROM ${CLIENT_TABLE}
         WHERE client_email = ? AND status = 1
         LIMIT 1`,
        [email]
    );
    if (!client) return null;
    client.stations = await loadClientStations(client.client_id);
    client.station_ids = client.stations.map((station) => station.station_id);
    return client;
}
