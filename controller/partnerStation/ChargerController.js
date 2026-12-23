import { formatDateTimeInQuery, formatDateInQuery, mergeParam, asyncHandler } from '../../utils.js';
import { queryDB, getPaginatedData } from '../../dbUtils.js';
import validateFields from '../../validation.js';
import { assertStationScope } from '../../middleware/partnerStation/authenticationMiddleware.js';
import { scopedStationIds, denyStationScope, emptyPagedList } from './clientScope.js';
import { appendCreatedAtRangeWhere, ensurePartnerChargerLimitColumns } from '../admin/PartnerChargerController.js';

export const chargerList = asyncHandler(async (req, resp) => {
    await ensurePartnerChargerLimitColumns();
    const {
        station_id,
        page_no = 1,
        search_text = '',
        admin_status = '',
        charger_status = '',
        status = '',
        start_date = '',
        end_date = '',
    } = mergeParam(req);
    const chargerStatusFilter = String(charger_status || admin_status || status || '').trim();

    const scope = scopedStationIds(req, station_id);
    if (scope.mode === 'denied') return denyStationScope(resp);
    if (scope.mode === 'empty') return emptyPagedList(resp, 'Charger list fetched successfully!');

    const whereField = ['pc.status'];
    const whereValue = [1];
    const whereOperator = ['='];
    if (scope.ids?.length === 1) {
        whereField.push('pc.station_id');
        whereValue.push(scope.ids[0]);
        whereOperator.push('=');
    } else if (scope.ids?.length > 1) {
        whereField.push('pc.station_id');
        whereValue.push(scope.ids);
        whereOperator.push('IN');
    }
    if (chargerStatusFilter) {
        whereField.push('pc.charger_status');
        whereValue.push(chargerStatusFilter);
        whereOperator.push('=');
    }
    appendCreatedAtRangeWhere(whereField, whereValue, whereOperator, start_date, end_date, 'pc.created_at');

    const result = await getPaginatedData({
        tableName: ' partner_chargers AS pc',
        joinTable: ' partner_charging_stations AS ps',
        joinCondition: 'pc.station_id = ps.station_id AND ps.status = 1',
        columns: `pc.charger_id, pc.station_id, ps.station_name, ps.station_type,
            pc.charging_type, pc.unit_price, pc.time_limit, pc.kw_limit,
            pc.charger_type, pc.rated_power_kw, pc.connector_type, pc.connector_count,
            pc.charger_status, pc.charger_status AS status, pc.online`,
        sortColumn: 'pc.id',
        sortOrder: 'DESC',
        page_no,
        liveSearchFields: ['pc.charger_id', 'pc.serial_number', 'ps.station_name'],
        liveSearchTexts: [search_text, search_text, search_text],
        limit: 10,
        whereField,
        whereValue,
        whereOperator,
    });

    return resp.json({
        status: 1,
        code: 200,
        message: ['Charger list fetched successfully!'],
        data: result.data,
        total_page: result.totalPage,
        total: result.total,
    });
});

export const chargerDetails = asyncHandler(async (req, resp) => {
    await ensurePartnerChargerLimitColumns();
    const { station_id, charger_id } = mergeParam(req);

    const { isValid, errors } = validateFields(mergeParam(req), {
        charger_id: ['required'],
    });
    if (!isValid) return resp.json({ status: 0, code: 422, message: errors });

    const charger = await queryDB(`
        SELECT
            pc.charger_id, pc.station_id, ps.station_name, pc.rated_power_kw, pc.charging_type,
            pc.unit_price, pc.time_limit, pc.kw_limit, pc.charging_mode, pc.overstay_charge_per_min, pc.overstay_starts_in,
            pc.latitude, pc.longitude,
            pc.manufacturer, pc.model, pc.serial_number,
            pc.charger_type, pc.connector_type, pc.connector_count, pc.input_supply,
            pc.max_output_voltage_v, ${formatDateInQuery(['pc.installation_date'])},
            pc.iot_type, pc.iot_device_id, ${formatDateInQuery(['pc.iot_installation_date'])},
            pc.connection_type, pc.wifi_id, pc.wifi_provider, pc.mac_address, pc.installed_by,
            pc.sim_iccid, pc.imei, pc.charger_status, pc.online, pc.status,
            ${formatDateTimeInQuery(['pc.created_at', 'pc.updated_at'])}
        FROM partner_chargers AS pc
        LEFT JOIN partner_charging_stations AS ps
            ON ps.station_id = pc.station_id AND ps.status = 1
        WHERE pc.charger_id = ? AND pc.status = 1
        LIMIT 1
    `, [charger_id]);

    if (!charger) {
        return resp.json({ status: 0, code: 404, message: 'Charger not found.' });
    }
    if (station_id && String(charger.station_id) !== String(station_id).trim()) {
        return resp.json({ status: 0, code: 404, message: 'Charger not found.' });
    }
    if (!assertStationScope(req, charger.station_id, resp)) return;

    return resp.json({
        status: 1,
        code: 200,
        message: ['Charger details fetched successfully!'],
        data: charger,
    });
});