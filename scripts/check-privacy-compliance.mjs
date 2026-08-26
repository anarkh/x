import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const readProjectFile = (relativePath) => readFileSync(join(rootDir, relativePath), 'utf8');

const privacySource = readProjectFile('utils/privacy.js');
const appSource = readProjectFile('app.js');
const storeSource = readProjectFile('utils/store.js');
const authSource = readProjectFile('utils/auth.js');
const viralSource = readProjectFile('utils/viral-attribution.js');
const feedbackSource = readProjectFile('utils/feedback.js');
const publishSource = readProjectFile('pages/publish/publish.js');
const mapSource = readProjectFile('pages/map/map.js');
const agreementSource = readProjectFile('pages/agreement/agreement.js');
const agreementWxml = readProjectFile('pages/agreement/agreement.wxml');
const privacyPageSource = readProjectFile('pages/privacy/privacy.js');
const privacyWxml = readProjectFile('pages/privacy/privacy.wxml');
const feedbackPageSource = readProjectFile('pages/feedback/feedback.js');
const appJson = readProjectFile('app.json');
const cloudSource = readProjectFile('cloudfunctions/postsV2/index.js');

assert.match(privacySource, /AGREEMENT_VERSION = '\d{4}-\d{2}-\d{2}'/);
assert.match(privacySource, /PRIVACY_POLICY_VERSION = '\d{4}-\d{2}-\d{2}'/);
assert.match(privacySource, /LOCATION_PURPOSE_VERSION = '\d{4}-\d{2}-\d{2}'/);
assert.match(privacySource, /privacy_user_agreement_consent/);
assert.match(privacySource, /privacy_policy_consent/);
assert.match(privacySource, /privacy_location_consent/);
assert.match(privacySource, /recordUserAgreementConsent/);
assert.match(privacySource, /recordPrivacyPolicyConsent/);
assert.match(privacySource, /withdrawPrivacyConsents/);
assert.match(privacySource, /record && record\.granted && record\.version === version/);

const storage = new Map();
globalThis.wx = {
  getStorageSync: (key) => storage.get(key),
  setStorageSync: (key, value) => storage.set(key, value),
  removeStorageSync: (key) => storage.delete(key),
  showModal: () => {},
  navigateTo: () => {}
};
const privacy = await import(`${pathToFileURL(join(rootDir, 'utils/privacy.js')).href}?check=${Date.now()}`);
assert.equal(privacy.hasLegalConsents(), false);
privacy.recordUserAgreementConsent(true);
assert.equal(privacy.hasUserAgreementConsent(), true);
assert.equal(privacy.hasPrivacyPolicyConsent(), false);
assert.equal(privacy.hasLegalConsents(), false, 'one document must not imply consent to the other');
privacy.recordPrivacyPolicyConsent(true);
assert.equal(privacy.hasLegalConsents(), true);
privacy.recordLocationConsent(true);
assert.equal(privacy.hasLocationConsent(), true);
await privacy.withdrawPrivacyConsents();
assert.deepEqual(privacy.privacyConsentState(), {
  agreement: false,
  privacyPolicy: false,
  location: false,
  legal: false
});
delete globalThis.wx;

assert.match(appSource, /traceUser: false/);
assert.doesNotMatch(appSource, /traceUser: true/);
for (const [name, source] of [
  ['store', storeSource],
  ['auth', authSource],
  ['viral attribution', viralSource]
]) {
  assert.match(source, /hasLegalConsents/, `${name} cloud access must be gated by current legal consent`);
}
assert.match(publishSource, /hasLegalConsents/);
assert.match(feedbackSource, /allowPrivacyRequest \|\| hasLegalConsents\(\)/);
assert.match(feedbackSource, /isPrivacyRequest[\s\S]*?delivery: 'cloud'/);
assert.match(
  viralSource,
  /createViralAttributionSession\(query = \{\}\)[\s\S]*?!hasLegalConsents\(\)/
);
assert.match(
  viralSource,
  /createViralRelaySession\(session, post = \{\}, options = \{\}\)[\s\S]*?!hasLegalConsents\(\)/
);
assert.match(
  viralSource,
  /trackViralAttributionEvent\(session, type, post = null, options = \{\}\)[\s\S]*?!hasLegalConsents\(\)/
);
assert.doesNotMatch(
  feedbackSource,
  /isCloudUnavailableError[\s\S]*?saveFeedback/,
  'configured cloud feedback must not report a local-only write as delivered'
);

assert.match(mapSource, /await ensureLocationConsent\(\)[\s\S]*?if \(!consented\)/);
assert.match(publishSource, /await ensureLocationConsent\(\)[\s\S]*?if \(!consented\)/);
assert.doesNotMatch(publishSource, /可手动填写地点/);
assert.match(publishSource, /发布需要当前位置/);

assert.match(agreementSource, /recordUserAgreementConsent\(true\)/);
assert.doesNotMatch(agreementSource, /recordLegalConsents|recordAgreementConsent/);
assert.match(agreementWxml, /仅同意本用户协议/);
assert.match(agreementWxml, /继续阅读隐私政策/);
assert.match(privacyPageSource, /recordLegalConsents\(true\)/);
assert.match(privacyPageSource, /withdrawPrivacyConsents\(\)/);
assert.match(privacyWxml, /同意用户协议和隐私政策/);
assert.match(privacyWxml, /撤回应用内同意/);
assert.match(privacyWxml, /精确经纬度会随任务向其他用户公开/);
assert.match(privacyWxml, /当前位置或当前地图中心经纬度发送给腾讯云开发云函数/);
assert.match(privacyWxml, /作为查询中心检索附近任务/);
assert.match(privacyWxml, /浏览查询中心不会作为任务内容向其他用户公开/);
assert.doesNotMatch(privacyWxml, /浏览时用于在本机计算距离/);
assert.match(privacySource, /将其作为查询中心发送给腾讯云开发云函数/);
assert.match(appJson, /用于将当前位置作为查询中心检索附近任务，并发布当前位置/);
assert.match(privacyWxml, /关闭只改变展示状态，不等于删除/);
assert.match(privacyWxml, /运营主体：个人开发者/);
assert.match(privacyWxml, /联系邮箱：710809606@qq\.com/);
assert.match(privacyWxml, /ap-shanghai（中国大陆上海）地域/);
assert.match(privacyWxml, /数据库、云存储和云函数均位于该地域/);
assert.doesNotMatch(privacyWxml, /具体地域必须在真实环境核验/);
assert.match(privacyWxml, /每日运行的清理任务处理到期数据/);
assert.match(privacyWxml, /实际关闭时间满 180 天后归档/);
assert.match(privacyWxml, /任务图片同时从云存储删除/);
assert.match(privacyWxml, /未完成发布的临时上传会在短期清理窗口后删除/);
assert.match(privacyWxml, /去标识化标识/);
assert.match(privacyWxml, /不生成分享归因/);
assert.match(privacyWxml, /仅请求该链接对应任务及公开评论/);
assert.match(privacyWxml, /该只读请求不写入账户、归因或用户画像/);
assert.match(privacyWxml, /提交个人信息权利申请/);
assert.match(feedbackPageSource, /回执编号/);
assert.match(
  cloudSource,
  /type === 'privacy' && !contact[\s\S]*?Privacy request contact is required/
);
assert.match(cloudSource, /AGREEMENT_VERSION = '2026-08-04'/);
assert.match(cloudSource, /PRIVACY_VERSION = '2026-08-07'/);
assert.match(cloudSource, /event\.publicShare === true && \['get', 'listComments'\]\.includes\(event\.action\)/);
assert.match(cloudSource, /if \(isPublicShareRead\(event\)\)/);
assert.match(cloudSource, /const account = await authorizeAccount\(OPENID\)/);

assert.match(appJson, /"pages\/agreement\/agreement"/);
assert.match(appJson, /"pages\/privacy\/privacy"/);

const postDto = cloudSource.slice(
  cloudSource.indexOf('function decorateForUser'),
  cloudSource.indexOf('function decorateCommentForUser')
);
const commentDto = cloudSource.slice(
  cloudSource.indexOf('function decorateCommentForUser'),
  cloudSource.indexOf('function decorateFeedbackForUser')
);
for (const [name, dto] of [['post', postDto], ['comment', commentDto]]) {
  assert.doesNotMatch(dto, /\.\.\.normalized/);
  assert.doesNotMatch(dto, /\b(?:publisherId|authorId|publisherLoggedInAt|authorLoggedInAt|_openid|_id)\s*:/);
  assert.match(dto, /isMine:/, `${name} DTO should expose only the ownership boolean`);
}
const prepareUploadSource = cloudSource.slice(
  cloudSource.indexOf('async function prepareUpload'),
  cloudSource.indexOf('async function listPosts')
);
assert.match(prepareUploadSource, /const cloudPath = `\$\{directory\}\/\$\{now\}_\$\{index\}_\$\{randomToken\(\)\}\.\$\{ext\}`/);
assert.doesNotMatch(prepareUploadSource, /`[^`]*\$\{(?:openid|subjectHash|ownerHash)[^`]*`/);

console.log('Privacy engineering checks passed; ap-shanghai is documented and legal/platform review remains a pre-launch blocker.');
