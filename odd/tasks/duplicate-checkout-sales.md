# Checkout Data Integrity Correction
Risk item 1: duplicate financial and stock records.

## Specs
- S1: “Listo corrigamoslo”
  - Evidence note: This approves correcting the immediately preceding diagnosis: after sale persistence, an audit or refresh error leaves checkout retryable and retry duplicates the sale and stock decrement (JD-A-007/008). Password finding JD-A-001 is out of scope.

## Tasks
- T1 [S1] Correct the checkout duplicate sale/stock-decrement issue described above — route: worker + independent verifier — commit: pending (containing work-unit commit can be located with `git log -- odd/tasks/duplicate-checkout-sales.md`); status: implementation and functional verification complete, S1 met, no blocker; native review pending.

## Log
- L1: “Listo corrigamoslo”
- L2 Diagnostic evidence: With SQLite synthetic stock 3, the first submit reports an error, the local cart remains, and the DB shows 1 sale/stock 2; the second submit duplicates to 2 sales/stock 1. This was observed for both audit and refresh faults.
- L3 (S1 worker evidence): Direct `sales:create` now uses a SQLite transaction that encloses sale/cash/stock mutation, the existing `sale.create` audit and actor, and sale readback. On audit failure the isolated DB remains at 0 sales, stock 3, and 0 sale inventory/cash/audit movements; retry creates one sale and moves stock to 2. Renderer handling distinguishes retryable create failure from saved-sale refresh failure, clears/marks the cart before refresh, and blocks duplicate submits.
- L4 TDD: Pre-implementation `npm run verify:checkout-duplicate-sales` exited 1 as intended: injected audit failure left 1 sale, stock 2, and one sale inventory/cash movement with no audit; initial direct API/helper and IPC route checks were absent. The table caller preserve check passed. Test harness setup issues were corrected before implementation. Final GREEN `npm run verify:checkout-duplicate-sales` exited 0: 8 behavior checks passed, including normal direct-sale differential against the previous `createSale` + audit sequence, table-payment preservation, exact renderer feedback/call counts, refresh failure, and fast duplicates.
- L5 Worker validation: `npm run verify:checkout-table-discovery`, `npm run verify:table-integration`, `npm run verify:tables`, `npm run typecheck`, and `git diff --check` all exited 0. Shell emitted `bash.exe: warning: could not find /tmp, please create!`; no check failed. At worker handoff, independent verification was pending.
- L6 Independent verification (S1): No blocker; 8 focused regressions and 3 table-preserve checks passed. An isolated injected readback failure rolled the candidate back to `(sales, stock, cash sale movements, inventory sale movements, audits) = (0, 3, 0, 0, 0)`; retry produced `(1, 2, 1, 1, 1)`. The baseline fault sequence produced `(1, 2, 1, 1, 0)` and then `(2, 1, 2, 2, 1)`. Independent scratch typecheck initially could not resolve `@typescript/typescript-win32-x64`, then passed with the already-installed compiler linked in scratch only. No live Electron/UI click-through was performed. Native review and the containing work-unit commit were not observed; locate that commit later with `git log -- odd/tasks/duplicate-checkout-sales.md`.
