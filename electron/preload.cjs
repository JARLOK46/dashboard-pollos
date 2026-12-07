const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('salesApi', {
  products: {
    list: () => ipcRenderer.invoke('products:list'),
    create: (input) => ipcRenderer.invoke('products:create', input),
    update: (input) => ipcRenderer.invoke('products:update', input),
    archive: (input) => ipcRenderer.invoke('products:archive', input),
    adjustStock: (input) => ipcRenderer.invoke('products:adjust-stock', input),
    movements: (productId, limit, filters) =>
      ipcRenderer.invoke('products:movements', productId, limit, filters),
  },
  tables: {
    list: () => ipcRenderer.invoke('tables:list'),
    getOrder: (tableId) => ipcRenderer.invoke('tables:get-order', tableId),
    saveOrder: (input) => ipcRenderer.invoke('tables:save-order', input),
    clearOrder: (tableId) => ipcRenderer.invoke('tables:clear-order', tableId),
    payOrder: (input) => ipcRenderer.invoke('tables:pay-order', input),
  },
  sales: {
    create: (input) => ipcRenderer.invoke('sales:create', input),
    void: (id, reason) => ipcRenderer.invoke('sales:void', id, reason),
    list: (limit, filters) => ipcRenderer.invoke('sales:list', limit, filters),
    analytics: (filters) => ipcRenderer.invoke('sales:analytics', filters),
    get: (id) => ipcRenderer.invoke('sales:get', id),
  },
  expenses: {
    create: (input) => ipcRenderer.invoke('expenses:create', input),
    list: (limit) => ipcRenderer.invoke('expenses:list', limit),
    total: (filters) => ipcRenderer.invoke('expenses:total', filters),
  },
  dashboard: {
    summary: () => ipcRenderer.invoke('dashboard:summary'),
    alerts: () => ipcRenderer.invoke('dashboard:alerts'),
  },
  diagnostics: {
    list: () => ipcRenderer.invoke('diagnostics:list'),
  },
  report: {
    daily: (businessDate) => ipcRenderer.invoke('report:daily', businessDate),
    export: (businessDate, format) => ipcRenderer.invoke('report:export', businessDate, format),
  },
  export: (format, filters) => ipcRenderer.invoke('export:data', format, filters),
  database: {
    backup: () => ipcRenderer.invoke('database:backup'),
    restore: () => ipcRenderer.invoke('database:restore'),
    automaticStatus: () => ipcRenderer.invoke('database:automatic-status'),
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (input) => ipcRenderer.invoke('settings:update', input),
    changePassword: (input) => ipcRenderer.invoke('auth:change-password', input),
  },
  ai: {
    sessions: {
      list: (limit) => ipcRenderer.invoke('ai:sessions:list', limit),
      get: (id) => ipcRenderer.invoke('ai:sessions:get', id),
      delete: (id) => ipcRenderer.invoke('ai:sessions:delete', id),
      create: (input) => ipcRenderer.invoke('ai:sessions:create', input),
      getOrCreate: (input) => ipcRenderer.invoke('ai:sessions:get-or-create', input),
      append: (input) => ipcRenderer.invoke('ai:sessions:append', input),
      claim: (input) => ipcRenderer.invoke('ai:messages:claim', input),
      complete: (input) => ipcRenderer.invoke('ai:messages:complete', input),
      cancel: (input) => ipcRenderer.invoke('ai:messages:cancel', input),
    },
    getConfig: () => ipcRenderer.invoke('ai:get-config'),
    selectProvider: (provider) => ipcRenderer.invoke('ai:select-provider', provider),
    setKey: (provider, key) => ipcRenderer.invoke('ai:set-key', provider, key),
    clearKey: (provider) => ipcRenderer.invoke('ai:clear-key', provider),
    saveModel: (provider, model) => ipcRenderer.invoke('ai:save-model', provider, model),
    analyze: (question, history, mode) => ipcRenderer.invoke('ai:analyze', question, history, mode),
  },
  auth: {
    login: (input) => ipcRenderer.invoke('auth:login', input),
    logout: () => ipcRenderer.invoke('auth:logout'),
  },
  cash: {
    open: (amountCents) => ipcRenderer.invoke('cash:open', amountCents),
    get: () => ipcRenderer.invoke('cash:get'),
    close: (countedCents) => ipcRenderer.invoke('cash:close', countedCents),
    withdraw: (input) => ipcRenderer.invoke('cash:withdraw', input),
  },
});
