import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import db from '../../config/db.js';
import { formatDateTimeInQuery, mergeParam, asyncHandler } from '../../utils.js';
import validateFields from '../../validation.js';
import { assertStationScope } from '../../middleware/partnerStation/authenticationMiddleware.js';
import { enrichPartnerStationRecord } from '../admin/PartnerChargerController.js';
import { findActiveClientByEmail } from '../admin/PartnerChargerClientController.js';
import { scopedStationIds, denyStationScope, sqlInPlaceholders } from './clientScope.js';

const DASHBOARD_COUNT_CARD_META = [
    { key: 'total_chargers', label: 'Total Chargers' },
    { key: 'available_chargers', label: 'Available Chargers' },
    { key: 'connection_pending', label: 'Connection Pending' },
    { key: 'faulty_chargers', label: 'Faulty Chargers' },
];

const dashboardCount = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

dotenv.config();

export const login = async (req, resp) => {
    const { email, password } = req.body;

    try {
        const { isValid, errors } = validateFields(req.body, {
            email: ['required'],
            password: ['required'],
        });
        if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

        const client = await findActiveClientByEmail(email);
        if (client) {
            const isMatch = await bcrypt.compare(password, client.password);
            if (!isMatch) {
                return resp.status(200).json({ status: 0, code: 200, message: 'Invalid password' });
            }
            if (!client.station_ids?.length) {
                return resp.status(200).json({
                    status: 0,
                    code: 200,
                    message: 'No stations are assigned to this client.',
                });
            }

            const first = client.stations[0];
            const token = jwt.sign(
                {
                    id: client.id,
                    client_id: client.client_id,
                    station_ids: client.station_ids,
                    email: client.client_email,
                    role: 'partner_client',
                },
                process.env.JWT_SECRET,
                { expiresIn: '1h' }
            );

            resp.cookie('partnerStationAuthToken', token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                sameSite: 'None',
                maxAge: 3600000,
            });

            return resp.status(200).json({
                status: 1,
                code: 200,
                message: 'Login successful',
                userDetails: {
                    id: client.id,
                    client_id: client.client_id,
                    client_name: client.client_name,
                    station_id: first.station_id,
                    station_name: first.station_name,
                    station_ids: client.station_ids,
                    stations: client.stations,
                    email: client.client_email,
                    contact_number: client.mobile_number,
                    country_code: client.country_code,
                },
                Token: process.env.CUSTOM_TOKEN,
            });
        }

        return resp.status(200).json({ status: 0, code: 200, message: 'Invalid email' });
    } catch (error) {
        console.error('Station master login error:', error);
        return resp.status(500).json({
            status: 0,
            code: 500,
            message: 'Login failed',
            userDetails: {},
            Token: '',
        });
    }
};

export const logout = async (req, resp) => {
    const { email } = req.body;
    if (!email) {
        return resp.json({ status: 0, message: 'Email is required.' });
    }

    try {
        const client = await findActiveClientByEmail(email);
        if (!client) {
            return resp.json({ status: 0, message: 'Client not found.' });
        }

        resp.clearCookie('partnerStationAuthToken');
        return resp.json({ status: 1, message: 'Logged out successfully.' });
    } catch (error) {
        console.error('Station master logout error:', error);
        return resp.json({ status: 0, message: 'Logout failed.' });
    }
};

export const stationDetails = asyncHandler(async (req, resp) => {
    const { station_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), { station_id: ['required'] });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });
    if (!assertStationScope(req, station_id, resp)) return;

    const [rows] = await db.execute(`
        SELECT
            station_id, station_name, station_type, emirates, address, latitude, longitude,
            country_code, invested_by, invested_by_name, remarks, agreement_document,
            plusx_revenue_share, customer_revenue_share,
            operated_by, amenities, description, available_for,
            parking_free, parking_fee_per_hour,
            operating_hours, station_status, show_on_public_list,
            (SELECT COUNT(*) FROM partner_chargers WHERE station_id = ? AND status = 1) AS charger_count,
            (SELECT COUNT(*) FROM partner_chargers WHERE station_id = ? AND status = 1 AND charger_status = 'Available') AS available_chargers,
            ${formatDateTimeInQuery(['created_at', 'updated_at'])}
        FROM partner_charging_stations
        WHERE station_id = ? AND status = 1
        LIMIT 1
    `, [station_id, station_id, station_id]);

    if (rows.length === 0) {
        return resp.json({ status: 0, code: 404, message: 'Station not found.' });
    }

    return resp.json({
        status: 1,
        code: 200,
        message: ['Station details fetched successfully!'],
        data: enrichPartnerStationRecord(rows[0]),
    });
});

/** Station master dashboard — charger counts + map pin for the logged-in station. */
export const clientStationList = asyncHandler(async (req, resp) => {
    const clientIds = (req.stationClient?.station_ids || []).map((id) => String(id));
    const ids = clientIds.length
        ? clientIds
        : (scopedStationIds(req, mergeParam(req).station_id).ids || []);
    if (!ids.length) {
        return resp.json({
            status: 1,
            code: 200,
            message: ['Station list fetched successfully!'],
            data: [],
            total: 0,
            total_page: 1,
        });
    }

    const [rows] = await db.execute(`
        SELECT
            ps.station_id, ps.station_name, ps.station_type, ps.emirates AS city,
            ps.invested_by, ps.station_status, ps.station_status AS status,
            (SELECT COUNT(*) FROM partner_chargers AS pc
                WHERE pc.station_id = ps.station_id AND pc.status = 1) AS charger_count,
            (SELECT COUNT(*) FROM partner_chargers AS pc
                WHERE pc.station_id = ps.station_id AND pc.status = 1) AS chargers
        FROM partner_charging_stations AS ps
        WHERE ps.status = 1 AND ps.station_id IN (${sqlInPlaceholders(ids)})
        ORDER BY ps.station_name ASC
    `, ids);

    return resp.json({
        status: 1,
        code: 200,
        message: ['Station list fetched successfully!'],
        data: rows,
        total: rows.length,
        total_page: 1,
    });
});

export const getDashboardData = asyncHandler(async (req, resp) => {
    const { station_id } = mergeParam(req);
    const scope = scopedStationIds(req, station_id);
    if (scope.mode === 'denied') return denyStationScope(resp);
    const ids = scope.ids || [];
    if (!ids.length) {
        return resp.json({ status: 0, code: 404, message: 'Station not found.' });
    }
    const placeholders = sqlInPlaceholders(ids);

    const [countRows] = await db.execute(`
        SELECT
            COUNT(*) AS total_chargers,
            COALESCE(SUM(charger_status = 'Available'), 0) AS available_chargers,
            COALESCE(SUM(charger_status = 'Connection Pending'), 0) AS connection_pending,
            COALESCE(SUM(charger_status = 'Faulty'), 0) AS faulty_chargers
        FROM partner_chargers
        WHERE station_id IN (${placeholders}) AND status = 1
    `, ids);

    const [stationRows] = await db.execute(`
        SELECT
            ps.station_id, ps.station_name, ps.emirates, ps.station_status,
            ps.latitude, ps.longitude,
            (SELECT COUNT(*) FROM partner_chargers AS pc
                WHERE pc.station_id = ps.station_id AND pc.status = 1) AS charger_count
        FROM partner_charging_stations AS ps
        WHERE ps.station_id IN (${placeholders}) AND ps.status = 1
    `, ids);

    if (!stationRows.length) {
        return resp.json({ status: 0, code: 404, message: 'Station not found.' });
    }

    const raw = countRows[0] || {};
    const counts = {
        total_chargers: dashboardCount(raw.total_chargers),
        available_chargers: dashboardCount(raw.available_chargers),
        connection_pending: dashboardCount(raw.connection_pending),
        faulty_chargers: dashboardCount(raw.faulty_chargers),
    };

    const count_cards = DASHBOARD_COUNT_CARD_META.map(({ key, label }) => ({
        key,
        label,
        count: counts[key],
    }));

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
                charger_count: dashboardCount(row.charger_count),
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
            count_cards,
            stations,
        },
    });
});