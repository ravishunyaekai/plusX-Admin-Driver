import db from '../../config/db.js';
import { formatDateTimeInQuery, mergeParam, asyncHandler } from '../../utils.js';
import { queryDB, getPaginatedData } from '../../dbUtils.js';
import validateFields from '../../validation.js';
import { assertStationScope } from '../../middleware/partnerStation/authenticationMiddleware.js';
import { scopedStationIds, denyStationScope, emptyPagedList } from './clientScope.js';
import { appendCreatedAtRangeWhere } from '../admin/PartnerChargerController.js';

const CUSTOMER_TABLE = 'partner_charger_customers';
const CHARGER_MAP_TABLE = 'partner_customer_charger_map';
const VEHICLE_TABLE = 'partner_customer_vehicles';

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

export const customerList = asyncHandler(async (req, resp) => {
    const {
        station_id,
        charger_id = '',
        page_no = 1,
        search_text = '',
        start_date = '',
        end_date = '',
    } = mergeParam(req);
    const chargerIdFilter = String(charger_id ?? '').trim();

    const scope = scopedStationIds(req, station_id);
    if (scope.mode === 'denied') return denyStationScope(resp);
    if (scope.mode === 'empty') return emptyPagedList(resp, 'Customer list fetched successfully!');

    const whereField = ['c.status'];
    const whereValue = [1];
    const whereOperator = ['='];
    if (scope.ids?.length === 1) {
        whereField.push('c.station_id');
        whereValue.push(scope.ids[0]);
        whereOperator.push('=');
    } else if (scope.ids?.length > 1) {
        whereField.push('c.station_id');
        whereValue.push(scope.ids);
        whereOperator.push('IN');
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
        columns: `c.customer_id, c.customer_name, c.country_code, c.mobile_number, c.email, c.emirates,
            c.station_id, ps.station_name, ${formatDateTimeInQuery(['c.created_at'])}`,
        sortColumn: 'c.id',
        sortOrder: 'DESC',
        page_no,
        limit: 10,
        liveSearchFields: ['c.customer_id', 'c.customer_name', 'c.mobile_number', 'c.email'],
        liveSearchTexts: [search_text, search_text, search_text, search_text],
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
});

export const customerDetails = asyncHandler(async (req, resp) => {
    const { station_id, customer_id } = mergeParam(req);

    const { isValid, errors } = validateFields(mergeParam(req), {
        customer_id: ['required'],
    });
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
    if (station_id && String(customer.station_id) !== String(station_id).trim()) {
        return resp.json({ status: 0, code: 404, message: ['Customer not found.'] });
    }
    if (!assertStationScope(req, customer.station_id, resp)) return;

    customer.chargers = await loadCustomerChargers(customer_id);
    customer.vehicles = await loadCustomerVehicles(customer_id);

    return resp.json({
        status: 1,
        code: 200,
        message: ['Customer details fetched successfully!'],
        data: customer,
    });
});
