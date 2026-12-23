import { mergeParam, asyncHandler } from '../../utils.js';
import validateFields from '../../validation.js';
import { queryDB, insertRecord, updateRecord } from '../../dbUtils.js';
import { tryCatchErrorHandler } from '../../middleware/errorHandler.js';
import { resolveSessionEnergyKwh } from './PartnerChargerSessionController.js';
import {
    SESSION_TABLE,
    buildCustomerDataSnapshot,
    computeSessionExtraMinutes,
    computeSessionExtraKwh,
    computeSessionAmounts,
    resolvePerKwhChargeAed,
    loadCustomerForStation,
} from './partnerChargerBilling.js';

async function generateNextPartnerChargingBookingId() {
    const row = await queryDB(
        `SELECT MAX(CAST(SUBSTRING(booking_id, 4) AS UNSIGNED)) AS max_num
         FROM ${SESSION_TABLE}
         WHERE booking_id REGEXP '^PCH[0-9]+$'`
    );
    const next = (Number(row?.max_num) || 0) + 1;
    return `PCH${String(next).padStart(4, '0')}`;
}

/**
 * Materialize one completed IoT session into partner_charger_charging_session for billing.
 */
export const partnerChargingSessionSyncFromIot = asyncHandler(async (req, resp) => {
    try {
        const { station_id, customer_id, charger_id, session_id } = mergeParam(req);
        const { isValid, errors } = validateFields(mergeParam(req), {
            station_id: ['required'],
            customer_id: ['required'],
            charger_id: ['required'],
            session_id: ['required'],
        });
        if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

        const customer = await loadCustomerForStation(customer_id, station_id);
        if (!customer) {
            return resp.json({ status: 0, code: 404, message: ['Customer not found for this station.'] });
        }

        const mapped = await queryDB(
            `SELECT charger_id FROM partner_customer_charger_map
             WHERE customer_id = ? AND charger_id = ? LIMIT 1`,
            [customer_id, charger_id]
        );
        if (!mapped) {
            return resp.json({
                status: 0,
                code: 422,
                message: ['Charger is not assigned to this customer.'],
            });
        }

        const summary = await queryDB(
            `SELECT
                MIN(sh.created_at) AS start_time_raw,
                MAX(sh.created_at) AS end_time_raw,
                TIMESTAMPDIFF(SECOND, MIN(sh.created_at), MAX(sh.created_at)) AS duration_seconds,
                (
                    SELECT sh2.status FROM partner_charger_session_history AS sh2
                    WHERE sh2.charger_id = sh.charger_id AND sh2.session_id = sh.session_id
                    ORDER BY sh2.id DESC LIMIT 1
                ) AS latest_status
             FROM partner_charger_session_history AS sh
             WHERE sh.charger_id = ? AND sh.session_id = ?
             GROUP BY sh.charger_id, sh.session_id`,
            [charger_id, session_id]
        );
        if (!summary) {
            return resp.json({ status: 0, code: 404, message: ['IoT session not found.'] });
        }

        const latestStatus = String(summary.latest_status || '').toLowerCase();
        if (latestStatus !== 'completed') {
            return resp.json({
                status: 0,
                code: 422,
                message: ['Only completed IoT sessions can be synced for billing.'],
            });
        }

        const existing = await queryDB(
            `SELECT booking_id, id FROM ${SESSION_TABLE}
             WHERE charger_id = ? AND source_session_id = ?
             LIMIT 1`,
            [charger_id, session_id]
        );

        const charger = await queryDB(
            `SELECT charging_type, unit_price FROM partner_chargers
             WHERE charger_id = ? AND status = 1 LIMIT 1`,
            [charger_id]
        );

        const per_kwh = await resolvePerKwhChargeAed(customer_id);
        const total_consumption = (await resolveSessionEnergyKwh(
            charger_id,
            summary.start_time_raw,
            summary.end_time_raw
        )) || 0;

        const durationMinutes = Math.max(Math.ceil((Number(summary.duration_seconds) || 0) / 60), 0);
        const extra_minutes = computeSessionExtraMinutes(durationMinutes, customer);
        const extra_kwh = computeSessionExtraKwh(total_consumption, customer);
        const { energy_amount, extra_amount, subtotal } = computeSessionAmounts({
            total_consumption,
            extra_minutes,
            charging_type: charger?.charging_type,
            unit_price: charger?.unit_price ?? per_kwh,
            extra_charge_per_min_aed: customer.extra_charge_per_min_aed,
        });

        const customer_data = {
            ...buildCustomerDataSnapshot(customer, per_kwh, customer.station_name),
            extra_kwh,
        };
        const rider_id = customer.rider_id || '';

        if (!rider_id) {
            return resp.json({
                status: 0,
                code: 422,
                message: ['Customer has no linked rider_id; complete customer profile for app login first.'],
            });
        }

        const payload = {
            total_consumption,
            total_duration: durationMinutes,
            extra_minutes,
            start_time: summary.start_time_raw,
            end_time: summary.end_time_raw,
            energy_amount,
            extra_amount,
            subtotal,
            status: 'C',
            customer_data: JSON.stringify(customer_data),
        };

        if (existing) {
            await updateRecord(SESSION_TABLE, payload, ['id'], [existing.id]);
            return resp.json({
                status: 1,
                code: 200,
                message: ['Charging session updated for billing.'],
                data: { booking_id: existing.booking_id },
            });
        }

        const booking_id = await generateNextPartnerChargingBookingId();
        const insert = await insertRecord(
            SESSION_TABLE,
            [
                'booking_id', 'source_session_id', 'rider_id', 'customer_id', 'charger_id', 'connector_id',
                'total_consumption', 'total_duration', 'extra_minutes',
                'start_time', 'end_time', 'start_kwh', 'end_kwh',
                'customer_data', 'energy_amount', 'extra_amount', 'subtotal', 'status',
            ],
            [
                booking_id,
                String(session_id),
                rider_id,
                customer_id,
                charger_id,
                1,
                total_consumption,
                durationMinutes,
                extra_minutes,
                summary.start_time_raw,
                summary.end_time_raw,
                0,
                total_consumption,
                JSON.stringify(customer_data),
                energy_amount,
                extra_amount,
                subtotal,
                'C',
            ]
        );

        if (!insert.affectedRows) {
            return resp.json({ status: 0, code: 500, message: ['Failed to sync session.'] });
        }

        return resp.json({
            status: 1,
            code: 200,
            message: ['Charging session synced for billing.'],
            data: { booking_id },
        });
    } catch (error) {
        console.error('partnerChargingSessionSyncFromIot:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});