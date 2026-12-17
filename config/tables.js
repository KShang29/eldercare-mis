const DONOR_READ_SOURCE = `(
  SELECT
    d.donor_id,
    d.donor_type,
    p.personnel_first_name AS donor_first_name,
    p.personnel_last_name AS donor_last_name,
    p.personnel_gender AS donor_gender,
    p.personnel_birth_date AS donor_birth_date,
    p.personnel_nationality AS donor_nationality,
    p.personnel_email AS donor_email,
    p.personnel_phone_number AS donor_phone_number,
    p.personnel_address AS donor_address,
    p.married_or_not AS donor_married_or_not
  FROM donor d
  INNER JOIN personnel p ON p.personnel_id = d.donor_id
)`;

const EMPLOYEE_READ_SOURCE = `(
  SELECT
    e.employee_id,
    e.paid_or_volunteer,
    e.employee_title,
    p.personnel_first_name AS employee_first_name,
    p.personnel_last_name AS employee_last_name,
    p.personnel_gender AS employee_gender,
    p.personnel_birth_date AS employee_birth_date,
    p.personnel_nationality AS employee_nationality,
    p.personnel_email AS employee_email,
    p.personnel_phone_number AS employee_phone_number,
    p.personnel_address AS employee_address,
    p.married_or_not AS employee_married_or_not
  FROM employee e
  INNER JOIN personnel p ON p.personnel_id = e.employee_id
)`;

const SUPPLIER_READ_SOURCE = `(
  SELECT
    s.supplier_id,
    s.company_name,
    p.personnel_first_name AS supplier_first_name,
    p.personnel_last_name AS supplier_last_name,
    p.personnel_gender AS supplier_gender,
    p.personnel_birth_date AS supplier_birth_date,
    p.personnel_nationality AS supplier_nationality,
    p.personnel_email AS supplier_email,
    p.personnel_phone_number AS supplier_phone_number,
    p.personnel_address AS supplier_address,
    p.married_or_not AS supplier_married_or_not
  FROM supplier s
  INNER JOIN personnel p ON p.personnel_id = s.supplier_id
)`;

const EVENT_READ_SOURCE = `(
  SELECT
    e.event_id,
    e.event_date,
    e.event_city,
    e.event_province,
    e.event_country,
    e.event_money_expend,
    e.event_bonus_per_person,
    COUNT(DISTINCT ed.donor_id) AS donor_count,
    GROUP_CONCAT(DISTINCT CONCAT(dp.personnel_first_name, ' ', dp.personnel_last_name) ORDER BY dp.personnel_first_name SEPARATOR ', ') AS donor_names
  FROM event e
  LEFT JOIN event_donor ed ON ed.event_id = e.event_id
  LEFT JOIN personnel dp ON dp.personnel_id = ed.donor_id
  GROUP BY
    e.event_id,
    e.event_date,
    e.event_city,
    e.event_province,
    e.event_country,
    e.event_money_expend,
    e.event_bonus_per_person
)`;

const tables = {
  personnel: {
    label: 'Personnel',
    singular: 'Personnel',
    primaryKey: 'personnel_id',
    listColumns: ['personnel_id', 'personnel_first_name', 'personnel_last_name', 'personnel_gender', 'married_or_not', 'personnel_nationality', 'personnel_email', 'personnel_phone_number'],
    fields: [
      { name: 'personnel_first_name', label: 'First Name', type: 'text', required: true },
      { name: 'personnel_last_name', label: 'Last Name', type: 'text', required: true },
      { name: 'personnel_gender', label: 'Gender', type: 'select', options: ['male', 'female', 'other'] },
      { name: 'personnel_birth_date', label: 'Birth Date', type: 'date' },
      { name: 'personnel_nationality', label: 'Nationality', type: 'text' },
      { name: 'personnel_email', label: 'Email', type: 'email', required: true },
      { name: 'personnel_phone_number', label: 'Phone Number', type: 'text' },
      { name: 'personnel_address', label: 'Address', type: 'textarea' },
      { name: 'married_or_not', label: 'Marital Status', type: 'select', options: ['Married', 'Single', 'Prefer not to say'] }
    ]
  },
  donor: {
    label: 'Donors',
    singular: 'Donor',
    primaryKey: 'donor_id',
    readFrom: DONOR_READ_SOURCE,
    listColumns: ['donor_id', 'donor_first_name', 'donor_last_name', 'donor_type', 'donor_gender', 'donor_married_or_not', 'donor_email'],
    fields: [
      { name: 'donor_first_name', label: 'First Name', type: 'text', required: true },
      { name: 'donor_last_name', label: 'Last Name', type: 'text', required: true },
      { name: 'donor_type', label: 'Donor Type', type: 'select', required: true, options: ['Individual', 'Corporate', 'Foundation'] },
      { name: 'donor_gender', label: 'Gender', type: 'select', required: true, options: ['male', 'female', 'other'] },
      { name: 'donor_nationality', label: 'Nationality', type: 'text' },
      { name: 'donor_birth_date', label: 'Birth Date', type: 'date' },
      { name: 'donor_email', label: 'Email', type: 'email', required: true },
      { name: 'donor_phone_number', label: 'Phone Number', type: 'text', required: true },
      { name: 'donor_address', label: 'Address', type: 'textarea' },
      { name: 'donor_married_or_not', label: 'Marital Status', type: 'select', options: ['Married', 'Single', 'Prefer not to say'] }
    ]
  },
  employee: {
    label: 'Employees',
    singular: 'Employee',
    primaryKey: 'employee_id',
    readFrom: EMPLOYEE_READ_SOURCE,
    listColumns: ['employee_id', 'employee_first_name', 'employee_last_name', 'employee_title', 'paid_or_volunteer', 'employee_married_or_not', 'employee_email'],
    fields: [
      { name: 'employee_first_name', label: 'First Name', type: 'text', required: true },
      { name: 'employee_last_name', label: 'Last Name', type: 'text', required: true },
      { name: 'employee_gender', label: 'Gender', type: 'select', options: ['male', 'female', 'other'] },
      { name: 'employee_birth_date', label: 'Birth Date', type: 'date' },
      { name: 'employee_nationality', label: 'Nationality', type: 'text' },
      { name: 'employee_email', label: 'Email', type: 'email', required: true },
      { name: 'employee_phone_number', label: 'Phone Number', type: 'text' },
      { name: 'employee_address', label: 'Address', type: 'textarea' },
      { name: 'employee_married_or_not', label: 'Marital Status', type: 'select', options: ['Married', 'Single', 'Prefer not to say'] },
      { name: 'employee_title', label: 'Title', type: 'text' },
      { name: 'paid_or_volunteer', label: 'Role Type', type: 'select', required: true, options: ['Paid', 'Volunteer'] }
    ]
  },
  supplier: {
    label: 'Suppliers',
    singular: 'Supplier',
    primaryKey: 'supplier_id',
    readFrom: SUPPLIER_READ_SOURCE,
    listColumns: ['supplier_id', 'supplier_first_name', 'supplier_last_name', 'company_name', 'supplier_married_or_not', 'supplier_email'],
    fields: [
      { name: 'supplier_first_name', label: 'First Name', type: 'text', required: true },
      { name: 'supplier_last_name', label: 'Last Name', type: 'text', required: true },
      { name: 'supplier_gender', label: 'Gender', type: 'select', options: ['male', 'female', 'other'] },
      { name: 'supplier_birth_date', label: 'Birth Date', type: 'date' },
      { name: 'supplier_nationality', label: 'Nationality', type: 'text' },
      { name: 'supplier_email', label: 'Email', type: 'email', required: true },
      { name: 'supplier_phone_number', label: 'Phone Number', type: 'text' },
      { name: 'supplier_address', label: 'Address', type: 'textarea' },
      { name: 'supplier_married_or_not', label: 'Marital Status', type: 'select', options: ['Married', 'Single', 'Prefer not to say'] },
      { name: 'company_name', label: 'Company Name', type: 'text' }
    ]
  },
  event: {
    label: 'Events', singular: 'Event', primaryKey: 'event_id', readFrom: EVENT_READ_SOURCE,
    listColumns: ['event_id', 'event_date', 'event_city', 'event_province', 'event_country', 'event_money_expend', 'event_bonus_per_person', 'donor_count'],
    fields: [
      { name: 'event_date', label: 'Event Date', type: 'date', required: true },
      { name: 'event_city', label: 'City', type: 'text' },
      { name: 'event_province', label: 'Province', type: 'text' },
      { name: 'event_country', label: 'Country', type: 'text' },
      { name: 'event_money_expend', label: 'Money Expended', type: 'number', step: '0.01' },
      { name: 'event_bonus_per_person', label: 'Bonus Per Person', type: 'number', step: '0.01' }
    ]
  },

  event_donor: {
    label: 'Event Donor Links', singular: 'Event Donor Link', primaryKey: 'event_id',
    listColumns: ['event_id', 'donor_id'],
    fields: [
      { name: 'event_id', label: 'Event', type: 'foreign', required: true, refTable: EVENT_READ_SOURCE, refValue: 'event_id', refLabelSql: "CONCAT('Event #', event_id, ' - ', event_city)" },
      { name: 'donor_id', label: 'Donor', type: 'foreign', required: true, refTable: DONOR_READ_SOURCE, refValue: 'donor_id', refLabelSql: "CONCAT(donor_first_name, ' ', donor_last_name, ' (#', donor_id, ')')" }
    ]
  },
  event_employee: {
    label: 'Event Employee Links', singular: 'Event Employee Link', primaryKey: 'event_id',
    listColumns: ['event_id', 'employee_id'],
    fields: [
      { name: 'event_id', label: 'Event', type: 'foreign', required: true, refTable: EVENT_READ_SOURCE, refValue: 'event_id', refLabelSql: "CONCAT('Event #', event_id, ' - ', event_city)" },
      { name: 'employee_id', label: 'Employee', type: 'foreign', required: true, refTable: EMPLOYEE_READ_SOURCE, refValue: 'employee_id', refLabelSql: "CONCAT(employee_first_name, ' ', employee_last_name, ' (#', employee_id, ')')" }
    ]
  },

  schedule: {
    label: 'Schedules', singular: 'Schedule', primaryKey: 'schedule_id',
    listColumns: ['schedule_id', 'employee_id', 'work_date', 'hours_worked', 'daily_hourly_rate'],
    fields: [
      { name: 'employee_id', label: 'Employee', type: 'foreign', required: true, refTable: EMPLOYEE_READ_SOURCE, refValue: 'employee_id', refLabelSql: "CONCAT(employee_first_name, ' ', employee_last_name, ' (#', employee_id, ')')" },
      { name: 'work_date', label: 'Work Date', type: 'date', required: true },
      { name: 'hours_worked', label: 'Hours Worked', type: 'number', step: '0.01' },
      { name: 'daily_hourly_rate', label: 'Daily/Hourly Rate', type: 'number', step: '0.01' }
    ]
  },
  donation: {
    label: 'Donations', singular: 'Donation', primaryKey: 'donation_id',
    listColumns: ['donation_id', 'donation_date', 'donation_amount', 'donation_channel', 'donation_payment_method', 'donor_id'],
    fields: [
      { name: 'donation_date', label: 'Donation Date', type: 'date', required: true },
      { name: 'donation_amount', label: 'Donation Amount', type: 'number', step: '0.01', required: true },
      { name: 'donation_channel', label: 'Donation Channel', type: 'text' },
      { name: 'donation_payment_method', label: 'Payment Method', type: 'text' },
      { name: 'donor_id', label: 'Donor', type: 'foreign', required: true, refTable: DONOR_READ_SOURCE, refValue: 'donor_id', refLabelSql: "CONCAT(donor_first_name, ' ', donor_last_name, ' (#', donor_id, ')')" }
    ]
  },
  product: {
    label: 'Products', singular: 'Product', primaryKey: 'product_id',
    listColumns: ['product_id', 'product_name', 'product_type', 'product_language', 'unit_cost', 'supplier_id'],
    fields: [
      { name: 'supplier_id', label: 'Supplier', type: 'foreign', refTable: SUPPLIER_READ_SOURCE, refValue: 'supplier_id', refLabelSql: "CONCAT(COALESCE(company_name, CONCAT(supplier_first_name, ' ', supplier_last_name)), ' (#', supplier_id, ')')" },
      { name: 'product_name', label: 'Product Name', type: 'text', required: true },
      { name: 'product_type', label: 'Product Type', type: 'text' },
      { name: 'product_language', label: 'Product Language', type: 'text' },
      { name: 'unit_cost', label: 'Unit Cost', type: 'number', step: '0.01' }
    ]
  },
  inventory: {
    label: 'Inventory', singular: 'Inventory Row', primaryKey: 'inventory_id',
    listColumns: ['inventory_id', 'product_id', 'current_stock'],
    fields: [
      { name: 'product_id', label: 'Product', type: 'foreign', required: true, refTable: 'product', refValue: 'product_id', refLabelSql: "CONCAT(product_name, ' (#', product_id, ')')" },
      { name: 'current_stock', label: 'Current Stock', type: 'number', step: '1', required: true }
    ]
  },
  feedback: {
    label: 'Feedback', singular: 'Feedback', primaryKey: 'feedback_id',
    listColumns: ['feedback_id', 'event_or_not', 'feedback_message', 'donor_id'],
    fields: [
      { name: 'event_or_not', label: 'Is Event Feedback', type: 'boolean' },
      { name: 'feedback_message', label: 'Feedback Message', type: 'textarea', required: true },
      { name: 'donor_id', label: 'Donor', type: 'foreign', refTable: DONOR_READ_SOURCE, refValue: 'donor_id', refLabelSql: "CONCAT(donor_first_name, ' ', donor_last_name, ' (#', donor_id, ')')" }
    ]
  },
  gift_distribution: {
    label: 'Gift Distributions', singular: 'Gift Distribution', primaryKey: 'distribution_id',
    listColumns: ['distribution_id', 'donation_id', 'product_id', 'distribute_date', 'delivery_status'],
    fields: [
      { name: 'donation_id', label: 'Donation', type: 'foreign', required: true, refTable: 'donation', refValue: 'donation_id', refLabelSql: "CONCAT('Donation #', donation_id, ' - ', donation_amount)" },
      { name: 'product_id', label: 'Product', type: 'foreign', required: true, refTable: 'product', refValue: 'product_id', refLabelSql: "CONCAT(product_name, ' (#', product_id, ')')" },
      { name: 'distribute_date', label: 'Distribute Date', type: 'date' },
      { name: 'delivery_status', label: 'Delivery Status', type: 'select', options: ['pending', 'shipped', 'delivered'] }
    ]
  },
  receivable: {
    label: 'Receivables', singular: 'Receivable', primaryKey: 'receivable_id',
    listColumns: ['receivable_id', 'receivable_date', 'receivable_amount', 'donation_id'],
    fields: [
      { name: 'receivable_date', label: 'Receivable Date', type: 'date', required: true },
      { name: 'receivable_amount', label: 'Receivable Amount', type: 'number', step: '0.01', required: true },
      { name: 'donation_id', label: 'Donation', type: 'foreign', required: true, refTable: 'donation', refValue: 'donation_id', refLabelSql: "CONCAT('Donation #', donation_id, ' - ', donation_amount)" }
    ]
  },
  payable: {
    label: 'Payables', singular: 'Payable', primaryKey: 'payable_id',
    listColumns: ['payable_id', 'payable_date', 'payable_amount', 'employee_id', 'event_id', 'product_id'],
    fields: [
      { name: 'payable_date', label: 'Payable Date', type: 'date', required: true },
      { name: 'payable_amount', label: 'Payable Amount', type: 'number', step: '0.01', required: true },
      { name: 'employee_id', label: 'Employee Reference', type: 'foreign', refTable: EMPLOYEE_READ_SOURCE, refValue: 'employee_id', refLabelSql: "CONCAT(employee_first_name, ' ', employee_last_name, ' (#', employee_id, ')')" },
      { name: 'event_id', label: 'Event Reference', type: 'foreign', refTable: EVENT_READ_SOURCE, refValue: 'event_id', refLabelSql: "CONCAT('Event #', event_id, ' - ', event_city)" },
      { name: 'product_id', label: 'Product Reference', type: 'foreign', refTable: 'product', refValue: 'product_id', refLabelSql: "CONCAT(product_name, ' (#', product_id, ')')" }
    ],
    customValidate: (body) => {
      const refs = ['employee_id', 'event_id', 'product_id'].filter((key) => body[key]);
      if (refs.length !== 1) return 'For payable, choose exactly one reference: employee, event, or product.';
      return null;
    }
  }
};

const navigation = ['personnel','donor','employee','event','schedule','donation','receivable','payable','supplier','product','inventory','gift_distribution','feedback'];

const navigationMeta = {
  personnel: { label: 'Personnel', description: 'Core people records shared by donors, employees, and suppliers.' },
  donor: { label: 'Donors', description: 'Donor identities and donor-only classifications.' },
  employee: { label: 'Employees', description: 'Employee roles, titles, and paid/volunteer status.' },
  event: { label: 'Events', description: 'Outreach projects with spending and per-person bonus rules.' },
  schedule: { label: 'Schedules', description: 'Work hours and rates for employee planning.' },
  donation: { label: 'Donations', description: 'Incoming donations linked to donor records.' },
  receivable: { label: 'Receivables', description: 'Money expected from each donation.' },
  payable: { label: 'Payables', description: 'Outgoing obligations tied to employee, event, or product.' },
  supplier: { label: 'Suppliers', description: 'External product suppliers.' },
  product: { label: 'Products', description: 'Gift and support products managed by the foundation.' },
  inventory: { label: 'Inventory', description: 'Current stock levels for each product.' },
  gift_distribution: { label: 'Gift Distribution', description: 'Product delivery records linked to donations.' },
  feedback: { label: 'Feedback', description: 'Donor feedback records.' },
  event_employee: { label: 'Event ↔ Employee', description: 'Staff participation in events.' },
  event_donor: { label: 'Event ↔ Donor', description: 'Donor participation and event-driven outreach.' },
  analytics: { label: 'Analytics', description: 'Joined analysis across personnel, donor, employee, finance, product, and event tables.' }
};

const analyticsTables = {
  personnel: { label:'Personnel', dimensions:[
      { field:'personnel_id', label:'Personnel ID', type:'number' },
      { field:'personnel_first_name', label:'First Name', type:'text' },
      { field:'personnel_last_name', label:'Last Name', type:'text' },
      { field:'personnel_gender', label:'Gender', type:'select', options:['male','female','other'] },
      { field:'personnel_birth_date', label:'Birth Date', type:'date' },
      { field:'personnel_nationality', label:'Nationality', type:'text' },
      { field:'personnel_email', label:'Email', type:'text' },
      { field:'personnel_phone_number', label:'Phone Number', type:'text' },
      { field:'personnel_address', label:'Address', type:'text' },
      { field:'married_or_not', label:'Marital Status', type:'select', options:['Married','Single','Prefer not to say'] }
    ], measures:[{ field:'personnel_id', label:'Personnel count basis', type:'number' }], explorerDefaults:['personnel_id','personnel_first_name','personnel_last_name','personnel_gender','married_or_not','personnel_email'] },
  donor: { label: 'Donors', dimensions: [
      { field:'donor_id', label:'Donor ID', type:'number' },
      { field:'donor_type', label:'Donor Type', type:'text' }
    ], measures:[{ field:'donor_id', label:'Donor count basis', type:'number' }], explorerDefaults:['donor_id','donor_type'] },
  employee: { label:'Employees', dimensions:[
      { field:'employee_id', label:'Employee ID', type:'number' },
      { field:'employee_title', label:'Title', type:'text' },
      { field:'paid_or_volunteer', label:'Paid or Volunteer', type:'select', options:['Paid','Volunteer'] }
    ], measures:[{ field:'employee_id', label:'Employee count basis', type:'number' }], explorerDefaults:['employee_id','employee_title','paid_or_volunteer'] },
  event: { label:'Events', dimensions:[
      { field:'event_id', label:'Event ID', type:'number' },
      { field:'event_date', label:'Event Date', type:'date' },
      { field:'event_city', label:'City', type:'text' },
      { field:'event_province', label:'Province', type:'text' },
      { field:'event_country', label:'Country', type:'text' }
    ], measures:[
      { field:'event_money_expend', label:'Event Money Expended', type:'number' },
      { field:'event_bonus_per_person', label:'Bonus Per Person', type:'number' },
      { field:'event_id', label:'Event count basis', type:'number' }
    ], explorerDefaults:['event_id','event_date','event_city','event_country','event_money_expend'] },
  event_donor: { label:'Event Donor', dimensions:[
      { field:'event_id', label:'Event ID', type:'number' },
      { field:'donor_id', label:'Donor ID', type:'number' }
    ], measures:[{ field:'event_id', label:'Event donor link count', type:'number' }], explorerDefaults:['event_id','donor_id'] },
  event_employee: { label:'Event Employee', dimensions:[
      { field:'event_id', label:'Event ID', type:'number' },
      { field:'employee_id', label:'Employee ID', type:'number' }
    ], measures:[{ field:'event_id', label:'Event employee link count', type:'number' }], explorerDefaults:['event_id','employee_id'] },
  schedule: { label:'Schedules', dimensions:[{ field:'schedule_id', label:'Schedule ID', type:'number' },{ field:'work_date', label:'Work Date', type:'date' },{ field:'employee_id', label:'Employee ID', type:'number' }], measures:[{ field:'hours_worked', label:'Hours Worked', type:'number' },{ field:'daily_hourly_rate', label:'Daily/Hourly Rate', type:'number' },{ field:'schedule_id', label:'Schedule count basis', type:'number' }], explorerDefaults:['schedule_id','employee_id','work_date','hours_worked','daily_hourly_rate'] },
  donation: { label:'Donations', dimensions:[{ field:'donation_id', label:'Donation ID', type:'number' }, { field:'donation_date', label:'Donation Date', type:'date' }, { field:'donation_channel', label:'Donation Channel', type:'text' }, { field:'donation_payment_method', label:'Payment Method', type:'text' }, { field:'donor_id', label:'Donor ID', type:'number' }], measures:[{ field:'donation_amount', label:'Donation Amount', type:'number' }, { field:'donation_id', label:'Donation count basis', type:'number' }], explorerDefaults:['donation_id','donation_date','donation_amount','donation_channel','donor_id'] },
  feedback: { label:'Feedback', dimensions:[{ field:'feedback_id', label:'Feedback ID', type:'number' },{ field:'event_or_not', label:'Event Feedback Flag', type:'select', options:['0','1'] },{ field:'feedback_message', label:'Feedback Message', type:'text' },{ field:'donor_id', label:'Donor ID', type:'number' }], measures:[{ field:'feedback_id', label:'Feedback count basis', type:'number' }], explorerDefaults:['feedback_id','event_or_not','donor_id','feedback_message'] },
  receivable: { label:'Receivables', dimensions:[{ field:'receivable_id', label:'Receivable ID', type:'number' },{ field:'receivable_date', label:'Receivable Date', type:'date' },{ field:'donation_id', label:'Donation ID', type:'number' }], measures:[{ field:'receivable_amount', label:'Receivable Amount', type:'number' },{ field:'receivable_id', label:'Receivable count basis', type:'number' }], explorerDefaults:['receivable_id','receivable_date','receivable_amount','donation_id'] },
  payable: { label:'Payables', dimensions:[{ field:'payable_id', label:'Payable ID', type:'number' },{ field:'payable_date', label:'Payable Date', type:'date' },{ field:'employee_id', label:'Employee ID', type:'number' },{ field:'event_id', label:'Event ID', type:'number' },{ field:'product_id', label:'Product ID', type:'number' }], measures:[{ field:'payable_amount', label:'Payable Amount', type:'number' },{ field:'payable_id', label:'Payable count basis', type:'number' }], explorerDefaults:['payable_id','payable_date','payable_amount','employee_id','event_id','product_id'] },
  supplier: { label:'Suppliers', dimensions:[{ field:'supplier_id', label:'Supplier ID', type:'number' },{ field:'company_name', label:'Company Name', type:'text' }], measures:[{ field:'supplier_id', label:'Supplier count basis', type:'number' }], explorerDefaults:['supplier_id','company_name'] },
  product: { label:'Products', dimensions:[{ field:'product_id', label:'Product ID', type:'number' },{ field:'supplier_id', label:'Supplier ID', type:'number' },{ field:'product_name', label:'Product Name', type:'text' },{ field:'product_type', label:'Product Type', type:'text' },{ field:'product_language', label:'Product Language', type:'text' }], measures:[{ field:'unit_cost', label:'Unit Cost', type:'number' },{ field:'product_id', label:'Product count basis', type:'number' }], explorerDefaults:['product_id','product_name','product_type','product_language','unit_cost'] },
  inventory: { label:'Inventory', dimensions:[{ field:'inventory_id', label:'Inventory ID', type:'number' },{ field:'product_id', label:'Product ID', type:'number' }], measures:[{ field:'current_stock', label:'Current Stock', type:'number' },{ field:'inventory_id', label:'Inventory row count basis', type:'number' }], explorerDefaults:['inventory_id','product_id','current_stock'] },
  gift_distribution: { label:'Gift Distribution', dimensions:[{ field:'distribution_id', label:'Distribution ID', type:'number' },{ field:'donation_id', label:'Donation ID', type:'number' },{ field:'product_id', label:'Product ID', type:'number' },{ field:'distribute_date', label:'Distribute Date', type:'date' },{ field:'delivery_status', label:'Delivery Status', type:'select', options:['pending','shipped','delivered'] }], measures:[{ field:'distribution_id', label:'Distribution count basis', type:'number' }], explorerDefaults:['distribution_id','donation_id','product_id','distribute_date','delivery_status'] }
};

const joinRelationships = [
  { leftTable: 'personnel', leftKey: 'personnel_id', rightTable: 'donor', rightKey: 'donor_id' },
  { leftTable: 'personnel', leftKey: 'personnel_id', rightTable: 'employee', rightKey: 'employee_id' },
  { leftTable: 'personnel', leftKey: 'personnel_id', rightTable: 'supplier', rightKey: 'supplier_id' },
  { leftTable: 'donor', leftKey: 'donor_id', rightTable: 'donation', rightKey: 'donor_id' },
  { leftTable: 'donor', leftKey: 'donor_id', rightTable: 'feedback', rightKey: 'donor_id' },
  { leftTable: 'donor', leftKey: 'donor_id', rightTable: 'event_donor', rightKey: 'donor_id' },
  { leftTable: 'employee', leftKey: 'employee_id', rightTable: 'schedule', rightKey: 'employee_id' },
  { leftTable: 'employee', leftKey: 'employee_id', rightTable: 'event_employee', rightKey: 'employee_id' },
  { leftTable: 'employee', leftKey: 'employee_id', rightTable: 'payable', rightKey: 'employee_id' },
  { leftTable: 'event', leftKey: 'event_id', rightTable: 'event_donor', rightKey: 'event_id' },
  { leftTable: 'event', leftKey: 'event_id', rightTable: 'event_employee', rightKey: 'event_id' },
  { leftTable: 'event', leftKey: 'event_id', rightTable: 'payable', rightKey: 'event_id' },
  { leftTable: 'donation', leftKey: 'donation_id', rightTable: 'gift_distribution', rightKey: 'donation_id' },
  { leftTable: 'donation', leftKey: 'donation_id', rightTable: 'receivable', rightKey: 'donation_id' },
  { leftTable: 'product', leftKey: 'product_id', rightTable: 'inventory', rightKey: 'product_id' },
  { leftTable: 'product', leftKey: 'product_id', rightTable: 'gift_distribution', rightKey: 'product_id' },
  { leftTable: 'product', leftKey: 'product_id', rightTable: 'payable', rightKey: 'product_id' },
  { leftTable: 'supplier', leftKey: 'supplier_id', rightTable: 'product', rightKey: 'supplier_id' }
];

module.exports = { tables, navigation, navigationMeta, analyticsTables, joinRelationships, DONOR_READ_SOURCE, EMPLOYEE_READ_SOURCE, SUPPLIER_READ_SOURCE, EVENT_READ_SOURCE };
