import dotenv from 'dotenv';
import { findActiveClientByEmail } from '../../controller/admin/PartnerChargerClientController.js';
import { scopedStationIds, denyStationScope } from '../../controller/partnerStation/clientScope.js';

dotenv.config();

/**
 * CSMS auth for protected /partner routes.
 * Expects: accesstoken header (CUSTOM_TOKEN) and email in body.
 * A client may access every station in partner_client_station_map.
 */
export const authenticateStationMaster = async (req, resp, next) => {
    const email = req.body.email;
    const token = req.headers.accesstoken;

    if (!token) {
        return resp.json({ status: 401, message: 'Access token is missing' });
    }

    if (token !== process.env.CUSTOM_TOKEN) {
        return resp.status(403).json({ status: 403, message: 'Unauthorized access' });
    }

    if (!email) {
        return resp.json({ status: 422, message: 'email is required' });
    }

    try {
        const client = await findActiveClientByEmail(email);
        if (client) {
            const station_ids = client.station_ids || [];
            req.stationClient = {
                id: client.id,
                client_id: client.client_id,
                client_name: client.client_name,
                email: client.client_email,
                station_ids,
            };
            req.stationMaster = {
                id: client.id,
                email: client.client_email,
                station_id: station_ids[0] || null,
                station_ids,
                client_id: client.client_id,
            };
            const requested = String(req.body.station_id ?? '').trim();
            if (requested && !station_ids.includes(requested)) {
                return resp.json({ status: 0, code: 403, message: 'Unauthorized access to this station.' });
            }
            return next();
        }

        return resp.json({ status: 403, message: 'Unauthorized access or invalid client' });
    } catch (error) {
        console.error('CSMS authentication error:', error);
        return resp.json({ status: 500, message: 'Internal server error' });
    }
};

export const assertStationScope = (req, station_id, resp) => {
    const scope = scopedStationIds(req, station_id);
    if (scope.mode === 'denied') {
        denyStationScope(resp);
        return false;
    }
    return true;
};

export { scopedStationIds, denyStationScope };
