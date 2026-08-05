'use strict';

const crypto = require('crypto');

const MAX_IMAGE_SIZE_BYTES = 1024 * 1024;
const MAX_IMAGE_SHORT_EDGE = 750;
const MAX_IMAGE_LONG_EDGE = 1334;
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png'];

function codedError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

function cleanString(value, maxLength, fieldName, required = false) {
  const text = String(value || '').trim();
  if (required && !text) {
    throw codedError('VALIDATION_FAILED', `${fieldName} is required`);
  }
  if (text.length > maxLength) {
    throw codedError('VALIDATION_FAILED', `${fieldName} is too long`);
  }
  return text;
}

function cleanEnum(value, allowed, fieldName, fallback = '') {
  const text = String(value || fallback).trim();
  if (!allowed.includes(text)) {
    throw codedError('VALIDATION_FAILED', `Invalid ${fieldName}`);
  }
  return text;
}

function cleanRequestId(value) {
  const requestId = cleanString(value, 120, 'requestId', true);
  if (requestId.length < 8 || !/^[A-Za-z0-9._:-]+$/.test(requestId)) {
    throw codedError('VALIDATION_FAILED', 'Invalid requestId');
  }
  return requestId;
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((result, key) => {
        if (value[key] !== undefined) {
          result[key] = canonicalize(value[key]);
        }
        return result;
      }, {});
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return null;
  }
  return value;
}

function canonicalStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(value) {
  const input = Buffer.isBuffer(value) ? value : String(value);
  return crypto.createHash('sha256').update(input).digest('hex');
}

function payloadHash(value) {
  return sha256(canonicalStringify(value));
}

function deterministicId(prefix, parts) {
  return `${prefix}_${sha256(parts.join(':')).slice(0, 48)}`;
}

function randomToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString('hex');
}

function cleanUploadExtension(value) {
  const ext = String(value || '').toLowerCase().replace(/^\./, '');
  if (!IMAGE_EXTENSIONS.includes(ext)) {
    throw codedError('VALIDATION_FAILED', 'Invalid image extension');
  }
  return ext;
}

function parsePng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(signature)) {
    return null;
  }
  const ihdrLength = buffer.readUInt32BE(8);
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (ihdrLength !== 13 || chunkType !== 'IHDR') {
    throw codedError('IMAGE_INVALID', 'Invalid PNG header');
  }
  return {
    type: 'png',
    contentType: 'image/png',
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  };
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf
]);

function parseJpeg(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 1 < buffer.length) {
    while (offset < buffer.length && buffer[offset] !== 0xff) {
      offset += 1;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) break;
    const marker = buffer[offset];
    offset += 1;
    if (marker === 0xd9) break;
    if (marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buffer.length) {
      throw codedError('IMAGE_INVALID', 'Truncated JPEG segment');
    }
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) {
      throw codedError('IMAGE_INVALID', 'Invalid JPEG segment');
    }
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7) {
        throw codedError('IMAGE_INVALID', 'Invalid JPEG dimensions');
      }
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      const eoi = buffer.lastIndexOf(Buffer.from([0xff, 0xd9]));
      if (eoi < offset + segmentLength) {
        throw codedError('IMAGE_INVALID', 'JPEG end marker is missing');
      }
      return { type: 'jpg', contentType: 'image/jpeg', width, height };
    }
    offset += segmentLength;
  }
  throw codedError('IMAGE_INVALID', 'JPEG dimensions are missing');
}

function parseImageMetadata(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw codedError('IMAGE_INVALID', 'Image is empty');
  }
  if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
    throw codedError('IMAGE_TOO_LARGE', 'Image exceeds 1MB');
  }
  const metadata = parsePng(buffer) || parseJpeg(buffer);
  if (!metadata) {
    throw codedError('IMAGE_TYPE_UNSUPPORTED', 'Only JPG and PNG are supported');
  }
  const shortEdge = Math.min(metadata.width, metadata.height);
  const longEdge = Math.max(metadata.width, metadata.height);
  if (
    metadata.width < 1
    || metadata.height < 1
    || shortEdge > MAX_IMAGE_SHORT_EDGE
    || longEdge > MAX_IMAGE_LONG_EDGE
  ) {
    throw codedError('IMAGE_DIMENSIONS_EXCEEDED', 'Image dimensions exceed 750x1334');
  }
  return metadata;
}

function decodeBase64Image(value) {
  const encoded = String(value || '').trim();
  const maxEncodedLength = Math.ceil(MAX_IMAGE_SIZE_BYTES / 3) * 4 + 4;
  if (!encoded || encoded.length > maxEncodedLength) {
    throw codedError(encoded ? 'IMAGE_TOO_LARGE' : 'IMAGE_INVALID', 'Invalid image payload');
  }
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw codedError('IMAGE_INVALID', 'Invalid base64 image payload');
  }
  const buffer = Buffer.from(encoded, 'base64');
  const canonical = buffer.toString('base64').replace(/=+$/, '');
  if (canonical !== encoded.replace(/=+$/, '')) {
    throw codedError('IMAGE_INVALID', 'Invalid base64 image payload');
  }
  if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
    throw codedError('IMAGE_TOO_LARGE', 'Image exceeds 1MB');
  }
  return buffer;
}

function cloudPathFromFileId(fileId) {
  const value = cleanString(fileId, 600, 'fileId', true);
  if (!value.startsWith('cloud://') || /[?#]/.test(value)) {
    throw codedError('VALIDATION_FAILED', 'Invalid cloud file ID');
  }
  const withoutScheme = value.slice('cloud://'.length);
  const separator = withoutScheme.indexOf('/');
  if (separator <= 0 || separator === withoutScheme.length - 1) {
    throw codedError('VALIDATION_FAILED', 'Invalid cloud file ID');
  }
  return withoutScheme.slice(separator + 1);
}

function publicCloudFileId(fileId) {
  try {
    const value = cleanString(fileId, 600, 'fileId');
    if (!value) return '';
    cloudPathFromFileId(value);
    return value;
  } catch (error) {
    return '';
  }
}

function normalizeProfilePatch(event = {}) {
  const hasNickname = Object.prototype.hasOwnProperty.call(event, 'nickname')
    && event.nickname !== undefined;
  const hasAvatar = Boolean(event.avatarUpload);
  if (!hasNickname && !hasAvatar) {
    throw codedError('VALIDATION_FAILED', 'At least one profile field is required');
  }
  return {
    hasNickname,
    nickname: hasNickname ? cleanString(event.nickname, 32, 'nickname', true) : '',
    avatarUpload: hasAvatar ? event.avatarUpload : null
  };
}

function assertImageExtension(metadata, expectedExtension) {
  const ext = cleanUploadExtension(expectedExtension);
  const matches = metadata.type === 'png' ? ext === 'png' : ext === 'jpg' || ext === 'jpeg';
  if (!matches) {
    throw codedError('IMAGE_TYPE_UNSUPPORTED', 'Image signature does not match upload extension');
  }
}

module.exports = {
  IMAGE_EXTENSIONS,
  MAX_IMAGE_LONG_EDGE,
  MAX_IMAGE_SHORT_EDGE,
  MAX_IMAGE_SIZE_BYTES,
  assertImageExtension,
  canonicalStringify,
  cleanEnum,
  cleanRequestId,
  cleanString,
  cleanUploadExtension,
  cloudPathFromFileId,
  codedError,
  deterministicId,
  decodeBase64Image,
  normalizeProfilePatch,
  parseImageMetadata,
  payloadHash,
  publicCloudFileId,
  randomToken,
  sha256
};
