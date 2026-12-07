function metadata(id, label, models) {
  return Object.freeze({ id, label, models: Object.freeze(models) });
}

const adapters = [
  {
    metadata: metadata('gemini', 'Google AI Studio', ['gemini-3.1-flash-lite']),
    request(model, apiKey, messages) {
      const [first, ...rest] = messages;
      const hasSystem = first.role === 'system';
      const body = {
        contents: (hasSystem ? rest : messages).map(({ role, content }) => ({
          role: role === 'assistant' ? 'model' : 'user',
          parts: [{ text: content }],
        })),
      };
      if (hasSystem) body.systemInstruction = { parts: [{ text: first.content }] };
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        auth: { 'x-goog-api-key': apiKey },
        body,
      };
    },
    readText(payload) {
      const parts = payload?.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) return undefined;
      return parts
        .filter((part) => part?.thought !== true && typeof part?.text === 'string')
        .map((part) => part.text)
        .join('');
    },
  },
  {
    metadata: metadata('groq', 'Groq Cloud', ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']),
    request(model, apiKey, messages) {
      return {
        url: 'https://api.groq.com/openai/v1/chat/completions',
        auth: { Authorization: `Bearer ${apiKey}` },
        body: { model, messages, stream: false },
      };
    },
    readText(payload) {
      return payload?.choices?.[0]?.message?.content;
    },
  },
];
const providers = Object.freeze(adapters.map((adapter) => adapter.metadata));

const httpErrors = new Map([
  [401, ['UNAUTHORIZED', 'El proveedor de IA no aceptó la clave de API.']],
  [403, ['FORBIDDEN', 'La clave de API no tiene permisos para este recurso del proveedor de IA.']],
  [402, ['PAYMENT_REQUIRED', 'El proveedor de IA requiere revisar la facturación o el saldo.']],
  [429, ['RATE_LIMITED', 'Se alcanzó el límite de solicitudes o cuota del proveedor de IA.']],
]);

function providerError(code, message) {
  return Object.assign(new Error(message), { code });
}

function checkAbort(signal) {
  if (signal?.aborted)
    throw providerError('ABORTED', 'La solicitud al proveedor de IA fue cancelada o superó el tiempo de espera.');
}

function copyMessages(messages) {
  const invalid = () => providerError('INVALID_MESSAGES', 'Los mensajes para el proveedor de IA no son válidos.');
  if (!Array.isArray(messages) || messages.length <= (messages[0]?.role === 'system' ? 1 : 0))
    throw invalid();
  return Array.from(messages, (message, index) => {
    const { role, content } = message ?? {};
    if (
      typeof content !== 'string' ||
      (role !== 'user' && role !== 'assistant' && !(index === 0 && role === 'system'))
    ) throw invalid();
    return { role, content };
  });
}

function getAiProvider(id) {
  return providers.find((provider) => provider.id === id);
}

function listAiProviders() {
  return providers;
}

// Main process only: pass the active provider's key and the caller-owned cancellation signal.
// The result is plain assistant text; proposal parsing/confirmation belongs to the caller.
async function requestAiText(options) {
  const { provider, model, apiKey, messages, signal, fetchImpl = globalThis.fetch } = options ?? {};
  const adapter = adapters.find((candidate) => candidate.metadata.id === provider);
  if (!adapter) throw providerError('INVALID_PROVIDER', 'El proveedor de IA seleccionado no es válido.');
  if (!adapter.metadata.models.includes(model))
    throw providerError('INVALID_MODEL', 'El modelo seleccionado no es válido para este proveedor de IA.');
  if (typeof apiKey !== 'string' || !apiKey || /[^\x21-\x7e]/.test(apiKey))
    throw providerError('INVALID_API_KEY', 'La clave de API del proveedor de IA no es válida.');

  const { url, auth, body } = adapter.request(model, apiKey, copyMessages(messages));
  checkAbort(signal);
  let response;
  let bodyText;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify(body),
    });
    if (response?.ok === true) bodyText = await response.text();
  } catch {
    checkAbort(signal);
    throw providerError('NETWORK_ERROR', 'No se pudo conectar con el proveedor de IA.');
  }
  checkAbort(signal);
  if (response?.ok === false) {
    const [code, message] = httpErrors.get(response.status) ??
      ['HTTP_ERROR', 'El proveedor de IA rechazó la solicitud.'];
    throw providerError(code, message);
  }

  let text;
  try {
    if (bodyText !== undefined) text = adapter.readText(JSON.parse(bodyText));
  } catch {
    // Do not forward parse errors: their messages can include the raw body.
  }
  checkAbort(signal);
  if (typeof text !== 'string' || !text.trim() || text.includes(apiKey))
    throw providerError('INVALID_RESPONSE', 'El proveedor de IA devolvió una respuesta inválida.');
  return text;
}

module.exports = { getAiProvider, listAiProviders, requestAiText };
