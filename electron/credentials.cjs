const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const keyFiles = new Map([
  ['gemini', 'google-ai-studio-key.bin'],
  ['groq', 'groq-cloud-key.bin'],
]);

function keyPath(provider) {
  const filename = keyFiles.get(provider);
  if (!filename) throw new Error('El proveedor de IA seleccionado no es válido.');
  return path.join(app.getPath('userData'), filename);
}

function isSecureStorageAvailable() {
  return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
}

function requireAvailable() {
  if (!isSecureStorageAvailable())
    throw new Error('El almacenamiento seguro no está disponible en este equipo.');
}

function validateKey(key) {
  const value = typeof key === 'string' ? key.trim() : '';
  if (value.length < 10 || value.length > 512 || /[^\x21-\x7e]/.test(value))
    throw new Error('La clave de API del proveedor de IA no es válida.');
  return value;
}

function hasApiKey(filename) {
  try {
    return fs.existsSync(filename) && fs.statSync(filename).size > 0;
  } catch {
    return false;
  }
}

function saveApiKey(provider, key) {
  const filename = keyPath(provider);
  const value = validateKey(key);
  requireAvailable();
  try {
    const encrypted = safeStorage.encryptString(value);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, encrypted, { mode: 0o600 });
  } catch {
    throw new Error('No se pudo guardar la clave de API de forma segura.');
  }
}

function clearApiKey(provider) {
  const filename = keyPath(provider);
  try {
    if (fs.existsSync(filename)) fs.unlinkSync(filename);
  } catch {
    throw new Error('No se pudo eliminar la clave de API.');
  }
}

function getStatus(provider) {
  const filename = keyPath(provider);
  const safeStorageAvailable = isSecureStorageAvailable();
  const stored = fs.existsSync(filename);
  return { stored, configured: safeStorageAvailable && stored && hasApiKey(filename), safeStorageAvailable };
}

function getApiKey(provider) {
  const filename = keyPath(provider);
  requireAvailable();
  if (!hasApiKey(filename))
    throw new Error('Configurá la clave de API del proveedor activo en Configuración → IA.');
  try {
    return validateKey(safeStorage.decryptString(fs.readFileSync(filename)));
  } catch {
    throw new Error('No se pudo leer la clave de API almacenada de forma segura.');
  }
}

module.exports = { saveApiKey, clearApiKey, getStatus, getApiKey };
