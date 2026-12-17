const assert = require('node:assert/strict');
const { test } = require('node:test');
const { askAiProvider, listAiProviders } = require('../ai-assistant');

const settings = [
  'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL',
  'OPENAI_API_KEY', 'OPENAI_MODEL', 'GEMINI_API_KEY', 'GEMINI_MODEL',
  'AI_COMPATIBLE_BASE_URL', 'AI_COMPATIBLE_MODEL', 'AI_COMPATIBLE_API_KEY'
];

function configure(t, values) {
  for (const key of settings) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    delete process.env[key];
  }
  Object.assign(process.env, values);
}

function completion(content) {
  return Response.json({ choices: [{ message: { content } }] });
}

test('lists configuration status without disclosing connection details', (t) => {
  configure(t, {
    DEEPSEEK_API_KEY: 'deepseek-fixture',
    OPENAI_API_KEY: '   ',
    AI_COMPATIBLE_BASE_URL: 'http://127.0.0.1:11434/v1',
    AI_COMPATIBLE_MODEL: 'local-fixture'
  });
  const providers = listAiProviders();
  assert.deepEqual(providers.map(({ available }) => available), [true, false, false, true]);
  assert.deepEqual(providers[0], {
    id: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash', available: true
  });
  assert.ok(!JSON.stringify(providers).includes('deepseek-fixture'));
  assert.ok(!JSON.stringify(providers).includes('127.0.0.1'));
});

test('routes both AI requests to the chosen provider with its own model and key', async (t) => {
  configure(t, {
    DEEPSEEK_API_KEY: 'deepseek-fixture',
    OPENAI_API_KEY: 'openai-fixture',
    OPENAI_MODEL: 'fixture-openai-model',
    GEMINI_API_KEY: 'gemini-fixture',
    AI_COMPATIBLE_BASE_URL: 'http://127.0.0.1:11434/v1/chat/completions',
    AI_COMPATIBLE_MODEL: 'fixture-local-model'
  });
  const cases = [
    ['deepseek', 'https://api.deepseek.com/chat/completions', 'deepseek-flash', 'deepseek-fixture', 'max_tokens', true],
    ['openai', 'https://api.openai.com/v1/chat/completions', 'fixture-openai-model', 'openai-fixture', 'max_completion_tokens', true],
    ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', 'gemini-4-hydrogen', 'gemini-fixture', 'max_tokens', false],
    ['compatible', 'http://127.0.0.1:11434/v1/chat/completions', 'fixture-local-model', undefined, 'max_tokens', false]
  ];
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {});
  for (const [id, endpoint, model, key, tokenField, jsonMode] of cases) {
    fetchMock.mock.resetCalls();
    fetchMock.mock.mockImplementationOnce(async () => completion('```json\n{"report":"donations"}\n```'));
    fetchMock.mock.mockImplementationOnce(async () => completion('One donation this month.'), 1);

    const db = {
      query: async () => [[{ month: '2026-12', donation_count: 1, total_amount: '25.00', unused: 'contact data' }]]
    };
    const result = await askAiProvider(id, 'Summarize donations', db, 'USD');
    assert.equal(result.answer, 'One donation this month.');
    assert.equal(fetchMock.mock.callCount(), 2);
    for (const { arguments: [url, options] } of fetchMock.mock.calls) {
      const body = JSON.parse(options.body);
      assert.equal(url.href, endpoint);
      assert.equal(options.headers.Authorization, key ? 'Bearer ' + key : undefined);
      assert.equal(options.redirect, 'error');
      assert.equal(body.model, model);
      assert.ok(body[tokenField] > 0);
    }
    const [planRequest, answerRequest] = fetchMock.mock.calls.map(({ arguments: [, options] }) => JSON.parse(options.body));
    assert.equal(planRequest.response_format?.type, jsonMode ? 'json_object' : undefined);
    assert.equal(answerRequest.response_format, undefined);
    assert.deepEqual(JSON.parse(answerRequest.messages[1].content).data, [['2026-12', 1, '25.00']]);
  }
});

test('rejects unavailable providers and unknown report identifiers before querying MySQL', async (t) => {
  configure(t, {
    OPENAI_API_KEY: 'openai-fixture',
    AI_COMPATIBLE_BASE_URL: 'http://example.test/v1',
    AI_COMPATIBLE_MODEL: 'fixture'
  });
  const db = { query: t.mock.fn() };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => completion('{"report":"constructor"}'));
  await assert.rejects(askAiProvider('compatible', 'Summarize donations', db, 'USD'), /unavailable/);
  await assert.rejects(askAiProvider('deepseek', 'Summarize donations', db, 'USD'), /unavailable/);
  await assert.rejects(askAiProvider('https://example.test', 'Summarize donations', db, 'USD'), /unavailable/);
  assert.equal(fetchMock.mock.callCount(), 0);
  await assert.rejects(askAiProvider('openai', 'Summarize donations', db, 'USD'), /unknown report/);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 0);
});

test('keeps report rows available if the explanation request fails', async (t) => {
  configure(t, { GEMINI_API_KEY: 'gemini-fixture' });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  fetchMock.mock.mockImplementationOnce(async () => completion('{"report":"inventory"}'));
  const rows = [{ product_count: 2, stock_units: 6, pending: 1, shipped: 2, delivered: 3 }];
  const result = await askAiProvider('gemini', 'How much stock remains?', { query: async () => [rows] }, 'USD');
  assert.deepEqual(result.data, [[2, 6, 1, 2, 3]]);
  assert.match(result.message, /Google Gemini could not generate an explanation/);
  assert.equal(fetchMock.mock.callCount(), 2);
});
