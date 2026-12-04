/** Stations a logged-in CSMS client may see. Admin routes have no stationClient. */

export const scopedStationIds = (req, requested) => {
    const allowed = (req.stationClient?.station_ids || []).map((id) => String(id));
    const id = String(requested ?? '').trim();

    if (!req.stationClient) {
        return { mode: 'open', id: id || null, ids: id ? [id] : null };
    }
    if (id) {
        if (!allowed.includes(id)) return { mode: 'denied', id, ids: [] };
        return { mode: 'client', id, ids: [id] };
    }
    if (!allowed.length) return { mode: 'empty', id: null, ids: [] };
    return { mode: 'client', id: null, ids: allowed };
};

export const denyStationScope = (resp) => {
    resp.json({ status: 0, code: 403, message: 'Unauthorized access to this station.' });
};

export const emptyPagedList = (resp, message) => resp.json({
    status: 1,
    code: 200,
    message: [message],
    data: [],
    total_page: 1,
    total: 0,
});

export const sqlInPlaceholders = (ids) => ids.map(() => '?').join(', ');
