const providerDefinitions = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    keyVariable: 'DEEPSEEK_API_KEY',
    modelVariable: 'DEEPSEEK_MODEL',
    defaultModel: 'deepseek-flash',
    baseUrlVariable: 'DEEPSEEK_BASE_URL',
    defaultBaseUrl: 'https://api.deepseek.com',
    tokenField: 'max_tokens',
    planFormat: { type: 'json_object' },
    requestOptions: { thinking: { type: 'disabled' } }
  },
  {
    id: 'openai',
    label: 'OpenAI',
    keyVariable: 'OPENAI_API_KEY',
    modelVariable: 'OPENAI_MODEL',
    defaultModel: 'gpt-5.4-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    tokenField: 'max_completion_tokens',
    planFormat: { type: 'json_object' }
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    keyVariable: 'GEMINI_API_KEY',
    modelVariable: 'GEMINI_MODEL',
    defaultModel: 'gemini-4-hydrogen',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    tokenField: 'max_tokens',
    requestOptions: { reasoning_effort: 'low' },
    tokenBudget: 2048
  },
  {
    id: 'compatible',
    label: 'Custom (OpenAI-compatible)',
    keyVariable: 'AI_COMPATIBLE_API_KEY',
    modelVariable: 'AI_COMPATIBLE_MODEL',
    baseUrlVariable: 'AI_COMPATIBLE_BASE_URL',
    tokenField: 'max_tokens',
    tokenBudget: 2048,
    optionalKey: true,
    allowLocalHttp: true
  }
];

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

function configuredEndpoint(value, allowLocalHttp) {
  if (!value) return null;
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    return null;
  }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname);
  const allowedProtocol = endpoint.protocol === 'https:' ||
    (allowLocalHttp && endpoint.protocol === 'http:' && loopback);
  if (!allowedProtocol || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
  const apiPath = endpoint.pathname.replace(/\/+$/, '');
  endpoint.pathname = apiPath.endsWith('/chat/completions') ? apiPath : apiPath + '/chat/completions';
  return endpoint;
}

function readProvider(definition) {
  const apiKey = process.env[definition.keyVariable]?.trim();
  const model = process.env[definition.modelVariable]?.trim() || definition.defaultModel;
  const baseUrl = (definition.baseUrlVariable && process.env[definition.baseUrlVariable]?.trim()) ||
    definition.defaultBaseUrl;
  const endpoint = configuredEndpoint(baseUrl, definition.allowLocalHttp);
  const available = Boolean(endpoint && model && (apiKey || definition.optionalKey));
  return { ...definition, endpoint, apiKey, model, available };
}

function listAiProviders() {
  return providerDefinitions.map((definition) => {
    const { id, label, model, available } = readProvider(definition);
    return { id, label, model, available };
  });
}

async function chat(provider, messages, planning) {
  const headers = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = 'Bearer ' + provider.apiKey;
  const body = {
    ...provider.requestOptions,
    model: provider.model,
    messages,
    [provider.tokenField]: provider.tokenBudget || (planning ? 256 : 600)
  };
  if (planning && provider.planFormat) body.response_format = provider.planFormat;

  const response = await fetch(provider.endpoint, {
    method: 'POST',
    redirect: 'error',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(provider.allowLocalHttp ? 60_000 : 25_000)
  });
  if (!response.ok) throw new Error('The AI provider returned HTTP ' + response.status + '.');
  const result = await response.json();
  const content = result.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('The AI provider returned an empty answer.');
  return content.trim();
}

async function askAiProvider(providerId, question, db, currency) {
  const definition = providerDefinitions.find(({ id }) => id === providerId);
  const provider = definition && readProvider(definition);
  if (!provider?.available) throw new Error('This AI provider is unavailable.');

  const catalog = Object.entries(reports).map(([key, report]) => key + ': ' + report.useFor);
  const rawPlan = await chat(provider, [
    {
      role: 'system',
      content: 'Choose one report from this catalog. Return a JSON object such as {"report":"donations"}. ' +
        'For questions about individuals or data outside the catalog, return {"report":"unsupported"}. ' +
        'Do not include SQL, parameters, or other fields. Catalog: ' + catalog.join(' | ')
    },
    { role: 'user', content: question }
  ], true);
  const plan = JSON.parse(rawPlan.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  if (plan?.report === 'unsupported') {
    return { message: 'This question falls outside the supported aggregate reports. Try one of the examples below.' };
  }
  if (typeof plan?.report !== 'string' || !Object.hasOwn(reports, plan.report)) {
    throw new Error('The AI provider selected an unknown report.');
  }
  const report = reports[plan.report];
  const [rows] = await db.query(report.sql);
  const data = rows.map((row) => report.columns.map((key) => row[key]));
  const result = { title: report.title, sql: report.sql, columns: report.columns, data };
  try {
    const answer = await chat(provider, [
      {
        role: 'system',
        content: 'Answer in the language of the question. Use only the provided aggregate rows. ' +
          'State any scope limits, use the currency code provided, and never invent values or identities.'
      },
      { role: 'user', content: JSON.stringify({ question, currency, title: report.title, columns: report.columns, data }) }
    ]);
    return { ...result, answer };
  } catch {
    return { ...result, message: 'The report ran successfully. ' + provider.label + ' could not generate an explanation.' };
  }
}

module.exports = { askAiProvider, listAiProviders };
