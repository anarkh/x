'use strict';

const setModule = require('../lodash.set');
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

module.exports = function unset(object, path) {
  if (object === null || (typeof object !== 'object' && typeof object !== 'function')) return true;
  const segments = setModule.toPath(path);
  if (!segments.length || segments.some((segment) => UNSAFE_KEYS.has(String(segment)))) return false;
  let cursor = object;
  for (let index = 0; index < segments.length - 1; index += 1) {
    cursor = cursor && cursor[segments[index]];
    if (cursor === null || (typeof cursor !== 'object' && typeof cursor !== 'function')) return true;
  }
  return delete cursor[segments[segments.length - 1]];
};
