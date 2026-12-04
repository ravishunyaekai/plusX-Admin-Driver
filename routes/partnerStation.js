import { Router } from 'express';
import { adminAuthorization } from '../middleware/admin/authorizeMiddleware.js';
import { authenticateStationMaster } from '../middleware/partnerStation/authenticationMiddleware.js';

import { login, logout, stationDetails, getDashboardData, clientStationList } from '../controller/partnerStation/AuthController.js';
import { chargerList, chargerDetails } from '../controller/partnerStation/ChargerController.js';
import { sessionList, sessionDetails } from '../controller/partnerStation/SessionController.js';
import { alertList, alertDetails } from '../controller/partnerStation/AlertController.js';
import { customerList, customerDetails } from '../controller/partnerStation/CustomerController.js';
import { partnerChargeInvoiceList, partnerChargeInvoiceDetail } from '../controller/admin/PartnerChargerInvoiceController.js';

const router = Router();

const partnerStationAuthRoutes = [
    { method: 'post', path: '/login', handler: login },
];

partnerStationAuthRoutes.forEach(({ method, path, handler }) => {
    router[method](path, adminAuthorization, handler);
});

const partnerStationRoutes = [
    { method: 'post', path: '/logout', handler: logout },
    { method: 'post', path: '/dashboard', handler: getDashboardData },
    { method: 'post', path: '/station-details', handler: stationDetails },
    { method: 'post', path: '/station-list', handler: clientStationList },
    { method: 'post', path: '/charger-list', handler: chargerList },
    { method: 'post', path: '/charger-details', handler: chargerDetails },
    { method: 'post', path: '/session-list', handler: sessionList },
    { method: 'post', path: '/session-details', handler: sessionDetails },
    { method: 'post', path: '/alert-list', handler: alertList },
    { method: 'post', path: '/alert-details', handler: alertDetails },
    { method: 'post', path: '/customer-list', handler: customerList },
    { method: 'post', path: '/customer-details', handler: customerDetails },
    { method: 'post', path: '/invoice-list', handler: partnerChargeInvoiceList },
    { method: 'post', path: '/invoice-details', handler: partnerChargeInvoiceDetail },
];

partnerStationRoutes.forEach(({ method, path, handler }) => {
    router[method](path, adminAuthorization, authenticateStationMaster, handler);
});

export default router;