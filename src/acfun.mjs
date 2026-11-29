export const acfunEnabled = config => config.batches?.some(batch => Array.isArray(batch) && batch.includes('acfun')) === true;
export const acfunUpgrade = 'A站：请升级麦田发布助手，当前版本不支持 acfun';

export function acfunLinkState(result, cutoff) {
  if (!result) return null;
  if (result.status === '已发布') {
    const ts = result.matchedAt ?? result.time;
    return Number.isFinite(ts) && ts >= Date.parse(cutoff) && /^https:\/\/www\.acfun\.cn\/v\/ac\d+$/.test(result.url)
      ? { state:'published', url:result.url } : null;
  }
  const state = ({'审核中':'reviewing', '已退回':'failed', '定时发布':'scheduled'})[result.status];
  return typeof state === 'string' ? {state} : null;
}
