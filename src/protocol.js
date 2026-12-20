export const errors = {
  invalid_request: [400, false],
  unsupported_format: [415, false],
  input_too_long: [413, false],
  rate_limited: [429, true],
  quota_exceeded: [429, false],
  provider_auth_failed: [502, false],
  provider_error: [502, true],
};

export class ProviderError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function errorPayload(error) {
  const code = error instanceof ProviderError ? error.code : 'provider_error';
  return { code, message: code, recoverable: errors[code][1] };
}

export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function options(value) {
  if (value === undefined) return {};
  if (!object(value)) throw new ProviderError('invalid_request');
  return value;
}

export async function readBody(req, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new ProviderError('input_too_long');
    chunks.push(chunk);
  }
  if (!length) throw new ProviderError('invalid_request');
  return Buffer.concat(chunks);
}

export function upstreamError(status, detail) {
  if (status === 402 || detail?.status === 'quota_exceeded' ||
      ['insufficient_credits', 'payment_required'].includes(detail?.code)) return new ProviderError('quota_exceeded');
  if (status === 401 || status === 403) return new ProviderError('provider_auth_failed');
  if (status === 429) return new ProviderError('rate_limited');
  if (status === 413) return new ProviderError('input_too_long');
  if (status === 415) return new ProviderError('unsupported_format');
  if (status === 400 || status === 422) return new ProviderError('invalid_request');
  return new ProviderError('provider_error');
}

export function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}
