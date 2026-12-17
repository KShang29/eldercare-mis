const { randomBytes } = require('node:crypto');
const path = require('path');
const { rateLimit } = require('express-rate-limit');
const express = require('express');
const session = require('express-session');
const methodOverride = require('method-override');
const { verifyPassword, isValidNewPassword, equalStrings, regenerateSession } = require('./auth');
const { askAiProvider, listAiProviders } = require('./ai-assistant');
const pool = require('./db');
const { tables, navigation, navigationMeta, analyticsTables, joinRelationships } = require('./config/tables');

const app = express();
const PORT = Number(process.env.PORT || 3000);

const APP_TIME_ZONE = process.env.APP_TIME_ZONE || 'Asia/Shanghai';
const APP_CURRENCY = process.env.APP_CURRENCY || 'USD';
const ROLE_NAMES = ['donor', 'employee', 'supplier'];

function buildAnalyticsQueryString(query) {
  const params = new URLSearchParams();
  Object.entries(query || {}).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item !== undefined && item !== null && String(item).trim() !== '') params.append(key, String(item));
      });
    } else if (value !== undefined && value !== null && String(value).trim() !== '') {
      params.set(key, String(value));
    }
  });
  return params.toString();
}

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
    MIN(ed.donor_id) AS donor_id,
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

const tableReadSources = {
  donor: DONOR_READ_SOURCE,
  employee: EMPLOYEE_READ_SOURCE,
  supplier: SUPPLIER_READ_SOURCE,
  event: EVENT_READ_SOURCE
};

function getReadSource(tableName) {
  return tableReadSources[tableName] || tableName;
}

function getAnalyticsFromSource(tableName) {
  const source = getReadSource(tableName);
  return source === tableName ? tableName : `${source} ${tableName}`;
}

function getSourceWithAlias(source, alias) {
  const trimmed = String(source || '').trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith('(')) return `${trimmed} ${alias}`;
  return trimmed;
}

async function getDonorProfileView(donorId, executor = pool) {
  const [rows] = await executor.query(`SELECT * FROM ${DONOR_READ_SOURCE} donor_read WHERE donor_id = ? LIMIT 1`, [donorId]);
  return rows[0] || null;
}

async function getEmployeeProfileView(employeeId, executor = pool) {
  const [rows] = await executor.query(`SELECT * FROM ${EMPLOYEE_READ_SOURCE} employee_read WHERE employee_id = ? LIMIT 1`, [employeeId]);
  return rows[0] || null;
}

async function getSupplierProfileView(supplierId, executor = pool) {
  const [rows] = await executor.query(`SELECT * FROM ${SUPPLIER_READ_SOURCE} supplier_read WHERE supplier_id = ? LIMIT 1`, [supplierId]);
  return rows[0] || null;
}

async function createOrReusePersonnel(form, executor = pool) {
  const email = String(form.email || '').trim();
  const [existing] = await executor.query(`SELECT personnel_id FROM personnel WHERE personnel_email = ? LIMIT 1`, [email]);
  if (existing.length) {
    const personnelId = existing[0].personnel_id;
    await executor.query(
      `UPDATE personnel SET personnel_first_name = ?, personnel_last_name = ?, personnel_gender = ?, personnel_birth_date = ?, personnel_nationality = ?, personnel_phone_number = ?, personnel_address = ?, married_or_not = ? WHERE personnel_id = ?`,
      [form.firstName, form.lastName, form.gender || null, form.birthDate || null, form.nationality || null, form.phone || null, form.address || null, form.marriedOrNot || null, personnelId]
    );
    return personnelId;
  }
  const [result] = await executor.query(
    `INSERT INTO personnel (personnel_first_name, personnel_last_name, personnel_gender, personnel_birth_date, personnel_nationality, personnel_email, personnel_phone_number, personnel_address, married_or_not) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [form.firstName, form.lastName, form.gender || null, form.birthDate || null, form.nationality || null, email, form.phone || null, form.address || null, form.marriedOrNot || null]
  );
  return result.insertId;
}

async function createDonorFromForm(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const personnelId = await createOrReusePersonnel({
      firstName: data.donor_first_name,
      lastName: data.donor_last_name,
      gender: data.donor_gender,
      birthDate: data.donor_birth_date,
      nationality: data.donor_nationality,
      email: data.donor_email,
      phone: data.donor_phone_number,
      address: data.donor_address,
      marriedOrNot: data.donor_married_or_not
    }, connection);
    await connection.query(`INSERT INTO donor (donor_id, donor_type) VALUES (?, ?) ON DUPLICATE KEY UPDATE donor_type = VALUES(donor_type)`, [personnelId, data.donor_type || 'Individual']);
    await connection.commit();
    return personnelId;
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function updateDonorFromForm(donorId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(`UPDATE personnel SET personnel_first_name=?, personnel_last_name=?, personnel_gender=?, personnel_birth_date=?, personnel_nationality=?, personnel_email=?, personnel_phone_number=?, personnel_address=?, married_or_not=? WHERE personnel_id=?`,
      [data.donor_first_name, data.donor_last_name, data.donor_gender || null, data.donor_birth_date || null, data.donor_nationality || null, data.donor_email, data.donor_phone_number || null, data.donor_address || null, data.donor_married_or_not || null, donorId]);
    await connection.query(`UPDATE donor SET donor_type = ? WHERE donor_id = ?`, [data.donor_type || 'Individual', donorId]);
    await connection.commit();
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function deleteDonorCascade(donorId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('DELETE FROM donor WHERE donor_id = ?', [donorId]);
    const [employeeRows] = await connection.query('SELECT 1 FROM employee WHERE employee_id = ? LIMIT 1', [donorId]);
    const [supplierRows] = await connection.query('SELECT 1 FROM supplier WHERE supplier_id = ? LIMIT 1', [donorId]);
    if (!employeeRows.length && !supplierRows.length) await connection.query('DELETE FROM personnel WHERE personnel_id = ?', [donorId]);
    await connection.commit();
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function createEmployeeFromForm(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const personnelId = await createOrReusePersonnel({
      firstName: data.employee_first_name,
      lastName: data.employee_last_name,
      gender: data.employee_gender,
      birthDate: data.employee_birth_date,
      nationality: data.employee_nationality,
      email: data.employee_email,
      phone: data.employee_phone_number,
      address: data.employee_address,
      marriedOrNot: data.employee_married_or_not
    }, connection);
    await connection.query(`INSERT INTO employee (employee_id, paid_or_volunteer, employee_title) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE paid_or_volunteer=VALUES(paid_or_volunteer), employee_title=VALUES(employee_title)`, [personnelId, data.paid_or_volunteer || 'Volunteer', data.employee_title || null]);
    await connection.commit();
    return personnelId;
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function updateEmployeeFromForm(employeeId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(`UPDATE personnel SET personnel_first_name=?, personnel_last_name=?, personnel_gender=?, personnel_birth_date=?, personnel_nationality=?, personnel_email=?, personnel_phone_number=?, personnel_address=?, married_or_not=? WHERE personnel_id=?`,
      [data.employee_first_name, data.employee_last_name, data.employee_gender || null, data.employee_birth_date || null, data.employee_nationality || null, data.employee_email, data.employee_phone_number || null, data.employee_address || null, data.employee_married_or_not || null, employeeId]);
    await connection.query(`UPDATE employee SET paid_or_volunteer=?, employee_title=? WHERE employee_id=?`, [data.paid_or_volunteer || 'Volunteer', data.employee_title || null, employeeId]);
    await connection.commit();
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function deleteEmployeeCascadeCustom(employeeId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('DELETE FROM employee WHERE employee_id = ?', [employeeId]);
    const [donorRows] = await connection.query('SELECT 1 FROM donor WHERE donor_id = ? LIMIT 1', [employeeId]);
    const [supplierRows] = await connection.query('SELECT 1 FROM supplier WHERE supplier_id = ? LIMIT 1', [employeeId]);
    if (!donorRows.length && !supplierRows.length) await connection.query('DELETE FROM personnel WHERE personnel_id = ?', [employeeId]);
    await connection.commit();
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function createSupplierFromForm(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const personnelId = await createOrReusePersonnel({
      firstName: data.supplier_first_name,
      lastName: data.supplier_last_name,
      gender: data.supplier_gender,
      birthDate: data.supplier_birth_date,
      nationality: data.supplier_nationality,
      email: data.supplier_email,
      phone: data.supplier_phone_number,
      address: data.supplier_address,
      marriedOrNot: data.supplier_married_or_not
    }, connection);
    await connection.query(`INSERT INTO supplier (supplier_id, company_name) VALUES (?, ?) ON DUPLICATE KEY UPDATE company_name = VALUES(company_name)`, [personnelId, data.company_name || null]);
    await connection.commit();
    return personnelId;
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function updateSupplierFromForm(supplierId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(`UPDATE personnel SET personnel_first_name=?, personnel_last_name=?, personnel_gender=?, personnel_birth_date=?, personnel_nationality=?, personnel_email=?, personnel_phone_number=?, personnel_address=?, married_or_not=? WHERE personnel_id=?`,
      [data.supplier_first_name, data.supplier_last_name, data.supplier_gender || null, data.supplier_birth_date || null, data.supplier_nationality || null, data.supplier_email, data.supplier_phone_number || null, data.supplier_address || null, data.supplier_married_or_not || null, supplierId]);
    await connection.query(`UPDATE supplier SET company_name=? WHERE supplier_id=?`, [data.company_name || null, supplierId]);
    await connection.commit();
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

async function deleteSupplierCascadeCustom(supplierId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('DELETE FROM supplier WHERE supplier_id = ?', [supplierId]);
    const [donorRows] = await connection.query('SELECT 1 FROM donor WHERE donor_id = ? LIMIT 1', [supplierId]);
    const [employeeRows] = await connection.query('SELECT 1 FROM employee WHERE employee_id = ? LIMIT 1', [supplierId]);
    if (!donorRows.length && !employeeRows.length) await connection.query('DELETE FROM personnel WHERE personnel_id = ?', [supplierId]);
    await connection.commit();
  } catch (e) { await connection.rollback(); throw e; } finally { connection.release(); }
}

const comparisonOperations = [
  { value: 'count', label: 'Count rows' },
  { value: 'sum', label: 'Sum numeric field' },
  { value: 'avg', label: 'Average numeric field' },
  { value: 'min', label: 'Minimum numeric field' },
  { value: 'max', label: 'Maximum numeric field' }
];

const chartTypeOptions = ['bar', 'line', 'pie', 'doughnut'];


const analyticsTableAliasMap = {
  donor: ['donor', 'donors', 'doner', 'doners', '捐赠人', '捐款人'],
  donation: ['donation', 'donations', '捐款', '捐赠', '捐款记录'],
  employee: ['employee', 'employees', 'staff', '工作人员', '员工'],
  schedule: ['schedule', 'schedules', '排班', '工时', '工作安排'],
  event: ['event', 'events', '活动', '项目', 'outreach'],
  event_employee: ['event assignment', 'event employee', 'event staff', '活动员工', '活动分配', 'staff assignment', '参加的活动', '参与活动'],
  product: ['product', 'products', 'gift', 'gifts', '礼物', '产品', '周边'],
  inventory: ['inventory', 'stock', '库存', '存货'],
  feedback: ['feedback', '反馈', '意见'],
  receivable: ['receivable', 'receivables', '应收', '收款'],
  payable: ['payable', 'payables', '应付', '支出'],
  gift_distribution: ['gift distribution', 'distribution', 'delivery', 'shipping', '配送', '运输', '发货', '礼物配送']
};

const analyticsFieldAliasMap = {
  'donor.donor_id': ['donor id', '捐赠人id', 'donor'],
  'personnel.personnel_gender': ['gender', 'sex', '性别', '男女', 'male', 'female'],
  'personnel.personnel_birth_date': ['birthday', 'birth date', '出生日期', '生日'],
  'personnel.personnel_nationality': ['nationality', '国籍', 'country of donor', 'donor country', '捐赠人国家', 'donor nationality', 'person nationality'],
  'personnel.personnel_email': ['email', '邮箱'],
  'personnel.married_or_not': ['married', 'marital status', '是否结婚', '婚姻状态', '结婚'],
  'donation.donation_id': ['donation id', '捐款id'],
  'donation.donation_date': ['donation date', '捐款日期', '捐赠日期'],
  'donation.donation_amount': ['donation amount', 'amount', '捐款金额', '捐赠金额', '总额', '金额'],
  'donation.donation_channel': ['channel', 'donation channel', '渠道'],
  'donation.donation_payment_method': ['payment method', '支付方式', '付款方式'],
  'employee.employee_id': ['employee id', 'staff id', '员工id'],
  'personnel.personnel_first_name': ['first name', 'employee first name', 'staff first name', '名'],
  'personnel.personnel_last_name': ['last name', 'employee last name', 'staff last name', '姓'],
  'employee.paid_or_volunteer': ['paid or volunteer', 'role type', 'volunteer', 'paid', '员工类型', '志愿者'],
  'event_employee.event_id': ['assigned event', 'attended event', 'participated event', '参加的活动', '参与的活动', 'event attended'],
  'event_employee.employee_id': ['assigned employee', 'assigned staff', '活动员工', '被分配员工'],
  'schedule.work_date': ['work date', '排班日期', '工作日期'],
  'schedule.hours_worked': ['hours', 'hours worked', '工时', '工作时长'],
  'schedule.daily_hourly_rate': ['hourly rate', 'daily rate', '时薪', '工资率'],
  'event.event_id': ['event id', '活动id'],
  'event.event_date': ['event date', '活动日期'],
  'event.event_city': ['event city', 'city', '城市'],
  'event.event_country': ['event country', 'country', '国家'],
  'event.event_money_expend': ['event cost', 'event spend', '活动支出', '活动花费'],
  'event.event_bonus_per_person': ['bonus', 'bonus per person', '人均奖金', '员工奖金'],
  'product.product_id': ['product id', '产品id'],
  'product.product_name': ['product name', 'gift name', '产品名称', '礼物名称', 'product'],
  'product.product_type': ['product type', 'type', '产品种类', '种类'],
  'product.product_language': ['language', '语言'],
  'product.unit_cost': ['unit cost', 'cost', '成本', '单价'],
  'inventory.current_stock': ['stock', 'inventory', '库存', '存货数量', 'stock quantity'],
  'feedback.feedback_id': ['feedback id', '反馈id'],
  'feedback.event_or_not': ['feedback type', 'is event feedback', '活动反馈'],
  'receivable.receivable_date': ['receivable date', '应收日期'],
  'receivable.receivable_amount': ['receivable amount', '应收金额'],
  'payable.payable_date': ['payable date', '应付日期'],
  'payable.payable_amount': ['payable amount', '应付金额', '支出金额'],
  'gift_distribution.delivery_status': ['delivery status', 'shipping status', '配送状态', '运输状态', '发货状态'],
  'gift_distribution.distribute_date': ['distribute date', 'delivery date', '发货日期', '配送日期'],
  'gift_distribution.distribution_id': ['distribution id', '配送id']
};

const analyticsQuestionExamplePrompts = [
  'Among all donors, how many share the same birthday?',
  'Show the donation total by payment method.',
  'How many new donors did event 3 attract?',
  'Compare inventory stock by product name.',
  'What is the donor gender ratio among people who gave feedback?',
  'Show the marital status ratio of all registered personnel.'
];

const defaultTodayDateFields = new Set([
  'schedule.work_date',
  'event.event_date',
  'donation.donation_date',
  'gift_distribution.distribute_date',
  'receivable.receivable_date',
  'payable.payable_date'
]);

function decorateGiftDistributionRows(rows) {
  return rows.map((row) => {
    const status = String(row.delivery_status || 'pending').toLowerCase();
    const stageIndex = { pending: 1, shipped: 2, delivered: 3 }[status] || 1;
    return {
      ...row,
      stageIndex,
      statusLabel: status.charAt(0).toUpperCase() + status.slice(1)
    };
  });
}

function getDefaultPeriodRange() {
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - 90);
  return {
    startDate: formatDateForInput(start),
    endDate: formatDateForInput(end)
  };
}

const explorerFieldCatalog = {};
const analyticsFieldCatalog = {};
for (const [tableName, tableMeta] of Object.entries(analyticsTables)) {
  for (const dimension of tableMeta.dimensions || []) {
    const key = `${tableName}.${dimension.field}`;
    const existing = analyticsFieldCatalog[key] || {};
    const payload = {
      ...existing,
      key,
      table: tableName,
      field: dimension.field,
      label: `${tableMeta.label} · ${dimension.label}`,
      shortLabel: dimension.label,
      type: dimension.type,
      options: dimension.options || [],
      dimensionAllowed: true,
      measureAllowed: existing.measureAllowed || false
    };
    analyticsFieldCatalog[key] = payload;
    explorerFieldCatalog[key] = {
      key,
      table: tableName,
      field: dimension.field,
      label: `${tableMeta.label} · ${dimension.label}`,
      shortLabel: dimension.label,
      type: dimension.type,
      options: dimension.options || []
    };
  }
  for (const measure of tableMeta.measures || []) {
    const key = `${tableName}.${measure.field}`;
    const existing = analyticsFieldCatalog[key] || {};
    analyticsFieldCatalog[key] = {
      ...existing,
      key,
      table: tableName,
      field: measure.field,
      label: `${tableMeta.label} · ${measure.label}`,
      shortLabel: measure.label,
      type: measure.type,
      options: measure.options || existing.options || [],
      dimensionAllowed: existing.dimensionAllowed || false,
      measureAllowed: true
    };
  }
}

const analyticsFieldGroups = Object.entries(analyticsTables).map(([tableName, tableMeta]) => ({
  key: tableName,
  label: tableMeta.label,
  options: Object.values(explorerFieldCatalog)
    .filter((item) => item.table === tableName)
    .sort((a, b) => a.label.localeCompare(b.label))
}));

const analyticsTableOptions = Object.entries(analyticsTables).map(([key, value]) => ({
  key,
  label: value.label
}));

const analyticsFieldOptions = Object.values(analyticsFieldCatalog).sort((a, b) => a.label.localeCompare(b.label));
const dimensionFieldOptions = analyticsFieldOptions.filter((item) => item.dimensionAllowed);
const measureFieldOptions = analyticsFieldOptions.filter((item) => item.measureAllowed && item.type === 'number');
const explorerColumnOptions = Object.values(explorerFieldCatalog).sort((a, b) => a.label.localeCompare(b.label));

const joinAdjacency = {};
for (const relation of joinRelationships) {
  if (!joinAdjacency[relation.leftTable]) joinAdjacency[relation.leftTable] = [];
  if (!joinAdjacency[relation.rightTable]) joinAdjacency[relation.rightTable] = [];
  joinAdjacency[relation.leftTable].push({
    fromTable: relation.leftTable,
    fromKey: relation.leftKey,
    toTable: relation.rightTable,
    toKey: relation.rightKey
  });
  joinAdjacency[relation.rightTable].push({
    fromTable: relation.rightTable,
    fromKey: relation.rightKey,
    toTable: relation.leftTable,
    toKey: relation.leftKey
  });
}

app.disable('x-powered-by');
app.set('query parser', 'simple');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use((req, res, next) => {
  const host = req.get('host') || '';
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
    return res.status(400).send('Open the application using its localhost address.');
  }
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/vendor/chart.js', (req, res) => {
  res.sendFile(path.join(path.dirname(require.resolve('chart.js')), 'chart.umd.min.js'));
});
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(methodOverride('_method'));
app.use(session({
  name: 'eldercare.sid',
  secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 8 }
}));

app.use((req, res, next) => {
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!readOnly && !equalStrings(req.body?._csrf, req.session.csrfToken)) {
    return res.status(403).send('The form expired. Reload the page and try again.');
  }
  res.set('Cache-Control', 'no-store');
  res.locals.appCurrency = APP_CURRENCY;
  res.locals.currentPath = req.path;
  res.locals.currentUser = req.session.user || null;
  res.locals.csrfToken = req.session.csrfToken || (req.session.csrfToken = randomBytes(24).toString('hex'));
  res.locals.tableConfigs = tables;
  res.locals.navigation = navigation;
  res.locals.navigationMeta = navigationMeta;
  next();
});

function getLocalDateParts(value = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const parts = formatter.formatToParts(value).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day
  };
}

function getTodayString() {
  const parts = getLocalDateParts(new Date());
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatDateForInput(value) {
  if (!value) return '';
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = getLocalDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatDisplayDate(value) {
  if (!value) return '—';
  const normalized = formatDateForInput(value);
  if (!normalized) return '—';
  const [year, month, day] = normalized.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatCurrency(value) {
  const number = Number(value || 0);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: APP_CURRENCY
  }).format(number);
}

async function createDonationWithReceivable({ donation_date, donation_amount, donation_channel, donation_payment_method, donor_id }) {
  const effectiveDonationDate = donation_date || getTodayString();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [donationResult] = await connection.query(
      `INSERT INTO donation (donation_date, donation_amount, donation_channel, donation_payment_method, donor_id)
       VALUES (?, ?, ?, ?, ?)`,
      [effectiveDonationDate, donation_amount, donation_channel, donation_payment_method, donor_id]
    );

    await connection.query(
      `INSERT INTO receivable (receivable_date, receivable_amount, donation_id)
       VALUES (?, ?, ?)`,
      [effectiveDonationDate, donation_amount, donationResult.insertId]
    );

    await connection.commit();
    return donationResult.insertId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function syncReceivableForDonation(donationId, donationDate, donationAmount, connection = null) {
  const effectiveDonationDate = donationDate || getTodayString();
  const executor = connection || pool;
  const [rows] = await executor.query(
    `SELECT receivable_id FROM receivable WHERE donation_id = ? ORDER BY receivable_id ASC LIMIT 1`,
    [donationId]
  );

  if (rows.length) {
    await executor.query(
      `UPDATE receivable
       SET receivable_date = ?, receivable_amount = ?
       WHERE receivable_id = ?`,
      [effectiveDonationDate, donationAmount, rows[0].receivable_id]
    );
  } else {
    await executor.query(
      `INSERT INTO receivable (receivable_date, receivable_amount, donation_id)
       VALUES (?, ?, ?)`,
      [effectiveDonationDate, donationAmount, donationId]
    );
  }
}

async function updateDonationAndReceivable(donationId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `UPDATE donation
       SET donation_date = ?, donation_amount = ?, donation_channel = ?, donation_payment_method = ?, donor_id = ?
       WHERE donation_id = ?`,
      [data.donation_date, data.donation_amount, data.donation_channel, data.donation_payment_method, data.donor_id, donationId]
    );
    await syncReceivableForDonation(donationId, data.donation_date, data.donation_amount, connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteDonationCascade(donationId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [distributionRows] = await connection.query(
      'SELECT distribution_id FROM gift_distribution WHERE donation_id = ?',
      [donationId]
    );
    for (const row of distributionRows) {
      await deleteGiftDistributionAndRestoreInventory(row.distribution_id, connection);
    }
    await connection.query('DELETE FROM receivable WHERE donation_id = ?', [donationId]);
    await connection.query('DELETE FROM donation WHERE donation_id = ?', [donationId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getProductUnitCost(productId, executor = pool) {
  const [rows] = await executor.query('SELECT IFNULL(unit_cost, 0) AS unit_cost FROM product WHERE product_id = ? LIMIT 1', [productId]);
  if (!rows.length) {
    throw new Error('Selected product could not be found.');
  }
  return Number(rows[0].unit_cost || 0);
}

async function getInventoryRowById(inventoryId, executor = pool) {
  const [rows] = await executor.query('SELECT inventory_id, product_id, IFNULL(current_stock, 0) AS current_stock FROM inventory WHERE inventory_id = ? FOR UPDATE', [inventoryId]);
  return rows[0] || null;
}

async function getInventoryRowByProduct(productId, executor = pool) {
  const [rows] = await executor.query('SELECT inventory_id, product_id, IFNULL(current_stock, 0) AS current_stock FROM inventory WHERE product_id = ? FOR UPDATE', [productId]);
  return rows[0] || null;
}

async function applyInventoryDeltaForProduct(productId, delta, executor = pool) {
  const row = await getInventoryRowByProduct(productId, executor);
  if (!row) {
    throw new Error('No inventory row exists for the selected product. Please create the inventory row first.');
  }

  const currentStock = Number(row.current_stock || 0);
  const nextStock = currentStock + Number(delta || 0);
  if (nextStock < 0) {
    throw new Error('Not enough stock is available for this gift distribution.');
  }

  await executor.query('UPDATE inventory SET current_stock = ? WHERE inventory_id = ?', [nextStock, row.inventory_id]);
  return { ...row, current_stock: nextStock };
}

async function recordInventoryIncreasePayable({ inventoryId, productId, quantityAdded, actionDate }, executor = pool) {
  const added = Number(quantityAdded || 0);
  if (added <= 0) return null;

  const unitCost = await getProductUnitCost(productId, executor);
  const payableAmount = added * unitCost;
  if (payableAmount <= 0) return null;

  const payableDate = actionDate || getTodayString();
  const [payableResult] = await executor.query(
    `INSERT INTO payable (payable_date, payable_amount, product_id)
     VALUES (?, ?, ?)`,
    [payableDate, payableAmount, productId]
  );

  return payableResult.insertId;
}

async function getScheduleRowById(scheduleId, executor = pool) {
  const [rows] = await executor.query(
    `SELECT schedule_id, employee_id, work_date, IFNULL(hours_worked, 0) AS hours_worked, IFNULL(daily_hourly_rate, 0) AS daily_hourly_rate
     FROM schedule WHERE schedule_id = ? LIMIT 1`,
    [scheduleId]
  );
  return rows[0] || null;
}

async function syncEmployeeDatePayable(employeeId, workDate, executor = pool) {
  if (!employeeId || !workDate) return;
  const [aggregateRows] = await executor.query(
    `SELECT employee_id, work_date,
            SUM(IFNULL(hours_worked, 0) * IFNULL(daily_hourly_rate, 0)) AS total_amount
     FROM schedule
     WHERE employee_id = ? AND work_date = ?
     GROUP BY employee_id, work_date`,
    [employeeId, workDate]
  );

  const [payableRows] = await executor.query(
    `SELECT payable_id
     FROM payable
     WHERE employee_id = ? AND payable_date = ?
       AND NOT EXISTS (SELECT 1 FROM event_bonus_payable b WHERE b.payable_id = payable.payable_id)
     ORDER BY payable_id ASC`,
    [employeeId, workDate]
  );

  const primaryPayableId = payableRows[0]?.payable_id || null;
  const extraPayableIds = payableRows.slice(1).map((row) => row.payable_id);
  if (extraPayableIds.length) {
    await executor.query(`DELETE FROM payable WHERE payable_id IN (${extraPayableIds.map(() => '?').join(',')})`, extraPayableIds);
  }

  if (!aggregateRows.length || Number(aggregateRows[0].total_amount || 0) <= 0) {
    if (primaryPayableId) {
      await executor.query('DELETE FROM payable WHERE payable_id = ?', [primaryPayableId]);
    }
    return;
  }

  const totalAmount = Number(aggregateRows[0].total_amount || 0);
  if (primaryPayableId) {
    await executor.query(
      `UPDATE payable
       SET payable_date = ?, payable_amount = ?, employee_id = ?
       WHERE payable_id = ?`,
      [workDate, totalAmount, employeeId, primaryPayableId]
    );
  } else {
    await executor.query(
      `INSERT INTO payable (payable_date, payable_amount, employee_id)
       VALUES (?, ?, ?)`,
      [workDate, totalAmount, employeeId]
    );
  }
}

async function createInventoryWithPayable(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.query(
      'INSERT INTO inventory (product_id, current_stock) VALUES (?, ?)',
      [data.product_id, data.current_stock]
    );
    if (Number(data.current_stock || 0) > 0) {
      await recordInventoryIncreasePayable({
        inventoryId: result.insertId,
        productId: data.product_id,
        quantityAdded: data.current_stock,
        actionDate: getTodayString()
      }, connection);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateInventoryWithPayable(inventoryId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const currentRow = await getInventoryRowById(inventoryId, connection);
    if (!currentRow) {
      throw new Error('Inventory row not found.');
    }
    if (Number(currentRow.product_id) !== Number(data.product_id)) {
      throw new Error('Changing the product on an existing inventory row is not supported. Create a new inventory row instead.');
    }

    const nextStock = Number(data.current_stock || 0);
    const previousStock = Number(currentRow.current_stock || 0);
    const delta = nextStock - previousStock;

    await connection.query(
      'UPDATE inventory SET current_stock = ? WHERE inventory_id = ?',
      [nextStock, inventoryId]
    );

    if (delta > 0) {
      await recordInventoryIncreasePayable({
        inventoryId,
        productId: data.product_id,
        quantityAdded: delta,
        actionDate: getTodayString()
      }, connection);
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function createGiftDistributionAndAdjustInventory(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await applyInventoryDeltaForProduct(data.product_id, -1, connection);
    await connection.query(
      `INSERT INTO gift_distribution (donation_id, product_id, distribute_date, delivery_status)
       VALUES (?, ?, ?, ?)`,
      [data.donation_id, data.product_id, data.distribute_date || getTodayString(), data.delivery_status || 'pending']
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateGiftDistributionAndAdjustInventory(distributionId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(
      'SELECT distribution_id, product_id FROM gift_distribution WHERE distribution_id = ? FOR UPDATE',
      [distributionId]
    );
    if (!rows.length) {
      throw new Error('Gift distribution row not found.');
    }
    const existing = rows[0];

    if (Number(existing.product_id) !== Number(data.product_id)) {
      await applyInventoryDeltaForProduct(existing.product_id, 1, connection);
      await applyInventoryDeltaForProduct(data.product_id, -1, connection);
    }

    await connection.query(
      `UPDATE gift_distribution
       SET donation_id = ?, product_id = ?, distribute_date = ?, delivery_status = ?
       WHERE distribution_id = ?`,
      [data.donation_id, data.product_id, data.distribute_date || getTodayString(), data.delivery_status || 'pending', distributionId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteGiftDistributionAndRestoreInventory(distributionId, connection = null) {
  const ownsConnection = !connection;
  const executor = connection || await pool.getConnection();
  try {
    if (ownsConnection) await executor.beginTransaction();
    const [rows] = await executor.query(
      'SELECT distribution_id, product_id FROM gift_distribution WHERE distribution_id = ? FOR UPDATE',
      [distributionId]
    );
    if (!rows.length) {
      if (ownsConnection) await executor.commit();
      return;
    }
    const existing = rows[0];
    await executor.query('DELETE FROM gift_distribution WHERE distribution_id = ?', [distributionId]);
    await applyInventoryDeltaForProduct(existing.product_id, 1, executor);
    if (ownsConnection) await executor.commit();
  } catch (error) {
    if (ownsConnection) await executor.rollback();
    throw error;
  } finally {
    if (ownsConnection) executor.release();
  }
}

async function createScheduleAndPayable(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `INSERT INTO schedule (employee_id, work_date, hours_worked, daily_hourly_rate)
       VALUES (?, ?, ?, ?)`,
      [data.employee_id, data.work_date || getTodayString(), data.hours_worked, data.daily_hourly_rate]
    );
    await syncEmployeeDatePayable(data.employee_id, data.work_date || getTodayString(), connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateScheduleAndPayable(scheduleId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const existing = await getScheduleRowById(scheduleId, connection);
    if (!existing) {
      throw new Error('Schedule row not found.');
    }

    await connection.query(
      `UPDATE schedule
       SET employee_id = ?, work_date = ?, hours_worked = ?, daily_hourly_rate = ?
       WHERE schedule_id = ?`,
      [data.employee_id, data.work_date || getTodayString(), data.hours_worked, data.daily_hourly_rate, scheduleId]
    );

    const combos = new Map();
    combos.set(`${existing.employee_id}|${formatDateForInput(existing.work_date)}`, {
      employeeId: existing.employee_id,
      workDate: formatDateForInput(existing.work_date)
    });
    combos.set(`${data.employee_id}|${data.work_date}`, {
      employeeId: data.employee_id,
      workDate: data.work_date || getTodayString()
    });

    for (const combo of combos.values()) {
      await syncEmployeeDatePayable(combo.employeeId, combo.workDate, connection);
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteScheduleCascade(scheduleId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const existing = await getScheduleRowById(scheduleId, connection);
    await connection.query('DELETE FROM schedule WHERE schedule_id = ?', [scheduleId]);
    if (existing) {
      await syncEmployeeDatePayable(existing.employee_id, formatDateForInput(existing.work_date), connection);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getEventAggregatePayable(eventId, executor = pool) {
  const [rows] = await executor.query(
    `SELECT e.event_id, e.event_date,
            IFNULL(e.event_money_expend, 0) AS event_money_expend,
            IFNULL(e.event_bonus_per_person, 0) AS event_bonus_per_person,
            COUNT(ee.employee_id) AS assigned_count
     FROM event e
     LEFT JOIN event_employee ee ON e.event_id = ee.event_id
     WHERE e.event_id = ?
     GROUP BY e.event_id, e.event_date, e.event_money_expend, e.event_bonus_per_person`,
    [eventId]
  );
  return rows[0] || null;
}

async function syncEventPayable(eventId, executor = pool) {
  const aggregate = await getEventAggregatePayable(eventId, executor);
  const [payableRows] = await executor.query(
    `SELECT payable_id FROM payable WHERE event_id = ? ORDER BY payable_id ASC`,
    [eventId]
  );
  const primaryPayableId = payableRows[0]?.payable_id || null;
  const extraPayableIds = payableRows.slice(1).map((row) => row.payable_id);
  if (extraPayableIds.length) {
    await executor.query(`DELETE FROM payable WHERE payable_id IN (${extraPayableIds.map(() => '?').join(',')})`, extraPayableIds);
  }

  if (!aggregate) {
    if (primaryPayableId) {
      await executor.query('DELETE FROM payable WHERE payable_id = ?', [primaryPayableId]);
    }
    return;
  }

  const totalAmount = Number(aggregate.event_money_expend || 0);

  if (totalAmount > 0) {
    if (primaryPayableId) {
      await executor.query(
        `UPDATE payable
         SET payable_date = ?, payable_amount = ?, event_id = ?, employee_id = NULL, product_id = NULL
         WHERE payable_id = ?`,
        [getTodayString(), totalAmount, eventId, primaryPayableId]
      );
    } else {
      await executor.query(
        `INSERT INTO payable (payable_date, payable_amount, event_id)
         VALUES (?, ?, ?)`,
        [getTodayString(), totalAmount, eventId]
      );
    }
  } else if (primaryPayableId) {
    await executor.query('DELETE FROM payable WHERE payable_id = ?', [primaryPayableId]);
  }
}

async function syncEventBonusPayables(eventId, connection) {
  const [events] = await connection.execute(
    'SELECT event_date, event_bonus_per_person FROM event WHERE event_id = ? FOR UPDATE', [eventId]
  );
  if (!events.length) return;
  const event = events[0];
  const [links] = await connection.execute(
    `SELECT b.employee_id, b.payable_id, ee.employee_id IS NOT NULL AS assigned
     FROM event_bonus_payable b
     LEFT JOIN event_employee ee ON ee.event_id = b.event_id AND ee.employee_id = b.employee_id
     WHERE b.event_id = ?`, [eventId]
  );
  const bonusActive = Number(event.event_bonus_per_person) > 0;
  for (const link of links) {
    if (bonusActive && link.assigned) {
      await connection.execute('UPDATE payable SET payable_date = ?, payable_amount = ? WHERE payable_id = ?',
        [event.event_date, event.event_bonus_per_person, link.payable_id]);
    } else {
      await connection.execute('DELETE FROM payable WHERE payable_id = ?', [link.payable_id]);
    }
  }
  if (!bonusActive) return;
  const [unpaid] = await connection.execute(
    `SELECT ee.employee_id FROM event_employee ee
     LEFT JOIN event_bonus_payable b ON b.event_id = ee.event_id AND b.employee_id = ee.employee_id
     WHERE ee.event_id = ? AND b.payable_id IS NULL`, [eventId]
  );
  for (const { employee_id } of unpaid) {
    const [result] = await connection.execute(
      'INSERT INTO payable (payable_date, payable_amount, employee_id) VALUES (?, ?, ?)',
      [event.event_date, event.event_bonus_per_person, employee_id]
    );
    await connection.execute('INSERT INTO event_bonus_payable (event_id, employee_id, payable_id) VALUES (?, ?, ?)',
      [eventId, employee_id, result.insertId]);
  }
}

async function deleteEventBonusPayables(eventId, connection) {
  await connection.execute(
    `DELETE p FROM payable p JOIN event_bonus_payable b ON b.payable_id = p.payable_id
     WHERE b.event_id = ?`, [eventId]
  );
}

async function createEventAndPayable(data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const primaryDonorId = data.donor_id ? Number(data.donor_id) : null;
    const [result] = await connection.query(
      `INSERT INTO event (event_date, event_city, event_province, event_country, event_money_expend, event_bonus_per_person)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [data.event_date || getTodayString(), data.event_city, data.event_province, data.event_country, data.event_money_expend, data.event_bonus_per_person]
    );
    if (primaryDonorId) {
      await connection.query(`INSERT INTO event_donor (event_id, donor_id) VALUES (?, ?)`, [result.insertId, primaryDonorId]);
    }
    await syncEventPayable(result.insertId, connection);
    await syncEventBonusPayables(result.insertId, connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateEventAndPayable(eventId, data) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const primaryDonorId = data.donor_id ? Number(data.donor_id) : null;
    await connection.query(
      `UPDATE event
       SET event_date = ?, event_city = ?, event_province = ?, event_country = ?, event_money_expend = ?, event_bonus_per_person = ?
       WHERE event_id = ?`,
      [data.event_date || getTodayString(), data.event_city, data.event_province, data.event_country, data.event_money_expend, data.event_bonus_per_person, eventId]
    );
    await connection.query('DELETE FROM event_donor WHERE event_id = ?', [eventId]);
    if (primaryDonorId) {
      await connection.query('INSERT INTO event_donor (event_id, donor_id) VALUES (?, ?)', [eventId, primaryDonorId]);
    }
    await syncEventPayable(eventId, connection);
    await syncEventBonusPayables(eventId, connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteEventCascade(eventId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute('SELECT event_id FROM event WHERE event_id = ? FOR UPDATE', [eventId]);
    await deleteEventBonusPayables(eventId, connection);
    await connection.query('DELETE FROM payable WHERE event_id = ?', [eventId]);
    await connection.query('DELETE FROM event_employee WHERE event_id = ?', [eventId]);
    await connection.query('DELETE FROM event_donor WHERE event_id = ?', [eventId]);
    await connection.query('DELETE FROM event WHERE event_id = ?', [eventId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function normalizeBody(tableName, config, body) {
  const data = {};
  for (const field of config.fields) {
    let value = body[field.name];
    if (field.type === 'foreign-multiple') {
      value = uniqueArray(normalizeArray(body[field.name]).map(String));
    } else if (field.type === 'boolean') {
      value = body[field.name] ? 1 : 0;
    } else if (field.type === 'date') {
      if (!value && defaultTodayDateFields.has(`${tableName}.${field.name}`)) {
        value = getTodayString();
      } else if (value) {
        value = formatDateForInput(value);
      } else {
        value = null;
      }
    } else if (value === '') {
      value = null;
    }
    data[field.name] = value;
  }
  return data;
}

function buildDefaultCreateRow(tableName, config) {
  const row = {};
  for (const field of config.fields) {
    row[field.name] = field.type === 'foreign-multiple'
      ? []
      : field.type === 'date' && defaultTodayDateFields.has(`${tableName}.${field.name}`)
        ? getTodayString()
        : '';
  }
  return row;
}

async function getForeignOptions(field) {
  if (field.type !== 'foreign' && field.type !== 'foreign-multiple') return [];
  const sourceSql = getSourceWithAlias(field.refTable, 'ref_src');
  const sql = `SELECT ${field.refValue} AS value, ${field.refLabelSql} AS label FROM ${sourceSql} ORDER BY label ASC`;
  const [rows] = await pool.query(sql);
  return rows;
}

async function getFormOptions(config) {
  const options = {};
  for (const field of config.fields) {
    if (field.type === 'foreign' || field.type === 'foreign-multiple') {
      options[field.name] = await getForeignOptions(field);
    }
  }
  return options;
}

function requirePortalRole(role) {
  return async (req, res, next) => {
    const user = req.session.user;
    if (user?.role === role) {
      const profile = await getPersonnelWithRolesById(user.id);
      if (profile?.['is_' + role]) return next();
    }
    res.redirect('/auth?message=Sign+in+with+a+portal+account+that+has+access');
  };
}

const requireDonor = requirePortalRole('donor');
const requireEmployee = requirePortalRole('employee');
const requireSupplier = requirePortalRole('supplier');

function requireManager(req, res, next) {
  if (req.session.user?.role === 'manager') return next();
  return res.redirect('/auth?message=Please+log+in+with+a+manager+account+to+open+the+management+workspace');
}

async function getPersonnelWithRolesById(personnelId, executor = pool) {
  const [rows] = await executor.execute(
    `SELECT p.personnel_id, p.personnel_first_name, p.personnel_last_name, p.personnel_email,
            d.donor_id IS NOT NULL AS is_donor,
            e.employee_id IS NOT NULL AS is_employee,
            s.supplier_id IS NOT NULL AS is_supplier
     FROM personnel p
     LEFT JOIN donor d ON d.donor_id = p.personnel_id
     LEFT JOIN employee e ON e.employee_id = p.personnel_id
     LEFT JOIN supplier s ON s.supplier_id = p.personnel_id
     WHERE p.personnel_id = ?`,
    [personnelId]
  );
  return rows[0] || null;
}

function getProfileRoleList(profile) {
  return ROLE_NAMES.filter((role) => profile?.['is_' + role]);
}

async function signInAs(req, res, role, profile) {
  await regenerateSession(req);
  req.session.user = {
    role,
    id: profile.personnel_id,
    name: [profile.personnel_first_name, profile.personnel_last_name].join(' ').trim(),
    email: profile.personnel_email
  };
  res.redirect(303, '/' + role + '/dashboard');
}

async function listPublicEvents(limit) {
  const [events] = await pool.execute(
    'SELECT event_date, event_city, event_province, event_country FROM event ORDER BY event_date DESC, event_id DESC LIMIT ?',
    [limit]
  );
  return events;
}

async function getDonorProfile(donorId) {
  return getDonorProfileView(donorId, pool);
}

async function getDonorDashboardData(donorId) {
  const donor = await getDonorProfile(donorId);

  const [donations] = await pool.query(
    `SELECT donation_id, donation_date, donation_amount, donation_channel, donation_payment_method
     FROM donation
     WHERE donor_id = ?
     ORDER BY donation_date DESC, donation_id DESC`,
    [donorId]
  );

  const [feedbackRows] = await pool.query(
    `SELECT feedback_id, event_or_not, feedback_message
     FROM feedback
     WHERE donor_id = ?
     ORDER BY feedback_id DESC
     LIMIT 5`,
    [donorId]
  );

  const [events] = await pool.query(
    `SELECT event_id, event_date, event_city, event_province, event_country, event_money_expend
     FROM event
     ORDER BY event_date DESC, event_id DESC
     LIMIT 6`
  );

  const [distributionRows] = await pool.query(
    `SELECT gd.distribution_id, gd.distribute_date, gd.delivery_status, p.product_name, p.product_type
     FROM gift_distribution gd
     LEFT JOIN donation dn ON gd.donation_id = dn.donation_id
     LEFT JOIN product p ON gd.product_id = p.product_id
     WHERE dn.donor_id = ?
     ORDER BY gd.distribute_date DESC, gd.distribution_id DESC
     LIMIT 6`,
    [donorId]
  );

  const distributionTrackerRows = decorateGiftDistributionRows(distributionRows);
  const totalDonated = donations.reduce((sum, row) => sum + Number(row.donation_amount || 0), 0);

  return {
    donor,
    donations,
    feedbackRows,
    events,
    distributionRows: distributionTrackerRows,
    totalDonated,
    donationCount: donations.length
  };
}


async function getEmployeeDashboardData(employeeId) {
  const employee = await getEmployeeProfileView(employeeId, pool);

  const [schedules] = await pool.query(
    `SELECT schedule_id, work_date, hours_worked, daily_hourly_rate,
            (IFNULL(hours_worked,0) * IFNULL(daily_hourly_rate,0)) AS wage_amount
     FROM schedule
     WHERE employee_id = ?
     ORDER BY work_date DESC, schedule_id DESC`,
    [employeeId]
  );

  const [events] = await pool.query(
    `SELECT e.event_id, e.event_date, e.event_city, e.event_province, e.event_country, e.event_bonus_per_person
     FROM event_employee ee
     INNER JOIN event e ON e.event_id = ee.event_id
     WHERE ee.employee_id = ?
     ORDER BY e.event_date DESC, e.event_id DESC`,
    [employeeId]
  );

  const [payables] = await pool.query(
    `SELECT p.payable_id, p.payable_date, p.payable_amount, p.event_id, p.product_id,
            e.event_city, e.event_country, e.event_date,
            CASE
              WHEN p.event_id IS NOT NULL THEN 'Event bonus payable'
              WHEN p.product_id IS NOT NULL THEN 'Product-related payable'
              ELSE 'Employee-related payable'
            END AS payable_note
     FROM payable p
     LEFT JOIN event e ON p.event_id = e.event_id
     WHERE p.employee_id = ?
     ORDER BY p.payable_date DESC, p.payable_id DESC`,
    [employeeId]
  );

  const totalHours = schedules.reduce((sum, row) => sum + Number(row.hours_worked || 0), 0);
  const totalScheduleWages = schedules.reduce((sum, row) => sum + Number(row.wage_amount || 0), 0);
  const totalPayables = payables.reduce((sum, row) => sum + Number(row.payable_amount || 0), 0);
  const totalEventPayables = payables
    .filter((row) => row.event_id != null)
    .reduce((sum, row) => sum + Number(row.payable_amount || 0), 0);

  return {
    employee,
    schedules,
    events,
    payables,
    stats: {
      totalHours,
      totalScheduleWages,
      totalPayables,
      totalEventPayables,
      eventCount: events.length
    }
  };
}


async function getSupplierDashboardData(supplierId) {
  const supplier = await getSupplierProfileView(supplierId, pool);

  const [products] = await pool.query(
    `SELECT p.product_id, p.product_name, p.product_type, p.product_language, p.unit_cost,
            IFNULL(i.current_stock, 0) AS current_stock,
            COUNT(DISTINCT gd.distribution_id) AS distribution_count,
            MAX(gd.distribute_date) AS last_distribute_date
     FROM product p
     LEFT JOIN inventory i ON i.product_id = p.product_id
     LEFT JOIN gift_distribution gd ON gd.product_id = p.product_id
     WHERE p.supplier_id = ?
     GROUP BY p.product_id, p.product_name, p.product_type, p.product_language, p.unit_cost, current_stock
     ORDER BY p.product_name ASC, p.product_id ASC`,
    [supplierId]
  );

  const [payables] = await pool.query(
    `SELECT pb.payable_id, pb.payable_date, pb.payable_amount, pb.product_id,
            p.product_name, p.product_type, p.unit_cost
     FROM payable pb
     INNER JOIN product p ON p.product_id = pb.product_id
     WHERE p.supplier_id = ?
     ORDER BY pb.payable_date DESC, pb.payable_id DESC`,
    [supplierId]
  );

  const [deliveries] = await pool.query(
    `SELECT gd.distribution_id, gd.distribute_date, gd.delivery_status, p.product_name
     FROM gift_distribution gd
     INNER JOIN product p ON p.product_id = gd.product_id
     WHERE p.supplier_id = ?
     ORDER BY gd.distribute_date DESC, gd.distribution_id DESC
     LIMIT 20`,
    [supplierId]
  );

  const totalProducts = products.length;
  const totalStock = products.reduce((sum, row) => sum + Number(row.current_stock || 0), 0);
  const totalUnitCostValue = products.reduce((sum, row) => sum + Number(row.current_stock || 0) * Number(row.unit_cost || 0), 0);
  const totalPayables = payables.reduce((sum, row) => sum + Number(row.payable_amount || 0), 0);

  return {
    supplier,
    products,
    payables,
    deliveries,
    stats: {
      totalProducts,
      totalStock,
      totalUnitCostValue,
      totalPayables,
      deliveryCount: deliveries.length
    }
  };
}

async function getManagerDashboardData() {
  const statsQueries = {
    personnel: 'SELECT COUNT(*) AS value FROM personnel',
    donors: 'SELECT COUNT(*) AS value FROM donor',
    employees: 'SELECT COUNT(*) AS value FROM employee',
    suppliers: 'SELECT COUNT(*) AS value FROM supplier',
    events: 'SELECT COUNT(*) AS value FROM event',
    donorEmployees: 'SELECT COUNT(*) AS value FROM donor d INNER JOIN employee e ON e.employee_id = d.donor_id',
    donorSuppliers: 'SELECT COUNT(*) AS value FROM donor d INNER JOIN supplier s ON s.supplier_id = d.donor_id',
    employeeSuppliers: 'SELECT COUNT(*) AS value FROM employee e INNER JOIN supplier s ON s.supplier_id = e.employee_id',
    tripleRoles: 'SELECT COUNT(*) AS value FROM donor d INNER JOIN employee e ON e.employee_id = d.donor_id INNER JOIN supplier s ON s.supplier_id = d.donor_id',
    eventDonorLinks: 'SELECT COUNT(*) AS value FROM event_donor',
    eventEmployeeLinks: 'SELECT COUNT(*) AS value FROM event_employee',
    products: 'SELECT COUNT(*) AS value FROM product',
    inventoryRows: 'SELECT COUNT(*) AS value FROM inventory',
    donationsTotal: 'SELECT IFNULL(SUM(donation_amount), 0) AS value FROM donation',
    receivablesTotal: 'SELECT IFNULL(SUM(receivable_amount), 0) AS value FROM receivable',
    payablesTotal: 'SELECT IFNULL(SUM(payable_amount), 0) AS value FROM payable',
    pendingDistributions: "SELECT COUNT(*) AS value FROM gift_distribution WHERE delivery_status <> 'delivered'"
  };

  const stats = {};
  for (const [key, sql] of Object.entries(statsQueries)) {
    const [rows] = await pool.query(sql);
    stats[key] = rows[0]?.value ?? 0;
  }

  const [recentDonations] = await pool.query(
    `SELECT dn.donation_id, dn.donation_date, dn.donation_amount,
            CONCAT(dr.donor_first_name, ' ', dr.donor_last_name) AS donor_name
     FROM donation dn
     LEFT JOIN ${DONOR_READ_SOURCE} dr ON dn.donor_id = dr.donor_id
     ORDER BY dn.donation_id DESC
     LIMIT 6`
  );

  const [schedules] = await pool.query(
    `SELECT s.schedule_id, s.work_date, s.hours_worked, s.daily_hourly_rate,
            CONCAT(e.employee_first_name, ' ', e.employee_last_name) AS employee_name
     FROM schedule s
     LEFT JOIN ${EMPLOYEE_READ_SOURCE} e ON s.employee_id = e.employee_id
     ORDER BY s.work_date DESC, s.schedule_id DESC
     LIMIT 6`
  );

  const [lowInventory] = await pool.query(
    `SELECT i.inventory_id, i.current_stock, p.product_name, p.product_type
     FROM inventory i
     LEFT JOIN product p ON i.product_id = p.product_id
     ORDER BY i.current_stock ASC, i.inventory_id ASC
     LIMIT 6`
  );

  const [latestEvents] = await pool.query(
    `SELECT e.event_id, e.event_date, e.event_city, e.event_country, e.donor_names, e.donor_count,
            COUNT(ee.employee_id) AS assigned_staff
     FROM ${EVENT_READ_SOURCE} e
     LEFT JOIN event_employee ee ON e.event_id = ee.event_id
     GROUP BY e.event_id, e.event_date, e.event_city, e.event_country, e.donor_names, e.donor_count
     ORDER BY e.event_date DESC, e.event_id DESC
     LIMIT 6`
  );

  const reportSummary = {
    netPosition: Number(stats.receivablesTotal || 0) - Number(stats.payablesTotal || 0),
    donationCoverage: Number(stats.donationsTotal || 0) - Number(stats.payablesTotal || 0)
  };

  return { stats, recentDonations, schedules, lowInventory, latestEvents, reportSummary };
}

async function getFinancialReportData() {
  const scalarQueries = {
    totalDonations: 'SELECT IFNULL(SUM(donation_amount), 0) AS value FROM donation',
    totalReceivables: 'SELECT IFNULL(SUM(receivable_amount), 0) AS value FROM receivable',
    totalPayables: 'SELECT IFNULL(SUM(payable_amount), 0) AS value FROM payable',
    scheduleLaborCost: 'SELECT IFNULL(SUM(IFNULL(hours_worked,0) * IFNULL(daily_hourly_rate,0)), 0) AS value FROM schedule',
    eventSpend: 'SELECT IFNULL(SUM(event_money_expend), 0) AS value FROM event'
  };

  const summary = {};
  for (const [key, sql] of Object.entries(scalarQueries)) {
    const [rows] = await pool.query(sql);
    summary[key] = Number(rows[0]?.value || 0);
  }

  summary.netPosition = summary.totalReceivables - summary.totalPayables;
  summary.cashCoverage = summary.totalDonations - summary.totalPayables;

  const [payableBreakdown] = await pool.query(
    `SELECT
        CASE
          WHEN employee_id IS NOT NULL THEN 'Employee-related'
          WHEN event_id IS NOT NULL THEN 'Event-related'
          WHEN product_id IS NOT NULL THEN 'Product-related'
          ELSE 'Other'
        END AS category,
        COUNT(*) AS record_count,
        IFNULL(SUM(payable_amount), 0) AS total_amount
     FROM payable
     GROUP BY category
     ORDER BY total_amount DESC`
  );

  const [monthlyDonationsDesc] = await pool.query(
    `SELECT DATE_FORMAT(donation_date, '%Y-%m') AS month_label,
            COUNT(*) AS donation_count,
            IFNULL(SUM(donation_amount), 0) AS total_amount
     FROM donation
     GROUP BY DATE_FORMAT(donation_date, '%Y-%m')
     ORDER BY month_label DESC
     LIMIT 6`
  );
  const monthlyDonations = monthlyDonationsDesc.reverse();

  const [recentPayables] = await pool.query(
    `SELECT payable_date, payable_amount,
            CASE
              WHEN p.employee_id IS NOT NULL THEN CONCAT('Employee payout: ', COALESCE(e.employee_first_name, ''), ' ', COALESCE(e.employee_last_name, ''))
              WHEN p.event_id IS NOT NULL THEN CONCAT('Event cost: ', COALESCE(ev.event_city, 'Event'), ' ', COALESCE(ev.event_country, ''))
              WHEN p.product_id IS NOT NULL THEN CONCAT('Product purchase: ', COALESCE(pr.product_name, 'Product'))
              ELSE 'Payable record'
            END AS reference_label
     FROM payable p
     LEFT JOIN ${EMPLOYEE_READ_SOURCE} e ON p.employee_id = e.employee_id
     LEFT JOIN event ev ON p.event_id = ev.event_id
     LEFT JOIN product pr ON p.product_id = pr.product_id
     ORDER BY payable_date DESC, payable_id DESC
     LIMIT 8`
  );

  const [topDonors] = await pool.query(
    `SELECT CONCAT(d.donor_first_name, ' ', d.donor_last_name) AS donor_name,
            COUNT(n.donation_id) AS donation_count,
            IFNULL(SUM(n.donation_amount), 0) AS total_amount
     FROM ${DONOR_READ_SOURCE} d
     JOIN donation n ON d.donor_id = n.donor_id
     GROUP BY d.donor_id
     ORDER BY total_amount DESC, donation_count DESC
     LIMIT 5`
  );

  return { summary, payableBreakdown, monthlyDonations, recentPayables, topDonors };
}

function toCsvLine(values) {
  return values
    .map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`)
    .join(',');
}


function normalizeArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean);
}

function uniqueArray(values) {
  return [...new Set(values.filter(Boolean))];
}

function getExplorerField(key) {
  return explorerFieldCatalog[key] || null;
}

function getAnalyticsField(key) {
  return analyticsFieldCatalog[key] || null;
}

function findShortestJoinPath(startTable, targetTable) {
  if (startTable === targetTable) return [];
  const queue = [{ table: startTable, path: [] }];
  const visited = new Set([startTable]);

  while (queue.length) {
    const current = queue.shift();
    for (const edge of joinAdjacency[current.table] || []) {
      if (visited.has(edge.toTable)) continue;
      const nextPath = [...current.path, edge];
      if (edge.toTable === targetTable) return nextPath;
      visited.add(edge.toTable);
      queue.push({ table: edge.toTable, path: nextPath });
    }
  }

  return null;
}

function buildJoinPlan(requiredTables, baseTable) {
  const tablesNeeded = uniqueArray(requiredTables);
  if (!tablesNeeded.length) {
    throw new Error('Select at least one table to build a joined view.');
  }

  const start = baseTable || tablesNeeded[0];
  const joinedTables = new Set([start]);
  const steps = [];
  const stepKeys = new Set();
  const pending = tablesNeeded.filter((table) => table !== start);

  while (pending.length) {
    let progress = false;

    for (let index = 0; index < pending.length; index += 1) {
      const targetTable = pending[index];
      let chosenPath = null;

      for (const joinedTable of joinedTables) {
        const path = findShortestJoinPath(joinedTable, targetTable);
        if (!path) continue;
        if (!chosenPath || path.length < chosenPath.length) {
          chosenPath = path;
        }
      }

      if (!chosenPath) continue;

      for (const step of chosenPath) {
        const key = `${step.fromTable}->${step.toTable}:${step.fromKey}:${step.toKey}`;
        if (!stepKeys.has(key)) {
          steps.push({ ...step, key });
          stepKeys.add(key);
        }
        joinedTables.add(step.fromTable);
        joinedTables.add(step.toTable);
      }

      pending.splice(index, 1);
      index -= 1;
      progress = true;
    }

    if (!progress) {
      throw new Error(`The selected tables cannot be connected through the current relationship map: ${pending.join(', ')}`);
    }
  }

  return { baseTable: start, steps, joinedTables: [...joinedTables] };
}

function buildFromClause(joinPlan) {
  let sql = `FROM ${getAnalyticsFromSource(joinPlan.baseTable)}`;
  const alreadyJoined = new Set([joinPlan.baseTable]);

  for (const step of joinPlan.steps) {
    if (!alreadyJoined.has(step.toTable)) {
      sql += ` LEFT JOIN ${getAnalyticsFromSource(step.toTable)} ON ${step.toTable}.${step.toKey} = ${step.fromTable}.${step.fromKey}`;
      alreadyJoined.add(step.toTable);
    }
  }

  return sql;
}

function getDimensionExpression(fieldMeta) {
  if (fieldMeta.type === 'date') {
    return `COALESCE(DATE_FORMAT(${fieldMeta.table}.${fieldMeta.field}, '%Y-%m-%d'), 'Unknown')`;
  }
  if (fieldMeta.table === 'donor' && fieldMeta.field === 'donor_id') {
    return `COALESCE(CONCAT(donor.donor_first_name, ' ', donor.donor_last_name, ' (#', donor.donor_id, ')'), CONCAT('Donor #', donor.donor_id), 'Unknown')`;
  }
  if (fieldMeta.table === 'employee' && fieldMeta.field === 'employee_id') {
    return `COALESCE(CONCAT(employee.employee_first_name, ' ', employee.employee_last_name, ' (#', employee.employee_id, ')'), CONCAT('Employee #', employee.employee_id), 'Unknown')`;
  }
  if (fieldMeta.table === 'product' && fieldMeta.field === 'product_id') {
    return `COALESCE(CONCAT(product.product_name, ' (#', product.product_id, ')'), CONCAT('Product #', product.product_id), 'Unknown')`;
  }
  if (fieldMeta.table === 'event' && fieldMeta.field === 'event_id') {
    return `COALESCE(CONCAT('Event #', event.event_id), 'Unknown')`;
  }
  return `COALESCE(CAST(${fieldMeta.table}.${fieldMeta.field} AS CHAR), 'Unknown')`;
}

function getColumnExpression(fieldMeta) {
  if (fieldMeta.type === 'date') {
    return `DATE_FORMAT(${fieldMeta.table}.${fieldMeta.field}, '%Y-%m-%d')`;
  }
  return `${fieldMeta.table}.${fieldMeta.field}`;
}

function getAggregateExpression(metricOperation, metricFieldMeta) {
  if (metricOperation === 'count') return 'COUNT(*)';
  if (!metricFieldMeta) {
    throw new Error('Choose a numeric field for this comparison operation.');
  }
  const safeField = `${metricFieldMeta.table}.${metricFieldMeta.field}`;
  const map = {
    sum: `IFNULL(SUM(${safeField}), 0)`,
    avg: `IFNULL(AVG(${safeField}), 0)`,
    min: `IFNULL(MIN(${safeField}), 0)`,
    max: `IFNULL(MAX(${safeField}), 0)`
  };
  const expression = map[metricOperation];
  if (!expression) {
    throw new Error('Unsupported comparison operation.');
  }
  return expression;
}

async function getEmployeeSearchResults(searchTerm) {
  if (!searchTerm || !searchTerm.trim()) return [];
  const trimmed = searchTerm.trim();
  const numericId = /^\d+$/.test(trimmed) ? Number(trimmed) : -1;
  const likeTerm = `%${trimmed}%`;
  const [rows] = await pool.query(
    `SELECT employee_id, employee_first_name, employee_last_name, employee_email, employee_phone_number, paid_or_volunteer
     FROM ${EMPLOYEE_READ_SOURCE} employee_read_search
     WHERE employee_id = ?
        OR employee_first_name LIKE ?
        OR employee_last_name LIKE ?
        OR CONCAT(employee_first_name, ' ', employee_last_name) LIKE ?
     ORDER BY employee_id ASC
     LIMIT 20`,
    [numericId, likeTerm, likeTerm, likeTerm]
  );
  return rows;
}


const analyticsComparisonOptions = [
  { value: 'raw', label: 'Show selected data rows' },
  { value: 'count', label: 'Count selected rows' },
  { value: 'distinct_count', label: 'Count distinct values' },
  { value: 'group_count', label: 'Compare counts by category' },
  { value: 'group_sum', label: 'Compare total amount by category' },
  { value: 'group_avg', label: 'Compare average amount by category' },
  { value: 'group_share', label: 'Compare proportion / ratio by category' },
  { value: 'event_new_donors', label: 'How many new donors each event attracted' }
];

const analyticsFilterOperators = [
  { value: '=', label: 'equals' },
  { value: '!=', label: 'does not equal' },
  { value: 'contains', label: 'contains' },
  { value: '>', label: 'is greater than' },
  { value: '<', label: 'is less than' },
  { value: '>=', label: 'is greater than or equal to' },
  { value: '<=', label: 'is less than or equal to' }
];

const groupedFieldOptions = Object.values(explorerFieldCatalog)
  .filter((item) => item.type !== 'textarea')
  .sort((a, b) => a.label.localeCompare(b.label));

const numericFieldOptions = Object.values(explorerFieldCatalog)
  .filter((item) => item.type === 'number')
  .sort((a, b) => a.label.localeCompare(b.label));


function formatRelationshipLabel(tableName, fieldName) {
  const meta = getFieldCatalogMeta(`${tableName}.${fieldName}`);
  return meta ? meta.label : `${tableName}.${fieldName}`;
}

function getAnalyticsBuilderOptions(selections, selectedMetas, autoTables, joinPlan) {
  const selectedKeys = uniqueArray((selections.selectAttributes || []).filter(Boolean));
  const relationshipKeys = new Set();

  for (const tableName of autoTables) {
    const primaryKey = tables[tableName]?.primaryKey;
    if (primaryKey) relationshipKeys.add(`${tableName}.${primaryKey}`);
  }

  for (const step of joinPlan.steps || []) {
    relationshipKeys.add(`${step.fromTable}.${step.fromKey}`);
    relationshipKeys.add(`${step.toTable}.${step.toKey}`);
  }

  const availableKeys = uniqueArray([...selectedKeys, ...relationshipKeys]).filter((key) => getFieldCatalogMeta(key));
  const availableMetas = availableKeys
    .map((key) => getFieldCatalogMeta(key))
    .filter(Boolean)
    .sort((a, b) => a.label.localeCompare(b.label));

  const groupByOptions = availableMetas.filter((meta) => meta.type !== 'textarea');
  const metricOptions = availableMetas.filter((meta) => meta.type === 'number');
  const distinctOptions = availableMetas.filter((meta) => meta.type !== 'textarea');
  const filterOptions = availableMetas.filter((meta) => meta.type !== 'textarea');

  const comparisonOptions = analyticsComparisonOptions.filter((option) => {
    switch (option.value) {
      case 'raw':
      case 'count':
        return selectedMetas.length > 0;
      case 'distinct_count':
        return distinctOptions.length > 0;
      case 'group_count':
      case 'group_share':
        return groupByOptions.length > 0;
      case 'group_sum':
      case 'group_avg':
        return groupByOptions.length > 0 && metricOptions.length > 0;
      case 'event_new_donors':
        return autoTables.includes('event') && autoTables.includes('donation');
      default:
        return false;
    }
  });

  const relationshipHints = [];
  if (autoTables.length === 1) {
    relationshipHints.push({
      key: autoTables[0],
      text: `All selected attributes currently come from ${tables[autoTables[0]]?.label || autoTables[0]}. No cross-table join is needed.`
    });
  } else {
    for (const step of joinPlan.steps || []) {
      relationshipHints.push({
        key: `${step.fromTable}-${step.toTable}-${step.fromKey}-${step.toKey}`,
        text: `${formatRelationshipLabel(step.fromTable, step.fromKey)} ↔ ${formatRelationshipLabel(step.toTable, step.toKey)}`
      });
    }
  }

  return {
    availableMetas,
    groupByOptions,
    metricOptions,
    distinctOptions,
    filterOptions,
    comparisonOptions,
    relationshipHints
  };
}

function ensureValidSelection(value, options, fallback = '') {
  if (!options || !options.length) return fallback;
  if (value && options.some((option) => option.key === value || option.value === value)) {
    return value;
  }
  const first = options[0];
  return first.key || first.value || fallback;
}


const quickAnalyticsExampleGroups = [
  {
    title: 'Role overlap shortcuts',
    items: [
      { label: 'Donor + supplier overlap', href: '/manager/analytics?preset=donors_also_suppliers&chart_type=bar' },
      { label: 'Donor + employee overlap', href: '/manager/analytics?preset=donors_also_employees&chart_type=bar' },
      { label: 'Employee + supplier overlap', href: '/manager/analytics?preset=employees_also_suppliers&chart_type=bar' },
      { label: 'Triple-role personnel', href: '/manager/analytics?preset=triple_role_people&chart_type=bar' },
      { label: 'Registered personnel marital status', href: '/manager/analytics?preset=registered_personnel_marital_status&chart_type=pie' }
    ]
  },
  {
    title: 'Donor and donation',
    items: [
      {
        label: 'Donor gender ratio',
        href: '/manager/analytics?select_attrs=personnel.personnel_gender&select_attrs=donor.donor_id&compare_mode=group_share&group_by=personnel.personnel_gender&distinct_attr=donor.donor_id&chart_type=pie'
      },
      {
        label: 'New donor gender ratio',
        href: '/manager/analytics?preset=new_donor_gender_ratio&chart_type=pie'
      },
      {
        label: 'Male vs female donation total',
        href: '/manager/analytics?select_attrs=personnel.personnel_gender&select_attrs=donor.donor_id&select_attrs=donation.donation_amount&compare_mode=group_sum&group_by=personnel.personnel_gender&metric_attr=donation.donation_amount&distinct_attr=donor.donor_id&chart_type=bar'
      },
      {
        label: 'Average donation by gender',
        href: '/manager/analytics?select_attrs=personnel.personnel_gender&select_attrs=donor.donor_id&select_attrs=donation.donation_amount&compare_mode=group_avg&group_by=personnel.personnel_gender&metric_attr=donation.donation_amount&distinct_attr=donor.donor_id&chart_type=bar'
      },
      {
        label: 'Donation total by date',
        href: '/manager/analytics?select_attrs=donation.donation_date&select_attrs=donation.donation_amount&compare_mode=group_sum&group_by=donation.donation_date&metric_attr=donation.donation_amount&chart_type=line'
      },
      {
        label: 'Donation count by date',
        href: '/manager/analytics?select_attrs=donation.donation_date&compare_mode=group_count&group_by=donation.donation_date&chart_type=line'
      },
      {
        label: 'Donation channel ratio',
        href: '/manager/analytics?select_attrs=donation.donation_channel&compare_mode=group_share&group_by=donation.donation_channel&chart_type=doughnut'
      },
      {
        label: 'Donation payment method ratio',
        href: '/manager/analytics?select_attrs=donation.donation_payment_method&compare_mode=group_share&group_by=donation.donation_payment_method&chart_type=pie'
      },
      {
        label: 'Donors sharing the same birthday',
        href: '/manager/analytics?preset=same_birthday_donors&chart_type=bar'
      },
      {
        label: 'Donation total by payment method',
        href: '/manager/analytics?select_attrs=donation.donation_payment_method&select_attrs=donation.donation_amount&compare_mode=group_sum&group_by=donation.donation_payment_method&metric_attr=donation.donation_amount&chart_type=bar'
      },
      {
        label: 'Top donor by total donations',
        href: '/manager/analytics?select_attrs=donor.donor_id&select_attrs=donation.donation_amount&compare_mode=group_sum&group_by=donor.donor_id&metric_attr=donation.donation_amount&chart_type=bar'
      }
    ]
  },
  {
    title: 'Events and growth',
    items: [
      {
        label: 'New donors by event',
        href: '/manager/analytics?select_attrs=event.event_id&select_attrs=event.event_date&select_attrs=donor.donor_id&select_attrs=donation.donation_date&compare_mode=event_new_donors&chart_type=bar'
      },
      {
        label: 'Event country distribution',
        href: '/manager/analytics?select_attrs=event.event_country&compare_mode=group_count&group_by=event.event_country&chart_type=bar'
      },
      {
        label: 'Event city distribution',
        href: '/manager/analytics?select_attrs=event.event_city&compare_mode=group_count&group_by=event.event_city&chart_type=bar'
      },
      {
        label: 'Event spend by country',
        href: '/manager/analytics?select_attrs=event.event_country&select_attrs=event.event_money_expend&compare_mode=group_sum&group_by=event.event_country&metric_attr=event.event_money_expend&chart_type=bar'
      },
      {
        label: 'Bonus per person by event city',
        href: '/manager/analytics?select_attrs=event.event_city&select_attrs=event.event_bonus_per_person&compare_mode=group_avg&group_by=event.event_city&metric_attr=event.event_bonus_per_person&chart_type=bar'
      }
    ]
  },
  {
    title: 'People and feedback',
    items: [
      {
        label: 'Employee type ratio',
        href: '/manager/analytics?select_attrs=employee.paid_or_volunteer&compare_mode=group_share&group_by=employee.paid_or_volunteer&chart_type=doughnut'
      },
      {
        label: 'Employee count by role type',
        href: '/manager/analytics?select_attrs=employee.paid_or_volunteer&compare_mode=group_count&group_by=employee.paid_or_volunteer&chart_type=bar'
      },
      {
        label: 'Schedule hours by employee',
        href: '/manager/analytics?select_attrs=employee.employee_id&select_attrs=personnel.personnel_last_name&select_attrs=schedule.hours_worked&compare_mode=group_sum&group_by=personnel.personnel_last_name&metric_attr=schedule.hours_worked&distinct_attr=employee.employee_id&chart_type=bar'
      },
      {
        label: 'Schedule hours by work date',
        href: '/manager/analytics?select_attrs=schedule.work_date&select_attrs=schedule.hours_worked&compare_mode=group_sum&group_by=schedule.work_date&metric_attr=schedule.hours_worked&chart_type=line'
      },
      {
        label: 'Donor nationality distribution',
        href: '/manager/analytics?select_attrs=personnel.personnel_nationality&select_attrs=donor.donor_id&compare_mode=group_count&group_by=personnel.personnel_nationality&distinct_attr=donor.donor_id&chart_type=bar'
      },
      {
        label: 'Feedback donor gender ratio',
        href: '/manager/analytics?preset=feedback_donor_gender_ratio&chart_type=pie'
      },
      {
        label: 'Feedback type ratio',
        href: '/manager/analytics?select_attrs=feedback.event_or_not&compare_mode=group_share&group_by=feedback.event_or_not&chart_type=pie'
      },
      {
        label: 'Staff with most event assignments',
        href: '/manager/analytics?select_attrs=employee.employee_id&select_attrs=event_employee.event_id&compare_mode=group_count&group_by=employee.employee_id&chart_type=bar'
      },
      {
        label: 'People who are both donors and employees',
        href: '/manager/analytics?preset=donors_also_employees&chart_type=bar'
      }
    ]
  },
  {
    title: 'Finance and inventory',
    items: [
      {
        label: 'Receivable amount by date',
        href: '/manager/analytics?select_attrs=receivable.receivable_date&select_attrs=receivable.receivable_amount&compare_mode=group_sum&group_by=receivable.receivable_date&metric_attr=receivable.receivable_amount&chart_type=line'
      },
      {
        label: 'Receivable count by date',
        href: '/manager/analytics?select_attrs=receivable.receivable_date&compare_mode=group_count&group_by=receivable.receivable_date&chart_type=line'
      },
      {
        label: 'Payable amount by date',
        href: '/manager/analytics?select_attrs=payable.payable_date&select_attrs=payable.payable_amount&compare_mode=group_sum&group_by=payable.payable_date&metric_attr=payable.payable_amount&chart_type=line'
      },
      {
        label: 'Payable amount by product',
        href: '/manager/analytics?select_attrs=product.product_name&select_attrs=payable.payable_amount&compare_mode=group_sum&group_by=product.product_name&metric_attr=payable.payable_amount&chart_type=bar'
      },
      {
        label: 'Product stock quantity',
        href: '/manager/analytics?select_attrs=product.product_name&select_attrs=inventory.current_stock&compare_mode=group_sum&group_by=product.product_name&metric_attr=inventory.current_stock&chart_type=bar'
      },
      {
        label: 'Stock by product language',
        href: '/manager/analytics?select_attrs=product.product_language&select_attrs=inventory.current_stock&compare_mode=group_sum&group_by=product.product_language&metric_attr=inventory.current_stock&chart_type=bar'
      },
      {
        label: 'Unit cost by product',
        href: '/manager/analytics?select_attrs=product.product_name&select_attrs=product.unit_cost&compare_mode=group_avg&group_by=product.product_name&metric_attr=product.unit_cost&chart_type=bar'
      },
      {
        label: 'Gift delivery status ratio',
        href: '/manager/analytics?select_attrs=gift_distribution.delivery_status&compare_mode=group_share&group_by=gift_distribution.delivery_status&chart_type=pie'
      },
      {
        label: 'Gift distributions by product',
        href: '/manager/analytics?select_attrs=product.product_name&select_attrs=gift_distribution.distribution_id&compare_mode=group_count&group_by=product.product_name&chart_type=bar'
      },
      {
        label: 'Best selling product',
        href: '/manager/analytics?select_attrs=product.product_name&select_attrs=gift_distribution.distribution_id&compare_mode=group_count&group_by=product.product_name&chart_type=bar'
      }
    ]
  }
];


function getPresetAnalyticsSelections(query, presetName) {
  const chartType = chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'pie';
  if (presetName === 'new_donor_gender_ratio') {
    return {
      selectAttributes: ['personnel.personnel_gender', 'donor.donor_id', 'donation.donation_date'],
      compareMode: 'group_share',
      groupBy: 'personnel.personnel_gender',
      metricAttr: '',
      distinctAttr: 'donor.donor_id',
      chartType,
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'feedback_donor_gender_ratio') {
    return {
      selectAttributes: ['feedback.feedback_id', 'feedback.donor_id', 'personnel.personnel_gender'],
      compareMode: 'group_share',
      groupBy: 'personnel.personnel_gender',
      metricAttr: '',
      distinctAttr: 'feedback.donor_id',
      chartType,
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'same_birthday_donors') {
    return {
      selectAttributes: ['personnel.personnel_birth_date', 'donor.donor_id'],
      compareMode: 'group_count',
      groupBy: 'personnel.personnel_birth_date',
      metricAttr: '',
      distinctAttr: 'donor.donor_id',
      chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'bar',
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'donors_also_employees') {
    return {
      selectAttributes: ['personnel.personnel_id', 'donor.donor_id', 'employee.employee_id'],
      compareMode: 'count',
      groupBy: '',
      metricAttr: '',
      distinctAttr: 'personnel.personnel_id',
      chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'bar',
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'donors_also_suppliers') {
    return {
      selectAttributes: ['personnel.personnel_id', 'donor.donor_id', 'supplier.supplier_id'],
      compareMode: 'count',
      groupBy: '',
      metricAttr: '',
      distinctAttr: 'personnel.personnel_id',
      chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'bar',
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'employees_also_suppliers') {
    return {
      selectAttributes: ['personnel.personnel_id', 'employee.employee_id', 'supplier.supplier_id'],
      compareMode: 'count',
      groupBy: '',
      metricAttr: '',
      distinctAttr: 'personnel.personnel_id',
      chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'bar',
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'triple_role_people') {
    return {
      selectAttributes: ['personnel.personnel_id', 'donor.donor_id', 'employee.employee_id', 'supplier.supplier_id'],
      compareMode: 'count',
      groupBy: '',
      metricAttr: '',
      distinctAttr: 'personnel.personnel_id',
      chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'bar',
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  if (presetName === 'registered_personnel_marital_status') {
    return {
      selectAttributes: ['personnel.married_or_not', 'personnel.personnel_id'],
      compareMode: 'group_share',
      groupBy: 'personnel.married_or_not',
      metricAttr: '',
      distinctAttr: 'personnel.personnel_id',
      chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'pie',
      filterField: '',
      filterOperator: '=',
      filterValue: ''
    };
  }
  return null;
}

async function getPresetAnalyticsData(presetName, query) {
  const presetSelections = getPresetAnalyticsSelections(query, presetName);
  if (presetName === 'donors_also_suppliers') {
    const [queryRows] = await pool.query(`SELECT COUNT(*) AS metric_value FROM personnel p INNER JOIN donor d ON d.donor_id = p.personnel_id INNER JOIN supplier s ON s.supplier_id = p.personnel_id`);
    const count = Number(queryRows[0]?.metric_value || 0);
    return { rows: [{ result_label: 'Donor + Supplier', metric_value: count }], chartRows: [{ label: 'Donor + Supplier', value: count }], summary: { label: 'People with both donor and supplier roles', secondary: 'Distinct personnel count', value: String(count) }, narrative: `There are ${count} personnel records that are both donors and suppliers.`, selections: presetSelections, autoTables: ['personnel','donor','supplier'], selectedMetas: [], builderOptions: {} };
  }
  if (presetName === 'employees_also_suppliers') {
    const [queryRows] = await pool.query(`SELECT COUNT(*) AS metric_value FROM personnel p INNER JOIN employee e ON e.employee_id = p.personnel_id INNER JOIN supplier s ON s.supplier_id = p.personnel_id`);
    const count = Number(queryRows[0]?.metric_value || 0);
    return { rows: [{ result_label: 'Employee + Supplier', metric_value: count }], chartRows: [{ label: 'Employee + Supplier', value: count }], summary: { label: 'People with both employee and supplier roles', secondary: 'Distinct personnel count', value: String(count) }, narrative: `There are ${count} personnel records that are both employees and suppliers.`, selections: presetSelections, autoTables: ['personnel','employee','supplier'], selectedMetas: [], builderOptions: {} };
  }
  if (presetName === 'triple_role_people') {
    const [queryRows] = await pool.query(`SELECT COUNT(*) AS metric_value FROM personnel p INNER JOIN donor d ON d.donor_id = p.personnel_id INNER JOIN employee e ON e.employee_id = p.personnel_id INNER JOIN supplier s ON s.supplier_id = p.personnel_id`);
    const count = Number(queryRows[0]?.metric_value || 0);
    return { rows: [{ result_label: 'Donor + Employee + Supplier', metric_value: count }], chartRows: [{ label: 'Donor + Employee + Supplier', value: count }], summary: { label: 'People with all three roles', secondary: 'Distinct personnel count', value: String(count) }, narrative: `There are ${count} personnel records that are donors, employees, and suppliers at the same time.`, selections: presetSelections, autoTables: ['personnel','donor','employee','supplier'], selectedMetas: [], builderOptions: {} };
  }
  if (presetName === 'registered_personnel_marital_status') {
    const sql = `
      SELECT COALESCE(NULLIF(TRIM(p.married_or_not), ''), 'Prefer not to say') AS result_label,
             COUNT(DISTINCT p.personnel_id) AS metric_value
      FROM personnel p
      GROUP BY result_label
      ORDER BY metric_value DESC, result_label ASC`;
    const [queryRows] = await pool.query(sql);
    const total = queryRows.reduce((sum, row) => sum + Number(row.metric_value || 0), 0);
    const rows = queryRows.map((row) => ({
      result_label: row.result_label,
      metric_value: Number(row.metric_value || 0),
      share_percent: total ? (Number(row.metric_value || 0) / total) * 100 : 0
    }));
    const selectedMetas = presetSelections.selectAttributes.map(getFieldCatalogMeta).filter(Boolean);
    const autoTables = ['personnel'];
    const joinPlan = buildJoinPlan(autoTables, 'personnel');
    const builderOptions = getAnalyticsBuilderOptions(presetSelections, selectedMetas, autoTables, joinPlan);
    return {
      selections: presetSelections,
      selectedMetas,
      autoTables,
      joinPlan,
      builderOptions,
      groupByMeta: getFieldCatalogMeta('personnel.married_or_not'),
      metricMeta: null,
      distinctMeta: getFieldCatalogMeta('personnel.personnel_id'),
      filterMeta: null,
      rows,
      chartRows: rows,
      sqlPreview: sql.replace(/\s+/g, ' ').trim(),
      summary: {
        label: 'Registered personnel marital status',
        value: String(total),
        secondary: 'Counts distinct registered personnel grouped by marital status.'
      },
      narrative: total
        ? `Among all registered personnel, the marital-status breakdown is shown by the chart and table below.`
        : 'There are no registered personnel records to summarise yet.'
    };
  }
  if (presetName === 'new_donor_gender_ratio') {
    const sql = `
      SELECT COALESCE(p.personnel_gender, 'Unknown') AS result_label,
             COUNT(*) AS metric_value
      FROM donor d
      INNER JOIN personnel p ON p.personnel_id = d.donor_id
      INNER JOIN (
        SELECT donor_id, MIN(donation_date) AS first_donation_date
        FROM donation
        GROUP BY donor_id
      ) fd ON fd.donor_id = d.donor_id
      GROUP BY result_label
      ORDER BY metric_value DESC, result_label ASC`;
    const [queryRows] = await pool.query(sql);
    const total = queryRows.reduce((sum, row) => sum + Number(row.metric_value || 0), 0);
    const rows = queryRows.map((row) => ({
      result_label: row.result_label,
      metric_value: Number(row.metric_value || 0),
      share_percent: total ? (Number(row.metric_value || 0) / total) * 100 : 0
    }));
    const selectedMetas = presetSelections.selectAttributes.map(getFieldCatalogMeta).filter(Boolean);
    const autoTables = ['personnel', 'donor', 'donation'];
    const joinPlan = buildJoinPlan(autoTables, 'donor');
    const builderOptions = getAnalyticsBuilderOptions(presetSelections, selectedMetas, autoTables, joinPlan);
    return {
      selections: presetSelections,
      selectedMetas,
      autoTables,
      joinPlan,
      builderOptions,
      groupByMeta: getFieldCatalogMeta('personnel.personnel_gender'),
      metricMeta: null,
      distinctMeta: getFieldCatalogMeta('donor.donor_id'),
      filterMeta: null,
      rows,
      chartRows: rows,
      sqlPreview: sql.replace(/\s+/g, ' ').trim(),
      summary: {
        label: 'New donor gender ratio',
        value: String(total),
        secondary: 'Counts unique donors who have made at least one donation, grouped by gender.'
      }
    };
  }
  if (presetName === 'feedback_donor_gender_ratio') {
    const sql = `
      SELECT COALESCE(p.personnel_gender, 'Unknown') AS result_label,
             COUNT(DISTINCT f.donor_id) AS metric_value
      FROM feedback f
      INNER JOIN donor d ON d.donor_id = f.donor_id
      INNER JOIN personnel p ON p.personnel_id = d.donor_id
      GROUP BY result_label
      ORDER BY metric_value DESC, result_label ASC`;
    const [queryRows] = await pool.query(sql);
    const total = queryRows.reduce((sum, row) => sum + Number(row.metric_value || 0), 0);
    const rows = queryRows.map((row) => ({
      result_label: row.result_label,
      metric_value: Number(row.metric_value || 0),
      share_percent: total ? (Number(row.metric_value || 0) / total) * 100 : 0
    }));
    const selectedMetas = presetSelections.selectAttributes.map(getFieldCatalogMeta).filter(Boolean);
    const autoTables = ['feedback', 'personnel', 'donor'];
    const joinPlan = buildJoinPlan(autoTables, 'feedback');
    const builderOptions = getAnalyticsBuilderOptions(presetSelections, selectedMetas, autoTables, joinPlan);
    return {
      selections: presetSelections,
      selectedMetas,
      autoTables,
      joinPlan,
      builderOptions,
      groupByMeta: getFieldCatalogMeta('personnel.personnel_gender'),
      metricMeta: null,
      distinctMeta: getFieldCatalogMeta('feedback.donor_id'),
      filterMeta: null,
      rows,
      chartRows: rows,
      sqlPreview: sql.replace(/\s+/g, ' ').trim(),
      summary: {
        label: 'Feedback donor gender ratio',
        value: String(total),
        secondary: 'Counts distinct donors who have submitted feedback, grouped by gender.'
      }
    };
  }
  if (presetName === 'same_birthday_donors') {
    const sql = `
      WITH shared_birthdays AS (
        SELECT p.personnel_birth_date,
               COUNT(*) AS donor_count
        FROM donor d
        INNER JOIN personnel p ON p.personnel_id = d.donor_id
        WHERE p.personnel_birth_date IS NOT NULL
        GROUP BY p.personnel_birth_date
        HAVING COUNT(*) > 1
      )
      SELECT DATE_FORMAT(personnel_birth_date, '%Y-%m-%d') AS result_label,
             donor_count AS metric_value
      FROM shared_birthdays
      ORDER BY donor_count DESC, personnel_birth_date ASC`;
    const [queryRows] = await pool.query(sql);
    const rows = queryRows.map((row) => ({
      result_label: row.result_label,
      metric_value: Number(row.metric_value || 0)
    }));
    const total = rows.reduce((sum, row) => sum + row.metric_value, 0);
    const selectedMetas = presetSelections.selectAttributes.map(getFieldCatalogMeta).filter(Boolean);
    const autoTables = ['personnel', 'donor'];
    const joinPlan = buildJoinPlan(autoTables, 'personnel');
    const builderOptions = getAnalyticsBuilderOptions(presetSelections, selectedMetas, autoTables, joinPlan);
    return {
      selections: presetSelections,
      selectedMetas,
      autoTables,
      joinPlan,
      builderOptions,
      groupByMeta: getFieldCatalogMeta('personnel.personnel_birth_date'),
      metricMeta: null,
      distinctMeta: getFieldCatalogMeta('donor.donor_id'),
      filterMeta: null,
      rows,
      chartRows: rows,
      sqlPreview: sql.replace(/\s+/g, ' ').trim(),
      summary: {
        label: 'Donors sharing a birthday',
        value: String(total),
        secondary: 'Counts donors whose birth date is shared by at least one other donor, grouped by the shared date.'
      }
    };
  }
  if (presetName === 'donors_also_employees') {
    const sql = `
      SELECT 'Donor & Employee' AS result_label,
             COUNT(DISTINCT p.personnel_id) AS metric_value
      FROM personnel p
      INNER JOIN donor d ON d.donor_id = p.personnel_id
      INNER JOIN employee e ON e.employee_id = p.personnel_id`;
    const [queryRows] = await pool.query(sql);
    const value = Number(queryRows[0]?.metric_value || 0);
    const rows = [{ result_label: 'Donor & Employee', metric_value: value }];
    const selectedMetas = presetSelections.selectAttributes.map(getFieldCatalogMeta).filter(Boolean);
    const autoTables = ['personnel', 'donor', 'employee'];
    const joinPlan = buildJoinPlan(autoTables, 'personnel');
    const builderOptions = getAnalyticsBuilderOptions(presetSelections, selectedMetas, autoTables, joinPlan);
    return {
      selections: presetSelections,
      selectedMetas,
      autoTables,
      joinPlan,
      builderOptions,
      groupByMeta: null,
      metricMeta: null,
      distinctMeta: getFieldCatalogMeta('personnel.personnel_id'),
      filterMeta: null,
      rows,
      chartRows: rows,
      sqlPreview: sql.replace(/\s+/g, ' ').trim(),
      summary: {
        label: 'People who are both donors and employees',
        value: String(value),
        secondary: 'Counts unique personnel records that appear in both the donor and employee tables.'
      }
    };
  }
  return null;
}

function getFieldCatalogMeta(key) {
  return explorerFieldCatalog[key] || analyticsFieldCatalog[key] || null;
}

function buildAnalyticsFilterClause(filterMeta, operator, value, params) {
  if (!filterMeta || value === undefined || value === null || String(value).trim() === '') {
    return '';
  }

  const qualifiedField = `${filterMeta.table}.${filterMeta.field}`;
  const trimmedValue = String(value).trim();

  if (operator === 'contains') {
    params.push(`%${trimmedValue}%`);
    return `CAST(${qualifiedField} AS CHAR) LIKE ?`;
  }

  const numericOperators = new Set(['>', '<', '>=', '<=', '=', '!=']);
  if (!numericOperators.has(operator)) {
    throw new Error('Unsupported filter operator.');
  }

  params.push(trimmedValue);
  return `${qualifiedField} ${operator} ?`;
}

function getDefaultAnalyticsBuilderSelections(query) {
  const selectAttributes = normalizeArray(query.select_attrs);
  const fallbackAttributes = ['personnel.personnel_gender', 'donation.donation_amount'];
  const selected = selectAttributes.length ? selectAttributes : fallbackAttributes;

  const defaultCompareMode = 'group_share';
  const compareMode = analyticsComparisonOptions.some((item) => item.value === query.compare_mode)
    ? query.compare_mode
    : defaultCompareMode;

  const groupBy = query.group_by || selected.find((item) => getFieldCatalogMeta(item)?.type !== 'number') || selected[0] || '';
  const metricAttr = query.metric_attr || selected.find((item) => getFieldCatalogMeta(item)?.type === 'number') || 'donation.donation_amount';
  const distinctAttr = query.distinct_attr || selected[0] || '';
  const filterOperator = analyticsFilterOperators.some((item) => item.value === query.filter_operator)
    ? query.filter_operator
    : '=';

  return {
    selectAttributes: uniqueArray(selected),
    compareMode,
    groupBy,
    metricAttr,
    distinctAttr,
    chartType: chartTypeOptions.includes(query.chart_type) ? query.chart_type : 'bar',
    filterField: query.filter_field || '',
    filterOperator,
    filterValue: query.filter_value || ''
  };
}



function promptIncludesNormalized(normalizedPrompt, term) {
  if (!term) return false;
  const normalizedTerm = String(term).trim().toLowerCase();
  return normalizedPrompt.includes(normalizedTerm);
}

function detectQuestionFieldMatches(prompt) {
  const normalized = normalizeAnalyticsQuestion(prompt);
  const matches = new Set();
  Object.entries(analyticsFieldAliasMap).forEach(([key, aliases]) => {
    if ((aliases || []).some((alias) => promptIncludesNormalized(normalized, alias))) {
      matches.add(key);
    }
  });
  return [...matches];
}

function detectQuestionTables(prompt) {
  const normalized = normalizeAnalyticsQuestion(prompt);
  const tablesFound = new Set();
  Object.entries(analyticsTableAliasMap).forEach(([tableName, aliases]) => {
    if ((aliases || []).some((alias) => promptIncludesNormalized(normalized, alias))) {
      tablesFound.add(tableName);
    }
  });
  return [...tablesFound];
}

function getDefaultFieldsForTables(tableNames) {
  const keys = [];
  (tableNames || []).forEach((tableName) => {
    const tableMeta = analyticsTables[tableName];
    if (tableMeta?.explorerDefaults?.length) {
      tableMeta.explorerDefaults.forEach((field) => keys.push(`${tableName}.${field}`));
    }
  });
  return uniqueArray(keys).filter((key) => getFieldCatalogMeta(key));
}

function inferCompareModeFromQuestion(prompt, detectedFieldKeys) {
  const q = normalizeAnalyticsQuestion(prompt);
  const hasAny = (...terms) => terms.some((term) => promptIncludesNormalized(q, term));
  if (hasAny('same birthday', 'shared birthday', '同一天生日', '重复生日')) return 'same_birthday_preset';
  if (hasAny('new donor', 'new donors', '新增donor', '新增doner', '新增捐赠人') && hasAny('event', '活动')) return 'event_new_donors';
  if (hasAny('ratio', 'proportion', 'share', '占比', '比例', '分布')) return 'group_share';
  if (hasAny('average', 'avg', '平均')) return 'group_avg';
  if (hasAny('total', 'sum', '总额', '总和', '合计', '累计')) return 'group_sum';
  if (hasAny('most', 'highest', 'largest', 'top', '最多', '最大', '最高')) {
    if (hasAny('amount', 'money', 'donation', 'donated', '捐款', '捐赠', '金额', '总额', '累计')) return 'group_sum';
    return 'group_count';
  }
  if (hasAny('list', 'show rows', 'details', '明细', '列出')) return 'raw';
  if (hasAny('distinct', 'unique', '不同', '去重')) return 'distinct_count';
  if (hasAny('how many', 'count', '多少', '数量', '几个', '几位', '人数')) {
    const hasCategoryField = (detectedFieldKeys || []).map(getFieldCatalogMeta).filter(Boolean).some((meta) => meta.type !== 'number');
    return hasCategoryField ? 'group_count' : 'count';
  }
  return 'group_count';
}

function inferGroupByFromQuestion(prompt, detectedFieldKeys) {
  const q = normalizeAnalyticsQuestion(prompt);
  const metas = (detectedFieldKeys || []).map(getFieldCatalogMeta).filter(Boolean);
  const preferredKeys = [
    'personnel.personnel_gender',
    'personnel.personnel_nationality',
    'personnel.personnel_birth_date',
    'personnel.married_or_not',
    'donation.donation_date',
    'donation.donation_channel',
    'donation.donation_payment_method',
    'employee.paid_or_volunteer',
    'schedule.work_date',
    'event.event_id',
    'event.event_date',
    'event.event_city',
    'event.event_country',
    'product.product_name',
    'product.product_type',
    'product.product_language',
    'feedback.event_or_not',
    'gift_distribution.delivery_status',
    'receivable.receivable_date',
    'payable.payable_date'
  ];
  for (const key of preferredKeys) {
    if (detectedFieldKeys.includes(key)) return key;
  }
  if (promptIncludesNormalized(q, 'gender') || promptIncludesNormalized(q, '性别')) return 'personnel.personnel_gender';
  if ((promptIncludesNormalized(q, 'donor') || promptIncludesNormalized(q, 'doner') || promptIncludesNormalized(q, '捐赠人')) && (promptIncludesNormalized(q, 'most') || promptIncludesNormalized(q, 'top') || promptIncludesNormalized(q, '最多') || promptIncludesNormalized(q, '累计'))) return 'donor.donor_id';
  if ((promptIncludesNormalized(q, 'employee') || promptIncludesNormalized(q, 'staff') || promptIncludesNormalized(q, '员工')) && (promptIncludesNormalized(q, 'most') || promptIncludesNormalized(q, 'top') || promptIncludesNormalized(q, '最多') || promptIncludesNormalized(q, '参加'))) return 'employee.employee_id';
  if ((promptIncludesNormalized(q, 'product') || promptIncludesNormalized(q, 'gift') || promptIncludesNormalized(q, '礼物') || promptIncludesNormalized(q, '产品')) && (promptIncludesNormalized(q, 'most') || promptIncludesNormalized(q, 'best') || promptIncludesNormalized(q, '最多') || promptIncludesNormalized(q, '卖'))) return 'product.product_name';
  if (promptIncludesNormalized(q, 'birthday') || promptIncludesNormalized(q, '生日')) return 'personnel.personnel_birth_date';
  if (promptIncludesNormalized(q, 'nationality') || promptIncludesNormalized(q, '国籍')) return 'personnel.personnel_nationality';
  if (promptIncludesNormalized(q, 'married') || promptIncludesNormalized(q, 'marital') || promptIncludesNormalized(q, '结婚') || promptIncludesNormalized(q, '婚姻')) return 'personnel.married_or_not';
  if (promptIncludesNormalized(q, 'payment method') || promptIncludesNormalized(q, '支付方式')) return 'donation.donation_payment_method';
  if (promptIncludesNormalized(q, 'channel') || promptIncludesNormalized(q, '渠道')) return 'donation.donation_channel';
  if (promptIncludesNormalized(q, 'delivery status') || promptIncludesNormalized(q, '运输状态') || promptIncludesNormalized(q, '配送状态')) return 'gift_distribution.delivery_status';
  if (promptIncludesNormalized(q, 'country') || promptIncludesNormalized(q, '国家')) return metas.find((meta) => meta.key === 'event.event_country' || meta.key === 'personnel.personnel_nationality')?.key || '';
  if (promptIncludesNormalized(q, 'city') || promptIncludesNormalized(q, '城市')) return 'event.event_city';
  if (promptIncludesNormalized(q, 'date') || promptIncludesNormalized(q, '日期')) {
    return metas.find((meta) => meta.type === 'date')?.key || 'donation.donation_date';
  }
  return metas.find((meta) => meta.type !== 'number' && !meta.key.endsWith('_id'))?.key || metas.find((meta) => meta.type !== 'number')?.key || '';
}

function inferMetricAttrFromQuestion(prompt, detectedFieldKeys, compareMode) {
  const q = normalizeAnalyticsQuestion(prompt);
  const numericMetas = (detectedFieldKeys || []).map(getFieldCatalogMeta).filter((meta) => meta && meta.type === 'number');
  const preferred = [
    'donation.donation_amount',
    'receivable.receivable_amount',
    'payable.payable_amount',
    'inventory.current_stock',
    'product.unit_cost',
    'event.event_money_expend',
    'event.event_bonus_per_person',
    'schedule.hours_worked',
    'schedule.daily_hourly_rate'
  ];
  for (const key of preferred) {
    if (detectedFieldKeys.includes(key)) return key;
  }
  if (promptIncludesNormalized(q, 'receivable')) return 'receivable.receivable_amount';
  if (promptIncludesNormalized(q, 'payable') || promptIncludesNormalized(q, '支出')) return 'payable.payable_amount';
  if (promptIncludesNormalized(q, 'stock') || promptIncludesNormalized(q, '库存')) return 'inventory.current_stock';
  if (promptIncludesNormalized(q, 'cost') || promptIncludesNormalized(q, '金额') || promptIncludesNormalized(q, '总额') || promptIncludesNormalized(q, 'amount')) {
    if (promptIncludesNormalized(q, 'bonus')) return 'event.event_bonus_per_person';
    if (promptIncludesNormalized(q, 'event')) return 'event.event_money_expend';
    return 'donation.donation_amount';
  }
  if (promptIncludesNormalized(q, 'hours') || promptIncludesNormalized(q, '工时')) return 'schedule.hours_worked';
  if (promptIncludesNormalized(q, 'attend') || promptIncludesNormalized(q, 'participat') || promptIncludesNormalized(q, 'assignment') || promptIncludesNormalized(q, '参加') || promptIncludesNormalized(q, '参与')) return 'event_employee.event_id';
  if (promptIncludesNormalized(q, 'sell') || promptIncludesNormalized(q, 'sold') || promptIncludesNormalized(q, 'distribution') || promptIncludesNormalized(q, '卖') || promptIncludesNormalized(q, '送出') || promptIncludesNormalized(q, '配送')) return 'gift_distribution.distribution_id';
  return numericMetas[0]?.key || '';
}

function inferDistinctAttrFromQuestion(prompt, detectedTables, detectedFieldKeys, groupByKey) {
  const q = normalizeAnalyticsQuestion(prompt);
  const explicitId = detectedFieldKeys.find((key) => key.endsWith('_id'));
  if (explicitId) return explicitId;
  if (promptIncludesNormalized(q, 'donor') || promptIncludesNormalized(q, 'doner') || detectedTables.includes('donor')) return 'donor.donor_id';
  if (promptIncludesNormalized(q, 'donation') || detectedTables.includes('donation')) return 'donation.donation_id';
  if (promptIncludesNormalized(q, 'employee') || promptIncludesNormalized(q, 'staff') || detectedTables.includes('employee')) return 'employee.employee_id';
  if (promptIncludesNormalized(q, 'event') || detectedTables.includes('event')) return 'event.event_id';
  if (promptIncludesNormalized(q, 'product') || promptIncludesNormalized(q, 'gift') || detectedTables.includes('product')) return 'product.product_id';
  if (groupByKey && groupByKey.startsWith('donor.')) return 'donor.donor_id';
  if (groupByKey && groupByKey.startsWith('employee.')) return 'employee.employee_id';
  if (groupByKey && groupByKey.startsWith('event.')) return 'event.event_id';
  if (groupByKey && groupByKey.startsWith('product.')) return 'product.product_id';
  return detectedTables[0] ? `${detectedTables[0]}.${tables[detectedTables[0]].primaryKey}` : '';
}

function inferChartTypeFromQuestion(prompt, compareMode, groupByKey) {
  const q = normalizeAnalyticsQuestion(prompt);
  if (promptIncludesNormalized(q, 'line') || promptIncludesNormalized(q, 'trend') || promptIncludesNormalized(q, '变化趋势') || promptIncludesNormalized(q, '折线')) return 'line';
  if (promptIncludesNormalized(q, 'pie') || promptIncludesNormalized(q, '饼图')) return 'pie';
  if (promptIncludesNormalized(q, 'doughnut') || promptIncludesNormalized(q, '环形')) return 'doughnut';
  if (compareMode === 'group_share') return 'pie';
  if (groupByKey && getFieldCatalogMeta(groupByKey)?.type === 'date') return 'line';
  return 'bar';
}

function inferFilterFromQuestion(prompt, candidateKeys) {
  const q = normalizeAnalyticsQuestion(prompt);
  const matchDate = String(prompt || '').match(/(20\d{2}-\d{2}-\d{2})/);
  if (matchDate) {
    const dateField = (candidateKeys || []).find((key) => getFieldCatalogMeta(key)?.type === 'date') || '';
    if (dateField) {
      let operator = '=';
      if (promptIncludesNormalized(q, 'after') || promptIncludesNormalized(q, '之后') || promptIncludesNormalized(q, 'later than')) operator = '>=';
      if (promptIncludesNormalized(q, 'before') || promptIncludesNormalized(q, '之前') || promptIncludesNormalized(q, 'earlier than')) operator = '<=';
      return { filterField: dateField, filterOperator: operator, filterValue: matchDate[1] };
    }
  }
  const enumChecks = [
    ['personnel.personnel_gender', ['male', 'female', 'other', '男', '女']],
    ['personnel.married_or_not', ['Married', 'Single', 'Prefer not to say', '已婚', '未婚', '不想回答']],
    ['employee.paid_or_volunteer', ['paid', 'volunteer', '志愿者']],
    ['gift_distribution.delivery_status', ['pending', 'shipped', 'delivered', '待发货', '已发货', '已送达']],
    ['feedback.event_or_not', ['0', '1']]
  ];
  for (const [fieldKey, values] of enumChecks) {
    const matched = values.find((value) => promptIncludesNormalized(q, value));
    if (matched && (candidateKeys || []).includes(fieldKey)) {
      const needsFilter = promptIncludesNormalized(q, 'only') || promptIncludesNormalized(q, 'just') || promptIncludesNormalized(q, '只看') || promptIncludesNormalized(q, '仅') || promptIncludesNormalized(q, '筛选') || values.filter((v) => promptIncludesNormalized(q, v)).length === 1;
      if (needsFilter) {
        const normalizedValue = ['男', 'male'].includes(matched) ? 'male' : ['女', 'female'].includes(matched) ? 'female' : matched;
        return { filterField: fieldKey, filterOperator: '=', filterValue: normalizedValue };
      }
    }
  }
  const eventId = extractEventIdFromPrompt(prompt);
  if (eventId && (candidateKeys || []).includes('event.event_id')) {
    return { filterField: 'event.event_id', filterOperator: '=', filterValue: eventId };
  }
  return { filterField: '', filterOperator: '=', filterValue: '' };
}

function buildGenericAnalyticsQueryFromQuestion(prompt) {
  const raw = String(prompt || '').trim();
  let detectedFieldKeys = uniqueArray(detectQuestionFieldMatches(raw));
  let detectedTables = uniqueArray(detectQuestionTables(raw));
  detectedFieldKeys.forEach((key) => {
    const meta = getFieldCatalogMeta(key);
    if (meta) detectedTables.push(meta.table);
  });
  detectedTables = uniqueArray(detectedTables);

  let compareMode = inferCompareModeFromQuestion(raw, detectedFieldKeys);
  if (compareMode === 'same_birthday_preset') {
    return {
      query: { preset: 'same_birthday_donors', chart_type: 'bar' },
      interpretedAs: 'I interpreted your question as: count donors who share the same birthday and group them by the shared birth date.',
      normalizedPrompt: raw
    };
  }

  if (compareMode === 'event_new_donors') {
    const query = {
      select_attrs: ['event.event_id', 'event.event_date', 'donor.donor_id', 'donation.donation_date'],
      compare_mode: 'event_new_donors',
      chart_type: 'bar'
    };
    const eventId = extractEventIdFromPrompt(raw);
    if (eventId) {
      query.filter_field = 'event.event_id';
      query.filter_operator = '=';
      query.filter_value = eventId;
    }
    return {
      query,
      interpretedAs: eventId ? `I interpreted your question as: show how many new donors were attracted by event #${eventId}.` : 'I interpreted your question as: compare how many new donors each event attracted.',
      normalizedPrompt: raw
    };
  }

  const normalized = normalizeAnalyticsQuestion(raw);
  if ((promptIncludesNormalized(normalized, 'donor') || promptIncludesNormalized(normalized, 'doner') || promptIncludesNormalized(normalized, '捐赠人')) && (promptIncludesNormalized(normalized, 'employee') || promptIncludesNormalized(normalized, 'staff') || promptIncludesNormalized(normalized, '员工')) && (promptIncludesNormalized(normalized, 'also') || promptIncludesNormalized(normalized, 'both') || promptIncludesNormalized(normalized, 'same') || promptIncludesNormalized(normalized, '也是') || promptIncludesNormalized(normalized, '同时'))) {
    return {
      query: {
        select_attrs: ['personnel.personnel_id', 'donor.donor_id', 'employee.employee_id'],
        compare_mode: 'distinct_count',
        distinct_attr: 'personnel.personnel_id',
        chart_type: 'bar'
      },
      interpretedAs: 'I interpreted your question as: count how many donors are also employees.',
      normalizedPrompt: raw
    };
  }
  const asksTop = ['most', 'highest', 'largest', 'top', '最多', '最高', '最大'].some((term) => promptIncludesNormalized(normalized, term));
  if (asksTop && (promptIncludesNormalized(normalized, 'donor') || promptIncludesNormalized(normalized, 'doner') || promptIncludesNormalized(normalized, '捐赠人')) && ['捐款', 'donation', 'donated', '累计', 'amount', '总额'].some((term) => promptIncludesNormalized(normalized, term))) {
    return {
      query: {
        select_attrs: ['donor.donor_id', 'donation.donation_amount'],
        compare_mode: 'group_sum',
        group_by: 'donor.donor_id',
        metric_attr: 'donation.donation_amount',
        distinct_attr: 'donor.donor_id',
        chart_type: 'bar'
      },
      interpretedAs: 'I interpreted your question as: rank donors by their cumulative donation amount and highlight the highest total.',
      normalizedPrompt: raw
    };
  }
  if (asksTop && (promptIncludesNormalized(normalized, 'employee') || promptIncludesNormalized(normalized, 'staff') || promptIncludesNormalized(normalized, '员工')) && ['event', 'events', 'assignment', 'attended', 'participated', '活动', '参加', '参与'].some((term) => promptIncludesNormalized(normalized, term))) {
    return {
      query: {
        select_attrs: ['employee.employee_id', 'event_employee.event_id'],
        compare_mode: 'group_count',
        group_by: 'employee.employee_id',
        distinct_attr: 'event_employee.event_id',
        chart_type: 'bar'
      },
      interpretedAs: 'I interpreted your question as: rank employees by how many event assignments they have and highlight the highest count.',
      normalizedPrompt: raw
    };
  }
  if (asksTop && (promptIncludesNormalized(normalized, 'product') || promptIncludesNormalized(normalized, 'gift') || promptIncludesNormalized(normalized, '产品') || promptIncludesNormalized(normalized, '礼物')) && ['sell', 'sold', 'distribution', 'distributed', '配送', '送出', '卖'].some((term) => promptIncludesNormalized(normalized, term))) {
    return {
      query: {
        select_attrs: ['product.product_name', 'gift_distribution.distribution_id'],
        compare_mode: 'group_count',
        group_by: 'product.product_name',
        distinct_attr: 'gift_distribution.distribution_id',
        chart_type: 'bar'
      },
      interpretedAs: 'I interpreted your question as: rank products by how many gift distributions they appear in and highlight the highest count.',
      normalizedPrompt: raw
    };
  }

  if (!detectedFieldKeys.length && !detectedTables.length) {
    return {
      query: {
        select_attrs: ['personnel.personnel_gender', 'donor.donor_id'],
        compare_mode: 'group_share',
        group_by: 'personnel.personnel_gender',
        distinct_attr: 'donor.donor_id',
        chart_type: 'pie'
      },
      interpretedAs: 'I could not confidently identify connected attributes from the sentence, so I opened a simple donor gender ratio as a safe starting point.',
      normalizedPrompt: raw
    };
  }

  let selectAttributes = uniqueArray([...detectedFieldKeys, ...getDefaultFieldsForTables(detectedTables).slice(0, 4)]).filter(Boolean);
  let groupBy = inferGroupByFromQuestion(raw, selectAttributes);
  let metricAttr = inferMetricAttrFromQuestion(raw, selectAttributes, compareMode);
  let distinctAttr = inferDistinctAttrFromQuestion(raw, detectedTables, selectAttributes, groupBy);
  const candidateKeys = uniqueArray([...selectAttributes, groupBy, metricAttr, distinctAttr]).filter(Boolean);
  const filter = inferFilterFromQuestion(raw, candidateKeys);
  let chartType = inferChartTypeFromQuestion(raw, compareMode, groupBy);

  if (!groupBy && ['group_count', 'group_share', 'group_sum', 'group_avg'].includes(compareMode)) {
    groupBy = selectAttributes.find((key) => {
      const meta = getFieldCatalogMeta(key);
      return meta && meta.type !== 'number' && !meta.key.endsWith('_id');
    }) || selectAttributes.find((key) => {
      const meta = getFieldCatalogMeta(key);
      return meta && meta.type !== 'number';
    }) || '';
  }

  if (!metricAttr && ['group_sum', 'group_avg'].includes(compareMode)) {
    metricAttr = ['donation.donation_amount', 'receivable.receivable_amount', 'payable.payable_amount', 'inventory.current_stock', 'product.unit_cost', 'event.event_money_expend', 'event.event_bonus_per_person', 'schedule.hours_worked']
      .find((key) => getFieldCatalogMeta(key) && uniqueArray([...selectAttributes, ...detectedFieldKeys]).includes(key))
      || (detectedTables.includes('donation') ? 'donation.donation_amount' : '')
      || (detectedTables.includes('inventory') ? 'inventory.current_stock' : '')
      || (detectedTables.includes('payable') ? 'payable.payable_amount' : '')
      || (detectedTables.includes('receivable') ? 'receivable.receivable_amount' : '')
      || (detectedTables.includes('event') ? 'event.event_money_expend' : '')
      || (detectedTables.includes('product') ? 'product.unit_cost' : '');
  }

  if (!distinctAttr) {
    distinctAttr = inferDistinctAttrFromQuestion(raw, detectedTables, selectAttributes, groupBy);
  }

  if (!selectAttributes.length) {
    selectAttributes = uniqueArray([groupBy, metricAttr, distinctAttr, filter.filterField].filter(Boolean));
  }

  let finalTables = uniqueArray(selectAttributes.map((key) => getFieldCatalogMeta(key)).filter(Boolean).map((meta) => meta.table));
  if (!finalTables.length) finalTables = detectedTables;

  try {
    if (finalTables.length > 1) buildJoinPlan(finalTables, finalTables[0]);
  } catch (error) {
    const baseTable = finalTables[0] || detectedTables[0] || 'donor';
    const allowedFields = uniqueArray(selectAttributes.filter((key) => getFieldCatalogMeta(key)?.table === baseTable));
    selectAttributes = allowedFields.length ? allowedFields : getDefaultFieldsForTables([baseTable]).slice(0, 3);
    groupBy = getFieldCatalogMeta(groupBy)?.table === baseTable ? groupBy : inferGroupByFromQuestion(raw, selectAttributes);
    metricAttr = getFieldCatalogMeta(metricAttr)?.table === baseTable ? metricAttr : inferMetricAttrFromQuestion(raw, selectAttributes, compareMode);
    distinctAttr = getFieldCatalogMeta(distinctAttr)?.table === baseTable ? distinctAttr : `${baseTable}.${tables[baseTable].primaryKey}`;
    if (getFieldCatalogMeta(filter.filterField)?.table !== baseTable) {
      filter.filterField = '';
      filter.filterValue = '';
    }
    finalTables = [baseTable];
  }

  if (compareMode === 'count' && groupBy) compareMode = 'group_count';
  if (compareMode === 'distinct_count' && !distinctAttr) compareMode = 'count';
  if ((compareMode === 'group_share' || compareMode === 'group_count') && !groupBy) {
    compareMode = distinctAttr ? 'distinct_count' : 'count';
  }
  if ((compareMode === 'group_sum' || compareMode === 'group_avg') && (!groupBy || !metricAttr)) {
    compareMode = metricAttr ? 'count' : 'raw';
  }
  if (compareMode === 'raw') chartType = 'bar';

  const query = {
    select_attrs: selectAttributes,
    compare_mode: compareMode,
    chart_type: chartType
  };
  if (groupBy) query.group_by = groupBy;
  if (metricAttr) query.metric_attr = metricAttr;
  if (distinctAttr) query.distinct_attr = distinctAttr;
  if (filter.filterField && filter.filterValue) {
    query.filter_field = filter.filterField;
    query.filter_operator = filter.filterOperator || '=';
    query.filter_value = filter.filterValue;
  }

  const summaryBits = [];
  if (groupBy) summaryBits.push(`group by ${getFieldCatalogMeta(groupBy)?.shortLabel || groupBy}`);
  if (metricAttr && ['group_sum', 'group_avg'].includes(compareMode)) summaryBits.push(`measure ${getFieldCatalogMeta(metricAttr)?.shortLabel || metricAttr}`);
  if (filter.filterField && filter.filterValue) summaryBits.push(`filter ${getFieldCatalogMeta(filter.filterField)?.shortLabel || filter.filterField} ${filter.filterOperator} ${filter.filterValue}`);

  return {
    query,
    interpretedAs: `I interpreted your question as: ${compareMode.replace(/_/g, ' ')}${summaryBits.length ? `, ${summaryBits.join(', ')}` : ''}.`,
    normalizedPrompt: raw
  };
}

function normalizeAnalyticsQuestion(prompt) {
  return String(prompt || '').trim().toLowerCase();
}

function extractEventIdFromPrompt(prompt) {
  const patterns = [/event\s*#?\s*(\d+)/i, /event\s*id\s*(\d+)/i, /活动\s*(\d+)/, /第\s*(\d+)\s*个?\s*event/iu];
  for (const pattern of patterns) {
    const match = String(prompt || '').match(pattern);
    if (match) return match[1];
  }
  return '';
}

function buildAnalyticsQueryFromQuestion(prompt) {
  const raw = String(prompt || '').trim();
  if (!raw) {
    return {
      query: {},
      interpretedAs: 'Please enter a question first.',
      normalizedPrompt: raw
    };
  }
  return buildGenericAnalyticsQueryFromQuestion(raw);
}

function createAnalyticsRedirectFromQuestion(prompt) {
  const interpreted = buildAnalyticsQueryFromQuestion(prompt);
  const queryString = buildAnalyticsQueryString({
    ...(interpreted.query || {}),
    assistant_query: prompt || '',
    assistant_note: interpreted.interpretedAs || ''
  });
  return `/manager/analytics?${queryString}#analyticsResults`;
}

function getAutoTablesFromSelections(selections) {
  if (selections.compareMode === 'event_new_donors') {
    return ['event', 'donor', 'donation'];
  }

  const keys = [
    ...selections.selectAttributes,
    selections.groupBy,
    selections.metricAttr,
    selections.distinctAttr,
    selections.filterField
  ].filter(Boolean);

  const tables = keys
    .map((key) => getFieldCatalogMeta(key))
    .filter(Boolean)
    .map((meta) => meta.table);

  return uniqueArray(tables);
}

async function getManagerAnalyticsData(query) {
  if (query.preset) {
    const presetAnalytics = await getPresetAnalyticsData(query.preset, query);
    if (presetAnalytics) {
      return presetAnalytics;
    }
  }

  const selections = getDefaultAnalyticsBuilderSelections(query);
  const selectedMetas = selections.selectAttributes.map(getFieldCatalogMeta).filter(Boolean);
  if (!selectedMetas.length && selections.compareMode === 'raw') {
    throw new Error('Choose at least one attribute in the select step.');
  }

  const autoTables = getAutoTablesFromSelections(selections);
  if (!autoTables.length) {
    throw new Error('Choose at least one attribute so the system can detect the source tables.');
  }

  const joinPlan = buildJoinPlan(autoTables, autoTables[0]);
  let builderOptions = getAnalyticsBuilderOptions(selections, selectedMetas, autoTables, joinPlan);

  selections.compareMode = ensureValidSelection(selections.compareMode, builderOptions.comparisonOptions, 'raw');
  selections.groupBy = ensureValidSelection(selections.groupBy, builderOptions.groupByOptions, '');
  selections.metricAttr = ensureValidSelection(selections.metricAttr, builderOptions.metricOptions, '');
  selections.distinctAttr = ensureValidSelection(selections.distinctAttr, builderOptions.distinctOptions, '');
  selections.filterField = selections.filterField && builderOptions.filterOptions.some((option) => option.key === selections.filterField)
    ? selections.filterField
    : '';

  builderOptions = getAnalyticsBuilderOptions(selections, selectedMetas, autoTables, joinPlan);

  const fromClause = buildFromClause(joinPlan);
  const groupByMeta = selections.groupBy ? getFieldCatalogMeta(selections.groupBy) : null;
  const metricMeta = selections.metricAttr ? getFieldCatalogMeta(selections.metricAttr) : null;
  const distinctMeta = selections.distinctAttr ? getFieldCatalogMeta(selections.distinctAttr) : null;
  const filterMeta = selections.filterField ? getFieldCatalogMeta(selections.filterField) : null;

  const params = [];
  const filterClause = buildAnalyticsFilterClause(filterMeta, selections.filterOperator, selections.filterValue, params);
  const whereSql = filterClause ? `WHERE ${filterClause}` : '';

  let sql = '';
  let rows = [];
  let chartRows = [];
  let summary = { label: '', value: '', secondary: '' };

  switch (selections.compareMode) {
    case 'raw': {
      const selectClause = selectedMetas
        .map((meta) => `${getColumnExpression(meta)} AS \`${meta.key}\``)
        .join(', ');
      sql = `SELECT ${selectClause} ${fromClause} ${whereSql} LIMIT 100`;
      const [queryRows] = await pool.query(sql, params);
      rows = queryRows;
      summary = {
        label: 'Rows returned',
        value: String(rows.length),
        secondary: 'Showing up to 100 joined rows from the selected attributes.'
      };
      break;
    }
    case 'count': {
      sql = `SELECT COUNT(*) AS metric_value ${fromClause} ${whereSql}`;
      const [queryRows] = await pool.query(sql, params);
      const value = Number(queryRows[0]?.metric_value || 0);
      rows = [{ result_label: 'Selected row count', metric_value: value }];
      summary = {
        label: 'Selected row count',
        value: String(value),
        secondary: 'How many joined rows match the current selection.'
      };
      break;
    }
    case 'distinct_count': {
      if (!distinctMeta) {
        throw new Error('Choose a distinct attribute to count unique values.');
      }
      sql = `SELECT COUNT(DISTINCT ${distinctMeta.table}.${distinctMeta.field}) AS metric_value ${fromClause} ${whereSql}`;
      const [queryRows] = await pool.query(sql, params);
      const value = Number(queryRows[0]?.metric_value || 0);
      rows = [{ result_label: `Distinct ${distinctMeta.shortLabel}`, metric_value: value }];
      summary = {
        label: `Distinct ${distinctMeta.shortLabel}`,
        value: String(value),
        secondary: 'Counts unique values for the selected attribute.'
      };
      break;
    }
    case 'group_count':
    case 'group_share': {
      if (!groupByMeta) {
        throw new Error('Choose a category attribute to group by.');
      }
      const groupExpr = getDimensionExpression(groupByMeta);
      sql = `SELECT ${groupExpr} AS result_label, COUNT(*) AS metric_value ${fromClause} ${whereSql} GROUP BY result_label ORDER BY metric_value DESC, result_label ASC LIMIT 30`;
      const [queryRows] = await pool.query(sql, params);
      const total = queryRows.reduce((sum, row) => sum + Number(row.metric_value || 0), 0);
      rows = queryRows.map((row) => ({
        result_label: row.result_label,
        metric_value: Number(row.metric_value || 0),
        share_percent: total ? (Number(row.metric_value || 0) / total) * 100 : 0
      }));
      chartRows = rows;
      summary = {
        label: selections.compareMode === 'group_share' ? 'Overall selected rows' : 'Grouped row comparison',
        value: String(total),
        secondary: `Grouped by ${groupByMeta.shortLabel}.`
      };
      break;
    }
    case 'group_sum':
    case 'group_avg': {
      if (!groupByMeta) {
        throw new Error('Choose a category attribute to group by.');
      }
      if (!metricMeta || metricMeta.type !== 'number') {
        throw new Error('Choose a numeric attribute to summarize.');
      }
      const groupExpr = getDimensionExpression(groupByMeta);
      const aggregateSql = selections.compareMode === 'group_sum'
        ? `IFNULL(SUM(${metricMeta.table}.${metricMeta.field}), 0)`
        : `IFNULL(AVG(${metricMeta.table}.${metricMeta.field}), 0)`;
      sql = `SELECT ${groupExpr} AS result_label, ${aggregateSql} AS metric_value ${fromClause} ${whereSql} GROUP BY result_label ORDER BY metric_value DESC, result_label ASC LIMIT 30`;
      const [queryRows] = await pool.query(sql, params);
      rows = queryRows.map((row) => ({
        result_label: row.result_label,
        metric_value: Number(row.metric_value || 0)
      }));
      chartRows = rows;
      const combined = rows.reduce((sum, row) => sum + row.metric_value, 0);
      summary = {
        label: selections.compareMode === 'group_sum' ? `Total ${metricMeta.shortLabel}` : `Average ${metricMeta.shortLabel}`,
        value: formatCurrency(combined),
        secondary: `Grouped by ${groupByMeta.shortLabel}.`
      };
      break;
    }
    case 'event_new_donors': {
      const eventAnalyticsParams = [];
      let eventAnalyticsWhere = '';

      if (filterMeta && selections.filterValue && selections.filterValue.trim()) {
        const value = selections.filterValue.trim();
        const operator = selections.filterOperator || '=';
        const aliasMap = {
          event: 'enr',
          donation: 'enr',
          donor: 'd'
        };
        const alias = aliasMap[filterMeta.table];
        if (alias) {
          const qualifiedField = `${alias}.${filterMeta.table === 'donation' ? 'first_donation_date' : filterMeta.field}`;
          if (operator === 'contains') {
            eventAnalyticsWhere = `WHERE CAST(${qualifiedField} AS CHAR) LIKE ?`;
            eventAnalyticsParams.push(`%${value}%`);
          } else {
            eventAnalyticsWhere = `WHERE ${qualifiedField} ${operator} ?`;
            eventAnalyticsParams.push(value);
          }
        }
      }

      sql = `
        WITH ordered_events AS (
          SELECT e.event_id,
                 e.event_date,
                 e.event_city,
                 e.event_country,
                 LAG(e.event_date) OVER (ORDER BY e.event_date, e.event_id) AS previous_event_date
          FROM event e
        ), first_donations AS (
          SELECT donor_id, MIN(donation_date) AS first_donation_date
          FROM donation
          GROUP BY donor_id
        ), event_new_donor_rows AS (
          SELECT oe.event_id,
                 oe.event_date,
                 oe.event_city,
                 oe.event_country,
                 oe.previous_event_date,
                 fd.donor_id,
                 fd.first_donation_date
          FROM ordered_events oe
          LEFT JOIN first_donations fd
            ON fd.first_donation_date IS NOT NULL
           AND fd.first_donation_date <= oe.event_date
           AND (oe.previous_event_date IS NULL OR fd.first_donation_date > oe.previous_event_date)
        )
        SELECT enr.event_id,
               DATE_FORMAT(enr.event_date, '%Y-%m-%d') AS event_date,
               CONCAT_WS(', ', enr.event_city, enr.event_country) AS event_location,
               DATE_FORMAT(enr.previous_event_date, '%Y-%m-%d') AS previous_event_date,
               COUNT(DISTINCT enr.donor_id) AS metric_value
        FROM event_new_donor_rows enr
        LEFT JOIN ${DONOR_READ_SOURCE} d ON d.donor_id = enr.donor_id
        ${eventAnalyticsWhere}
        GROUP BY enr.event_id, enr.event_date, enr.event_city, enr.event_country, enr.previous_event_date
        ORDER BY enr.event_date DESC, enr.event_id DESC`;
      const [queryRows] = await pool.query(sql, eventAnalyticsParams);
      rows = queryRows.map((row) => ({
        event_id: row.event_id,
        event_date: row.event_date,
        previous_event_date: row.previous_event_date || 'Before the first event',
        event_location: row.event_location || 'Unspecified location',
        result_label: `Event #${row.event_id} · ${row.event_location || 'Unspecified location'}`,
        metric_value: Number(row.metric_value || 0)
      }));
      chartRows = rows;
      const total = rows.reduce((sum, row) => sum + row.metric_value, 0);
      summary = {
        label: rows.length === 1 ? `New donors for event #${rows[0].event_id}` : 'New donors by event interval',
        value: rows.length === 1 ? String(rows[0].metric_value) : String(total),
        secondary: rows.length === 1
          ? `Counts donors whose first donation date fell after ${rows[0].previous_event_date} and on or before ${rows[0].event_date}.`
          : 'Counts donors whose first donation date falls after the previous event and on or before the current event, so each donor is assigned to the next event in the timeline.'
      };
      break;
    }
    default:
      throw new Error('Unsupported analytics mode.');
  }

  const narrative = buildAnalyticsNarrative({ selections, rows, summary, groupByMeta, metricMeta, distinctMeta, selectedMetas });
  return {
    selections,
    selectedMetas,
    autoTables,
    joinPlan,
    builderOptions,
    groupByMeta,
    metricMeta,
    distinctMeta,
    filterMeta,
    rows,
    chartRows,
    sqlPreview: sql.replace(/\s+/g, ' ').trim(),
    summary,
    narrative
  };
}

function buildAnalyticsNarrative({ selections, rows, summary, groupByMeta, metricMeta, distinctMeta, selectedMetas }) {
  const mode = selections?.compareMode || 'raw';
  const rowCount = Array.isArray(rows) ? rows.length : 0;
  if (mode === 'raw') {
    const labels = (selectedMetas || []).map((m) => m.shortLabel).join(', ');
    return `The analysis returned ${rowCount} row${rowCount === 1 ? '' : 's'} for the selected attributes${labels ? ` (${labels})` : ''}.`;
  }
  if (mode === 'count' || mode === 'distinct_count') {
    return `${summary.label} is ${summary.value}. ${summary.secondary || ''}`.trim();
  }
  if (!rowCount) {
    return 'No rows matched the current analysis settings.';
  }
  const topRow = rows[0];
  const label = topRow.result_label || `the top ${groupByMeta?.shortLabel || 'group'}`;
  const valueText = ['group_sum', 'group_avg'].includes(mode) ? formatCurrency(topRow.metric_value) : String(topRow.metric_value);
  if (mode === 'group_share') {
    return `${label} has the largest share at ${Number(topRow.share_percent || 0).toFixed(1)}% of the selected total.`;
  }
  if (mode === 'group_sum') {
    return `${label} has the highest total ${metricMeta?.shortLabel || 'value'} at ${valueText}. ${summary.secondary || ''}`.trim();
  }
  if (mode === 'group_avg') {
    return `${label} has the highest average ${metricMeta?.shortLabel || 'value'} at ${valueText}. ${summary.secondary || ''}`.trim();
  }
  if (mode === 'group_count') {
    const basis = distinctMeta?.shortLabel || 'rows';
    return `${label} has the highest count with ${valueText} ${basis.toLowerCase()}. ${summary.secondary || ''}`.trim();
  }
  if (mode === 'event_new_donors') {
    return `${label} brought in ${valueText} new donor${Number(topRow.metric_value || 0) === 1 ? '' : 's'} during its event interval.`;
  }
  return `${summary.label}: ${summary.value}.`;
}

async function getGiftCatalogPageData(donorId = null) {
  let distributionRows = [];
  if (donorId) {
    const [rows] = await pool.query(
      `SELECT gd.distribution_id, gd.distribute_date, gd.delivery_status,
              p.product_name, p.product_type, dn.donation_amount, dn.donation_date
       FROM gift_distribution gd
       JOIN donation dn ON gd.donation_id = dn.donation_id
       LEFT JOIN product p ON gd.product_id = p.product_id
       WHERE dn.donor_id = ?
       ORDER BY gd.distribute_date DESC, gd.distribution_id DESC`,
      [donorId]
    );
    distributionRows = decorateGiftDistributionRows(rows);
  }

  const [giftHighlights] = await pool.query('SELECT DISTINCT product_name, product_type FROM product ORDER BY product_name, product_type');
  return { giftHighlights, distributionRows };
}

async function getManagerInventoryInsights(startDate, endDate) {
  const [rows] = await pool.query(
    `SELECT p.product_id, p.product_name, p.product_type, p.product_language, p.unit_cost,
            COALESCE(s.company_name, 'Not linked') AS supplier_name,
            IFNULL(i.current_stock, 0) AS current_stock,
            COUNT(gd.distribution_id) AS lifetime_distributed,
            SUM(CASE WHEN gd.distribute_date BETWEEN ? AND ? THEN 1 ELSE 0 END) AS period_distributed,
            SUM(CASE WHEN gd.distribute_date BETWEEN ? AND ? THEN IFNULL(p.unit_cost, 0) ELSE 0 END) AS period_distribution_cost,
            MAX(gd.distribute_date) AS last_distributed_date
     FROM product p
     LEFT JOIN supplier s ON p.supplier_id = s.supplier_id
     LEFT JOIN inventory i ON p.product_id = i.product_id
     LEFT JOIN gift_distribution gd ON p.product_id = gd.product_id
     GROUP BY p.product_id, p.product_name, p.product_type, p.product_language, p.unit_cost, supplier_name, current_stock
     ORDER BY p.product_name ASC`,
    [startDate, endDate, startDate, endDate]
  );

  const enrichedRows = rows.map((row) => {
    const estimatedInventoryValue = Number(row.current_stock || 0) * Number(row.unit_cost || 0);
    return {
      ...row,
      estimatedInventoryValue,
      period_distributed: Number(row.period_distributed || 0),
      lifetime_distributed: Number(row.lifetime_distributed || 0),
      period_distribution_cost: Number(row.period_distribution_cost || 0)
    };
  });

  const summary = {
    skuCount: enrichedRows.length,
    totalCurrentStock: enrichedRows.reduce((sum, row) => sum + Number(row.current_stock || 0), 0),
    totalPeriodDistributed: enrichedRows.reduce((sum, row) => sum + row.period_distributed, 0),
    totalPeriodCost: enrichedRows.reduce((sum, row) => sum + row.period_distribution_cost, 0),
    totalInventoryValue: enrichedRows.reduce((sum, row) => sum + row.estimatedInventoryValue, 0)
  };

  return { rows: enrichedRows, summary };
}

app.get('/', async (req, res) => {
  res.render('home', { title: 'Home', events: await listPublicEvents(3), formatDisplayDate });
});

app.get('/about', (req, res) => {
  res.render('about', { title: 'About' });
});

app.get('/events', async (req, res) => {
  res.render('events', { title: 'Events', events: await listPublicEvents(100), formatDisplayDate });
});

app.get('/services', (req, res) => {
  res.render('services', { title: 'Services' });
});

app.get('/gifts', async (req, res) => {
  try {
    const donorId = req.session.user?.role === 'donor' ? req.session.user.id : null;
    const data = await getGiftCatalogPageData(donorId);
    res.render('gift-gallery', {
      title: 'Gift Collection',
      ...data,
      formatDisplayDate,
      formatCurrency,
      donorView: Boolean(donorId)
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: true });
  }
});

app.get('/donor/gifts', requireDonor, async (req, res) => {
  try {
    const data = await getGiftCatalogPageData(req.session.user.id);
    res.render('gift-gallery', {
      title: 'My Gifts and Shipping Status',
      ...data,
      formatDisplayDate,
      formatCurrency,
      donorView: true
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/manager/inventory-insights', requireManager, async (req, res) => {
  try {
    const defaults = getDefaultPeriodRange();
    const startDate = req.query.start_date || defaults.startDate;
    const endDate = req.query.end_date || defaults.endDate;
    const data = await getManagerInventoryInsights(startDate, endDate);
    res.render('manager-inventory-insights', {
      title: 'Gift Inventory and Product Insights',
      ...data,
      startDate,
      endDate,
      formatDateForInput,
      formatDisplayDate,
      formatCurrency
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});


app.get('/auth', async (req, res) => {
  const profileId = req.session.pendingPersonnelId ??
    (ROLE_NAMES.includes(req.session.user?.role) ? req.session.user.id : null);
  const profile = profileId ? await getPersonnelWithRolesById(profileId) : null;
  res.render('auth', {
    title: 'Portal Access',
    message: req.query.message || null,
    roles: getProfileRoleList(profile)
  });
});

const loginLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode === 303,
  message: 'Too many sign-in attempts. Try again in a minute.'
});

app.post('/auth/personnel/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== 'string' || email.length > 100) return res.sendStatus(400);
  const [accounts] = await pool.execute(
    `SELECT p.personnel_id, a.password_hash
     FROM personnel p JOIN portal_account a ON a.personnel_id = p.personnel_id
     WHERE p.personnel_email = ?`, [email.trim()]
  );
  const account = accounts[0];
  if (!await verifyPassword(password, account?.password_hash)) {
    return res.redirect('/auth?message=Email+or+password+is+incorrect');
  }
  const profile = await getPersonnelWithRolesById(account.personnel_id);
  const roles = getProfileRoleList(profile);
  if (roles.length === 1) return signInAs(req, res, roles[0], profile);
  if (!roles.length) return res.redirect('/auth?message=Ask+the+manager+to+assign+a+portal+role');
  await regenerateSession(req);
  req.session.pendingPersonnelId = account.personnel_id;
  res.redirect(303, '/auth');
});

app.post('/auth/personnel/select-role', async (req, res) => {
  const profileId = req.session.pendingPersonnelId ??
    (ROLE_NAMES.includes(req.session.user?.role) ? req.session.user.id : null);
  if (!profileId) return res.redirect('/auth');
  const profile = await getPersonnelWithRolesById(profileId);
  const role = req.body.portal_role;
  if (!getProfileRoleList(profile).includes(role)) return res.sendStatus(403);
  await signInAs(req, res, role, profile);
});

app.post('/auth/manager/login', loginLimiter, async (req, res) => {
  const { manager_username, manager_password } = req.body;
  const username = process.env.MANAGER_USERNAME || 'manager';
  const password = process.env.MANAGER_PASSWORD;
  const passwordMatches = equalStrings(manager_password, password);
  if (!isValidNewPassword(password) || !equalStrings(manager_username, username) || !passwordMatches) {
    return res.redirect('/auth?message=Manager+sign-in+failed');
  }
  await regenerateSession(req);
  req.session.user = {
    role: 'manager',
    id: username,
    name: 'Manager',
    title: 'Operations Manager',
    username
  };
  res.redirect(303, '/manager/dashboard');
});
app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('eldercare.sid');
    res.redirect('/');
  });
});

app.get('/donor/dashboard', requireDonor, async (req, res) => {
  try {
    const data = await getDonorDashboardData(req.session.user.id);
    if (!data.donor) return res.sendStatus(403);
    res.render('donor-dashboard', {
      title: 'Donor Dashboard',
      ...data,
      formatDisplayDate,
      formatCurrency,
      message: req.query.message || null
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/donor/donate', requireDonor, async (req, res) => {
  res.render('donor-donate', {
    title: 'Make a Donation',
    error: null,
    formData: { donation_date: getTodayString() }
  });
});

app.post('/donor/donate', requireDonor, async (req, res) => {
  const formData = {
    donation_date: req.body.donation_date,
    donation_amount: req.body.donation_amount,
    donation_channel: req.body.donation_channel,
    donation_payment_method: req.body.donation_payment_method
  };

  try {
    await createDonationWithReceivable({
      donation_date: formData.donation_date,
      donation_amount: formData.donation_amount,
      donation_channel: formData.donation_channel,
      donation_payment_method: formData.donation_payment_method,
      donor_id: req.session.user.id
    });
    res.redirect('/donor/dashboard?message=Thank+you.+Your+donation+record+has+been+saved+and+receivable+was+created+automatically');
  } catch (error) {
    res.status(400).render('donor-donate', {
      title: 'Make a Donation',
      error: error.message,
      formData
    });
  }
});

app.get('/donor/profile', requireDonor, async (req, res) => {
  try {
    const donor = await getDonorProfile(req.session.user.id);
    res.render('donor-profile', {
      title: 'Edit Donor Profile',
      donor,
      error: null,
      formatDateForInput
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.post('/donor/profile', requireDonor, async (req, res) => {
  const donor = {
    donor_first_name: req.body.donor_first_name,
    donor_last_name: req.body.donor_last_name,
    donor_type: req.body.donor_type || 'Individual',
    donor_gender: req.body.donor_gender,
    donor_nationality: req.body.donor_nationality,
    donor_birth_date: req.body.donor_birth_date || null,
    donor_email: req.body.donor_email,
    donor_phone_number: req.body.donor_phone_number,
    donor_address: req.body.donor_address
  };
  try {
    await updateDonorFromForm(req.session.user.id, donor);
    req.session.user.name = `${donor.donor_first_name} ${donor.donor_last_name}`;
    req.session.user.email = donor.donor_email;
    res.redirect('/donor/dashboard?message=Your+profile+has+been+updated');
  } catch (error) {
    res.status(400).render('donor-profile', { title: 'Edit Donor Profile', donor, error: error.message, formatDateForInput });
  }
});

app.get('/donor/feedback', requireDonor, (req, res) => {
  res.render('donor-feedback', {
    title: 'Submit Feedback',
    error: null,
    formData: {}
  });
});

app.post('/donor/feedback', requireDonor, async (req, res) => {
  const formData = {
    event_or_not: req.body.event_or_not,
    feedback_message: req.body.feedback_message
  };
  try {
    await pool.query(
      `INSERT INTO feedback (event_or_not, feedback_message, donor_id) VALUES (?, ?, ?)`,
      [formData.event_or_not === '1' ? 1 : 0, formData.feedback_message, req.session.user.id]
    );
    res.redirect('/donor/dashboard?message=Thank+you.+Your+feedback+was+submitted');
  } catch (error) {
    res.status(400).render('donor-feedback', {
      title: 'Submit Feedback',
      error: error.message,
      formData
    });
  }
});

app.get('/manager/dashboard', requireManager, async (req, res) => {
  try {
    const data = await getManagerDashboardData();
    const employeeSearchTerm = req.query.employee_search || '';
    const employeeSearchResults = employeeSearchTerm ? await getEmployeeSearchResults(employeeSearchTerm) : [];
    res.render('manager-dashboard', {
      title: 'Manager Dashboard',
      ...data,
      formatDisplayDate,
      formatCurrency,
      employeeSearchTerm,
      employeeSearchResults
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/manager/analytics', requireManager, async (req, res) => {
  try {
    const analytics = await getManagerAnalyticsData(req.query);
    analytics.builderOptions = analytics.builderOptions || {
      availableMetas: [],
      groupByOptions: [],
      metricOptions: [],
      distinctOptions: [],
      filterOptions: [],
      comparisonOptions: [],
      relationshipHints: []
    };
    const assistantFlash = req.session.analyticsAssistantFlash || null;
    const aiResult = req.session.aiResult || null;
    const aiProviders = listAiProviders();
    const preferredProvider = req.session.aiProvider || process.env.AI_DEFAULT_PROVIDER || 'deepseek';
    const selectedAiProvider = aiProviders.find(({ id, available }) => available && id === preferredProvider) ||
      aiProviders.find(({ available }) => available);
    delete req.session.analyticsAssistantFlash;
    delete req.session.aiResult;
    res.render('manager-analytics', {
      title: 'Analytics Explorer',
      analytics,
      analyticsFieldGroups,
      analyticsComparisonOptions,
      analyticsFilterOperators,
      groupedFieldOptions,
      numericFieldOptions,
      chartTypeOptions,
      quickAnalyticsExampleGroups,
      explorerFieldCatalog,
      tables,
      joinRelationships,
      formatCurrency,
      analyticsAssistant: assistantFlash || { prompt: '', note: req.query.assistant_note || '' },
      aiProviders,
      selectedAiProvider,
      aiResult
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

const aiLimiter = rateLimit({ windowMs: 60_000, limit: 6 });

app.post(['/manager/analytics/ai', '/manager/analytics/deepseek'], requireManager, aiLimiter, async (req, res) => {
  const question = typeof req.body.question === 'string' ? req.body.question.trim() : '';
  const providerId = req.path === '/manager/analytics/deepseek' ? 'deepseek' : req.body.provider;
  const provider = listAiProviders().find(({ id, available }) => available && id === providerId);
  if (!provider) {
    req.session.aiResult = { message: 'Choose an AI provider that has been configured in .env.' };
  } else if (!question || question.length > 500) {
    req.session.aiResult = { message: 'Enter a question of 1–500 characters.' };
  } else {
    req.session.aiProvider = provider.id;
    try {
      req.session.aiResult = { provider, question, ...await askAiProvider(provider.id, question, pool, APP_CURRENCY) };
    } catch {
      req.session.aiResult = {
        provider,
        question,
        message: provider.label + ' could not complete the request. Check the API configuration or try again.'
      };
    }
  }
  res.redirect(303, '/manager/analytics#ai-assistant');
});

app.post('/manager/analytics/assistant', requireManager, (req, res) => {
  const prompt = String(req.body.analytics_question || '').trim().slice(0, 400);
  if (!prompt) return res.redirect('/manager/analytics');
  const interpreted = buildAnalyticsQueryFromQuestion(prompt);
  req.session.analyticsAssistantFlash = { prompt, note: interpreted.interpretedAs || '' };
  res.redirect('/manager/analytics?' + buildAnalyticsQueryString(interpreted.query || {}) + '#analyticsResults');
});

app.get('/supplier/dashboard', requireSupplier, async (req, res) => {
  const data = await getSupplierDashboardData(req.session.user.id);
  if (!data.supplier) return res.sendStatus(403);
  res.render('supplier-dashboard', { title: 'Supplier Dashboard', ...data, formatDisplayDate, formatCurrency });
});

app.get('/employee/dashboard', requireEmployee, async (req, res) => {
  try {
    const data = await getEmployeeDashboardData(req.session.user.id);
    if (!data.employee) return res.sendStatus(403);
    res.render('employee-dashboard', {
      title: 'Employee Dashboard',
      ...data,
      formatDisplayDate,
      formatCurrency
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/admin/dashboard', requireManager, (req, res) => {
  res.redirect('/manager/dashboard');
});

app.get('/manager/reports/financial', requireManager, async (req, res) => {
  try {
    const report = await getFinancialReportData();
    res.render('manager-report', {
      title: 'Financial Report',
      ...report,
      formatCurrency,
      formatDisplayDate,
      generatedAt: getTodayString()
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/manager/reports/financial/export', requireManager, async (req, res) => {
  try {
    const report = await getFinancialReportData();
    const lines = [
      toCsvLine(['Financial Report', getTodayString()]),
      '',
      toCsvLine(['Summary metric', 'Value']),
      toCsvLine(['Total donations', report.summary.totalDonations]),
      toCsvLine(['Total receivables', report.summary.totalReceivables]),
      toCsvLine(['Total payables', report.summary.totalPayables]),
      toCsvLine(['Schedule labor estimate', report.summary.scheduleLaborCost]),
      toCsvLine(['Event spend', report.summary.eventSpend]),
      toCsvLine(['Net position', report.summary.netPosition]),
      toCsvLine(['Donation coverage', report.summary.cashCoverage]),
      '',
      toCsvLine(['Monthly donations']),
      toCsvLine(['Month', 'Donation count', 'Total amount']),
      ...report.monthlyDonations.map((row) => toCsvLine([row.month_label, row.donation_count, row.total_amount])),
      '',
      toCsvLine(['Payable breakdown']),
      toCsvLine(['Category', 'Record count', 'Total amount']),
      ...report.payableBreakdown.map((row) => toCsvLine([row.category, row.record_count, row.total_amount]))
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="financial-report.csv"');
    res.send(lines.join('\n'));
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/event-employee', requireManager, async (req, res) => {
  try {
    const [events] = await pool.query(
      `SELECT event_id, event_date, event_city, event_country
       FROM ${EVENT_READ_SOURCE} event_list ORDER BY event_date DESC, event_id DESC`
    );
    const [employees] = await pool.query(
      `SELECT employee_id, employee_first_name, employee_last_name, paid_or_volunteer
       FROM ${EMPLOYEE_READ_SOURCE} employee_list ORDER BY employee_first_name ASC, employee_last_name ASC`
    );
    const [assignments] = await pool.query(
      `SELECT ee.event_id, ee.employee_id,
              CONCAT(emp.employee_first_name, ' ', emp.employee_last_name) AS employee_name,
              emp.paid_or_volunteer,
              evt.event_date, evt.event_city, evt.event_country
       FROM event_employee ee
       LEFT JOIN ${EMPLOYEE_READ_SOURCE} emp ON ee.employee_id = emp.employee_id
       LEFT JOIN event evt ON ee.event_id = evt.event_id
       ORDER BY evt.event_date DESC, ee.event_id DESC, ee.employee_id ASC`
    );

    res.render('event-employee', {
      title: 'Event Staff Assignment',
      events,
      employees,
      assignments,
      formatDisplayDate,
      error: null,
      success: req.query.success || null
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.post('/event-employee', requireManager, async (req, res) => {
  const { event_id, employee_id } = req.body;
  try {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute('SELECT event_id FROM event WHERE event_id = ? FOR UPDATE', [event_id]);
      await connection.query(`INSERT INTO event_employee (event_id, employee_id) VALUES (?, ?)`, [event_id, employee_id]);
      await syncEventPayable(event_id, connection);
      await syncEventBonusPayables(event_id, connection);
      await connection.commit();
      res.redirect('/event-employee?success=Assignment+created+successfully');
    } catch (innerError) {
      await connection.rollback();
      throw innerError;
    } finally {
      connection.release();
    }
  } catch (error) {
    const [events] = await pool.query(`SELECT event_id, event_date, event_city, event_country FROM ${EVENT_READ_SOURCE} event_list ORDER BY event_date DESC`);
    const [employees] = await pool.query(`SELECT employee_id, employee_first_name, employee_last_name, paid_or_volunteer FROM ${EMPLOYEE_READ_SOURCE} employee_list ORDER BY employee_first_name`);
    const [assignments] = await pool.query(
      `SELECT ee.event_id, ee.employee_id,
              CONCAT(emp.employee_first_name, ' ', emp.employee_last_name) AS employee_name,
              emp.paid_or_volunteer,
              evt.event_date, evt.event_city, evt.event_country
       FROM event_employee ee
       LEFT JOIN ${EMPLOYEE_READ_SOURCE} emp ON ee.employee_id = emp.employee_id
       LEFT JOIN event evt ON ee.event_id = evt.event_id
       ORDER BY evt.event_date DESC, ee.event_id DESC, ee.employee_id ASC`
    );

    res.status(400).render('event-employee', {
      title: 'Event Staff Assignment',
      events,
      employees,
      assignments,
      formatDisplayDate,
      error: error.message,
      success: null
    });
  }
});

app.post('/event-employee/delete', requireManager, async (req, res) => {
  try {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute('SELECT event_id FROM event WHERE event_id = ? FOR UPDATE', [req.body.event_id]);
      await connection.query('DELETE FROM event_employee WHERE event_id = ? AND employee_id = ?', [req.body.event_id, req.body.employee_id]);
      await syncEventPayable(req.body.event_id, connection);
      await syncEventBonusPayables(req.body.event_id, connection);
      await connection.commit();
      res.redirect('/event-employee?success=Assignment+removed');
    } catch (innerError) {
      await connection.rollback();
      throw innerError;
    } finally {
      connection.release();
    }
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});


app.get('/event-donor', requireManager, async (req, res) => {
  try {
    const [events] = await pool.query(
      `SELECT event_id, event_date, event_city, event_country, donor_count
       FROM ${EVENT_READ_SOURCE} event_list ORDER BY event_date DESC, event_id DESC`
    );
    const [donors] = await pool.query(
      `SELECT donor_id, donor_first_name, donor_last_name, donor_type
       FROM ${DONOR_READ_SOURCE} donor_list ORDER BY donor_first_name ASC, donor_last_name ASC`
    );
    const [links] = await pool.query(
      `SELECT ed.event_id, ed.donor_id,
              evt.event_date, evt.event_city, evt.event_country,
              CONCAT(d.donor_first_name, ' ', d.donor_last_name) AS donor_name,
              d.donor_type
       FROM event_donor ed
       LEFT JOIN ${EVENT_READ_SOURCE} evt ON ed.event_id = evt.event_id
       LEFT JOIN ${DONOR_READ_SOURCE} d ON ed.donor_id = d.donor_id
       ORDER BY evt.event_date DESC, ed.event_id DESC, donor_name ASC`
    );
    res.render('event-donor', {
      title: 'Event Donor Participation',
      events,
      donors,
      links,
      formatDisplayDate,
      error: null,
      success: req.query.success || null
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.post('/event-donor', requireManager, async (req, res) => {
  const { event_id, donor_id } = req.body;
  try {
    await pool.query(`INSERT INTO event_donor (event_id, donor_id) VALUES (?, ?)`, [event_id, donor_id]);
    res.redirect('/event-donor?success=Participation+link+created');
  } catch (error) {
    const [events] = await pool.query(`SELECT event_id, event_date, event_city, event_country, donor_count FROM ${EVENT_READ_SOURCE} event_list ORDER BY event_date DESC, event_id DESC`);
    const [donors] = await pool.query(`SELECT donor_id, donor_first_name, donor_last_name, donor_type FROM ${DONOR_READ_SOURCE} donor_list ORDER BY donor_first_name ASC, donor_last_name ASC`);
    const [links] = await pool.query(
      `SELECT ed.event_id, ed.donor_id,
              evt.event_date, evt.event_city, evt.event_country,
              CONCAT(d.donor_first_name, ' ', d.donor_last_name) AS donor_name,
              d.donor_type
       FROM event_donor ed
       LEFT JOIN ${EVENT_READ_SOURCE} evt ON ed.event_id = evt.event_id
       LEFT JOIN ${DONOR_READ_SOURCE} d ON ed.donor_id = d.donor_id
       ORDER BY evt.event_date DESC, ed.event_id DESC, donor_name ASC`
    );
    res.status(400).render('event-donor', {
      title: 'Event Donor Participation', events, donors, links, formatDisplayDate,
      error: error.message, success: null
    });
  }
});

app.post('/event-donor/delete', requireManager, async (req, res) => {
  try {
    await pool.query('DELETE FROM event_donor WHERE event_id = ? AND donor_id = ?', [req.body.event_id, req.body.donor_id]);
    res.redirect('/event-donor?success=Participation+link+removed');
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/table/:table', requireManager, async (req, res) => {
  const config = tables[req.params.table];
  if (!config) return res.status(404).render('error', { title: 'Not Found', error: 'Table not found.', publicPage: false });

  try {
    const readSource = config.readFrom || req.params.table;
    const sourceSql = getSourceWithAlias(readSource, 'list_src');
    const [rows] = await pool.query(`SELECT * FROM ${sourceSql} ORDER BY ${config.primaryKey} DESC`);
    res.render('list', {
      title: config.label,
      tableName: req.params.table,
      config,
      rows,
      formatDateForInput
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.get('/table/:table/new', requireManager, async (req, res) => {
  const config = tables[req.params.table];
  if (!config) return res.status(404).render('error', { title: 'Not Found', error: 'Table not found.', publicPage: false });

  try {
    const options = await getFormOptions(config);
    res.render('form', {
      title: `New ${config.singular || config.label}`,
      tableName: req.params.table,
      config,
      row: buildDefaultCreateRow(req.params.table, config),
      options,
      isEdit: false,
      error: null,
      formatDateForInput
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.post('/table/:table/new', requireManager, async (req, res) => {
  const tableName = req.params.table;
  const config = tables[tableName];
  if (!config) return res.status(404).render('error', { title: 'Not Found', error: 'Table not found.', publicPage: false });

  const options = await getFormOptions(config);
  const validationError = config.customValidate ? config.customValidate(req.body) : null;
  if (validationError) {
    return res.status(400).render('form', {
      title: `New ${config.singular || config.label}`,
      tableName,
      config,
      row: req.body,
      options,
      isEdit: false,
      error: validationError,
      formatDateForInput
    });
  }

  try {
    const data = normalizeBody(tableName, config, req.body);
    if (tableName === 'donor') {
      await createDonorFromForm(data);
    } else if (tableName === 'employee') {
      await createEmployeeFromForm(data);
    } else if (tableName === 'supplier') {
      await createSupplierFromForm(data);
    } else if (tableName === 'donation') {
      await createDonationWithReceivable(data);
    } else if (tableName === 'inventory') {
      await createInventoryWithPayable(data);
    } else if (tableName === 'gift_distribution') {
      await createGiftDistributionAndAdjustInventory(data);
    } else if (tableName === 'schedule') {
      await createScheduleAndPayable(data);
    } else if (tableName === 'event') {
      await createEventAndPayable(data);
    } else {
      const fields = Object.keys(data);
      const placeholders = fields.map(() => '?').join(', ');
      const sql = `INSERT INTO ${tableName} (${fields.join(', ')}) VALUES (${placeholders})`;
      await pool.query(sql, fields.map((f) => data[f]));
    }
    res.redirect(`/table/${tableName}`);
  } catch (error) {
    res.status(500).render('form', {
      title: `New ${config.singular || config.label}`,
      tableName,
      config,
      row: req.body,
      options,
      isEdit: false,
      error: error.message,
      formatDateForInput
    });
  }
});

app.get('/table/:table/:id/edit', requireManager, async (req, res) => {
  const tableName = req.params.table;
  const config = tables[tableName];
  if (!config) return res.status(404).render('error', { title: 'Not Found', error: 'Table not found.', publicPage: false });

  try {
    const readSource = config.readFrom || tableName;
    const sourceSql = getSourceWithAlias(readSource, 'edit_src');
    const [rows] = await pool.query(`SELECT * FROM ${sourceSql} WHERE ${config.primaryKey} = ? LIMIT 1`, [req.params.id]);
    if (!rows.length) {
      return res.status(404).render('error', { title: 'Not Found', error: 'Record not found.', publicPage: false });
    }
    const rowData = rows[0];
    const options = await getFormOptions(config);
    res.render('form', {
      title: `Edit ${config.singular || config.label}`,
      tableName,
      config,
      row: rowData,
      options,
      isEdit: true,
      error: null,
      formatDateForInput
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.put('/table/:table/:id', requireManager, async (req, res) => {
  const tableName = req.params.table;
  const config = tables[tableName];
  if (!config) return res.status(404).render('error', { title: 'Not Found', error: 'Table not found.', publicPage: false });

  const options = await getFormOptions(config);
  const validationError = config.customValidate ? config.customValidate(req.body) : null;
  if (validationError) {
    return res.status(400).render('form', {
      title: `Edit ${config.singular || config.label}`,
      tableName,
      config,
      row: { ...req.body, [config.primaryKey]: req.params.id },
      options,
      isEdit: true,
      error: validationError,
      formatDateForInput
    });
  }

  try {
    const data = normalizeBody(tableName, config, req.body);
    if (tableName === 'donor') {
      await updateDonorFromForm(req.params.id, data);
    } else if (tableName === 'employee') {
      await updateEmployeeFromForm(req.params.id, data);
    } else if (tableName === 'supplier') {
      await updateSupplierFromForm(req.params.id, data);
    } else if (tableName === 'donation') {
      await updateDonationAndReceivable(req.params.id, data);
    } else if (tableName === 'inventory') {
      await updateInventoryWithPayable(req.params.id, data);
    } else if (tableName === 'gift_distribution') {
      await updateGiftDistributionAndAdjustInventory(req.params.id, data);
    } else if (tableName === 'schedule') {
      await updateScheduleAndPayable(req.params.id, data);
    } else if (tableName === 'event') {
      await updateEventAndPayable(req.params.id, data);
    } else {
      const assignments = Object.keys(data).map((field) => `${field} = ?`).join(', ');
      const values = Object.keys(data).map((field) => data[field]);
      await pool.query(`UPDATE ${tableName} SET ${assignments} WHERE ${config.primaryKey} = ?`, [...values, req.params.id]);
    }
    res.redirect(`/table/${tableName}`);
  } catch (error) {
    res.status(500).render('form', {
      title: `Edit ${config.singular || config.label}`,
      tableName,
      config,
      row: { ...req.body, [config.primaryKey]: req.params.id },
      options,
      isEdit: true,
      error: error.message,
      formatDateForInput
    });
  }
});

app.delete('/table/:table/:id', requireManager, async (req, res) => {
  const tableName = req.params.table;
  const config = tables[tableName];
  if (!config) return res.status(404).render('error', { title: 'Not Found', error: 'Table not found.', publicPage: false });

  try {
    if (tableName === 'donor') {
      await deleteDonorCascade(req.params.id);
    } else if (tableName === 'employee') {
      await deleteEmployeeCascadeCustom(req.params.id);
    } else if (tableName === 'supplier') {
      await deleteSupplierCascadeCustom(req.params.id);
    } else if (tableName === 'donation') {
      await deleteDonationCascade(req.params.id);
    } else if (tableName === 'gift_distribution') {
      await deleteGiftDistributionAndRestoreInventory(req.params.id);
    } else if (tableName === 'schedule') {
      await deleteScheduleCascade(req.params.id);
    } else if (tableName === 'event') {
      await deleteEventCascade(req.params.id);
    } else {
      await pool.query(`DELETE FROM ${tableName} WHERE ${config.primaryKey} = ?`, [req.params.id]);
    }
    res.redirect(`/table/${tableName}`);
  } catch (error) {
    res.status(500).render('error', { title: 'Error', error: 'Unable to load this page. Check the app and database logs.', publicPage: false });
  }
});

app.use((req, res) => {
  res.status(404).render('error', {
    title: 'Not Found',
    error: 'The page you requested could not be found.',
    publicPage: !req.path.startsWith('/table') && !req.path.startsWith('/manager') && !req.path.startsWith('/donor') && !req.path.startsWith('/admin') && !req.path.startsWith('/employee')
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error(error.code || error.message);
  res.status(error.status || 500).send('The request could not be completed.');
});

async function startServer() {
  try {
    if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
      throw new Error('Set SESSION_SECRET to a random value of at least 32 characters in .env.');
    }
    if (!isValidNewPassword(process.env.MANAGER_PASSWORD)) {
      throw new Error('Set MANAGER_PASSWORD to a value between 12 and 128 characters in .env.');
    }
    await pool.query('SELECT 1 FROM portal_account LIMIT 1');
    const server = app.listen(PORT, '127.0.0.1', () => {
      console.log('ElderCare MIS running at http://127.0.0.1:' + server.address().port);
    });
  } catch (error) {
    console.error('Unable to start ElderCare MIS:', error.code || error.message);
    await pool.end();
    process.exitCode = 1;
  }
}

startServer();
