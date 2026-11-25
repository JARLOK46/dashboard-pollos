const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const failures = [];
async function test(name, run) {
  try {
    await run();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

function withDatabase(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-duplicate-sales-'));
  const load = Module._load;
  let database;
  try {
    const databasePath = require.resolve('../electron/database.cjs');
    delete require.cache[databasePath];
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => directory } };
      return load.call(this, request, parent, isMain);
    };
    database = require(databasePath);
    Module._load = load;
    database.getDatabase();
    return Promise.resolve(run(database)).finally(() => {
      database.closeDatabase();
      delete require.cache[require.resolve('../electron/database.cjs')];
      fs.rmSync(directory, { recursive: true, force: true });
    });
  } catch (error) {
    Module._load = load;
    database?.closeDatabase();
    delete require.cache[require.resolve('../electron/database.cjs')];
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function seedCashSale(database) {
  const product = database.createProduct({
    name: 'Synthetic chicken',
    description: 'Isolated checkout fixture',
    priceCents: 1000,
    costCents: 300,
    stock: 3,
    imagePath: null,
  });
  const register = database.openCashRegister(5000);
  const input = {
    totalCents: 1000,
    paymentMethod: 'cash',
    amountReceivedCents: 1200,
    changeCents: 200,
    customerName: 'Synthetic customer',
    notes: 'Synthetic checkout',
    items: [
      {
        productId: product.id,
        productName: product.name,
        quantity: 1,
        unitPriceCents: 1000,
        subtotalCents: 1000,
      },
    ],
  };
  return { product, register, input };
}

function readAuditSales(database) {
  return database
    .getDatabase()
    .prepare("SELECT actor_email, action, entity_type, entity_id, metadata_json FROM audit_logs WHERE action = 'sale.create' ORDER BY id")
    .all();
}

function saleSnapshot(database, productId) {
  return {
    sales: database.listSales(100, { status: 'all' }).map((sale) => ({
      id: sale.id,
      total_cents: sale.total_cents,
      payment_method: sale.payment_method,
      table_id: sale.table_id,
      items: sale.items.map(({ product_id, quantity, subtotal_cents }) => ({
        product_id,
        quantity,
        subtotal_cents,
      })),
    })),
    stock: database.listProducts().find((product) => product.id === productId)?.stock,
    inventorySales: database
      .listInventoryMovements(productId)
      .filter((movement) => movement.type === 'sale')
      .map(({ product_id, quantity_delta, stock_before, stock_after, type, reason, reference_type, reference_id }) => ({
        product_id,
        quantity_delta,
        stock_before,
        stock_after,
        type,
        reason,
        reference_type,
        reference_id,
      })),
    cashSales: database
      .getCashRegister()
      .movements.filter((movement) => movement.type === 'sale')
      .map(({ type, amount_cents, reference_id, register_id, description }) => ({
        type,
        amount_cents,
        reference_id,
        register_id,
        description,
      })),
    audits: readAuditSales(database),
  };
}

function loadRendererSubmitHelper() {
  const renderer = fs.readFileSync(path.join(__dirname, '../src/main.tsx'), 'utf8');
  const start = renderer.indexOf('async function persistCheckoutSale(');
  const end = renderer.indexOf('function Checkout(', start);
  assert.notEqual(start, -1, 'checkout submission helper exists');
  assert.notEqual(end, -1, 'checkout component exists after its submission helper');
  const extracted = renderer
    .slice(start, end)
    .replace('}: CheckoutSubmissionOptions): Promise<void> {', '}) {');
  assert.notEqual(extracted, renderer.slice(start, end), 'the pinned TypeScript helper signature is removed for VM execution');

  const errorSource = fs.readFileSync(path.join(__dirname, '../src/error-messages.ts'), 'utf8');
  const runnableErrorSource = errorSource.replace(
    'export function userFacingError(cause: unknown, fallback: string): string {',
    'function userFacingError(cause, fallback) {',
  ) + '\nmodule.exports = { userFacingError };';
  assert.notEqual(runnableErrorSource, errorSource, 'the documented error helper signature is extracted');
  const errorModule = { exports: {} };
  vm.runInNewContext(runnableErrorSource, { module: errorModule, exports: errorModule.exports, Error });

  const helperModule = { exports: {} };
  vm.runInNewContext(`${extracted}\nmodule.exports = { persistCheckoutSale };`, {
    module: helperModule,
    exports: helperModule.exports,
    userFacingError: errorModule.exports.userFacingError,
    Error,
  });
  assert.equal(typeof helperModule.exports.persistCheckoutSale, 'function');
  return { persistCheckoutSale: helperModule.exports.persistCheckoutSale, renderer };
}

function createUiHarness(overrides = {}) {
  const state = {
    cart: { 7: 1 },
    error: '',
    notice: '',
    busy: false,
    createCalls: 0,
    savedCalls: 0,
    timeline: [],
    submissionRef: { current: false },
    recordedRef: { current: false },
  };
  const input = { totalCents: 1000, paymentMethod: 'cash', amountReceivedCents: 1000, changeCents: 0, items: [] };
  const options = {
    input,
    createSale: async () => {
      state.createCalls += 1;
      state.timeline.push('create');
      if (overrides.createSale) return overrides.createSale(state);
    },
    onSaved: async () => {
      state.savedCalls += 1;
      state.timeline.push('saved');
      if (overrides.onSaved) return overrides.onSaved(state);
    },
    setCart: (cart) => {
      state.cart = cart;
      state.timeline.push('clear-cart');
    },
    setError: (error) => { state.error = error; },
    setNotice: (notice) => { state.notice = notice; },
    setBusy: (busy) => { state.busy = busy; },
    submissionRef: state.submissionRef,
    recordedRef: state.recordedRef,
  };
  return { state, options };
}

async function main() {
  await test('audit failure rolls back direct sale, cash, stock and inventory; retry records once', () =>
    withDatabase((database) => {
      const { product, input } = seedCashSale(database);
      database.getDatabase().exec(`
        CREATE TRIGGER fail_checkout_audit BEFORE INSERT ON audit_logs
        WHEN NEW.action = 'sale.create'
        BEGIN SELECT RAISE(ABORT, 'La auditoría rechazó la venta.'); END;
      `);
      let thrown;
      try {
        if (typeof database.createCheckoutSale === 'function') {
          database.createCheckoutSale(input, 'Operator@Example.com');
        } else {
          // Reproduce the pre-fix IPC sequence so RED captures the persisted-sale/audit-failure defect.
          const sale = database.createSale(input);
          database.recordAudit('sale.create', 'sale', sale.id, { paymentMethod: sale.payment_method, totalCents: sale.total_cents }, 'Operator@Example.com');
        }
      } catch (error) {
        thrown = error;
      }
      assert.equal(thrown?.message, 'La auditoría rechazó la venta.', 'the injected audit fault must be observed');
      assert.deepEqual(saleSnapshot(database, product.id), {
        sales: [],
        stock: 3,
        inventorySales: [],
        cashSales: [],
        audits: [],
      }, 'audit failure must leave the sale and every related record unchanged');

      database.getDatabase().exec('DROP TRIGGER fail_checkout_audit');
      const saved = database.createCheckoutSale(input, 'Operator@Example.com');
      assert.equal(saved.items.length, 1, 'the successful retry returns its sale readback');
      const snapshot = saleSnapshot(database, product.id);
      assert.equal(snapshot.sales.length, 1);
      assert.equal(snapshot.sales[0].items.length, 1);
      assert.equal(snapshot.stock, 2);
      assert.equal(snapshot.inventorySales.length, 1);
      assert.equal(snapshot.cashSales.length, 1);
      assert.deepEqual(snapshot.audits, [{
        actor_email: 'operator@example.com',
        action: 'sale.create',
        entity_type: 'sale',
        entity_id: saved.id,
        metadata_json: JSON.stringify({ paymentMethod: 'cash', totalCents: 1000 }),
      }], 'successful retry preserves the audit action, metadata and normalized authenticated actor');
    }),
  );

  await test('successful direct checkout matches the previous createSale-plus-audit behavior', async () => {
    const runPath = (checkoutPath) => withDatabase((database) => {
      const { product, input } = seedCashSale(database);
      const sale = checkoutPath(database, input);
      const result = {
        sale: {
          id: sale.id,
          total_cents: sale.total_cents,
          payment_method: sale.payment_method,
          amount_received_cents: sale.amount_received_cents,
          change_cents: sale.change_cents,
          customer_name: sale.customer_name,
          notes: sale.notes,
          table_id: sale.table_id,
          items: sale.items.map(({ product_id, product_name, quantity, unit_price_cents, subtotal_cents, unit_cost_cents, cost_total_cents }) => ({ product_id, product_name, quantity, unit_price_cents, subtotal_cents, unit_cost_cents, cost_total_cents })),
        },
        snapshot: saleSnapshot(database, product.id),
      };
      return result;
    });
    const oldBehavior = await runPath((database, input) => {
      const sale = database.createSale(input);
      database.recordAudit('sale.create', 'sale', sale.id, { paymentMethod: sale.payment_method, totalCents: sale.total_cents }, 'Operator@Example.com');
      return sale;
    });
    const newBehavior = await runPath((database, input) => database.createCheckoutSale(input, 'Operator@Example.com'));
    assert.deepEqual(newBehavior, oldBehavior, 'normal sale result and persisted effects should match the prior direct checkout sequence');
  });

  await test('direct sale readback stays inside the outer audit transaction', () => {
    const databaseSource = fs.readFileSync(path.join(__dirname, '../electron/database.cjs'), 'utf8');
    const start = databaseSource.indexOf('function createCheckoutSale(');
    const end = databaseSource.indexOf('function listDiningTables(', start);
    const checkoutSale = databaseSource.slice(start, end);
    const sale = checkoutSale.indexOf('const sale = createSale(input)');
    const audit = checkoutSale.indexOf('recordAudit(');
    const readback = checkoutSale.indexOf('return getSale(sale.id);');
    const commit = checkoutSale.indexOf('})();', readback);
    assert.ok(start >= 0 && end > start, 'transactional checkout database entry point exists');
    assert.ok(sale >= 0 && sale < audit && audit < readback && readback < commit);
    assert.match(checkoutSale, /return database\.transaction\(\(\) => \{/);
  });

  await test('table checkout still pays its reservation through the existing table caller', () =>
    withDatabase((database) => {
      const { product } = seedCashSale(database);
      database.saveTableOrder({
        tableId: 1,
        customerName: 'Table customer',
        notes: 'Table checkout preserve check',
        items: [{ productId: product.id, quantity: 1 }],
      });
      const paid = database.payTableOrder({ tableId: 1, paymentMethod: 'cash', amountReceivedCents: 1200, changeCents: 200 });
      assert.equal(paid.table_id, 1);
      assert.equal(paid.items.length, 1);
      assert.equal(database.getTableOrder(1), null, 'successful table payment clears its order');
      assert.equal(database.listProducts().find((item) => item.id === product.id).stock, 2);
      assert.equal(database.listInventoryMovements(product.id).filter((movement) => movement.type === 'sale').length, 1);
      assert.equal(database.getCashRegister().movements.filter((movement) => movement.type === 'sale').length, 1);
    }),
  );

  await test('IPC direct sales route delegates audit and sale to the transactional database entry point', () => {
    const mainSource = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
    const directSaleRoute = mainSource.slice(
      mainSource.indexOf("protectedHandle('sales:create'"),
      mainSource.indexOf("protectedHandle('sales:void'"),
    );
    assert.match(directSaleRoute, /database\.createCheckoutSale\(input, currentActor\(event\)\)/);
  });

  await test('checkout preserves retryable API failures, handles refresh failures, and blocks fast duplicates', async () => {
    const { persistCheckoutSale, renderer } = loadRendererSubmitHelper();
    const auditFault = new Error("Error invoking remote method 'sales:create': Error: La auditoría rechazó la venta.");
    const harness = createUiHarness({
      createSale: (state) => {
        if (state.createCalls === 1) throw auditFault;
      },
      onSaved: () => { throw new Error('refresh unavailable'); },
    });
    await persistCheckoutSale(harness.options);
    assert.equal(harness.state.error, 'La auditoría rechazó la venta.');
    assert.equal(harness.state.notice, '', 'pre-save errors use failure feedback, not saved-sale feedback');
    assert.deepEqual(harness.state.cart, { 7: 1 }, 'a rejected create remains retryable');
    assert.equal(harness.state.createCalls, 1);
    assert.equal(harness.state.savedCalls, 0);
    assert.equal(harness.state.busy, false);
    assert.equal(harness.state.submissionRef.current, false);
    assert.equal(harness.state.recordedRef.current, false);

    harness.state.timeline.length = 0;
    await persistCheckoutSale(harness.options);
    assert.equal(harness.state.error, '');
    assert.equal(harness.state.notice, 'La venta quedó guardada, pero no se pudieron actualizar los datos. No vuelvas a enviarla; podés continuar y revisar Historial cuando la actualización vuelva a funcionar.');
    assert.equal(Object.keys(harness.state.cart).length, 0, 'the cart is synchronously cleared after the successful create');
    assert.equal(harness.state.createCalls, 2);
    assert.equal(harness.state.savedCalls, 1);
    assert.ok(harness.state.timeline.indexOf('clear-cart') < harness.state.timeline.indexOf('saved'), 'cart recording/clear precedes fallible refresh');
    assert.equal(harness.state.recordedRef.current, true);
    assert.equal(harness.state.busy, false);

    await persistCheckoutSale(harness.options);
    assert.equal(harness.state.createCalls, 2, 'the recorded cart cannot be submitted a second time');
    assert.equal(harness.state.savedCalls, 1);
    const checkoutStart = renderer.indexOf('function Checkout(');
    const tablesStart = renderer.indexOf('function Tables(', checkoutStart);
    const checkout = renderer.slice(checkoutStart, tablesStart);
    assert.match(checkout, /recordedSaleRef\.current = false/);
    assert.match(checkout, /persistCheckoutSale\(\{/);
    assert.match(checkout, /createSale: \(saleInput\) => window\.salesApi\.sales\.create\(saleInput\)/);
    assert.match(checkout, /error && <p className="form-error" role="alert">\{error\}<\/p>/);
    assert.match(checkout, /notice && <p className="success-message" role="status">\{notice\}<\/p>/);
  });

  await test('normal successful checkout still calls its navigation callback exactly once', async () => {
    const { persistCheckoutSale } = loadRendererSubmitHelper();
    const navigation = [];
    const harness = createUiHarness({ onSaved: () => { navigation.push('history'); } });
    await persistCheckoutSale(harness.options);
    assert.deepEqual(navigation, ['history']);
    assert.equal(harness.state.createCalls, 1);
    assert.equal(harness.state.savedCalls, 1);
    assert.equal(Object.keys(harness.state.cart).length, 0);
    assert.equal(harness.state.notice, '');
    await persistCheckoutSale(harness.options);
    assert.equal(harness.state.createCalls, 1, 'successful navigation is not preceded by a duplicate create');
  });

  await test('a same-tick duplicate submit is serialized before either API call can repeat', async () => {
    const { persistCheckoutSale } = loadRendererSubmitHelper();
    let releaseCreate;
    const harness = createUiHarness({
      createSale: () => new Promise((resolve) => { releaseCreate = resolve; }),
    });
    const first = persistCheckoutSale(harness.options);
    const second = persistCheckoutSale(harness.options);
    assert.equal(harness.state.createCalls, 1);
    releaseCreate();
    await Promise.all([first, second]);
    assert.equal(harness.state.createCalls, 1);
    assert.equal(harness.state.savedCalls, 1);
  });

  if (failures.length) {
    console.error(`\n${failures.length} verification check(s) failed.`);
    for (const { name, error } of failures) console.error(`- ${name}: ${error.stack || error}`);
    process.exitCode = 1;
  } else {
    console.log('checkout duplicate-sale verification passed (8 behavior checks).');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
