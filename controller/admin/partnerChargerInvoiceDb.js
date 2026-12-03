import db from '../../config/db.js';
import moment from 'moment';

let invoiceColumnsCache = null;

export async function getPartnerInvoiceTableColumns() {
    if (invoiceColumnsCache) return invoiceColumnsCache;
    const [rows] = await db.execute(
        `SELECT COLUMN_NAME AS name
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'partner_charger_invoice'`
    );
    invoiceColumnsCache = new Set(rows.map((r) => r.name));
    return invoiceColumnsCache;
}

export function monthlyBookingId(customer_id, invoice_month) {
    const ym = moment(invoice_month, 'YYYY-MM-DD').format('YYYYMM');
    return `MBILL-${customer_id}-${ym}`;
}

/** SELECT fragments mapped to deployed column names (API keeps per_kwh_charge / energy_price_total aliases). */
export async function partnerInvoiceListColumns(formatDateTimeInQuery) {
    const cols = await getPartnerInvoiceTableColumns();
    const kwhAlloc = cols.has('kwh_allocation_per_month')
        ? 'kwh_allocation_per_month AS kwh_allocated'
        : cols.has('kwh_allocated')
            ? 'kwh_allocated'
            : '0 AS kwh_allocated';
    const perKwh = cols.has('per_kwh_charge') ? 'per_kwh_charge' : 'unit_price AS per_kwh_charge';
    const energyTotal = cols.has('energy_price_total')
        ? 'energy_price_total'
        : 'energy_amount AS energy_price_total';
    const billingMonth = cols.has('billing_month') ? 'billing_month' : "'' AS billing_month";

    return `invoice_id, customer_id, customer_name, station_id, station_name,
        ${kwhAlloc}, total_consumption, ${perKwh},
        ${energyTotal}, extra_charge_total, total_amount,
        ${billingMonth}, ${formatDateTimeInQuery(['created_at'])},
        CASE WHEN invoice_status = 1 THEN 'Paid' ELSE 'Pending' END AS invoice_status`;
}

export async function partnerInvoiceDetailSelect(formatDateTimeInQuery) {
    const cols = await getPartnerInvoiceTableColumns();
    const kwhAlloc = cols.has('kwh_allocation_per_month')
        ? 'kwh_allocation_per_month AS kwh_allocated'
        : cols.has('kwh_allocated')
            ? 'kwh_allocated'
            : '0 AS kwh_allocated';
    const perKwh = cols.has('per_kwh_charge') ? 'per_kwh_charge' : 'unit_price AS per_kwh_charge';
    const energyTotal = cols.has('energy_price_total')
        ? 'energy_price_total'
        : 'energy_amount AS energy_price_total';
    const billingMonth = cols.has('billing_month') ? 'billing_month' : "'' AS billing_month";
    const mobile = cols.has('mobile_number') ? 'mobile_number' : "'' AS mobile_number";
    const address = cols.has('customer_address') ? 'customer_address' : "'' AS customer_address";
    const noSession = cols.has('no_of_session') ? 'no_of_session' : '0 AS no_of_session';

    return `invoice_id, customer_id, customer_name, customer_email, ${address}, ${mobile},
        ${billingMonth}, station_id, station_name,
        total_consumption, ${kwhAlloc}, ${perKwh},
        ${energyTotal}, over_time_min, extra_charge_per_min, extra_charge_total,
        ${noSession}, subtotal, vat, total_amount,
        ${formatDateTimeInQuery(['created_at'])},
        CASE WHEN invoice_status = 1 THEN 'Paid' ELSE 'Pending' END AS invoice_status`;
}

export async function buildPartnerInvoiceInsert(customer, totals, invoice_month) {
    const cols = await getPartnerInvoiceTableColumns();
    const columns = [];
    const values = [];

    const push = (col, val) => {
        if (cols.has(col)) {
            columns.push(col);
            values.push(val);
        }
    };

    push('invoice_id', 'invoice_id');
    push('rider_id', customer.rider_id || 'NA');
    push('customer_id', customer.customer_id);
    push('booking_id', monthlyBookingId(customer.customer_id, invoice_month));
    push('customer_name', customer.customer_name);
    push('customer_email', customer.email || null);
    push('customer_address', customer.address || null);
    push('mobile_number', customer.mobile_number);
    push('station_id', customer.station_id);
    push('station_name', customer.station_name);
    push('billing_month', totals.billing_month);
    push('no_of_session', totals.total_session);
    push('charging_type', totals.per_kwh_charge > 0 ? 'Paid' : 'Free');
    push('total_consumption', totals.total_consumption);

    if (cols.has('kwh_allocation_per_month')) {
        push('kwh_allocation_per_month', totals.kwh_allocation_per_month);
    }
    if (cols.has('kwh_allocated')) {
        push('kwh_allocated', totals.kwh_allocation_per_month);
    }

    if (cols.has('per_kwh_charge')) {
        push('per_kwh_charge', totals.per_kwh_charge);
    }
    if (cols.has('unit_price')) {
        push('unit_price', totals.per_kwh_charge);
    }

    if (cols.has('energy_price_total')) {
        push('energy_price_total', totals.energy_price_total);
    }
    if (cols.has('energy_amount')) {
        push('energy_amount', totals.energy_price_total);
    }

    push('over_time_min', totals.over_time_min);
    push('extra_charge_per_min', totals.extra_charge_per_min);
    push('extra_charge_total', totals.extra_charge_total);
    push('subtotal', totals.subtotal);
    push('vat', totals.vat);
    push('total_amount', totals.total_amount);
    push('invoice_status', 0);

    return { columns, values };
}

export async function canFilterByBillingMonth() {
    const cols = await getPartnerInvoiceTableColumns();
    return cols.has('billing_month');
}