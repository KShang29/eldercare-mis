CREATE TABLE personnel (
    personnel_id INT AUTO_INCREMENT PRIMARY KEY,
    personnel_first_name VARCHAR(50) NOT NULL,
    personnel_last_name VARCHAR(50) NOT NULL,
    personnel_gender CHAR(10),
    personnel_birth_date DATE,
    personnel_nationality VARCHAR(50),
    personnel_email VARCHAR(100) UNIQUE NOT NULL,
    personnel_phone_number VARCHAR(20),
    personnel_address TEXT,
    married_or_not ENUM('Married', 'Single', 'Prefer not to say')
);

CREATE TABLE employee (
    employee_id INT PRIMARY KEY,
    paid_or_volunteer ENUM('Paid', 'Volunteer'),
    employee_title VARCHAR(50),
    CONSTRAINT fk_employee_personnel FOREIGN KEY (employee_id)
        REFERENCES personnel(personnel_id) ON DELETE CASCADE
);

CREATE TABLE donor (
    donor_id INT PRIMARY KEY,
    donor_type ENUM('Individual', 'Corporate', 'Foundation'),
    CONSTRAINT fk_donor_personnel FOREIGN KEY (donor_id)
        REFERENCES personnel(personnel_id) ON DELETE CASCADE
);

CREATE TABLE supplier (
    supplier_id INT PRIMARY KEY,
    company_name VARCHAR(100),
    CONSTRAINT fk_supplier_personnel FOREIGN KEY (supplier_id)
        REFERENCES personnel(personnel_id) ON DELETE CASCADE
);

CREATE TABLE schedule (
    schedule_id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT,
    work_date DATE,
    hours_worked DECIMAL(5,2),
    daily_hourly_rate DECIMAL(10,2),
    FOREIGN KEY(employee_id) REFERENCES employee(employee_id)
);

CREATE TABLE event (
    event_id INT AUTO_INCREMENT PRIMARY KEY,
    event_date DATE NOT NULL,
    event_city VARCHAR(50),
    event_province VARCHAR(50),
    event_country VARCHAR(50),
    event_money_expend DECIMAL(15, 2) DEFAULT 0.00,
    event_bonus_per_person DECIMAL(10, 2) DEFAULT 0.00
);

CREATE TABLE event_donor (
    event_id INT,
    donor_id INT,
    PRIMARY KEY (event_id, donor_id),
    FOREIGN KEY (event_id) REFERENCES event(event_id),
    FOREIGN KEY (donor_id) REFERENCES donor(donor_id)
);

CREATE TABLE donation (
    donation_id INT AUTO_INCREMENT PRIMARY KEY,
    donation_date DATE,
    donation_amount DECIMAL(15,2),
    donation_channel VARCHAR(50),
    donation_payment_method VARCHAR(50),
    donor_id INT,
    FOREIGN KEY (donor_id) REFERENCES donor(donor_id)
);

CREATE TABLE product (
    product_id INT AUTO_INCREMENT PRIMARY KEY,
    supplier_id INT,
    product_name VARCHAR(100),
    product_type VARCHAR(50),
    product_language VARCHAR(50),
    unit_cost DECIMAL(10,2),
    FOREIGN KEY (supplier_id) REFERENCES supplier(supplier_id)
);

CREATE TABLE event_employee (
    event_id INT,
    employee_id INT,
    PRIMARY KEY (event_id, employee_id),
    FOREIGN KEY (event_id) REFERENCES event(event_id),
    FOREIGN KEY (employee_id) REFERENCES employee(employee_id)
);

CREATE TABLE feedback (
    feedback_id INT AUTO_INCREMENT PRIMARY KEY,
    event_or_not BOOLEAN,
    feedback_message TEXT,
    donor_id INT,
    FOREIGN KEY (donor_id) REFERENCES donor(donor_id)
);

CREATE TABLE inventory (
    inventory_id INT AUTO_INCREMENT PRIMARY KEY,
    product_id INT NOT NULL UNIQUE,
    current_stock INT NOT NULL DEFAULT 0 CHECK (current_stock >= 0),
    FOREIGN KEY (product_id) REFERENCES product(product_id)
);

CREATE TABLE gift_distribution (
    distribution_id INT AUTO_INCREMENT PRIMARY KEY,
    donation_id INT,
    product_id INT,
    distribute_date DATE,
    delivery_status ENUM('pending', 'shipped', 'delivered') DEFAULT 'pending',
    FOREIGN KEY (donation_id) REFERENCES donation(donation_id),
    FOREIGN KEY (product_id) REFERENCES product(product_id)
);

CREATE TABLE receivable (
    receivable_id INT AUTO_INCREMENT PRIMARY KEY,
    receivable_date DATE,
    receivable_amount DECIMAL(15,2),
    donation_id INT,
    FOREIGN KEY (donation_id) REFERENCES donation(donation_id)
);

CREATE TABLE payable (
    payable_id INT AUTO_INCREMENT PRIMARY KEY,
    payable_date DATE,
    payable_amount DECIMAL(15,2),
    employee_id INT NULL,
    event_id INT NULL,
    product_id INT NULL,
    FOREIGN KEY (employee_id) REFERENCES employee(employee_id),
    FOREIGN KEY (event_id) REFERENCES event(event_id),
    FOREIGN KEY (product_id) REFERENCES product(product_id),

    CHECK (
        (employee_id IS NOT NULL AND event_id IS NULL AND product_id IS NULL) OR
        (employee_id IS NULL AND event_id IS NOT NULL AND product_id IS NULL) OR
        (employee_id IS NULL AND event_id IS NULL AND product_id IS NOT NULL)
    )
);

CREATE TABLE portal_account (
    personnel_id INT PRIMARY KEY,
    password_hash VARCHAR(161) NOT NULL,
    FOREIGN KEY (personnel_id) REFERENCES personnel(personnel_id) ON DELETE CASCADE
);

CREATE TABLE event_bonus_payable (
    event_id INT NOT NULL,
    employee_id INT NOT NULL,
    payable_id INT NOT NULL UNIQUE,
    PRIMARY KEY (event_id, employee_id),
    FOREIGN KEY (event_id) REFERENCES event(event_id),
    FOREIGN KEY (employee_id) REFERENCES employee(employee_id),
    FOREIGN KEY (payable_id) REFERENCES payable(payable_id) ON DELETE CASCADE
);
