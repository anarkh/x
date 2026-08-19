export function isDevToolsLikeProcess(line) {
  return /(wechatwebdevtools|wechatdevtools|WeChatWebDevTools|微信开发者工具|nwjs|wechat)/i.test(String(line || ''));
}

export function parseLsofListenerOutput(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rows = lines.length > 0 && /^COMMAND\b/i.test(lines[0]) ? lines.slice(1) : lines;
  const devtoolsLikeRows = rows.filter(isDevToolsLikeProcess);

  return {
    listenerCount: rows.length,
    devtoolsLikeListenerCount: devtoolsLikeRows.length
  };
}

export function confirmServicePortOwner({ lsof, idePort }) {
  if (lsof.available) {
    return {
      ok: lsof.devtoolsLikeListenerCount > 0,
      source: 'lsof',
      detail: lsof.detail
    };
  }

  return {
    ok: idePort.devtoolsLikeCount > 0,
    source: 'process-fallback',
    detail: idePort.devtoolsLikeCount > 0
      ? `${idePort.devtoolsLikeCount} DevTools-like process declaration(s)`
      : 'lsof unavailable and no DevTools-like ide-http-port declaration'
  };
}

export function buildAccessBlockers({ project, cli, port, owner }) {
  const blockers = [];

  if (!project.ok) {
    blockers.push('project path is not a readable WeChat mini program project');
  }

  if (!cli.ok) {
    blockers.push('WeChat DevTools CLI is unavailable');
  }

  if (!port.ok) {
    blockers.push('requested DevTools service port is not listening');
  }

  if (!owner.ok) {
    blockers.push('requested service port is not confirmed as a WeChat DevTools listener');
  }

  return blockers;
}

export const verificationScopeLines = [
  'scope: service-port access preflight only',
  'UI journey: not run by this command / unverified',
  'real-device journey: unverified'
];
