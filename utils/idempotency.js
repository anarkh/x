function stableValue(value) {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  return Object.keys(value)
    .sort()
    .reduce((result, key) => {
      const item = value[key];
      if (item !== undefined) {
        result[key] = stableValue(item);
      }
      return result;
    }, {});
}

export function payloadFingerprint(payload) {
  const source = JSON.stringify(stableValue(payload));
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function createRequestId(prefix = 'request') {
  const safePrefix = String(prefix || 'request').replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || 'request';
  const randomPart = Math.random().toString(36).slice(2, 12);
  return `${safePrefix}_${Date.now().toString(36)}_${randomPart}`;
}

// A retry of an unchanged payload keeps its request id; editing any submitted
// field creates a new id so the backend can reject payload/id conflicts safely.
export function idempotentSubmission(previous, payload, prefix) {
  const fingerprint = payloadFingerprint(payload);
  if (previous && previous.fingerprint === fingerprint && previous.requestId) {
    return previous;
  }
  return {
    requestId: createRequestId(prefix),
    fingerprint
  };
}
