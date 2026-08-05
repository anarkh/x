import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

process.on('warning', (warning) => {
  if (warning.code !== 'MODULE_TYPELESS_PACKAGE_JSON') {
    console.warn(warning.stack || warning.message);
  }
});

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

function readProjectFile(relativePath) {
  return readFileSync(join(rootDir, relativePath), 'utf8');
}

const cloudSource = readProjectFile('cloudfunctions/posts/index.js');
const cloudConfig = JSON.parse(readProjectFile('cloudfunctions/posts/config.json'));
const storeSource = readProjectFile('utils/store.js');
const publishJs = readProjectFile('pages/publish/publish.js');
const detailJs = readProjectFile('pages/detail/detail.js');

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing function ${name}`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`unterminated function ${name}`);
}

const securityContext = vm.createContext({});
vm.runInContext(`
  const CONTENT_SECURITY_ERROR_CODE = 87014;
  ${functionSource(cloudSource, 'contentSecurityError')}
  ${functionSource(cloudSource, 'contentSecurityUnavailableError')}
  ${functionSource(cloudSource, 'verifyTextSecurityResult')}
  ${functionSource(cloudSource, 'verifyImageSecurityResult')}
  globalThis.security = { verifyTextSecurityResult, verifyImageSecurityResult };
`, securityContext);

function thrownCode(run) {
  try {
    run();
    return '';
  } catch (error) {
    return error && error.code;
  }
}

securityContext.security.verifyTextSecurityResult({ errCode: 0, result: { suggest: 'pass' } }, 'comment');
assert.equal(
  thrownCode(() => securityContext.security.verifyTextSecurityResult(
    { errCode: 0, result: { suggest: 'review' } },
    'comment'
  )),
  'CONTENT_SECURITY'
);
assert.equal(
  thrownCode(() => securityContext.security.verifyTextSecurityResult(
    { errCode: 0, result: { suggest: 'risky' } },
    'comment'
  )),
  'CONTENT_SECURITY'
);
assert.equal(
  thrownCode(() => securityContext.security.verifyTextSecurityResult({ errCode: 87014 }, 'comment')),
  'CONTENT_SECURITY'
);
for (const result of [null, { errCode: 1 }, { errCode: 0, result: {} }]) {
  assert.equal(
    thrownCode(() => securityContext.security.verifyTextSecurityResult(result, 'comment')),
    'CONTENT_SECURITY_UNAVAILABLE'
  );
}
securityContext.security.verifyImageSecurityResult({ errCode: 0 });
assert.equal(
  thrownCode(() => securityContext.security.verifyImageSecurityResult({ errCode: 87014 })),
  'CONTENT_SECURITY'
);
assert.equal(
  thrownCode(() => securityContext.security.verifyImageSecurityResult(null)),
  'CONTENT_SECURITY_UNAVAILABLE'
);

const uploadContext = vm.createContext({ crypto });
vm.runInContext(`
  const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png'];
  const MAX_IMAGE_COUNT = 4;
  const MAX_IMAGE_SIZE_BYTES = 1024 * 1024;
  function ok(data = {}) { return { ok: true, data }; }
  ${functionSource(cloudSource, 'cleanUploadExtension')}
  ${functionSource(cloudSource, 'prepareUpload')}
  globalThis.prepareUpload = prepareUpload;
`, uploadContext);
const preparedUpload = uploadContext.prepareUpload({ ext: 'jpg', index: 2 });
assert.equal(preparedUpload.ok, true);
assert.match(
  preparedUpload.data.cloudPath,
  /^posts\/\d+_2_[0-9a-f]{32}\.jpg$/,
  'prepareUpload should execute with Node crypto and return a randomized path'
);

// ============================================================
// Cloud function: content security constants and helpers
// ============================================================
assert.match(
  cloudSource,
  /^const crypto = require\('crypto'\);/,
  'The cloud function must import Node crypto before prepareUpload uses randomBytes.'
);

assert.match(
  cloudSource,
  /const CONTENT_SECURITY_ERROR_CODE = 87014;/,
  'Cloud function should define the WeChat content security error code 87014.'
);

assert.match(
  cloudSource,
  /const contentType = IMAGE_SECURITY_CONTENT_TYPES\[ext\];[\s\S]*?if \(!contentType\) \{[\s\S]*?error\.code = 'IMAGE_TYPE_UNSUPPORTED'/,
  'Unknown cloud-file extensions must be rejected instead of being treated as JPEG.'
);

assert.match(
  cloudSource,
  /const CONTENT_SECURITY_SCENES = \{[\s\S]*?'post title': 3,[\s\S]*?'post body': 3,[\s\S]*?comment: 2[\s\S]*?\};/,
  'Cloud function should use the WeChat v2 forum and comment security scenes.'
);

assert.match(
  cloudSource,
  /const MAX_IMAGE_SIZE_BYTES = 1024 \* 1024;[\s\S]*?const IMAGE_SECURITY_CONTENT_TYPES = \{[\s\S]*?jpg: 'image\/jpeg',[\s\S]*?jpeg: 'image\/jpeg',[\s\S]*?png: 'image\/png'[\s\S]*?\};/,
  'Cloud function should stay within the synchronous imgSecCheck 1MB JPEG/PNG contract.'
);

assert.doesNotMatch(
  cloudSource,
  /webp: 'image\/webp'|IMAGE_EXTENSIONS = \[[^\]]*'webp'/,
  'The legacy synchronous image-security path should not accept unsupported WebP images.'
);

assert.match(
  cloudSource,
  /function contentSecurityError\(scene\) \{[\s\S]*?error\.code = 'CONTENT_SECURITY';[\s\S]*?\}/,
  'Cloud function should define a contentSecurityError helper with code CONTENT_SECURITY.'
);

assert.match(
  cloudSource,
  /function contentSecurityUnavailableError\(scene\) \{[\s\S]*?error\.code = 'CONTENT_SECURITY_UNAVAILABLE';[\s\S]*?\}/,
  'Cloud function should distinguish an unavailable security service from confirmed safe content.'
);

assert.deepEqual(
  cloudConfig.permissions && cloudConfig.permissions.openapi,
  ['security.msgSecCheck', 'security.imgSecCheck'],
  'Cloud function config should declare both WeChat content-security OpenAPI permissions.'
);

assert.match(
  cloudSource,
  /const CONTENT_SECURITY_KEYWORDS = \[/,
  'Cloud function should define a keyword blacklist as defense-in-depth before msgSecCheck.'
);

assert.match(
  cloudSource,
  /async function checkTextContent\(text, scene, openid\) \{[\s\S]*?for \(const keyword of CONTENT_SECURITY_KEYWORDS\) \{[\s\S]*?if \(lower\.includes\(keyword\.toLowerCase\(\)\)\) \{[\s\S]*?throw contentSecurityError\(scene\);[\s\S]*?\}[\s\S]*?\}[\s\S]*?cloud\.openapi\.security\.msgSecCheck/,
  'checkTextContent should reject blacklisted keywords before calling msgSecCheck.'
);

assert.match(
  cloudSource,
  /async function checkTextContent\(text, scene, openid\) \{[\s\S]*?cloud\.openapi\.security\.msgSecCheck\(\{[\s\S]*?content: text,[\s\S]*?version: 2,[\s\S]*?scene: CONTENT_SECURITY_SCENES\[scene\],[\s\S]*?openid[\s\S]*?\}\)/,
  'checkTextContent should call msgSecCheck v2 with content, scene, and the trusted caller openid.'
);

assert.match(
  cloudSource,
  /function verifyTextSecurityResult\(result, scene\) \{[\s\S]*?suggestion === 'pass'[\s\S]*?suggestion === 'review' \|\| suggestion === 'risky'[\s\S]*?throw contentSecurityError\(scene\)[\s\S]*?throw contentSecurityUnavailableError\(scene\)/,
  'Text security should accept only a v2 pass suggestion and block review/risky results.'
);

assert.match(
  cloudSource,
  /function verifyImageSecurityResult\(result\) \{[\s\S]*?errCode === CONTENT_SECURITY_ERROR_CODE[\s\S]*?throw contentSecurityError\('image'\)[\s\S]*?errCode !== 0[\s\S]*?throw contentSecurityUnavailableError\('image'\)/,
  'Image security should reject confirmed risk and fail closed on missing or non-zero results.'
);

assert.match(
  cloudSource,
  /checkTextContent[\s\S]*?catch \(error\) \{[\s\S]*?Number\(error && error\.errCode\) === CONTENT_SECURITY_ERROR_CODE[\s\S]*?throw contentSecurityError\(scene\)[\s\S]*?throw contentSecurityUnavailableError\(scene\)/,
  'checkTextContent should map legacy 87014 rejections and fail closed on other API errors.'
);

assert.match(
  cloudSource,
  /async function checkImageSecurity\(fileId\) \{[\s\S]*?cloud\.downloadFile\(\{ fileID: fileId \}\)/,
  'checkImageSecurity should download the image from cloud storage by fileID.'
);

assert.match(
  cloudSource,
  /checkImageSecurity[\s\S]*?cloud\.openapi\.security\.imgSecCheck\(\{[\s\S]*?media: \{[\s\S]*?contentType,[\s\S]*?value: buffer[\s\S]*?\}/,
  'checkImageSecurity should use the wx-server-sdk media contentType/value contract.'
);

assert.doesNotMatch(
  cloudSource,
  /media: \{[\s\S]*?header: \{ content_type:/,
  'checkImageSecurity should not use the unsupported nested header media shape.'
);

assert.match(
  cloudSource,
  /buffer\.length > MAX_IMAGE_SIZE_BYTES[\s\S]*?error\.code = 'IMAGE_TOO_LARGE'/,
  'The cloud function should reject images that exceed the synchronous security API limit.'
);

// ============================================================
// Cloud function: wiring into createPost and createComment
// ============================================================
assert.match(
  cloudSource,
  /async function createPost\(event, openid, isAdmin\) \{[\s\S]*?await checkTextContent\(title, 'post title', openid\);[\s\S]*?await checkTextContent\(body, 'post body', openid\);/,
  'createPost should check title and body with the trusted caller openid before saving.'
);

assert.match(
  cloudSource,
  /createPost[\s\S]*?for \(const fileId of imageUrls\) \{[\s\S]*?await checkImageSecurity\(fileId\);[\s\S]*?\}/,
  'createPost should check each image URL for content security before saving.'
);

assert.match(
  cloudSource,
  /async function createComment\(event, openid, isAdmin\) \{[\s\S]*?await checkTextContent\(body, 'comment', openid\);/,
  'createComment should check comment body with the trusted caller openid before saving.'
);

// ============================================================
// Cloud function: error handling in exports.main
// ============================================================
assert.match(
  cloudSource,
  /if \(error && error\.code === 'CONTENT_SECURITY'\) \{[\s\S]*?return fail\('CONTENT_SECURITY',/,
  'exports.main should catch CONTENT_SECURITY errors and return a fail response.'
);

assert.match(
  cloudSource,
  /if \(error && error\.code === 'CONTENT_SECURITY_UNAVAILABLE'\) \{[\s\S]*?return fail\('CONTENT_SECURITY_UNAVAILABLE',/,
  'exports.main should return an explicit unavailable result instead of silently accepting unchecked content.'
);

// ============================================================
// Store.js: local fallback content security
// ============================================================
assert.match(
  storeSource,
  /const CONTENT_SECURITY_KEYWORDS = \[/,
  'Store should define a CONTENT_SECURITY_KEYWORDS blacklist for local fallback.'
);

for (const name of ['createPost', 'createPostComment']) {
  const source = functionSource(storeSource, name);
  assert.match(source, /if \(cloudConfigured\(\)\)/);
  assert.doesNotMatch(source, /isCloudFallbackError|isCommentFallbackError/);
}

assert.match(
  storeSource,
  /function contentSecurityError\(message\) \{[\s\S]*?error\.code = 'CONTENT_SECURITY';[\s\S]*?\}/,
  'Store should define a contentSecurityError helper with code CONTENT_SECURITY.'
);

assert.match(
  storeSource,
  /function checkLocalTextContent\(text, scene\) \{[\s\S]*?for \(const keyword of CONTENT_SECURITY_KEYWORDS\) \{[\s\S]*?if \(lower\.includes\(keyword\.toLowerCase\(\)\)\) \{[\s\S]*?throw contentSecurityError\(\);[\s\S]*?\}[\s\S]*?\}/,
  'checkLocalTextContent should scan text against the keyword blacklist and throw on match.'
);

assert.match(
  storeSource,
  /export async function createPost\(input, request\) \{[\s\S]*?checkLocalTextContent\(input\.title, 'post title'\);[\s\S]*?checkLocalTextContent\(input\.body, 'post body'\);/,
  'createPost local fallback should check title and body against the keyword blacklist.'
);

assert.match(
  storeSource,
  /export async function createPostComment\(id, body, request\) \{[\s\S]*?checkLocalTextContent\(text, 'comment'\);/,
  'createPostComment local fallback should check comment body against the keyword blacklist.'
);

// ============================================================
// Publish page: CONTENT_SECURITY error handling
// ============================================================
assert.match(
  publishJs,
  /if \(error && error\.code === 'CONTENT_SECURITY'\) \{[\s\S]*?wx\.showToast\(\{ title: '内容包含不当信息，请修改后重试', icon: 'none' \}\);[\s\S]*?return;/,
  'Publish page should show a content security error toast when CONTENT_SECURITY is returned.'
);

assert.match(
  publishJs,
  /function isAllowedImageDimensions\(width, height\) \{[\s\S]*?if \(!width \|\| !height\) \{[\s\S]*?return false;/,
  'Publish should reject files whose dimensions cannot be established.'
);

assert.match(
  publishJs,
  /if \(error && error\.code === 'CONTENT_SECURITY_UNAVAILABLE'\) \{[\s\S]*?wx\.showToast\(\{ title: '内容审核暂不可用，请稍后再试', icon: 'none' \}\);[\s\S]*?return;/,
  'Publish page should stop and explain when content security is unavailable.'
);

assert.match(
  publishJs,
  /const MAX_IMAGE_SIZE_BYTES = 1024 \* 1024;[\s\S]*?const ALLOWED_IMAGE_EXTENSIONS = \['jpg', 'jpeg', 'png'\];/,
  'Publish should enforce the synchronous imgSecCheck size and type contract before upload.'
);

assert.match(
  publishJs,
  /function isAllowedImageDimensions\(width, height\) \{[\s\S]*?shortEdge <= MAX_IMAGE_SHORT_EDGE && longEdge <= MAX_IMAGE_LONG_EDGE/,
  'Publish should reject images outside the synchronous imgSecCheck dimension envelope.'
);

// ============================================================
// Detail page: CONTENT_SECURITY error handling
// ============================================================
assert.match(
  detailJs,
  /if \(error && error\.code === 'CONTENT_SECURITY'\) \{[\s\S]*?wx\.showToast\(\{ title: '内容包含不当信息，请修改后重试', icon: 'none' \}\);[\s\S]*?return;/,
  'Detail page should show a content security error toast when CONTENT_SECURITY is returned.'
);

assert.match(
  detailJs,
  /if \(error && error\.code === 'CONTENT_SECURITY_UNAVAILABLE'\) \{[\s\S]*?wx\.showToast\(\{ title: '内容审核暂不可用，请稍后再试', icon: 'none' \}\);[\s\S]*?return;/,
  'Detail page should stop and explain when content security is unavailable.'
);

for (const documentSource of [publishJs, detailJs]) {
  assert.doesNotMatch(documentSource, /1\.5MB|webp/i);
}

console.log('Content safety checks passed.');
