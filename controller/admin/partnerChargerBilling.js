import moment from 'moment';
import db from '../../config/db.js';
import { queryDB } from '../../dbUtils.js';

export const SESSION_TABLE = 'partner_charger_charging_session';
export const INVOICE_TABLE = 'partner_charger_invoice';

/** Same month window as community scan-charger invoices (UTC+4 alignment). */
export const resolveBillingMonthRange = (invoiceMonth) => {
    const date = moment(invoiceMonth, 'YYYY-MM-DD');
    if (!date.isValid()) return null;
    return {
        billing_month: `${date.format('MMMM')} - ${date.format('YYYY')}`,
        startDate: date.clone().startOf('month').subtract(4, 'hours').format('YYYY-MM-DD HH:mm:ss'),
        endDate: date.clone().endOf('month').subtract(4, 'hours').format('YYYY-MM-DD HH:mm:ss'),
    };
};

export const loadCustomerForStation = async (customer_id, station_id) => queryDB(
    `SELECT c.customer_id, c.rider_id, c.customer_name, c.mobile_number, c.email, c.address,
            c.station_id, ps.station_name,
            c.monthly_session_allocation, c.allocated_time_minutes,
            c.kwh_allocation_per_month, c.session_time_limit, c.session_kwh_limit,
            c.extra_charge_per_min_aed
     FROM partner_charger_customers AS c
     INNER JOIN partner_charging_stations AS ps
        ON ps.station_id = c.station_id AND ps.status = 1
     WHERE c.customer_id = ? AND c.station_id = ? AND c.status = 1
     LIMIT 1`,
    [customer_id, station_id]
);

/** Effective AED/kWh: max unit_price among mapped Paid chargers; 0 if none. */
export const resolvePerKwhChargeAed = async (customer_id) => {
    const row = await queryDB(
        `SELECT MAX(pc.unit_price) AS per_kwh
         FROM partner_customer_charger_map AS m
         INNER JOIN partner_chargers AS pc
            ON pc.charger_id = m.charger_id AND pc.status = 1
         WHERE m.customer_id = ?
           AND pc.charging_type = 'Paid'
           AND pc.unit_price IS NOT NULL`,
        [customer_id]
    );
    const perKwh = Number(row?.per_kwh);
    return Number.isFinite(perKwh) && perKwh > 0 ? perKwh : 0;
};

export const buildCustomerDataSnapshot = (customer, per_kwh_charge, station_name) => ({
    customer_id: customer.customer_id,
    customer_name: customer.customer_name,
    mobile_number: customer.mobile_number,
    email: customer.email || '',
    address: customer.address || '',
    station_id: customer.station_id,
    station_name: station_name || customer.station_name,
    monthly_session_allocation: customer.monthly_session_allocation,
    allocated_time_minutes: customer.allocated_time_minutes,
    kwh_allocation_per_month: Number(customer.kwh_allocation_per_month),
    session_time_limit: Number(customer.session_time_limit) || 0,
    session_kwh_limit: Number(customer.session_kwh_limit) || 0,
    extra_charge_per_min_aed: Number(customer.extra_charge_per_min_aed),
    per_kwh_charge: per_kwh_charge,
});

/**
 * Overtime minutes for one session.
 * Uses Per Session Time Limit when set; otherwise falls back to the monthly
 * allocated time divided by the monthly session allocation.
 */
export const computeSessionExtraMinutes = (durationMinutes, customer) => {
    const duration = Math.max(Number(durationMinutes) || 0, 0);
    const sessionLimit = Math.max(Number(customer.session_time_limit) || 0, 0);
    if (sessionLimit) return Math.max(0, Math.ceil(duration - sessionLimit));

    const sessionsAlloc = Math.max(Number(customer.monthly_session_allocation) || 0, 0);
    const totalAllocMin = Math.max(Number(customer.allocated_time_minutes) || 0, 0);
    if (!sessionsAlloc || !totalAllocMin) return 0;
    const perSessionAllowance = totalAllocMin / sessionsAlloc;
    return Math.max(0, Math.ceil(duration - perSessionAllowance));
};

/** Energy above the customer's Per Session KWh Limit. */
export const computeSessionExtraKwh = (totalConsumption, customer) => {
    const kwh = Math.max(Number(totalConsumption) || 0, 0);
    const sessionLimit = Math.max(Number(customer.session_kwh_limit) || 0, 0);
    if (!sessionLimit) return 0;
    return Math.max(0, Math.round((kwh - sessionLimit) * 1000) / 1000);
};

export const computeSessionAmounts = ({
    total_consumption,
    extra_minutes,
    charging_type,
    unit_price,
    extra_charge_per_min_aed,
}) => {
    const kwh = Number(total_consumption) || 0;
    const extraMin = Math.max(Number(extra_minutes) || 0, 0);
    const isPaid = String(charging_type || '').toLowerCase() === 'paid';
    const rate = isPaid ? Number(unit_price) || 0 : 0;
    const extraRate = Number(extra_charge_per_min_aed) || 0;
    const energy_amount = Math.round(kwh * rate * 10000) / 10000;
    const extra_amount = Math.round(extraMin * extraRate * 10000) / 10000;
    const subtotal = Math.round((energy_amount + extra_amount) * 10000) / 10000;
    return { energy_amount, extra_amount, subtotal };
};

export const aggregateCompletedSessions = async (customer_id, startDate, endDate) => {
    const [rows] = await db.execute(
        `SELECT
            COUNT(*) AS total_session,
            COALESCE(SUM(total_consumption), 0) AS total_consumption,
            COALESCE(SUM(extra_minutes), 0) AS over_time_min,
            COALESCE(SUM(energy_amount), 0) AS sum_energy_amount,
            COALESCE(SUM(extra_amount), 0) AS sum_extra_amount
         FROM ${SESSION_TABLE}
         WHERE customer_id = ?
           AND status = 'C'
           AND created_at >= ?
           AND created_at <= ?`,
        [customer_id, startDate, endDate]
    );
    const agg = rows[0] || {};
    return {
        total_session: Number(agg.total_session) || 0,
        total_consumption: Number(agg.total_consumption) || 0,
        over_time_min: Number(agg.over_time_min) || 0,
        sum_energy_amount: Number(agg.sum_energy_amount) || 0,
        sum_extra_amount: Number(agg.sum_extra_amount) || 0,
    };
};

export const buildMonthlyInvoiceTotals = async ({
    customer,
    invoice_month,
    per_kwh_override = null,
}) => {
    const range = resolveBillingMonthRange(invoice_month);
    if (!range) return { error: 'Invalid invoice_month.' };

    const per_kwh_charge = per_kwh_override != null
        ? Number(per_kwh_override)
        : await resolvePerKwhChargeAed(customer.customer_id);

    const agg = await aggregateCompletedSessions(
        customer.customer_id,
        range.startDate,
        range.endDate
    );

    const extra_charge_per_min = Number(customer.extra_charge_per_min_aed) || 0;

    let energy_price_total;
    let extra_charge_total;
    if (agg.sum_energy_amount > 0 || agg.sum_extra_amount > 0) {
        energy_price_total = agg.sum_energy_amount;
        extra_charge_total = agg.sum_extra_amount;
    } else {
        energy_price_total = per_kwh_charge * agg.total_consumption;
        extra_charge_total = extra_charge_per_min * agg.over_time_min;
    }

    energy_price_total = Math.round(energy_price_total * 100) / 100;
    extra_charge_total = Math.round(extra_charge_total * 100) / 100;

    const subtotal = Math.round((energy_price_total + extra_charge_total) * 100) / 100;
    const vat = Math.round((subtotal * 5) / 100 * 100) / 100;
    const total_amount = Math.round((subtotal + vat) * 100) / 100;

    return {
        ...range,
        per_kwh_charge,
        extra_charge_per_min,
        ...agg,
        energy_price_total,
        extra_charge_total,
        subtotal,
        vat,
        total_amount,
        kwh_allocation_per_month: Number(customer.kwh_allocation_per_month) || 0,
        allocated_time_minutes: Number(customer.allocated_time_minutes) || 0,
        session_time_limit: Number(customer.session_time_limit) || 0,
        session_kwh_limit: Number(customer.session_kwh_limit) || 0,
    };
};

export const listSessionsForCustomerMonth = async (customer_id, startDate, endDate) => {
    const [rows] = await db.execute(
        `SELECT booking_id, charger_id, total_consumption, total_duration, extra_minutes,
                energy_amount, extra_amount, subtotal, start_time, end_time, status, created_at
         FROM ${SESSION_TABLE}
         WHERE customer_id = ?
           AND status = 'C'
           AND created_at >= ?
           AND created_at <= ?
         ORDER BY created_at DESC`,
        [customer_id, startDate, endDate]
    );
    return rows;
};