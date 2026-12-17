const reports = {
  donations: {
    title: 'Monthly donations',
    useFor: 'Donation trends, counts and amounts over the last 12 months',
    columns: ['month', 'donation_count', 'total_amount'],
    sql: `SELECT DATE_FORMAT(donation_date, '%Y-%m') AS month,
                 COUNT(*) AS donation_count, SUM(donation_amount) AS total_amount
          FROM donation
          WHERE donation_date >= CURRENT_DATE - INTERVAL 12 MONTH AND donation_date <= CURRENT_DATE
          GROUP BY DATE_FORMAT(donation_date, '%Y-%m') ORDER BY month`
  },
  finances: {
    title: 'Financial totals',
    useFor: 'Overall donation, receivable and payable amounts',
    columns: ['donation_total', 'receivable_total', 'payable_total'],
    sql: `SELECT (SELECT COALESCE(SUM(donation_amount), 0) FROM donation) AS donation_total,
                 (SELECT COALESCE(SUM(receivable_amount), 0) FROM receivable) AS receivable_total,
                 (SELECT COALESCE(SUM(payable_amount), 0) FROM payable) AS payable_total`
  },
  events: {
    title: 'Event activity',
    useFor: 'Event counts and staffing or donor assignments across months',
    columns: ['month', 'event_count', 'staff_assignments', 'donor_assignments'],
    sql: `SELECT DATE_FORMAT(e.event_date, '%Y-%m') AS month, COUNT(*) AS event_count,
                 SUM((SELECT COUNT(*) FROM event_employee ee WHERE ee.event_id = e.event_id)) AS staff_assignments,
                 SUM((SELECT COUNT(*) FROM event_donor ed WHERE ed.event_id = e.event_id)) AS donor_assignments
          FROM event e
          WHERE e.event_date BETWEEN CURRENT_DATE - INTERVAL 12 MONTH AND CURRENT_DATE + INTERVAL 3 MONTH
          GROUP BY DATE_FORMAT(e.event_date, '%Y-%m') ORDER BY month`
  },
  inventory: {
    title: 'Inventory and deliveries',
    useFor: 'Total products, available stock and counts by shipment status',
    columns: ['product_count', 'stock_units', 'pending', 'shipped', 'delivered'],
    sql: `SELECT (SELECT COUNT(*) FROM product) AS product_count,
                 (SELECT COALESCE(SUM(current_stock), 0) FROM inventory) AS stock_units,
                 COUNT(CASE WHEN delivery_status = 'pending' THEN 1 END) AS pending,
                 COUNT(CASE WHEN delivery_status = 'shipped' THEN 1 END) AS shipped,
                 COUNT(CASE WHEN delivery_status = 'delivered' THEN 1 END) AS delivered
          FROM gift_distribution`
  },
  roles: {
    title: 'Portal participation',
    useFor: 'Number of donors, employees, suppliers or people with multiple roles',
    columns: ['donor_count', 'employee_count', 'supplier_count', 'donor_supplier_count', 'multi_role_count'],
    sql: `SELECT COUNT(d.donor_id) AS donor_count, COUNT(e.employee_id) AS employee_count,
                 COUNT(s.supplier_id) AS supplier_count,
                 COUNT(CASE WHEN d.donor_id IS NOT NULL AND s.supplier_id IS NOT NULL THEN 1 END) AS donor_supplier_count,
                 COUNT(CASE WHEN (d.donor_id IS NOT NULL) + (e.employee_id IS NOT NULL) + (s.supplier_id IS NOT NULL) >= 2 THEN 1 END) AS multi_role_count
          FROM personnel p LEFT JOIN donor d ON d.donor_id = p.personnel_id
          LEFT JOIN employee e ON e.employee_id = p.personnel_id
          LEFT JOIN supplier s ON s.supplier_id = p.personnel_id`
  }
};

function deepSeekEnabled() {
  return Boolean(process.env.DEEPSEEK_API_KEY?.trim());
}

async function chat(messages, jsonMode = false) {
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const endpoint = new URL(baseUrl + '/chat/completions');
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('DEEPSEEK_BASE_URL must be a plain HTTPS API URL.');
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY.trim(),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: jsonMode ? 256 : 600,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {})
    }),
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error('DeepSeek returned HTTP ' + response.status + '.');
  const result = await response.json();
  const content = result.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('DeepSeek returned an empty answer.');
  return content.trim();
}

async function askDeepSeek(question, db, currency) {
  const catalog = Object.entries(reports).map(([key, report]) => key + ': ' + report.useFor);
  const rawPlan = await chat([
    {
      role: 'system',
      content: 'Choose one report from this catalog. Return a JSON object such as {"report":"donations"}. ' +
        'For questions about individuals or data outside the catalog, return {"report":"unsupported"}. ' +
        'Do not include SQL, parameters, or other fields. Catalog: ' + catalog.join(' | ')
    },
    { role: 'user', content: question }
  ], true);
  const plan = JSON.parse(rawPlan);
  if (plan?.report === 'unsupported') {
    return { message: 'This question falls outside the supported aggregate reports. Try one of the examples below.' };
  }
  if (typeof plan?.report !== 'string' || !Object.hasOwn(reports, plan.report)) {
    throw new Error('DeepSeek selected an unknown report.');
  }
  const report = reports[plan.report];
  const [rows] = await db.query(report.sql);
  const data = rows.map((row) => report.columns.map((key) => row[key]));
  const result = { title: report.title, sql: report.sql, columns: report.columns, data };
  try {
    const answer = await chat([
      {
        role: 'system',
        content: 'Answer in the language of the question. Use only the provided aggregate rows. ' +
          'State any scope limits, use the currency code provided, and never invent values or identities.'
      },
      { role: 'user', content: JSON.stringify({ question, currency, title: report.title, columns: report.columns, data }) }
    ]);
    return { ...result, answer };
  } catch {
    return { ...result, message: 'The report ran successfully. DeepSeek could not generate an explanation.' };
  }
}

module.exports = { askDeepSeek, deepSeekEnabled };
