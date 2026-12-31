export function hyperFramesDevEnv(env, localVite) {
  if (!localVite || env.NODE_ENV === 'production' || (env.JUGGLEWORK_DEV_MODE ?? '1') !== '1' ||
      (env.JUGGLEWORK_HYPERFRAMES_DEV_GENERATION ?? '1') !== '1' || env.JUGGLEWORK_HYPERFRAMES_DEV_CANARY === '1' ||
      env.JUGGLEWORK_HYPERFRAMES_CANARY === '1') return { JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '0' };
  return { JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '1', JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: '0' };
}
