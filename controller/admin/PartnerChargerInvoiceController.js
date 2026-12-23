import moment from 'moment';
import db from '../../config/db.js';
import { mergeParam, formatDateTimeInQuery, asyncHandler } from '../../utils.js';
import validateFields from '../../validation.js';
import { queryDB, getPaginatedData, insertRecord, updateRecord } from '../../dbUtils.js';
import { tryCatchErrorHandler } from '../../middleware/errorHandler.js';
import {
    INVOICE_TABLE,
    loadCustomerForStation,
    resolveBillingMonthRange,
    buildMonthlyInvoiceTotals,
    listSessionsForCustomerMonth,
} from './partnerChargerBilling.js';
import {
    buildPartnerInvoiceInsert,
    canFilterByBillingMonth,
    getPartnerInvoiceTableColumns,
    partnerInvoiceDetailSelect,
    partnerInvoiceListColumns,
} from './partnerChargerInvoiceDb.js';
import { scopedStationIds, denyStationScope, emptyPagedList } from '../partnerStation/clientScope.js';

export const partnerCustomerSearch = asyncHandler(async (req, resp) => {
    const { search, station_id } = mergeParam(req);
    const { isValid, errors } = validateFields(mergeParam(req), {
        search: ['required'],
        station_id: ['required'],
    });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const like = `%${String(search).trim()}%`;
    const [list] = await db.execute(
        `SELECT customer_id, customer_name, mobile_number, country_code
         FROM partner_charger_customers
         WHERE station_id = ? AND status = 1
           AND (customer_id LIKE ? OR customer_name LIKE ? OR mobile_number LIKE ?)
         ORDER BY customer_name ASC
         LIMIT 25`,
        [station_id, like, like, like]
    );

    return resp.json({
        status: 1,
        code: 200,
        message: ['Customers fetched successfully!'],
        data: list,
    });
});

export const getPartnerInvoiceData = asyncHandler(async (req, resp) => {
    const body = mergeParam(req);
    const { station_id, customer_id, invoice_month } = body;
    const customer_mobile = body.customer_mobile ?? body.mobile_number;

    const rules = {
        station_id: ['required'],
        invoice_month: ['required'],
    };
    if (!customer_id && !customer_mobile) {
        rules.customer_id = ['required'];
    }
    const { isValid, errors } = validateFields(body, rules);
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    let customer;
    if (customer_id) {
        customer = await loadCustomerForStation(customer_id, station_id);
    } else {
        customer = await queryDB(
            `SELECT c.customer_id, c.rider_id, c.customer_name, c.mobile_number, c.email, c.address,
                    c.station_id, ps.station_name,
                    c.monthly_session_allocation, c.allocated_time_minutes,
                    c.kwh_allocation_per_month, c.session_time_limit, c.session_kwh_limit,
                    c.extra_charge_per_min_aed
             FROM partner_charger_customers AS c
             INNER JOIN partner_charging_stations AS ps
                ON ps.station_id = c.station_id AND ps.status = 1
             WHERE c.mobile_number = ? AND c.station_id = ? AND c.status = 1
             LIMIT 1`,
            [customer_mobile, station_id]
        );
    }
    if (!customer) {
        return resp.json({ status: 0, code: 404, message: ['Customer not found for this station.'] });
    }

    const totals = await buildMonthlyInvoiceTotals({ customer, invoice_month });
    if (totals.error) {
        return resp.json({ status: 0, code: 422, message: [totals.error] });
    }

    const returnObj = {
        customer_id: customer.customer_id,
        customer_name: customer.customer_name,
        customer_email: customer.email,
        customer_address: customer.address,
        mobile_number: customer.mobile_number,
        station_id: customer.station_id,
        station_name: customer.station_name,
        billing_month: totals.billing_month,
        total_consumption: totals.total_consumption.toFixed(4),
        kwh_allocation_per_month: totals.kwh_allocation_per_month,
        monthly_session_allocation: Number(customer.monthly_session_allocation) || 0,
        allocated_time_minutes: totals.allocated_time_minutes,
        per_kwh_charge: totals.per_kwh_charge,
        energy_price: totals.energy_price_total.toFixed(2),
        over_time_min: totals.over_time_min,
        extra_charge_per_min: totals.extra_charge_per_min,
        extra_charge: totals.extra_charge_total.toFixed(2),
        no_of_session: totals.total_session,
        subtotal: totals.subtotal.toFixed(2),
        vat: totals.vat.toFixed(2),
        total_amount: totals.total_amount.toFixed(2),
    };

    return resp.json({
        status: 1,
        code: 200,
        message: ['Invoice details fetched successfully!'],
        data: returnObj,
    });
});

export const createPartnerChargeInvoice = asyncHandler(async (req, resp) => {
    try {
        const body = mergeParam(req);
        const { station_id, customer_id, invoice_month } = body;
        const customer_mobile = body.customer_mobile ?? body.mobile_number;

        const rules = {
            station_id: ['required'],
            invoice_month: ['required'],
        };
        if (!customer_id && !customer_mobile) {
            rules.customer_id = ['required'];
        }
        const { isValid, errors } = validateFields(body, rules);
        if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

        let customer;
        if (customer_id) {
            customer = await loadCustomerForStation(customer_id, station_id);
        } else {
            customer = await queryDB(
                `SELECT c.customer_id, c.rider_id, c.customer_name, c.mobile_number, c.email, c.address,
                        c.station_id, ps.station_name,
                        c.monthly_session_allocation, c.allocated_time_minutes,
                        c.kwh_allocation_per_month, c.session_time_limit, c.session_kwh_limit,
                        c.extra_charge_per_min_aed
                 FROM partner_charger_customers AS c
                 INNER JOIN partner_charging_stations AS ps
                    ON ps.station_id = c.station_id AND ps.status = 1
                 WHERE c.mobile_number = ? AND c.station_id = ? AND c.status = 1
                 LIMIT 1`,
                [customer_mobile, station_id]
            );
        }
        if (!customer) {
            return resp.json({ status: 0, code: 404, message: ['Customer not found for this station.'] });
        }

        const totals = await buildMonthlyInvoiceTotals({ customer, invoice_month });
        if (totals.error) {
            return resp.json({ status: 0, code: 422, message: [totals.error] });
        }

        if (totals.total_session === 0) {
            return resp.json({
                status: 0,
                code: 404,
                message: ['No completed session found for selected month.'],
            });
        }

        if (await canFilterByBillingMonth()) {
            const existing = await queryDB(
                `SELECT id FROM ${INVOICE_TABLE}
                 WHERE customer_id = ? AND station_id = ? AND billing_month = ?
                 LIMIT 1`,
                [customer.customer_id, customer.station_id, totals.billing_month]
            );
            if (existing) {
                return resp.json({
                    status: 0,
                    message: ['Already created invoice for this month.'],
                });
            }
        }

        const { columns, values } = await buildPartnerInvoiceInsert(customer, totals, invoice_month);
        const insert = await insertRecord(INVOICE_TABLE, columns, values);

        if (insert.affectedRows === 0) {
            return resp.json({
                status: 0,
                message: ['Failed to add invoice. Please try again after some time.'],
            });
        }

        const invoice_id = `PINV${String(insert.insertId).padStart(4, '0')}`;
        await updateRecord(INVOICE_TABLE, { invoice_id }, ['id'], [insert.insertId]);

        return resp.json({ status: 1, message: ['Invoice created successfully!'], data: { invoice_id } });
    } catch (error) {
        console.error('createPartnerChargeInvoice:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const partnerChargeInvoiceList = asyncHandler(async (req, resp) => {
    try {
        const {
            station_id = '',
            customer_id = '',
            customer_mobile = '',
            page_no = 1,
            search_text = '',
            start_date = '',
            end_date = '',
        } = mergeParam(req);

        const whereFields = [];
        const whereValues = [];
        const whereOperators = [];

        if (req.stationClient) {
            const scope = scopedStationIds(req, station_id);
            if (scope.mode === 'denied') return denyStationScope(resp);
            if (scope.mode === 'empty') return emptyPagedList(resp, 'Invoice list fetched successfully!');
            if (scope.ids?.length === 1) {
                whereFields.push('station_id');
                whereValues.push(scope.ids[0]);
                whereOperators.push('=');
            } else if (scope.ids?.length > 1) {
                whereFields.push('station_id');
                whereValues.push(scope.ids);
                whereOperators.push('IN');
            }
        } else if (station_id) {
            whereFields.push('station_id');
            whereValues.push(station_id);
            whereOperators.push('=');
        }
        if (customer_id) {
            whereFields.push('customer_id');
            whereValues.push(customer_id);
            whereOperators.push('=');
        }
        if (customer_mobile) {
            const cols = await getPartnerInvoiceTableColumns();
            if (cols.has('mobile_number')) {
                whereFields.push('mobile_number');
                whereValues.push(customer_mobile);
                whereOperators.push('=');
            }
        }
        if (start_date && end_date) {
            const start = moment(`${start_date} 00:00:01`, 'YYYY-MM-DD HH:mm:ss')
                .subtract(4, 'hours')
                .format('YYYY-MM-DD HH:mm:ss');
            const end = `${moment(end_date, 'YYYY-MM-DD').format('YYYY-MM-DD')} 19:59:59`;
            whereFields.push('created_at', 'created_at');
            whereValues.push(start, end);
            whereOperators.push('>=', '<=');
        }

        const listColumns = await partnerInvoiceListColumns(formatDateTimeInQuery);
        const result = await getPaginatedData({
            tableName: ` ${INVOICE_TABLE}`,
            columns: listColumns,
            sortColumn: 'id',
            sortOrder: 'DESC',
            page_no,
            liveSearchFields: ['invoice_id', 'customer_name', 'station_name'],
            liveSearchTexts: [search_text, search_text, search_text],
            limit: 10,
            whereField: whereFields,
            whereValue: whereValues,
            whereOperator: whereOperators,
        });

        return resp.json({
            status: 1,
            code: 200,
            message: ['Invoice list fetched successfully!'],
            data: result.data,
            total_page: result.totalPage,
            total: result.total,
        });
    } catch (error) {
        console.error('partnerChargeInvoiceList:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});

export const partnerChargeInvoiceDetail = asyncHandler(async (req, resp) => {
    try {
        const { invoice_id, station_id } = mergeParam(req);
        const { isValid, errors } = validateFields(mergeParam(req), { invoice_id: ['required'] });
        if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

        const detailColumns = await partnerInvoiceDetailSelect(formatDateTimeInQuery);
        const invoiceData = await queryDB(
            `SELECT ${detailColumns}
             FROM ${INVOICE_TABLE}
             WHERE invoice_id = ?
             LIMIT 1`,
            [invoice_id]
        );
        if (!invoiceData) {
            return resp.json({ status: 0, code: 404, message: ['Invoice not found.'] });
        }
        if (station_id && String(invoiceData.station_id) !== String(station_id)) {
            return resp.json({ status: 0, code: 404, message: ['Invoice not found.'] });
        }
        if (req.stationClient) {
            const scope = scopedStationIds(req, invoiceData.station_id);
            if (scope.mode === 'denied') return denyStationScope(resp);
        }

        let sessions = [];
        const monthGuess = String(invoiceData.billing_month || '').trim();
        const parsed = moment(monthGuess, 'MMMM - YYYY', true);
        if (parsed.isValid()) {
            const range = resolveBillingMonthRange(parsed.format('YYYY-MM-DD'));
            if (range) {
                sessions = await listSessionsForCustomerMonth(
                    invoiceData.customer_id,
                    range.startDate,
                    range.endDate
                );
            }
        }

        return resp.json({
            status: 1,
            code: 200,
            message: ['Invoice details fetched successfully!'],
            data: { ...invoiceData, sessions },
        });
    } catch (error) {
        console.error('partnerChargeInvoiceDetail:', error);
        tryCatchErrorHandler(req.originalUrl, error, resp);
    }
});