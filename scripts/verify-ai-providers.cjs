const assert = require('node:assert/strict');
const { test } = require('node:test');
const { getAiProvider, listAiProviders, requestAiText } = require('../electron/ai-providers.cjs');

const geminiKey = 'synthetic-google-key';
const groqKey = 'synthetic-groq-key';
const privateBody = 'DO NOT REFLECT THIS SYNTHETIC PROVIDER BODY';
const messages = Object.freeze([
  Object.freeze({ role: 'system', content: '  Respondé en español. Proponé toolCall, no ejecutes.\n' }),
  Object.freeze({ role: 'user', content: '¿Qué vendimos ayer?\n' }),
  Object.freeze({ role: 'assistant', content: '\tVendimos pollo.  ' }),
  Object.freeze({ role: 'user', content: '  Proponé un retiro en COP.\n' }),
]);
const proposal = '\n{"summary":"Retiro propuesto","toolCall":{"name":"cash_withdrawal","arguments":{"reason":"Caja","amountCents":5000}}}  ';
const gemini = { provider: 'gemini', model: 'gemini-3.1-flash-lite', apiKey: geminiKey, messages };
const groq = { provider: 'groq', model: 'openai/gpt-oss-20b', apiKey: groqKey, messages };
const geminiOnlyThoughts = { candidates: [{ content: { parts: [{ text: privateBody, thought: true }] } }] };

async function rejectsSafely(promise, code, message) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    assert.equal(error.cause, undefined);
    for (const secret of [geminiKey, groqKey, privateBody]) {
      assert.ok(!error.stack.includes(secret), 'failure must not reflect private provider data');
    }
    return true;
  });
}

test('exposes only immutable, provider-specific public metadata', () => {
  const providers = listAiProviders();
  assert.deepEqual(providers, [
    { id: 'gemini', label: 'Google AI Studio', models: ['gemini-3.1-flash-lite'] },
    { id: 'groq', label: 'Groq Cloud', models: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'] },
  ]);
  assert.ok(Object.isFrozen(providers));
  for (const provider of providers) {
    assert.equal(getAiProvider(provider.id), provider);
    assert.ok(Object.isFrozen(provider));
    assert.ok(Object.isFrozen(provider.models));
  }
  for (const id of ['ollama', '__proto__', 'constructor', undefined]) {
    assert.equal(getAiProvider(id), undefined);
  }
});

test('Gemini makes one fixed POST and returns visible JSON proposal text only', async () => {
  const signal = new AbortController().signal;
  const calls = [];
  const text = await requestAiText({
    ...gemini,
    signal,
    fetchImpl: async (...args) => {
      calls.push(args);
      return {
        ok: true,
        text: async () => JSON.stringify({
          candidates: [
            { content: { parts: [
              { text: proposal.slice(0, 30) },
              { text: privateBody, thought: true },
              { inlineData: { data: privateBody } },
              { text: proposal.slice(30) },
            ] } },
            { content: { parts: [{ text: privateBody }] } },
          ],
        }),
      };
    },
  });
  assert.equal(text, proposal);
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.signal, signal);
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey });
  assert.deepEqual(JSON.parse(options.body), {
    systemInstruction: { parts: [{ text: messages[0].content }] },
    contents: [
      { role: 'user', parts: [{ text: messages[1].content }] },
      { role: 'model', parts: [{ text: messages[2].content }] },
      { role: 'user', parts: [{ text: messages[3].content }] },
    ],
  });
});

for (const model of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
  test(`Groq makes one fixed POST with ${model} and returns the first JSON proposal text`, async () => {
    const signal = new AbortController().signal;
    const calls = [];
    const text = await requestAiText({
      ...groq,
      model,
      signal,
      fetchImpl: async (...args) => {
        calls.push(args);
        return {
          ok: true,
          text: async () => JSON.stringify({ choices: [
            { message: { content: proposal } },
            { message: { content: privateBody } },
          ] }),
        };
      },
    });
    assert.equal(text, proposal);
    assert.equal(calls.length, 1);
    const [[url, options]] = calls;
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, signal);
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` });
    assert.deepEqual(JSON.parse(options.body), { model, messages, stream: false });
  });
}

test('rejects invalid selections, keys, and message shapes before calling fetch', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; };
  const invalidInputs = [
    ...['ollama', '__proto__', 'constructor', 'https://example.invalid', undefined].map((provider) => [
      { provider }, 'INVALID_PROVIDER', 'El proveedor de IA seleccionado no es válido.',
    ]),
    ...[groq.model, 'gemini-3.1-flash-lite/../evil', undefined].map((model) => [
      { model }, 'INVALID_MODEL', 'El modelo seleccionado no es válido para este proveedor de IA.',
    ]),
    [{ provider: 'groq' }, 'INVALID_MODEL', 'El modelo seleccionado no es válido para este proveedor de IA.'],
    ...[undefined, '', ' ', '\t', '\n', 'synthetic-key\r\nInjected: yes', 42].map((apiKey) => [
      { apiKey }, 'INVALID_API_KEY', 'La clave de API del proveedor de IA no es válida.',
    ]),
    ...[[], [messages[0]], [messages[1], messages[0]], [messages[0], ...messages], [{ role: 'tool', content: 'x' }], [{ role: 'user', content: null }]].map((value) => [
      { messages: value }, 'INVALID_MESSAGES', 'Los mensajes para el proveedor de IA no son válidos.',
    ]),
  ];
  for (const [overrides, code, message] of invalidInputs) {
    await rejectsSafely(requestAiText({ ...gemini, ...overrides, fetchImpl }), code, message);
    assert.equal(calls, 0);
  }
});

test('rejects null request options with INVALID_PROVIDER before calling fetch', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Fetch must not be called for null options.');
  });
  try {
    await rejectsSafely(
      requestAiText(null),
      'INVALID_PROVIDER',
      'El proveedor de IA seleccionado no es válido.',
    );
  } finally {
    assert.equal(fetch.mock.callCount(), 0);
  }
});

const statusErrors = [
  [401, 'UNAUTHORIZED', 'El proveedor de IA no aceptó la clave de API.'],
  [403, 'FORBIDDEN', 'La clave de API no tiene permisos para este recurso del proveedor de IA.'],
  [402, 'PAYMENT_REQUIRED', 'El proveedor de IA requiere revisar la facturación o el saldo.'],
  [429, 'RATE_LIMITED', 'Se alcanzó el límite de solicitudes o cuota del proveedor de IA.'],
  [302, 'HTTP_ERROR', 'El proveedor de IA rechazó la solicitud.'],
  [500, 'HTTP_ERROR', 'El proveedor de IA rechazó la solicitud.'],
];
for (const input of [gemini, groq]) {
  test(`${input.provider} sanitizes HTTP failures without reading their bodies or retrying`, async () => {
    for (const [status, code, message] of statusErrors) {
      let calls = 0;
      let bodyReads = 0;
      const readBody = async () => { bodyReads += 1; return `${privateBody} ${input.apiKey}`; };
      await rejectsSafely(requestAiText({
        ...input,
        fetchImpl: async () => {
          calls += 1;
          return { ok: false, status, statusText: privateBody, json: readBody, text: readBody };
        },
      }), code, message);
      assert.equal(calls, 1);
      assert.equal(bodyReads, 0);
    }
  });

  test(`${input.provider} rejects malformed, blank, and key-echoing responses`, async () => {
    const payloads = input.provider === 'gemini'
      ? [geminiOnlyThoughts, { candidates: [{ content: { parts: [{ text: ' ' }] } }] },
          { candidates: [{ content: { parts: [{ text: input.apiKey }] } }] }]
      : [{ choices: [{ message: { content: [] } }] }, { choices: [{ message: { content: ' ' } }] },
          { choices: [{ message: { content: input.apiKey } }] }];
    for (const body of [
      `${privateBody} ${input.apiKey}`,
      ...[null, { error: { message: privateBody } }, ...payloads].map((payload) => JSON.stringify(payload)),
    ]) {
      let calls = 0;
      await rejectsSafely(requestAiText({ ...input, fetchImpl: async () => { calls += 1; return new Response(body); } }),
        'INVALID_RESPONSE', 'El proveedor de IA devolvió una respuesta inválida.');
      assert.equal(calls, 1);
    }
  });
}

test('sanitizes a successful HTTP response stream failure as NETWORK_ERROR', async () => {
  const signal = new AbortController().signal;
  const response = new Response(new ReadableStream({
    pull(controller) {
      controller.error(new Error(`${privateBody} ${geminiKey}`));
    },
  }), { status: 200 });
  let calls = 0;
  await rejectsSafely(requestAiText({
    ...gemini,
    signal,
    fetchImpl: async () => { calls += 1; return response; },
  }), 'NETWORK_ERROR', 'No se pudo conectar con el proveedor de IA.');
  assert.equal(calls, 1);
  assert.equal(signal.aborted, false);
});

test('sanitizes network errors and uses only the caller’s cancellation signal', async () => {
  const controller = new AbortController();
  let calls = 0;
  await rejectsSafely(requestAiText({
    ...gemini,
    fetchImpl: async () => { calls += 1; throw new Error(`${privateBody} ${geminiKey}`); },
  }), 'NETWORK_ERROR', 'No se pudo conectar con el proveedor de IA.');
  assert.equal(calls, 1);

  await rejectsSafely(requestAiText({
    ...gemini,
    signal: controller.signal,
    fetchImpl: async (_url, { signal }) => {
      calls += 1;
      assert.equal(signal, controller.signal);
      return { ok: true, text: async () => {
        controller.abort(new Error(`${privateBody} ${geminiKey}`));
        throw controller.signal.reason;
      } };
    },
  }), 'ABORTED', 'La solicitud al proveedor de IA fue cancelada o superó el tiempo de espera.');
  assert.equal(calls, 2);
  await rejectsSafely(requestAiText({ ...gemini, signal: controller.signal, fetchImpl: async () => { calls += 1; } }),
    'ABORTED', 'La solicitud al proveedor de IA fue cancelada o superó el tiempo de espera.');
  assert.equal(calls, 2);
});
