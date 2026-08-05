'use strict';

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function toPath(path) {
  if (Array.isArray(path)) return path.slice();
  if (typeof path === 'symbol') return [path];
  const source = String(path);
  const result = [];
  let token = '';
  let index = 0;
  const pushToken = () => {
    if (token) result.push(token);
    token = '';
  };
  while (index < source.length) {
    const character = source[index];
    if (character === '\\' && index + 1 < source.length) {
      token += source[index + 1];
      index += 2;
      continue;
    }
    if (character === '.') {
      pushToken();
      index += 1;
      continue;
    }
    if (character !== '[') {
      token += character;
      index += 1;
      continue;
    }
    pushToken();
    index += 1;
    let bracket = '';
    let quote = '';
    if (source[index] === '"' || source[index] === "'") {
      quote = source[index];
      index += 1;
    }
    while (index < source.length) {
      const inner = source[index];
      if (inner === '\\' && index + 1 < source.length) {
        bracket += source[index + 1];
        index += 2;
        continue;
      }
      if (quote && inner === quote && source[index + 1] === ']') {
        index += 2;
        break;
      }
      if (!quote && inner === ']') {
        index += 1;
        break;
      }
      bracket += inner;
      index += 1;
    }
    if (bracket) result.push(bracket);
  }
  pushToken();
  return result;
}

function isObject(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function isArrayIndex(value) {
  return typeof value !== 'symbol' && /^(0|[1-9]\d*)$/.test(String(value));
}

module.exports = function set(object, path, value) {
  if (!isObject(object)) return object;
  const segments = toPath(path);
  if (!segments.length || segments.some((segment) => UNSAFE_KEYS.has(String(segment)))) {
    return object;
  }
  let cursor = object;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const key = segments[index];
    if (!isObject(cursor[key])) {
      cursor[key] = isArrayIndex(segments[index + 1]) ? [] : {};
    }
    cursor = cursor[key];
  }
  cursor[segments[segments.length - 1]] = value;
  return object;
};

module.exports.toPath = toPath;
