import {
  prepareAvatarUpload,
  updateCloudProfile,
  uploadPreparedLocalFile
} from './store.js';

const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png'];
const MAX_AVATAR_SIZE_BYTES = 1024 * 1024;

function pathExtension(path) {
  const match = String(path || '').match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
  return match ? match[1].toLowerCase() : '';
}

function getImageType(path) {
  return new Promise((resolve) => {
    if (!wx.getImageInfo) {
      resolve('');
      return;
    }
    wx.getImageInfo({
      src: path,
      success: (result) => resolve(String(result.type || '').toLowerCase()),
      fail: () => resolve('')
    });
  });
}

function getFileSize(filePath) {
  return new Promise((resolve) => {
    if (!wx.getFileInfo) {
      resolve(0);
      return;
    }
    wx.getFileInfo({
      filePath,
      success: (result) => resolve(Number(result && result.size) || 0),
      fail: () => resolve(0)
    });
  });
}

export async function uploadAvatarAndUpdateProfile(filePath, request = {}) {
  const ext = pathExtension(filePath) || await getImageType(filePath);
  if (ALLOWED_EXTENSIONS.indexOf(ext) < 0) {
    const error = new Error('头像仅支持 JPG 或 PNG 图片');
    error.code = 'AVATAR_TYPE_UNSUPPORTED';
    throw error;
  }
  const size = await getFileSize(filePath);
  if (size > MAX_AVATAR_SIZE_BYTES) {
    const error = new Error('头像需小于1MB');
    error.code = 'IMAGE_TOO_LARGE';
    error.commitStatus = 'rejected';
    throw error;
  }
  const requestId = String(request && request.requestId || '').trim();
  if (!requestId) {
    const error = new Error('头像请求标识缺失，请重新选择');
    error.code = 'VALIDATION_FAILED';
    error.commitStatus = 'rejected';
    throw error;
  }
  const prepared = await prepareAvatarUpload(ext, requestId);
  if (!prepared) {
    const error = new Error('头像云存储暂不可用');
    error.code = 'AVATAR_UPLOAD_UNAVAILABLE';
    throw error;
  }
  const fileId = await uploadPreparedLocalFile(prepared.uploadId, filePath);
  if (!fileId || String(fileId).indexOf('cloud://') !== 0) {
    const error = new Error('头像上传失败，请稍后重试');
    error.code = 'AVATAR_UPLOAD_FAILED';
    error.commitStatus = 'unknown';
    throw error;
  }
  return updateCloudProfile({
    avatarUpload: {
      fileId,
      uploadId: prepared.uploadId
    }
  });
}

export function updateNicknameProfile(nickname) {
  return updateCloudProfile({ nickname });
}
