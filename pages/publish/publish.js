import config from '../../utils/config.js';
import { getCurrentUser } from '../../utils/auth.js';
import {
  createPost,
  preparePostImageUpload,
  uploadPreparedLocalFile
} from '../../utils/store.js';
import { syncTabBar } from '../../utils/tab-bar.js';
import {
  ensureLocationConsent,
  ensureAgreementConsent,
  hasLegalConsents
} from '../../utils/privacy.js';
import { buildPublishState } from './publish-state.js';
import { idempotentSubmission } from '../../utils/idempotency.js';

const MAX_IMAGE_COUNT = 4;
const MAX_IMAGE_SIZE_BYTES = 1024 * 1024;
const MAX_IMAGE_SIZE_TEXT = '1MB';
const MAX_IMAGE_SHORT_EDGE = 750;
const MAX_IMAGE_LONG_EDGE = 1334;
const IMAGE_COMPRESS_QUALITY = 70;
const IMAGE_UPLOAD_TIMEOUT_MS = 30000;
const IMAGE_UPLOAD_MAX_ATTEMPTS = 3;
const IMAGE_UPLOAD_RETRY_BASE_MS = 800;
const ALLOWED_IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png'];
const CLOUD_FILE_ID_PREFIX = 'cloud://';
const CUSTOM_EXPIRY_VALUE = 'custom';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CUSTOM_EXPIRY_MIN_OFFSET_MS = 30 * 60 * 1000;
const LOCATION_IDLE_SUMMARY = '发布前确认一次当前位置，附近的人会按这个位置看到任务。';
const LOCATION_LOCATING_SUMMARY = '正在确认当前位置，请停留在当前页面。';
const LOCATION_READY_SUMMARY = '已确认当前位置，需要更换时可重新确认。';
const LOCATION_FAILED_SUMMARY = '还没拿到当前位置，请检查微信定位授权，或点重试定位。';
const DEFAULT_EXPIRY_INDEX = Math.max(
  config.expiryOptions.findIndex((option) => option.type === 'long_term'),
  0
);
const DEFAULT_EXPIRY_OPTION = config.expiryOptions[DEFAULT_EXPIRY_INDEX];

function defaultForm() {
  return {
    title: '',
    body: '',
    category: config.categories[0].value,
    intent: '',
    placeName: '',
    expiryHours: DEFAULT_EXPIRY_OPTION.value,
    expiresAt: 0,
    expiryType: DEFAULT_EXPIRY_OPTION.type || ''
  };
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatDateValue(timestamp) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatTimeValue(timestamp) {
  const date = new Date(timestamp);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatCustomExpiryText(timestamp) {
  const date = new Date(timestamp);
  return `截止 ${date.getMonth() + 1}月${date.getDate()}日 ${formatTimeValue(timestamp)}`;
}

function defaultCustomExpiryTimestamp(now = Date.now()) {
  return now + DAY_MS;
}

function customExpiryError(timestamp, now = Date.now()) {
  if (!Number.isFinite(timestamp) || timestamp < now + CUSTOM_EXPIRY_MIN_OFFSET_MS) {
    return '自定义时间需至少晚于当前30分钟';
  }
  return '';
}

function customExpiryBounds(now = Date.now()) {
  return {
    customExpiryStartDate: formatDateValue(now)
  };
}

function buildCustomExpiryState(timestamp = defaultCustomExpiryTimestamp()) {
  const safeTimestamp = Number.isFinite(Number(timestamp))
    ? Number(timestamp)
    : defaultCustomExpiryTimestamp();
  return {
    customExpiryTimestamp: safeTimestamp,
    customExpiryDate: formatDateValue(safeTimestamp),
    customExpiryTime: formatTimeValue(safeTimestamp),
    customExpiryText: formatCustomExpiryText(safeTimestamp),
    customExpiryError: customExpiryError(safeTimestamp),
    ...customExpiryBounds()
  };
}

function parseCustomExpiryTimestamp(dateValue, timeValue) {
  const dateMatch = String(dateValue || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = String(timeValue || '').match(/^(\d{2}):(\d{2})$/);
  if (!dateMatch || !timeMatch) {
    return 0;
  }
  const [, year, month, day] = dateMatch.map(Number);
  const [, hour, minute] = timeMatch.map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function shouldUseCloudStorage() {
  return Boolean(
    config.cloud
    && config.cloud.enabled
    && config.cloud.envId
    && wx.cloud
    && hasLegalConsents()
  );
}

function publishError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function fileExtension(path) {
  const match = String(path || '').match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
  return match ? match[1].toLowerCase() : '';
}

function isAllowedImageExtension(ext) {
  return ALLOWED_IMAGE_EXTENSIONS.indexOf(String(ext || '').toLowerCase()) >= 0;
}

function isCloudFileId(path) {
  return String(path || '').indexOf(CLOUD_FILE_ID_PREFIX) === 0;
}

function getFileInfo(path) {
  return new Promise((resolve) => {
    if (!wx.getFileInfo) {
      resolve({ size: 0 });
      return;
    }
    wx.getFileInfo({
      filePath: path,
      success: (result) => resolve({ size: Number(result.size) || 0 }),
      fail: () => resolve({ size: 0 })
    });
  });
}

function getImageDimensions(path) {
  return new Promise((resolve) => {
    if (!wx.getImageInfo) {
      resolve({ width: 0, height: 0, type: '' });
      return;
    }
    wx.getImageInfo({
      src: path,
      success: (result) => resolve({
        width: Number(result.width) || 0,
        height: Number(result.height) || 0,
        type: String(result.type || '').toLowerCase()
      }),
      fail: () => resolve({ width: 0, height: 0, type: '' })
    });
  });
}

function isAllowedImageDimensions(width, height) {
  if (!width || !height) {
    return false;
  }
  const shortEdge = Math.min(width, height);
  const longEdge = Math.max(width, height);
  return shortEdge <= MAX_IMAGE_SHORT_EDGE && longEdge <= MAX_IMAGE_LONG_EDGE;
}

function compressImage(path) {
  return new Promise((resolve) => {
    if (!wx.compressImage) {
      resolve(path);
      return;
    }
    const options = {
      src: path,
      quality: IMAGE_COMPRESS_QUALITY,
      success: (result) => resolve(result.tempFilePath || path),
      fail: () => resolve(path)
    };
    const supportsDimensionCompression = wx.canIUse
      && wx.canIUse('compressImage.object.compressedWidth')
      && wx.canIUse('compressImage.object.compressedHeight');
    if (supportsDimensionCompression) {
      options.compressedWidth = MAX_IMAGE_SHORT_EDGE;
      options.compressedHeight = MAX_IMAGE_LONG_EDGE;
    }
    wx.compressImage(options);
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function uploadPreparedFileOnce(path, uploadId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      const error = publishError('IMAGE_UPLOAD_TIMEOUT', '图片上传超时，请使用原图片重试');
      error.commitStatus = 'unknown';
      reject(error);
    }, IMAGE_UPLOAD_TIMEOUT_MS);
    uploadPreparedLocalFile(uploadId, path)
      .then((fileId) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(fileId);
      })
      .catch((error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
  });
}

async function uploadPreparedFile(path, uploadId) {
  let lastError = null;
  for (let attempt = 1; attempt <= IMAGE_UPLOAD_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await uploadPreparedFileOnce(path, uploadId);
    } catch (error) {
      lastError = error;
      // Definite server rejections (type, dimensions, content safety, etc.)
      // must not be retried. Unknown transport outcomes reuse the same prepared
      // upload session, allowing the backend to return the first committed file.
      if (error && error.commitStatus === 'unknown' && attempt < IMAGE_UPLOAD_MAX_ATTEMPTS) {
        await delay(IMAGE_UPLOAD_RETRY_BASE_MS * attempt);
        continue;
      }
      throw error;
    }
  }
  throw lastError || new Error('IMAGE_UPLOAD_FAILED');
}

function getCurrentLocation() {
  return new Promise((resolve, reject) => {
    wx.getLocation({
      type: 'gcj02',
      success: (location) => {
        resolve({
          latitude: Number(location.latitude.toFixed(6)),
          longitude: Number(location.longitude.toFixed(6))
        });
      },
      fail: reject
    });
  });
}

Page({
  data: {
    appInfo: config.appInfo,
    categories: config.categories,
    expiryOptions: config.expiryOptions,
    lostFoundIntents: config.lostFoundIntents,
    activeGuide: config.publishGuides[config.categories[0].value],
    categoryIndex: 0,
    expiryIndex: DEFAULT_EXPIRY_INDEX,
    isCustomExpiry: false,
    ...buildCustomExpiryState(),
    intentIndex: -1,
    isGuest: true,
    submitting: false,
    maxImageCount: MAX_IMAGE_COUNT,
    maxImageSizeText: MAX_IMAGE_SIZE_TEXT,
    canAddImage: true,
    imageItems: [],
    locationStatus: 'idle',
    locationSummary: LOCATION_IDLE_SUMMARY,
    draftLocation: null,
    form: defaultForm(),
    readiness: buildPublishState({
      form: defaultForm(),
      isGuest: true,
      hasLocation: false,
      locationStatus: 'idle'
    })
  },

  onShow() {
    syncTabBar(this, '/pages/publish/publish');
    const isGuest = getCurrentUser().isGuest;
    this.setData({
      isGuest,
      readiness: this.buildReadiness({ isGuest })
    });
  },

  buildReadiness(overrides = {}) {
    const has = (key) => Object.prototype.hasOwnProperty.call(overrides, key);
    const form = has('form') ? overrides.form : this.data.form;
    const imageItems = has('imageItems') ? overrides.imageItems : this.data.imageItems;
    const draftLocation = has('draftLocation') ? overrides.draftLocation : this.data.draftLocation;
    const locationStatus = has('locationStatus') ? overrides.locationStatus : this.data.locationStatus;
    const isGuest = has('isGuest') ? overrides.isGuest : this.data.isGuest;
    const submitting = has('submitting') ? overrides.submitting : this.data.submitting;
    return buildPublishState({
      form,
      isGuest,
      hasLocation: Boolean(draftLocation),
      locationStatus,
      imageCount: imageItems.length,
      submitting
    });
  },

  setPublishData(patch = {}) {
    this.setData({
      ...patch,
      readiness: this.buildReadiness(patch)
    });
  },

  promptLogin() {
    wx.showModal({
      title: '登录后发布',
      content: '发布任务需要先登录，系统会记录发布者，方便你后续管理和关闭任务。',
      confirmText: '去登录',
      cancelText: '稍后',
      success: (result) => {
        if (result.confirm) {
          wx.switchTab({ url: '/pages/me/me' });
        }
      }
    });
  },

  onInput(event) {
    const field = event.currentTarget.dataset.field;
    const form = {
      ...this.data.form,
      [field]: event.detail.value
    };
    this.setPublishData({ form });
  },

  resetForm() {
    this.publishSubmission = null;
    const form = defaultForm();
    this.setPublishData({
      activeGuide: config.publishGuides[config.categories[0].value],
      categoryIndex: 0,
      expiryIndex: DEFAULT_EXPIRY_INDEX,
      isCustomExpiry: false,
      ...buildCustomExpiryState(),
      intentIndex: -1,
      imageItems: [],
      canAddImage: true,
      locationStatus: 'idle',
      locationSummary: LOCATION_IDLE_SUMMARY,
      draftLocation: null,
      form
    });
  },

  chooseImages() {
    const remaining = MAX_IMAGE_COUNT - this.data.imageItems.length;
    if (remaining <= 0) {
      wx.showToast({ title: `最多上传${MAX_IMAGE_COUNT}张`, icon: 'none' });
      return;
    }

    const success = async (files) => {
      const normalizedFiles = await Promise.all(files.slice(0, remaining).map(async (file) => {
        const sourcePath = typeof file === 'string' ? file : file.tempFilePath || file.path || '';
        const path = await compressImage(sourcePath);
        const [info, dimensions] = await Promise.all([
          getFileInfo(path),
          getImageDimensions(path)
        ]);
        const fallbackSize = typeof file === 'string' ? 0 : Number(file.size) || 0;
        return {
          path,
          ext: fileExtension(path) || dimensions.type,
          size: info.size || fallbackSize,
          width: dimensions.width,
          height: dimensions.height
        };
      }));
      const acceptedFiles = normalizedFiles.filter((file) => (
        file.path
        && isAllowedImageExtension(file.ext)
        && (!file.size || file.size <= MAX_IMAGE_SIZE_BYTES)
        && isAllowedImageDimensions(file.width, file.height)
      ));
      if (acceptedFiles.length < normalizedFiles.length) {
        wx.showToast({ title: `图片需小于${MAX_IMAGE_SIZE_TEXT}且尺寸不超过750×1334`, icon: 'none' });
      }
      const nextItems = acceptedFiles.map((file) => ({
        path: file.path,
        ext: file.ext,
        size: file.size,
        width: file.width,
        height: file.height,
        storedPath: '',
        status: 'local',
        uploadId: '',
        uploadRequestId: ''
      }));
      const imageItems = [...this.data.imageItems, ...nextItems].slice(0, MAX_IMAGE_COUNT);
      this.setPublishData({
        imageItems,
        canAddImage: imageItems.length < MAX_IMAGE_COUNT
      });
    };

    if (wx.chooseMedia) {
      wx.chooseMedia({
        count: remaining,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
        success: (result) => {
          success(result.tempFiles || []);
        }
      });
      return;
    }

    wx.chooseImage({
      count: remaining,
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (result) => {
        success(result.tempFilePaths || []);
      }
    });
  },

  removeImage(event) {
    const index = Number(event.currentTarget.dataset.index);
    const imageItems = this.data.imageItems.filter((_, itemIndex) => itemIndex !== index);
    this.setPublishData({
      imageItems,
      canAddImage: imageItems.length < MAX_IMAGE_COUNT
    });
  },

  previewImage(event) {
    const index = Number(event.currentTarget.dataset.index);
    const urls = this.data.imageItems.map((item) => item.storedPath || item.path);
    wx.previewImage({
      current: urls[index],
      urls
    });
  },

  resetUploadedImages(requestId) {
    if (!requestId) {
      return;
    }
    const imageItems = this.data.imageItems.map((item) => (
      item.uploadRequestId === requestId
        ? {
            ...item,
            storedPath: '',
            status: 'local',
            uploadId: '',
            uploadRequestId: ''
          }
        : item
    ));
    this.setPublishData({ imageItems });
  },

  async persistImages(requestId) {
    if (!this.data.imageItems.length) {
      return { imageUrls: [], imageUploads: [] };
    }
    if (!shouldUseCloudStorage()) {
      throw publishError('CLOUD_STORAGE_REQUIRED', '图片需要云端存储');
    }

    // Editing the payload creates a new request id. Any object prepared for the
    // previous payload becomes a retention-managed orphan; never ask the
    // READONLY client storage surface to delete it.
    let imageItems = this.data.imageItems.map((item) => (
      item.uploadRequestId && item.uploadRequestId !== requestId
        ? {
            ...item,
            storedPath: '',
            status: 'local',
            uploadId: '',
            uploadRequestId: ''
          }
        : { ...item }
    ));
    this.setPublishData({ imageItems });
    try {
      for (let index = 0; index < imageItems.length; index += 1) {
        let item = imageItems[index];
        if (
          isCloudFileId(item.storedPath)
          && item.uploadId
          && item.uploadRequestId === requestId
        ) {
          continue;
        }
        if (item.size && item.size > MAX_IMAGE_SIZE_BYTES) {
          throw publishError('IMAGE_TOO_LARGE', `图片需小于${MAX_IMAGE_SIZE_TEXT}`);
        }
        if (!isAllowedImageDimensions(item.width, item.height)) {
          throw publishError('IMAGE_DIMENSIONS_UNSUPPORTED', '图片尺寸需不超过750×1334');
        }
        const ext = item.ext || fileExtension(item.path);
        if (!isAllowedImageExtension(ext)) {
          throw publishError('IMAGE_TYPE_UNSUPPORTED', '仅支持 jpg、jpeg、png 图片');
        }
        const prepared = item.uploadId && item.uploadRequestId === requestId
          ? { uploadId: item.uploadId }
          : await preparePostImageUpload(ext, index, requestId);
        if (!prepared || !prepared.uploadId) {
          throw publishError('CLOUD_STORAGE_REQUIRED', '图片需要云端存储');
        }
        item = {
          ...item,
          storedPath: '',
          uploadId: prepared.uploadId,
          uploadRequestId: requestId,
          status: 'prepared'
        };
        imageItems[index] = item;
        this.setPublishData({ imageItems: imageItems.map((current) => ({ ...current })) });
        let storedPath = '';
        try {
          storedPath = await uploadPreparedFile(item.path, prepared.uploadId);
        } catch (error) {
          if (error && error.commitStatus === 'unknown') {
            throw error;
          }
          if (error && error.code) {
            throw error;
          }
          throw publishError('IMAGE_UPLOAD_FAILED', '图片上传失败，请稍后再试');
        }
        if (!isCloudFileId(storedPath)) {
          const error = publishError('IMAGE_UPLOAD_FAILED', '图片上传结果无法确认，请重试');
          error.commitStatus = 'unknown';
          throw error;
        }
        item = {
          ...item,
          storedPath,
          uploadId: prepared.uploadId,
          uploadRequestId: requestId,
          status: 'cloud'
        };
        imageItems[index] = item;
        this.setPublishData({ imageItems: imageItems.map((current) => ({ ...current })) });
      }
    } catch (error) {
      if (!error || error.commitStatus !== 'unknown') {
        imageItems = imageItems.map((item) => (
          item.uploadRequestId === requestId
            ? {
                ...item,
                storedPath: '',
                status: 'local',
                uploadId: '',
                uploadRequestId: ''
              }
            : item
        ));
        this.setPublishData({ imageItems });
      }
      throw error;
    }
    this.setPublishData({
      imageItems,
      canAddImage: imageItems.length < MAX_IMAGE_COUNT
    });
    return {
      imageUrls: imageItems.map((item) => item.storedPath),
      imageUploads: imageItems.map((item) => ({
        fileId: item.storedPath,
        uploadId: item.uploadId
      }))
    };
  },

  onCategoryChange(event) {
    const index = Number(event.detail.value);
    this.applyCategoryIndex(index);
  },

  onCategoryTap(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.applyCategoryIndex(index);
  },

  applyCategoryIndex(index) {
    const category = this.data.categories[index].value;
    const form = {
      ...this.data.form,
      category,
      intent: ''
    };
    this.setPublishData({
      categoryIndex: index,
      activeGuide: config.publishGuides[category],
      intentIndex: -1,
      form
    });
  },

  onIntentChange(event) {
    const index = Number(event.currentTarget.dataset.index);
    const form = {
      ...this.data.form,
      intent: this.data.lostFoundIntents[index].value
    };
    this.setPublishData({
      intentIndex: index,
      form
    });
  },

  onExpiryChange(event) {
    const index = Number(event.detail.value);
    this.applyExpiryIndex(index);
  },

  onExpiryTap(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.applyExpiryIndex(index);
  },

  applyExpiryIndex(index) {
    const option = this.data.expiryOptions[index];
    const isCustomExpiry = option.value === CUSTOM_EXPIRY_VALUE;
    const customState = buildCustomExpiryState(this.data.customExpiryTimestamp);
    const form = {
      ...this.data.form,
      expiryHours: isCustomExpiry ? 0 : option.value,
      expiryType: option.type === 'long_term' ? 'long_term' : '',
      // Custom expiry stores an exact deadline; presets keep the old hour-based path.
      expiresAt: isCustomExpiry && !customState.customExpiryError
        ? customState.customExpiryTimestamp
        : 0
    };
    this.setPublishData({
      expiryIndex: index,
      isCustomExpiry,
      ...customState,
      form
    });
  },

  applyCustomExpiry(timestamp) {
    const customState = buildCustomExpiryState(timestamp);
    const form = {
      ...this.data.form,
      expiryHours: 0,
      expiryType: '',
      expiresAt: customState.customExpiryError ? 0 : customState.customExpiryTimestamp
    };
    this.setPublishData({
      ...customState,
      form
    });
    if (customState.customExpiryError) {
      wx.showToast({ title: customState.customExpiryError, icon: 'none' });
    }
  },

  onCustomExpiryDateChange(event) {
    const timestamp = parseCustomExpiryTimestamp(event.detail.value, this.data.customExpiryTime);
    this.applyCustomExpiry(timestamp);
  },

  onCustomExpiryTimeChange(event) {
    const timestamp = parseCustomExpiryTimestamp(this.data.customExpiryDate, event.detail.value);
    this.applyCustomExpiry(timestamp);
  },

  async confirmLocation() {
    if (this.data.locationStatus === 'locating') {
      return null;
    }
    const consented = await ensureLocationConsent();
    if (!consented) {
      wx.showToast({ title: '未同意定位；浏览不受影响，发布需要当前位置', icon: 'none' });
      return null;
    }
    this.setPublishData({
      locationStatus: 'locating',
      locationSummary: LOCATION_LOCATING_SUMMARY
    });
    try {
      const location = await getCurrentLocation();
      this.setPublishData({
        locationStatus: 'ready',
        locationSummary: LOCATION_READY_SUMMARY,
        draftLocation: location
      });
      wx.showToast({ title: '位置已确认', icon: 'success' });
      return location;
    } catch (error) {
      console.warn('[publish] failed to confirm location', error);
      this.setPublishData({
        locationStatus: 'failed',
        locationSummary: LOCATION_FAILED_SUMMARY,
        draftLocation: null
      });
      wx.showToast({ title: '无法获取当前位置', icon: 'none' });
      return null;
    }
  },

  async submit() {
    const form = this.data.form;
    if (this.data.submitting) {
      return;
    }
    if (getCurrentUser().isGuest) {
      this.setPublishData({ isGuest: true });
      this.promptLogin();
      return;
    }
    const agreed = await ensureAgreementConsent();
    if (!agreed) {
      return;
    }
    const readiness = this.data.readiness;
    if (readiness.primaryAction === 'confirmLocation') {
      await this.confirmLocation();
      return;
    }
    if (readiness.actionDisabled || readiness.primaryAction !== 'publish') {
      wx.showToast({ title: readiness.title, icon: 'none' });
      return;
    }
    if (!this.data.draftLocation) {
      wx.showToast({ title: '请先确认当前位置', icon: 'none' });
      return;
    }

    this.setPublishData({ submitting: true });
    const submissionPayload = {
      ...form,
      ...this.data.draftLocation,
      images: this.data.imageItems.map((item) => ({
        path: item.path,
        ext: item.ext,
        size: item.size,
        width: item.width,
        height: item.height
      }))
    };
    this.publishSubmission = idempotentSubmission(
      this.publishSubmission,
      submissionPayload,
      'post'
    );
    let imageUrls = [];
    let postCreated = false;
    let createAttempted = false;
    try {
      const uploads = await this.persistImages(this.publishSubmission.requestId);
      imageUrls = uploads.imageUrls;
      createAttempted = true;
      const post = await createPost({
        ...form,
        imageUploads: uploads.imageUploads,
        requireCloud: imageUrls.length > 0,
        ...this.data.draftLocation
      }, this.publishSubmission);
      postCreated = true;
      this.publishSubmission = null;
      wx.showToast({ title: '已发布', icon: 'success' });
      this.resetForm();
      setTimeout(() => {
        wx.navigateTo({ url: `/pages/detail/detail?id=${post.id}&from=publish` });
      }, 400);
    } catch (error) {
      const responseUnknown = Boolean(error && error.commitStatus === 'unknown');
      if (imageUrls.length && !postCreated && !responseUnknown) {
        // Cloud Storage is intentionally READONLY to the client. A definitely
        // rejected create clears only the local reference; the short-lived
        // upload session and any orphan object are cleaned by dataRetentionV2.
        this.resetUploadedImages(this.publishSubmission && this.publishSubmission.requestId);
      }
      if (error && error.code === 'AUTH_REQUIRED') {
        this.setPublishData({ isGuest: true });
        this.promptLogin();
        return;
      }
      if (error && error.code === 'CONTENT_SECURITY') {
        wx.showToast({ title: '内容包含不当信息，请修改后重试', icon: 'none' });
        return;
      }
      if (error && error.code === 'CONTENT_SECURITY_UNAVAILABLE') {
        wx.showToast({ title: '内容审核暂不可用，请稍后再试', icon: 'none' });
        return;
      }
      if (error && error.code === 'RATE_LIMITED') {
        wx.showToast({ title: '发布过于频繁，请稍后重试', icon: 'none' });
        return;
      }
      if (error && error.code === 'IDEMPOTENCY_CONFLICT') {
        this.publishSubmission = null;
        wx.showToast({ title: '内容已变化，请重新提交', icon: 'none' });
        return;
      }
      console.warn('[publish] failed to submit post', error);
      const message = error && (error.errMsg || error.message || '');
      const imageErrorCodes = ['CLOUD_STORAGE_REQUIRED', 'IMAGE_TOO_LARGE', 'IMAGE_DIMENSIONS_UNSUPPORTED', 'IMAGE_TYPE_UNSUPPORTED', 'IMAGE_UPLOAD_FAILED', 'CLOUD_REQUIRED'];
      const title = responseUnknown
        ? (createAttempted
            ? '发布结果不确定，请直接重试；已上传图片会保留'
            : '上传结果不确定，请直接重试；请勿更换图片')
        : imageErrorCodes.indexOf(error && error.code) >= 0
        ? (message || '图片上传失败，请稍后再试')
        : (message.indexOf('getLocation') >= 0 ? '无法获取当前位置' : '发布失败，请稍后再试');
      wx.showToast({ title, icon: 'none' });
    } finally {
      this.setPublishData({ submitting: false });
    }
  }
});
