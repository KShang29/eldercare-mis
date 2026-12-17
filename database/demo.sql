-- All names, email addresses and activity records below are fictional.
INSERT INTO personnel (personnel_id, personnel_first_name, personnel_last_name, personnel_email) VALUES
  (1, 'Jamie', 'Demo Donor', 'donor@example.test'),
  (2, 'Avery', 'Demo Employee', 'employee@example.test'),
  (3, 'Morgan', 'Demo Supplier', 'supplier@example.test'),
  (4, 'Riley', 'Demo Partner', 'partner@example.test');

INSERT INTO donor (donor_id, donor_type) VALUES (1, 'Individual'), (4, 'Corporate');
INSERT INTO employee (employee_id, paid_or_volunteer, employee_title) VALUES (2, 'Paid', 'Outreach coordinator');
INSERT INTO supplier (supplier_id, company_name) VALUES (3, 'Demo Print Cooperative'), (4, 'Demo Community Goods');
INSERT INTO schedule (schedule_id, employee_id, work_date, hours_worked, daily_hourly_rate)
  VALUES (1, 2, CURRENT_DATE - INTERVAL 7 DAY, 4, 25);
INSERT INTO event (event_id, event_date, event_city, event_province, event_country, event_money_expend, event_bonus_per_person) VALUES
  (1, CURRENT_DATE - INTERVAL 7 DAY, 'Harbor Town', 'Demo Region', 'Example', 120, 20),
  (2, CURRENT_DATE + INTERVAL 14 DAY, 'Maple Bay', 'Demo Region', 'Example', 0, 0);
INSERT INTO event_donor (event_id, donor_id) VALUES (1, 1), (2, 4);
INSERT INTO event_employee (event_id, employee_id) VALUES (1, 2);
INSERT INTO donation (donation_id, donation_date, donation_amount, donation_channel, donation_payment_method, donor_id) VALUES
  (1, CURRENT_DATE - INTERVAL 7 DAY, 125, 'Community event', 'Bank transfer', 1),
  (2, CURRENT_DATE, 240.50, 'Online', 'Bank transfer', 4);
INSERT INTO product (product_id, supplier_id, product_name, product_type, product_language, unit_cost) VALUES
  (1, 3, 'Community Postcard', 'Postcard', 'English', 2.50),
  (2, 4, 'Welcome Kit', 'Gift box', 'English', 12);
INSERT INTO inventory (product_id, current_stock) VALUES (1, 29), (2, 12);
INSERT INTO gift_distribution (donation_id, product_id, distribute_date, delivery_status)
  VALUES (1, 1, CURRENT_DATE - INTERVAL 2 DAY, 'shipped');
INSERT INTO feedback (event_or_not, feedback_message, donor_id)
  VALUES (TRUE, 'The example event was easy to find and well organized.', 1);
INSERT INTO receivable (receivable_date, receivable_amount, donation_id) VALUES
  (CURRENT_DATE - INTERVAL 7 DAY, 125, 1), (CURRENT_DATE, 240.50, 2);
INSERT INTO payable (payable_id, payable_date, payable_amount, employee_id, event_id, product_id) VALUES
  (1, CURRENT_DATE - INTERVAL 7 DAY, 100, 2, NULL, NULL),
  (2, CURRENT_DATE - INTERVAL 7 DAY, 120, NULL, 1, NULL),
  (3, CURRENT_DATE - INTERVAL 7 DAY, 20, 2, NULL, NULL),
  (4, CURRENT_DATE - INTERVAL 7 DAY, 75, NULL, NULL, 1);
INSERT INTO event_bonus_payable (event_id, employee_id, payable_id) VALUES (1, 2, 3);
