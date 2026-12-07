const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setImmediate: settle } = require('node:timers/promises');
const { test } = require('node:test');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const geminiModel = 'gemini-3.1-flash-lite';
const groqModels = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'];
const geminiKey = 'synthetic-gemini-key';
const groqKey = 'synthetic-groq-key';
const invalidProvider = 'El proveedor de IA seleccionado no es válido.';
const inactiveProvider = 'El proveedor de IA activo cambió. Volvé a seleccionarlo en Configuración → IA.';
const missingKey = 'Configurá la clave de API del proveedor activo en Configuración → IA.';
const storageError = 'El almacenamiento seguro no está disponible en este equipo.';
const proposal = {
  summary: 'Gasto propuesto.', period: 'Hoy', source: 'Caja', metrics: [{ label: 'Gasto', value: 'COP 5000' }],
  toolCall: { name: 'create_expense', arguments: { description: 'Envases', amountCents: 5000, category: 'insumos' } },
};

// Run the real preload, main, credential and database source. Only system I/O is
// substituted: SQLite is in memory, safeStorage/files are fakes, and fetch cannot leave the harness.
async function harness(t, { legacy = false, settings = [] } = {}) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const dir = path.resolve('virtual-user-data');
  const legacyFile = path.join(dir, 'ollama-cloud-key.bin');
  const files = new Map(legacy ? [[legacyFile, Buffer.from('unused legacy fixture')]] : []);
  const fileOps = [];
  const checkFile = (filename, op) => {
    assert.equal(path.dirname(filename), dir);
    fileOps.push([op, filename]);
  };
  const fileSystem = {
    mkdirSync: (target) => assert.equal(target, dir),
    existsSync: (filename) => (checkFile(filename, 'exists'), files.has(filename)),
    statSync: (filename) => (checkFile(filename, 'stat'), { size: files.get(filename).length }),
    readFileSync: (filename) => (checkFile(filename, 'read'), files.get(filename)),
    writeFileSync(filename, value, options) {
      checkFile(filename, 'write');
      assert.equal(options.mode, 0o600);
      assert.ok(Buffer.isBuffer(value));
      assert.ok(!value.toString().includes('synthetic-'));
      files.set(filename, value);
    },
    unlinkSync: (filename) => (checkFile(filename, 'clear'), files.delete(filename)),
  };
  const state = { available: true, backend: 'dpapi', error: null, calls: [], reply: proposal, decrypts: 0 };
  const safeStorage = {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    encryptString: (key) => Buffer.from(key.split('').reverse().join('')),
    decryptString(buffer) {
      state.decrypts += 1;
      return buffer.toString().split('').reverse().join('');
    },
  };
  const fetch = async (url, options) => {
    state.calls.push({ url, options, body: JSON.parse(options.body) });
    if (state.error) return state.error();
    const content = typeof state.reply === 'string' ? state.reply : JSON.stringify(state.reply);
    return {
      ok: true,
      text: async () => JSON.stringify(url.includes('googleapis.com')
        ? { candidates: [{ content: { parts: [{ text: content }] } }] }
        : { choices: [{ message: { content } }] }),
    };
  };
  const sqlite = class {
    constructor(filename) { assert.equal(filename, path.join(dir, 'pollo-caja.sqlite')); }
    exec = (query) => sql.exec(query);
    pragma = (query) => sql.exec(`PRAGMA ${query}`);
    prepare = (query) => sql.prepare(query);
    transaction = (body) => () => {
      sql.exec('BEGIN');
      try { const result = body(); sql.exec('COMMIT'); return result; }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
    };
  };
  const boot = async () => {
    const handlers = new Map();
    const sender = { once() {} };
    let win;
    class BrowserWindow {
      static fromWebContents(contents) { return contents === sender ? win : null; }
      constructor() { win = this; this.webContents = sender; }
      on() {}
      loadFile() {}
    }
    const app = { isPackaged: true, getPath: () => dir, whenReady: async () => {}, on() {} };
    const electron = { app, safeStorage, BrowserWindow, ipcMain: { handle: handlers.set.bind(handlers), on() {} } };
    const load = (file, imports) => {
      const module = { exports: {} };
      vm.runInNewContext(source(file), {
        module, __dirname: path.dirname(file), Error, Date, AbortController, setTimeout, clearTimeout, fetch,
        require(name) {
          if (Object.hasOwn(imports, name)) return imports[name];
          if (['node:path', 'node:crypto'].includes(name)) return require(name);
          assert.fail(`Unexpected import: ${name}`);
        },
      }, { filename: file });
      return module.exports;
    };
    const providers = load('electron/ai-providers.cjs', {});
    const imports = { electron, 'node:fs': fileSystem, './ai-providers.cjs': providers };
    const database = load('electron/database.cjs', { ...imports, 'better-sqlite3': sqlite });
    const credentials = load('electron/credentials.cjs', imports);
    load('electron/main.cjs', {
      ...imports, './database.cjs': {
        ...database, createAutomaticBackup: async () => {}, getBusinessDate: () => '2025-03-21',
        authenticateAdmin: (email, password) => email === 'test@example.invalid' && password === 'fixture-password',
      },
      './credentials.cjs': credentials,
      xlsx: {}, '../scripts/export-report.cjs': {},
    });
    await settle();
    const invoke = async (channel, ...args) => {
      assert.ok(handlers.has(channel), `No IPC handler: ${channel}`);
      return structuredClone(await handlers.get(channel)({ sender }, ...structuredClone(args)));
    };
    let api;
    load('electron/preload.cjs', { electron: {
      ipcRenderer: { invoke }, contextBridge: { exposeInMainWorld: (name, value) => { assert.equal(name, 'salesApi'); api = value; } },
    } });
    return { api, invoke, login: () => api.auth.login({ email: 'test@example.invalid', password: 'fixture-password' }) };
  };
  const app = await boot();
  if (legacy) sql.exec("INSERT INTO settings VALUES ('ollamaModel','gpt-oss:120b'),('ollamaConfigured','1')");
  const seed = sql.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  for (const entry of settings) seed.run(...entry);
  return {
    ...app, boot, state, fileOps,
    databaseWrites: () => sql.prepare('SELECT total_changes() AS count').get().count,
    untouchedLegacy: () => !fileOps.some(([, file]) => file === legacyFile),
  };
}

for (const legacy of [false, true]) {
  test(`${legacy ? 'upgraded' : 'fresh'} app is unconfigured and ignores the legacy slot`, async (t) => {
    const { api, login, state, untouchedLegacy } = await harness(t, { legacy });
    await login();
    assert.deepEqual(await api.ai.getConfig(), {
      provider: 'gemini', model: geminiModel, stored: false, configured: false, safeStorageAvailable: true,
      providers: [
        { id: 'gemini', label: 'Google AI Studio', models: [geminiModel] },
        { id: 'groq', label: 'Groq Cloud', models: groqModels },
      ],
    });
    await assert.rejects(api.ai.analyze('Hoy'), { message: missingKey });
    assert.equal((await api.ai.selectProvider('groq')).configured, false);
    await assert.rejects(api.ai.analyze('Hoy'), { message: missingKey });
    assert.equal(state.calls.length, 0);
    assert.equal(untouchedLegacy(), true);
  });
}

test('provider/model/key separation survives reload; in-flight routing and clear only affect the selected slot', async (t) => {
  const { api, invoke, login, boot, state, fileOps } = await harness(t);
  await login();
  const gemini = await api.ai.setKey('gemini', ` ${geminiKey} `);
  assert.equal(gemini.configured, true);
  assert.ok(!JSON.stringify(gemini).includes(geminiKey));
  const inflight = invoke('ai:analyze', 'Hoy', [], 'question', 'groq', groqModels[1]);
  assert.equal((await api.ai.selectProvider('groq')).configured, false);
  assert.equal((await inflight).model, geminiModel);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].options.headers['x-goog-api-key'], geminiKey);
  assert.equal(state.calls[0].options.headers.Authorization, undefined);
  assert.match(state.calls[0].url, /^https:\/\/generativelanguage\.googleapis\.com\//);
  assert.equal((await api.ai.saveModel('groq', groqModels[1])).model, groqModels[1]);
  assert.equal((await api.ai.setKey('groq', groqKey)).configured, true);
  const restarted = await boot();
  await restarted.login();
  const ai = restarted.api.ai;
  assert.deepEqual(await ai.getConfig(), { ...gemini, provider: 'groq', model: groqModels[1] });
  const result = await ai.analyze('Hoy');
  assert.equal(result.model, groqModels[1]);
  assert.equal(state.calls.length, 2);
  assert.equal(state.calls[1].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(state.calls[1].options.headers.Authorization, `Bearer ${groqKey}`);
  assert.equal(state.calls[1].options.headers['x-goog-api-key'], undefined);
  assert.ok(!JSON.stringify(result).includes(groqKey));
  assert.equal((await ai.clearKey('groq')).configured, false);
  await assert.rejects(ai.analyze('Hoy'), { message: missingKey });
  assert.deepEqual(await ai.selectProvider('gemini'), gemini);
  assert.equal((await ai.selectProvider('groq')).model, groqModels[1]);
  const writes = fileOps.filter(([op]) => op === 'write').map(([, filename]) => filename);
  assert.equal(new Set(writes).size, 2);
  assert.deepEqual(fileOps.filter(([op]) => op === 'read').map(([, filename]) => filename), writes);
  assert.equal(state.calls.length, 2);
});

test('invalid/stale and unauthenticated IPC do not use or mutate settings, slots, or transport', async (t) => {
  const { api, invoke, login, state, fileOps } = await harness(t);
  for (const [channel, ...args] of [
    ['ai:get-config'], ['ai:select-provider', 'groq'], ['ai:set-key', 'gemini', geminiKey],
    ['ai:clear-key', 'gemini'], ['ai:save-model', 'gemini', geminiModel], ['ai:analyze', 'Hoy'],
    ['ai:sessions:list'], ['ai:messages:claim', {}], ['ai:messages:cancel', {}],
  ]) await assert.rejects(invoke(channel, ...args), { message: 'La sesión requiere autenticación.' });
  assert.deepEqual(fileOps, []);
  await login();
  await api.ai.setKey('gemini', geminiKey);
  const before = await api.ai.selectProvider('groq');
  const beforeOps = fileOps.slice();
  for (const [channel, message, ...args] of [
    ['ai:select-provider', invalidProvider, 'ollama'], ['ai:select-provider', invalidProvider, '__proto__'],
    ['ai:set-key', invalidProvider, '../groq', geminiKey], ['ai:save-model', invalidProvider, null, geminiModel],
    ['ai:set-key', inactiveProvider, 'gemini', groqKey], ['ai:clear-key', inactiveProvider, 'gemini'],
    ['ai:save-model', inactiveProvider, 'gemini', geminiModel],
    ['ai:save-model', 'El modelo seleccionado no es válido para este proveedor de IA.', 'groq', geminiModel],
    ...['short', ' ', 'synthetic invalid', 'synthetic-ñ-key', 'x'.repeat(513), 7].map((key) =>
      ['ai:set-key', 'La clave de API del proveedor de IA no es válida.', 'groq', key]),
    ['ai:analyze', 'La pregunta es obligatoria.', ' '], ['ai:analyze', 'La pregunta es demasiado larga.', 'x'.repeat(2001)],
  ]) await assert.rejects(invoke(channel, ...args), { message });
  assert.deepEqual(fileOps, beforeOps);
  assert.deepEqual(await api.ai.getConfig(), before);
  assert.equal(state.calls.length, 0);
  await api.ai.selectProvider('gemini');
  await api.ai.analyze('Hoy');
  assert.equal(state.calls[0].options.headers['x-goog-api-key'], geminiKey);
});

test('rejecting a switch to a provider with an invalid saved model leaves the active settings intact', async (t) => {
  const { api, login, state, fileOps, databaseWrites } = await harness(t, {
    settings: [['aiProvider', 'gemini'], ['aiModel.groq', geminiModel]],
  });
  assert.equal(await login(), true);
  const gemini = await api.ai.setKey('gemini', geminiKey);
  assert.equal(gemini.provider, 'gemini');
  assert.equal(gemini.model, geminiModel);
  assert.equal(gemini.configured, true);
  const beforeWrites = databaseWrites();
  const beforeOps = fileOps.slice();

  await assert.rejects(api.ai.selectProvider('groq'), {
    message: 'El modelo seleccionado no es válido para este proveedor de IA.',
  });
  assert.deepEqual(fileOps, beforeOps);
  assert.equal(state.calls.length, 0);
  assert.deepEqual({
    writes: databaseWrites() - beforeWrites,
    config: await api.ai.getConfig().catch((cause) => ({ error: cause.message })),
  }, { writes: 0, config: gemini });
});

test('an invalid stored selection never routes through a default provider or model', async (t) => {
  for (const [settings, message] of [
    [[['aiProvider', 'ollama']], invalidProvider],
    [[['aiProvider', 'groq'], ['aiModel.groq', geminiModel]], 'El modelo seleccionado no es válido para este proveedor de IA.'],
  ]) {
    const { api, login, state, fileOps } = await harness(t, { settings });
    await login();
    await assert.rejects(api.ai.analyze('Hoy'), { message });
    assert.deepEqual(fileOps, []);
    assert.equal(state.calls.length, 0);
  }
});

test('encryption unavailable and provider failures fail closed without fallback or disclosure', async (t) => {
  const { api, login, state, fileOps } = await harness(t);
  await login();
  await api.ai.setKey('gemini', geminiKey);
  await api.ai.selectProvider('groq');
  const configured = await api.ai.setKey('groq', groqKey);
  for (const [available, backend] of [[false, 'dpapi'], [true, 'basic_text']]) {
    Object.assign(state, { available, backend });
    assert.deepEqual(await api.ai.getConfig(), { ...configured, configured: false, safeStorageAvailable: false });
    const before = fileOps.slice();
    await assert.rejects(api.ai.setKey('groq', 'synthetic-other-key'), { message: storageError });
    await assert.rejects(api.ai.analyze('Hoy'), { message: storageError });
    assert.deepEqual(fileOps, before);
    assert.equal(state.calls.length, 0);
  }
  state.backend = 'dpapi';
  for (const [error, message] of [
    [() => { throw new Error(groqKey); }, 'No se pudo conectar con el proveedor de IA.'],
    [() => ({ ok: false, status: 401, text: async () => { assert.fail('private body read'); } }), 'El proveedor de IA no aceptó la clave de API.'],
    [() => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: groqKey } }] }) }), 'El proveedor de IA devolvió una respuesta inválida.'],
  ]) {
    state.error = error;
    const before = state.calls.length;
    await assert.rejects(api.ai.analyze('Hoy'), (cause) => cause.message === message && !cause.stack.includes(groqKey));
    assert.equal(state.calls.length, before + 1);
    assert.equal(state.calls.at(-1).url, 'https://api.groq.com/openai/v1/chat/completions');
  }
});

const renderer = source('src/main.tsx');
const component = (name) => renderer.split(`\nfunction ${name}(`)[1].split(/\nfunction /)[0];
test('a stored active key can be cleared without secure storage or reading any key', async (t) => {
  const { api, login, state, fileOps, untouchedLegacy } = await harness(t, { legacy: true });
  assert.equal(await login(), true);
  const gemini = await api.ai.setKey('gemini', geminiKey);
  await api.ai.selectProvider('groq');
  await api.ai.setKey('groq', groqKey);
  const activeFile = fileOps.findLast(([op]) => op === 'write')[1];

  state.available = false;
  const { provider, model, stored, configured, safeStorageAvailable } = await api.ai.getConfig();
  assert.deepEqual({ provider, model, configured, safeStorageAvailable }, {
    provider: 'groq', model: groqModels[0], configured: false, safeStorageAvailable: false,
  });
  const before = fileOps.slice();
  await assert.rejects(api.ai.setKey('groq', 'synthetic-other-key'), { message: storageError });
  await assert.rejects(api.ai.analyze('Hoy'), { message: storageError });
  assert.deepEqual(fileOps, before);
  const cleared = await api.ai.clearKey('groq').catch((cause) => ({ error: cause.message }));
  assert.deepEqual({ stored, cleared }, {
    stored: true, cleared: { ...gemini, provider: 'groq', model: groqModels[0], stored: false, configured: false, safeStorageAvailable: false },
  });
  assert.deepEqual(await api.ai.clearKey('groq'), cleared, 'clearing the missing slot is idempotent');
  const clearOps = fileOps.slice(before.length);
  assert.ok(clearOps.every(([, filename]) => filename === activeFile));
  assert.deepEqual(clearOps.filter(([op]) => op !== 'exists' && op !== 'stat'), [['clear', activeFile]]);
  assert.equal(state.decrypts, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(untouchedLegacy(), true);

  state.available = true;
  assert.deepEqual(await api.ai.getConfig(), { ...cleared, safeStorageAvailable: true });
  assert.deepEqual(await api.ai.selectProvider('gemini'), { ...gemini, stored: true, configured: true });
});

test('Settings labels stored-but-unusable keys and keeps the delete button available', () => {
  const settings = component('Settings').split('<h2>IA</h2>')[1].split('<h2>Seguridad</h2>')[0];
  assert.match(settings, /aiConfig\.stored\s*\?\s*'○ Guardada, no disponible'/);
  assert.match(settings, /\{aiConfig\?\.stored && \(\s*<button\s+type="button"\s+className="secondary-button"\s+disabled=\{aiBusy\}\s+onClick=\{removeAiKey\}\s*>\s*Eliminar clave/);
});

test('the existing user-facing error script preserves its exact successful CLI contract', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'verify-user-facing-errors.cjs')], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.deepEqual([result.status, result.stderr, result.stdout], [
    0, '', 'User-facing error normalization passed (6 behavior and coverage checks).\n',
  ]);
});

for (const [scenario, message] of [
  ['provider authentication failed', 'El proveedor de IA no aceptó la clave de API.'],
  ['provider key is missing', missingKey],
]) {
  test(`user-facing AI errors preserve the exact message when ${scenario}`, () => {
    const helper = stripTypeScriptTypes(source('src/error-messages.ts').replace('export function', 'function'));
    const normalize = vm.runInNewContext(helper + '\nuserFacingError', { Error });
    const cause = new Error(`Error invoking remote method 'ai:analyze': Error: ${message}`);
    assert.equal(normalize(cause, 'No se pudo conectar.'), message);
  });
}

const preview = component('ExpenseToolPreview');
const submitSource = preview.slice(preview.indexOf('  const submit = async'), preview.indexOf('  const title ='));
const confirmAction = stripTypeScriptTypes(`(function ({ draft, toolCall, messageId, sessionId, onStatus, refresh }) {
  const busy = false;
  const setBusy = () => {};
  const setError = () => {};
  ${submitSource}
  return submit;
})`);

for (const [surface, mode, digest] of [
  ['AIChat', 'question', '3d7bc9afda4643445f2653b985659ea2a7c086a7aa12f88a569f7f2e54ceea64'],
  ['AIWorkspace', 'daily-summary', '5840fe04d816b768053a1a42a01a79d0a5a0c948b84deedfcb316c5196802104'],
]) {
  test(`${surface} preserves exact request text, history, output and existing local confirmation`, async (t) => {
    const { api, login, state } = await harness(t);
    await login();
    await api.ai.selectProvider('groq');
    await api.ai.setKey('groq', groqKey);
    const prior = Array.from({ length: 9 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `  Historial ${index} ñ  ` }));
    const answer = await api.ai.analyze('  ¿Cómo va el negocio?  ', prior, mode);
    assert.equal(answer.text, proposal.summary);
    assert.equal(answer.period, proposal.period);
    assert.equal(answer.source, proposal.source);
    assert.deepEqual(answer.toolCall, proposal.toolCall);
    assert.equal(answer.rawText, JSON.stringify(proposal));
    assert.equal(answer.currency, 'COP');
    assert.equal(state.calls.length, 1);
    const messages = state.calls[0].body.messages;
    assert.deepEqual(messages.slice(0, -1), prior.slice(1));
    assert.equal(createHash('sha256').update(messages.at(-1).content).digest('hex'), digest, 'exact baseline prompt/snapshot');
    assert.match(component(surface), /await window\.salesApi\.ai\.analyze\(text, prior, mode\)/);
    assert.match(component(surface), /<ExpenseToolPreview\s+toolCall=\{message\.toolCall\}/);
    assert.match(component(surface), /await window\.salesApi\.ai\.sessions\.cancel/);
    assert.match(preview, /onClick=\{onCancel\}>\s*Cancelar/);
    assert.match(preview, /onClick=\{\(\) => void submit\(\)\}[\s\S]*?'Confirmar y registrar'/);
    const render = vm.runInNewContext(confirmAction, {
      window: { salesApi: api }, userFacingError: (cause) => cause.message,
    });
    const sessionId = surface;
    await api.cash.open(10000);
    await api.ai.sessions.create({ id: sessionId, title: 'Nuevo chat' });
    await api.ai.sessions.append({ sessionId, role: 'user', text: '¿Cómo va el negocio?' });
    const { id } = await api.ai.sessions.append({ sessionId, role: 'assistant', ...answer });
    assert.deepEqual((await api.ai.sessions.get(sessionId)).messages.map(({ role, text }) => [role, text]), [
      ['user', '¿Cómo va el negocio?'], ['assistant', proposal.summary],
    ]);
    const outcomes = [];
    const confirm = (messageId) => render({
      draft: answer.toolCall.arguments, toolCall: answer.toolCall, messageId, sessionId,
      onStatus: (status) => outcomes.push(status), refresh: async () => {},
    })();
    assert.deepEqual(await api.expenses.list(), []);
    assert.deepEqual(await api.ai.sessions.cancel({ sessionId, messageId: id }), { cancelled: true, status: 'cancelled' });
    await confirm(id);
    await settle();
    assert.deepEqual(await api.expenses.list(), []);
    const next = await api.ai.sessions.append({ sessionId, role: 'assistant', ...answer });
    await Promise.all([confirm(next.id), confirm(next.id)]);
    assert.deepEqual(outcomes.sort(), ['cancelled', 'claimed', 'claimed', 'completed'].sort());
    assert.equal((await api.ai.sessions.get(sessionId)).messages.at(-1).toolStatus, 'completed');
    const expenses = await api.expenses.list();
    assert.deepEqual(expenses.map(({ description, amount_cents, category }) => [description, amount_cents, category]), [['Envases', 5000, 'insumos']]);
    assert.equal(state.calls.length, 1);
  });
}
