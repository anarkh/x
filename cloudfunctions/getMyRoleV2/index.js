'use strict';

const crypto = require('crypto');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

function isMissingCollectionError(error) {
  return Boolean(
    error
    && (
      error.errCode === -502005
      || String(error.errMsg || error.message || '').includes('ResourceNotFound')
    )
  );
}

function logHash(value) {
  return value
    ? crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
    : '';
}

exports.main = async () => {
  const { OPENID, APPID, ENV } = cloud.getWXContext();
  if (!OPENID) {
    return { role: 'user', ok: false, reason: '身份校验失败' };
  }

  let result;
  try {
    result = await db.collection('admins')
      .where({ openid: OPENID, role: 'admin', enabled: true })
      .limit(1)
      .get();
  } catch (error) {
    if (!isMissingCollectionError(error)) throw error;
    console.warn('[getMyRoleV2] admins collection unavailable', { appid: APPID, env: ENV });
    return { role: 'user', ok: false, reason: '管理员配置不可用' };
  }

  const admin = result && result.data && result.data[0];
  console.info('[getMyRoleV2] role checked', {
    appid: APPID,
    env: ENV,
    openidHash: logHash(OPENID),
    ok: Boolean(admin)
  });
  return {
    role: admin ? 'admin' : 'user',
    ok: Boolean(admin),
    reason: admin ? '' : '当前微信不是管理员'
  };
};
