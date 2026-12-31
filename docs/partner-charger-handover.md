# PlusX Dubai — Handover Notes



## What this module is

PlusX works with partner sites such as shops, buildings, and communities. Each site has one or more charging points for electric cars.

Three groups of people use this module:

1. **Office team** — uses the admin panel to add sites, chargers, partners, and customers, and to watch charging visits, faults, and bills.
2. **Partner company** — logs in to their own website and sees only the sites assigned to them.
3. **App user** — uses the PlusX app to find a site, scan a charger, start charging, and pay if the charger is paid.

---

## 1. Admin panel

### Completed

- Dashboard for partner chargers, with charger counts, charging visits, revenue, and site locations
- Add, edit, view, and list partner sites
- Site photos, agreement file, opening hours, parking, and “show on public charging list”
- Add, edit, view, and list chargers for a site
- Free or paid charging, open or user-based charging, and overstay rules on the charger
- Add, edit, view, and list partner companies, with login and assigned sites
- Partner company login to their own website
- Add, edit, view, and list customers
- Assign chargers to a customer
- Create or link the customer’s app account when the profile is complete
- Send a WhatsApp message to a new app user asking them to download the app
- Charging visit list and visit details
- Fault / alert list and details
- View monthly bills and bill details
- Customer extra charge per minute is hidden, because money now comes from the charger rules

### Pending

- Creating a new monthly bill from the admin panel is switched off. Bills can only be viewed for now
- Faults can be viewed, but they cannot be closed or edited from the admin panel
- Extra site details such as country, city, postal code, and valet charging are still being finished
- Extra charger details such as paid visit limits, free-access overstay, SIM details, and sensors are still being finished
- Maintenance records are still being finished
- Valet driver list and active / inactive status are still being finished
- Charging visit list showing customer name, energy used, valet amount, and amount is still being finished

Please do not publish the pending admin work unless the manager asks and it has been checked.

---

## 2. User

This is the PlusX app side, used by the person who charges the car.

### Completed

- Partner sites can appear on the public charging station list when the office marks them as Yes
- Partner sites appear first, nearest first, then the normal public stations
- User can open a partner site and see its details
- User can start charging by scanning the QR, or by entering the charger number
- Every signed-up app user can use Scan and Charge
- If the person was added as a customer in the admin panel, their monthly limits and assigned chargers still apply
- User can stop charging
- Live charging screen shows energy, time, and cost
- Charging history is available
- Free charger with no overstay: no card is needed
- Paid charger: card is required, and a hold of AED 100 is placed before charging starts
- Free charger with overstay charge: card is required, because the car may stay plugged in
- After charging finishes, overstay is counted if the cable stays plugged in past the free minutes
- Parking charge is added when the site has a parking fee
- Final payment is taken when the cable is unplugged
- If part of the bill cannot be taken, the unpaid amount is shown as due
- User can see partner charging bills and pay a pending bill

### Pending

- Valet charging is not yet available for the app user
- The latest admin changes for maintenance, valet drivers, and extra site / charger details are not yet linked to the user app
- Full real-charger testing with the charging-device team is still needed for start, stop, offline charger, two users on one charger, overstay, and payment

If a user says charging will not start, first check that the charger is active, the plug is free, and, for a paid charger, that the user has a saved card.

---

## 3. React frontend

This is the screen work people actually see.

### Completed — office admin screens

- Partner charger dashboard
- Site list, add site, edit site, and site details
- Charger list, add charger, edit charger, and charger details
- Customer list, add customer, edit customer, and customer details
- Partner company list, add, edit, and details
- Charging visit list and visit details
- Fault / alert list
- Bill list and bill details
- Create bill button is hidden
- Customer extra charge field is hidden
- From a site details page, the office can open chargers, visits, and customers for that site

### Completed — partner company screens

- Partner login
- Dashboard
- Site list and site details
- Charger list and charger details
- Customer list and customer details
- Charging visit list and visit details
- Fault / alert list
- Bill list and bill details
- Partner can view their assigned sites only
- Partner cannot add or edit sites and chargers from their website

### Pending — office admin screens

- Left menu currently shows Dashboard, Stations, Partners, and Alerts. Chargers, Customers, Sessions, and Bills are still hidden from the left menu, though some of them can still be opened from inside a site
- New site form fields: country, city, postal code, valet charging, valet price, and valet drivers
- New charger form fields: paid visit limits, free-access overstay, connection details, and sensors
- Maintenance add, edit, list, and details
- Valet charging tab on the site details page
- Charging visit list with customer name, energy used, valet amount, and amount
- These newer screens are still on my local work and are not fully closed

### Pending — partner company screens

- New site and charger details such as country, city, valet, and extra charger fields
- Maintenance list
- Valet driver list
- Charging visit list with customer name, energy, valet amount, and amount
- Partner screens still show the older site details layout

---

## 4. What you can do while I am away

You can handle normal day-to-day checks:

1. Open the partner charger dashboard.
2. Check faulty chargers and chargers waiting for connection.
3. Check the alerts list for new faults.
4. Check today’s charging visits.
5. Help if a partner cannot log in, or if a customer cannot charge.
6. Add or edit a site, charger, partner company, or customer if the office team asks.

---

## 5. What not to change

- Do not delete sites, chargers, partners, or customers unless the manager asks.
- Do not turn monthly bill creation back on.
- Do not publish the pending maintenance, valet, or extra field work.
- Do not change live settings.
- If a request needs new work, please note it and send it to me when I return, unless the manager says it is urgent.

---

## 6. Login places

Partner company website:

- Testing: https://csms.shunyaekai.com
- Live: https://csms.plusxelectric.com

Office team uses the usual PlusX admin website.

If a partner cannot log in, check that the partner company was created in the admin panel, that the password is correct, and that at least one site is assigned.

Thank you for covering this. I will pick up the pending items when I return.
