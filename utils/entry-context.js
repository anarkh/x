function readLaunchScene() {
  const readers = ['getEnterOptionsSync', 'getLaunchOptionsSync'];
  for (const name of readers) {
    try {
      if (typeof wx[name] === 'function') {
        const options = wx[name]();
        const scene = Number(options && options.scene);
        if (Number.isFinite(scene)) {
          return scene;
        }
      }
    } catch (error) {
      // A missing launch context is non-fatal; query parameters still identify
      // ordinary friend/timeline share entries.
    }
  }
  return 0;
}

export function buildEntryContext(query = {}) {
  const queryScene = Number(query.scene);
  const launchScene = readLaunchScene();
  const scene = Number.isFinite(queryScene) && queryScene > 0 ? queryScene : launchScene;
  const timelineSinglePage = scene === 1154;
  const shared = query.from === 'share'
    || query.source === 'timeline'
    || query.shareChannel === 'timeline'
    || timelineSinglePage;
  return {
    scene,
    shared,
    publicShare: Boolean(query.id && shared),
    timelineSinglePage,
    readOnly: timelineSinglePage
  };
}

export function shouldUsePublicShareRead(entryContext = {}, hasConsent = false) {
  return Boolean(
    entryContext.publicShare
    && (entryContext.timelineSinglePage || !hasConsent)
  );
}

export function canFallbackToPublicShareRead(entryContext = {}, errorCode = '') {
  return Boolean(
    entryContext.publicShare
    && ['CONSENT_REQUIRED', 'CONSENT_SYNC_FAILED', 'ACCOUNT_BLOCKED'].includes(errorCode)
  );
}
