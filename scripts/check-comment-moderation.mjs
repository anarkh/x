import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const readProjectFile = (relativePath) => readFileSync(join(rootDir, relativePath), 'utf8');

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing function ${name}`);
  const braceStart = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`unterminated function ${name}`);
}

const cloudSource = readProjectFile('cloudfunctions/posts/index.js');
const storeSource = readProjectFile('utils/store.js');
const detailSource = readProjectFile('pages/detail/detail.js');
const detailWxml = readProjectFile('pages/detail/detail.wxml');
const adminSource = readProjectFile('pages/admin/admin.js');
const adminWxml = readProjectFile('pages/admin/admin.wxml');

assert.match(cloudSource, /const COMMENT_REPORT_THRESHOLD = 2;/);
assert.match(cloudSource, /const COMMENT_REPORT_REASONS = \['spam', 'inappropriate', 'advertising', 'abuse', 'other'\];/);
assert.match(cloudSource, /reporterKeys: \[\]/);

const reportCloud = functionSource(cloudSource, 'reportComment');
assert.match(reportCloud, /const post = await findPostById\(event\.id\)/);
assert.match(reportCloud, /comment\.postId !== post\.id/);
assert.match(reportCloud, /db\.runTransaction/);
assert.match(reportCloud, /transaction\.collection\(COMMENTS_COLLECTION\)\.doc\(comment\._id\)/);
assert.match(reportCloud, /transaction\.collection\(REACTIONS_COLLECTION\)\.doc\(reactionId\)\.set/);
assert.match(reportCloud, /postId: post\.id/);
assert.match(reportCloud, /commentId: current\.id/);
assert.match(reportCloud, /firstReport = !reporterKeys\.includes\(reporterKey\)/);
assert.match(reportCloud, /reportCount >= COMMENT_REPORT_THRESHOLD \? 'hidden'/);
assert.match(reportCloud, /lastReportReason: reason/);

const hideCloud = functionSource(cloudSource, 'hideComment');
assert.match(hideCloud, /if \(!isAdmin\)/);
assert.match(hideCloud, /comment\.postId !== post\.id/);

const listCloud = functionSource(cloudSource, 'listReportedComments');
assert.match(listCloud, /if \(!isAdmin\)/);
assert.match(listCloud, /reportCount: _\.gt\(0\)/);
assert.match(listCloud, /orderBy\('lastReportedAt', 'desc'\)/);
assert.match(listCloud, /\.skip\(offset\)/);
assert.match(listCloud, /MAX_REPORTED_COMMENTS - offset/);
assert.match(listCloud, /includeModeration: true/);

const commentDto = functionSource(cloudSource, 'decorateCommentForUser');
assert.doesNotMatch(commentDto, /\.\.\.normalized/);
assert.doesNotMatch(commentDto, /\b(?:authorId|authorLoggedInAt|reporterKeys|_openid|_id)\s*:/);
assert.match(commentDto, /reportedByMe:/);

assert.match(storeSource, /reportedByMe: Boolean\(normalized\.reportedByMe \|\| hasReportedComment\(normalized\.id\)\)/);
for (const name of ['reportComment', 'hideComment', 'listReportedComments']) {
  const source = functionSource(storeSource, name);
  assert.match(source, /cloudConfigured\(\)/);
  assert.doesNotMatch(source, /isCommentFallbackError/);
}
assert.match(functionSource(storeSource, 'reportComment'), /comment\.postId !== cleanPostId/);
assert.match(functionSource(storeSource, 'hideComment'), /if \(!isAdmin\(user\)\)/);
assert.match(functionSource(storeSource, 'hideComment'), /localComment\.postId !== cleanPostId/);
const listStore = functionSource(storeSource, 'listReportedComments');
assert.match(listStore, /if \(!isAdmin\(getCurrentUser\(\)\)\)/);
assert.match(listStore, /while \(comments\.length < MAX_REPORTED_COMMENTS\)/);
assert.match(listStore, /nextOffset/);

assert.match(detailSource, /reportedByMe: Boolean\(raw\.reportedByMe \|\| hasReportedComment\(raw\.id\)\)/);
assert.match(detailWxml, /wx:if="\{\{!readOnlyMode && !item\.reportedByMe\}\}" class="comment-report-row"/);
assert.doesNotMatch(detailWxml, /!item\.reportedByMe && post\.canComment/);

assert.match(adminSource, /reportedCommentsError: ''/);
assert.match(adminSource, /reportTimeText: formatCreatedAt\(comment\.lastReportedAt\)/);
assert.match(adminSource, /if \(!updated\)/);
assert.match(adminSource, /hideComment\(comment \? comment\.postId : '', commentId\)/);
assert.match(adminWxml, /评论审核队列读取失败/);
assert.match(adminWxml, /举报于 \{\{item\.reportTimeText\}\}/);
assert.match(adminWxml, /最近原因 \{\{item\.reportReasonText\}\}/);

console.log('Comment moderation checks passed.');
