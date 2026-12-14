const { firstUsable } = require('./app-routes');
const { preserveHongguoId } = require('./hongguo-id');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('node:url');
const { normalizeDownloadQuality } = require('./download-quality');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');
const { seasonMetadata } = require('./season-groups');

const API = "https://api5-normal-sinfonlineb.fqnovel.com";
const UA = "com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)";
const VIDEO_REFERER = "https://novelquickapp.com/";

// 官网地址用于识别分享链接。红果分集目录和片源均由 App 接口提供。
const SITE_ORIGIN = "https://hongguoduanju.com";
const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const WEB_REFERER = SITE_ORIGIN + "/";
const COMMON_QUERY = {
  ...Object.fromEntries([
    ['klink_egdi', process.env.HONGGUO_KLINK_EGDI],
    ['iid', process.env.HONGGUO_IID],
    ['device_id', process.env.HONGGUO_DEVICE_ID],
    ['cdid', process.env.HONGGUO_CDID],
  ].filter(([, value]) => value)),
  ac: "wifi",
  channel: "oppo_8662_64",
  aid: "8662",
  app_name: "novelread",
  version_code: "71532",
  version_name: "7.1.5.32",
  device_platform: "android",
  os: "android",
  ssmix: "a",
  device_type: "SM-N9860",
  device_brand: "Samsung",
  language: "zh",
  os_api: "28",
  os_version: "9",
  manifest_version_code: "71532",
  resolution: "900*1600",
  dpi: "320",
  update_version_code: "71532",
  host_abi: "arm64-v8a",
  dragon_device_type: "pad",
  pv_player: "71532",
  compliance_status: "0",
  need_personal_recommend: "1",
  player_so_load: "1",
  is_android_pad_screen: "0",
  rom_version: "PQ3A.190705.10241111+release-keys",
};

const HEADERS = {
  "User-Agent": UA,
  "Accept-Encoding": "gzip",
  "Accept": "application/json; charset=utf-8,application/x-protobuf",
  "Content-Type": "application/json; charset=utf-8",
  "Host": "api5-normal-sinfonlineb.fqnovel.com",
};

const DETAIL_BIZ_PARAM = {
  detail_page_version: 0,
  disable_digg_stat: false,
  image_shrink_datas_str: "W3siaW1hZ2VfdHlwZSI6MywiaW1hZ2Vfd2lkdGgiOjkwMCwic2hyaW5rX3R5cGUiOjN9LHsiaW1hZ2VfdHlwZSI6NCwiaW1hZ2Vfd2lkdGgiOjcyLCJzaHJpbmtfdHlwZSI6NH1d\n",
  need_all_video_definition: false,
  need_mp4_align: false,
  screen_width_px: "900",
  source: 7,
  use_os_player: false,
  use_server_dns: false,
};

const MODEL_BIZ_PARAM = {
  detail_page_version: 0,
  device_level: 3,
  disable_digg_stat: false,
  need_all_video_definition: true,
  need_mp4_align: false,
  use_os_player: false,
  use_server_dns: false,
  video_platform: 1024,
};

/**
 * API 调用封装
 */
async function apiCall(apiPath, body, retries = 3, timeout = 25000, deadline = 0, abortSignal) {
  const q = { ...COMMON_QUERY, _rticket: Date.now().toString() };
  for (let i = 0; i < retries; i++) {
    const remaining = deadline ? deadline - Date.now() : timeout;
    if (remaining <= 0) throw new Error('请求超时');
    const signal = {}; // 供错误信息回溯（HTTP 状态 / 字节数 / CDN logid）
    try {
      const res = await axios.post(API + apiPath, body, {
        params: q, signal: abortSignal,
        headers: HEADERS,
        timeout: Math.min(timeout, remaining),
        // 200 + 空 body 时 axios 会解析成 ''，这里统一按原始字节处理便于判断
        responseType: 'arraybuffer',
        transformResponse: [(d) => d],
      });
      signal.status = res.status;
      signal.logid = res.headers?.['x-tt-logid'];
      const buf = Buffer.from(res.data || []);
      signal.bytes = buf.length;
      if (res.status !== 200) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (res.headers?.['retry-after']) throw Object.assign(new Error('接口要求稍后重试'), { code: 'RATE_LIMITED' });
      if (buf.length === 0) {
        // 服务端返回 200 但无任何内容：网关在做业务处理前就丢弃了请求
        const err = new Error(
          `接口返回空响应（HTTP 200，0 字节）${signal.logid ? ' logid=' + signal.logid : ''}`
        );
        err.code = 'EMPTY_RESPONSE';
        err.emptyResponse = true;
        err.detail = signal;
        throw err;
      }
      const text = buf.toString('utf8');
      if (!text.trim()) throw Object.assign(new Error('空响应'), { code: 'EMPTY_RESPONSE' });
      try {
        return JSON.parse(text, preserveHongguoId);
      } catch (e) {
        const err = new Error(`响应不是合法 JSON（HTTP 200，${buf.length} 字节）: ${text.slice(0, 100)}`);
        err.detail = signal;
        throw err;
      }
    } catch (err) {
      if (i === retries - 1) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      // A 200 with no body has no transient payload. Retrying the same request
      // only adds latency and misleading status text.
      if (err.emptyResponse) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      const wait = 2000 * (i + 1);
      if (deadline && Date.now() + wait >= deadline) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      await new Promise(r => setTimeout(r, wait));
    }
  }
}

// ===== 官网网页版数据源实现 =====

const responseCache = new Map();
const pendingRequests = new Map();
/** 仅保留短期成功结果；重复点击共享请求，失败后立即允许重试。 */
async function cachedRequest(key, ttl, load, { force = false, maxStale = 0, canUseStale = () => true } = {}) {
  const cached = responseCache.get(key);
  if (!force && cached && cached.expires > Date.now()) return cached.value;
  if (!maxStale || !cached || Date.now() >= cached.expires + maxStale) responseCache.delete(key);
  if (!force && pendingRequests.has(key)) return pendingRequests.get(key);
  const request = Promise.resolve().then(load).then(value => {
    // A forced lookup owns the cache even if an older request finishes later.
    if (pendingRequests.get(key) === request) {
      responseCache.set(key, { value, expires: Date.now() + ttl });
      if (responseCache.size > 128) responseCache.delete(responseCache.keys().next().value);
    }
    return value;
  }, error => {
    if (maxStale && cached && responseCache.get(key) === cached &&
        Date.now() < cached.expires + maxStale && canUseStale(error)) {
      return { ...cached.value, stale: true };
    }
    if (maxStale && responseCache.get(key) === cached && pendingRequests.get(key) === request) {
      responseCache.delete(key);
    }
    throw error;
  }).finally(() => {
    if (pendingRequests.get(key) === request) pendingRequests.delete(key);
  });
  pendingRequests.set(key, request);
  return request;
}

// Give a just-verified original the usual short reuse window even on slow transfers.
function markAppMediaSuccess(candidate) {
  if (candidate?.source !== 'app' || !candidate.url) return;
  for (const cached of responseCache.values()) {
    if (cached.value.vid === candidate.vid && cached.value.url === candidate.url) {
      cached.expires = Date.now() + 30000;
    }
  }
}

function markAppMediaFailure(candidate) {
  if (candidate?.source !== 'app' || !candidate.url) return;
  for (const [key, { value }] of responseCache) {
    if (value.vid === candidate.vid && (value.url === candidate.url ||
        value.variants?.some(item => item.url === candidate.url))) responseCache.delete(key);
  }
}

/** MP4 直链：去掉 HTML 转义并剥掉 Range 头，让 CDN 回整段 */
function normalizeVideoUrl(raw) {
  return String(raw || '')
    .replace(/\\u002F/g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/([?&])Range=[^&]*/gi, '$1')
    .replace(/[?&]$/, '');
}

function shareHttpUrl(value, base) {
  // Validate before Axios or URL parsing: network timeouts cannot stop synchronous data: parsing.
  if (typeof value !== 'string' || value.length > 4096 || /[\s\\]/.test(value)) {
    throw new Error('分享链接无效或过长');
  }
  let url;
  try { url = new URL(value, base); }
  catch (_) { throw new Error('请输入有效的 HTTP 或 HTTPS 分享链接'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 4096) {
    throw new Error('仅支持不含账号密码的 HTTP 或 HTTPS 分享链接');
  }
  if (!isPublicMediaUrl(url.href)) throw new Error('分享链接必须指向公网 HTTP 或 HTTPS 地址');
  return url.href;
}

/** 直接从分享 URL 里取剧集编号；取到就不需要再发网络请求。 */
function seriesIdFromShareUrl(value) {
  let url;
  try { url = new URL(value); } catch (_) { return ''; }
  const direct = url.searchParams.get('video_series_id') || url.searchParams.get('series_id');
  if (/^\d{1,30}$/.test(direct || '')) return direct;
  const player = url.pathname.match(/^\/player\/(\d{1,30})(?:\/|$)/);
  if (player) return player[1];
  const scheme = url.searchParams.get('schemeParams');
  if (scheme) {
    try {
      const raw = decodeURIComponent(scheme);
      const match = raw.match(/"video_id"\s*:\s*"(\d{1,30})"/);
      if (match) return match[1];
    } catch (_) { /* 可选参数损坏时继续走页面解析 */ }
  }
  return '';
}

async function resolveSeriesId(shareUrl) {
  if (typeof shareUrl !== 'string' || shareUrl.length > 8192) throw new Error('分享内容无效或过长');
  const trimmed = shareUrl.trim();
  if (trimmed.startsWith('custom:')) {
    if (!/^custom:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}:\d{1,30}$/i.test(trimmed)) throw new Error('自定义剧集编号无效');
    require('./custom-source').assertEnabled(trimmed);
    return trimmed.toLowerCase();
  }
  if (/^\d{1,30}$/.test(trimmed)) return trimmed;
  const linkPattern = /https?:\/\/[^\s<>"'，。！？；、【】（）]+/gi;
  // An explicit ID outside URLs is local input; attached links need not be visited or validated.
  const textId = trimmed.replace(linkPattern, ' ').match(/(?:^|[^A-Za-z0-9_])(?:video_)?series_id["']?\s*[:=]\s*["']?(\d{1,30})(?![A-Za-z0-9_])/i)?.[1];
  if (textId) return textId;
  const link = trimmed.match(linkPattern)?.[0];
  let finalUrl = link ? shareHttpUrl(link.replace(/[),.;!]+$/, '')) : '';
  // Decode URL values separately so encoded digits cannot be truncated by the text matcher.
  const initialId = finalUrl ? seriesIdFromShareUrl(finalUrl) : '';
  if (initialId) return initialId;
  if (!finalUrl) throw new Error('请输入有效的 HTTP 或 HTTPS 分享链接，或剧集 ID');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let bodyText;
  try {
    for (let redirects = 0; ; redirects++) {
      const res = await axios.get(finalUrl, {
        ...webMediaRequestOptions(finalUrl),
        headers: { 'User-Agent': WEB_UA },
        adapter: 'http',
        timeout: 25000,
        signal: controller.signal,
        responseType: 'text',
        transformResponse: [(data) => data],
        maxContentLength: 2 * 1024 * 1024,
        maxBodyLength: 1024,
        // Follow manually so every Location is bounded and validated before Axios sees it.
        maxRedirects: 0,
        validateStatus: (status) => (status >= 200 && status < 300) || [301, 302, 303, 307, 308].includes(status),
      });
      if (res.status >= 300 && res.status < 400) {
        if (redirects >= 5) throw new Error('分享链接跳转次数过多');
        finalUrl = shareHttpUrl(res.headers.location, finalUrl);
        const redirectId = seriesIdFromShareUrl(finalUrl);
        if (redirectId) return redirectId;
        continue;
      }
      bodyText = typeof res.data === 'string' ? res.data : '';
      break;
    }
  } catch (error) {
    const reason = controller.signal.aborted
      ? '分享链接加载超时，请重试'
      : `分享链接加载失败：${error.message || '请检查链接后重试'}`;
    throw new Error(reason);
  } finally { clearTimeout(timer); }

  const urlId = seriesIdFromShareUrl(finalUrl);
  if (urlId) return urlId;
  const match = bodyText.match(/video_series_id=(\d{1,30})(?!\d)/)
    || bodyText.match(/"(?:video_id|series_id)"\s*:\s*"(\d{1,30})"/);
  if (match) return match[1];
  throw new Error('无法从分享链接解析剧集 ID');
}

/**
 * 获取全集剧集列表
 */
async function fetchEpisodeList(seriesId, options = {}) {
  if (String(seriesId).startsWith('custom:')) return require('./custom-source').fetchEpisodeList(seriesId);
  if (String(seriesId).startsWith('hema:')) return require('./hema').fetchEpisodeList(seriesId);
  if (String(seriesId).startsWith('xifan:')) return require('./xifan').fetchEpisodeList(seriesId);
  if (!/^\d{1,30}$/.test(String(seriesId))) throw new Error('剧集编号无效');
  return cachedRequest(`episodes:${seriesId}`, 60000,
    () => fetchEpisodeListFresh(seriesId, { deadline: Number(options.deadline) || 0 }),
    { force: options.force === true, maxStale: 10 * 60 * 1000,
      canUseStale: error => !error.locked && !['ACCESS_DENIED', 'SECURITY_BLOCKED'].includes(error.code) });
}

function episodeId(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return '';
  const id = String(value);
  return /^\d{1,30}$/.test(id) && /[1-9]/.test(id) ? id : '';
}

function expectedEpisodeCount(detail) {
  return Math.max(0, ...[detail.episode_cnt, detail.episode_total_cnt,
    detail.series_episode_info?.episode_cnt, detail.series_episode_info?.episode_total_cnt]
    .map(Number).filter(count => Number.isSafeInteger(count) && count > 0));
}

function parseAppEpisodeDirectory(vd, sid, source) {
  if (!vd || (vd.series_id != null && episodeId(vd.series_id) !== sid)) {
    throw new Error('详情返回的剧集与请求不一致');
  }
  const episodes = (Array.isArray(vd.video_list) ? vd.video_list : []).map((item, index) => {
    const vid = episodeId(item?.vid);
    const vidIndex = Number(item?.vid_index ?? index + 1);
    if (!vid || (item.series_id != null && episodeId(item.series_id) !== sid)) {
      throw new Error('详情分集编号无效或与请求不一致');
    }
    const contentType = [item.content_type, vd.content_type].map(String).find(type => ['1001', '1004'].includes(type));
    return {
      vid, vid_index: vidIndex, title: item.title || '',
      series_id: sid, series_title: vd.series_title || '',
      cover: item.cover_url || item.episode_cover || item.cover || vd.series_cover || vd.cover_url || '',
      content_type: contentType || '1004',
      locked: item.disable_play === true || item.locked === true,
    };
  }).sort((a, b) => a.vid_index - b.vid_index);
  if (!episodes.length || episodes.length < expectedEpisodeCount(vd) ||
      new Set(episodes.map(item => item.vid)).size !== episodes.length ||
      episodes.some((item, index) => item.vid_index !== index + 1)) {
    throw new Error('分集目录不完整或存在重复集');
  }
  return {
    series_id: sid,
    series_title: vd.series_title || '未命名短剧',
    cover: vd.series_cover || vd.cover_url || episodes[0].cover || '',
    description: vd.series_intro || '',
    total: episodes.length,
    episodes,
    ...seasonMetadata(vd),
    source,
  };
}

function checkDirectoryFailure(error) {
  const status = error.status || error.response?.status;
  const code = status === 429 ? 'RATE_LIMITED' : [401, 403].includes(status) ? 'ACCESS_DENIED' : error.code;
  if (error.locked || ['RATE_LIMITED', 'ACCESS_DENIED', 'SECURITY_BLOCKED'].includes(code)) {
    throw Object.assign(new Error('分集目录读取失败：' + sourceFailure('app', error).message), { code, locked: error.locked });
  }
}

async function fetchEpisodeListFresh(seriesId, { deadline = Date.now() + 24000 } = {}) {
  const sid = String(seriesId);
  const limit = deadline || Date.now() + 24000;
  const app = require('./app-source');
  const failures = [];
  const detail = async (signal, budget = 18000) => {
    if (budget === 18000 && require('./playback-device').registrationDelay?.()) budget = 24000;
    const data = await app.fetchAppEpisodeList(sid, { signal, deadline: Math.min(limit, Date.now() + budget) });
    return parseAppEpisodeDirectory(data, sid, 'app');
  };
  const preload = async signal => {
    const response = await apiCall('/novel/player/multi_video_detail/preload/v1', {
      biz_param: DETAIL_BIZ_PARAM, dr_scene: 'preload', series_id: sid,
    }, 1, 4500, limit, signal);
    if (response?.code !== 0) throw Object.assign(new Error('备用接口拒绝请求'), { code: 'BUSINESS_REJECTED' });
    return parseAppEpisodeDirectory(response.data?.[sid]?.video_data, sid, 'app-preload');
  };
  try {
    return await firstUsable([detail, preload], {
      onFailure(error, index) {
        checkDirectoryFailure(error);
        failures[index] = error;
      },
      mayContinue: () => true,
    });
  } catch (error) {
    if (!failures[0] || !failures[1]) throw error;
    const [primary, backup] = failures;
    if (primary.code !== 'DEVICE_REGISTRATION_FAILED' &&
        ['BUSINESS_REJECTED', 'EMPTY_RESPONSE', 'TIMEOUT', 'NETWORK_ERROR'].includes(sourceFailure('app', primary).code) &&
        ['EMPTY_RESPONSE', 'TIMEOUT', 'NETWORK_ERROR'].includes(sourceFailure('app', backup).code) &&
        limit - Date.now() >= 1000) {
      await new Promise(resolve => setTimeout(resolve, 400));
      try { return await detail(undefined, 6000); }
      catch (retry) { checkDirectoryFailure(retry); failures.push(retry); }
    }
    const labels = ['App 详情', 'App 目录备用接口', 'App 目录重试'];
    const reasons = failures.map((item, index) => {
      const message = /不一致|不完整/.test(item.message) ? item.message : sourceFailure('app', item).message;
      return `${labels[index]}（${message}）`;
    });
    throw new Error(`分集目录读取失败：${reasons.join('；')}`);
  }
}

/**
 * 单条视频流的清晰度评分
 * 返回 { defNum, pixels, bitrate }，数值越大越清晰
 */
function streamScore(v) {
  const meta = v.video_meta || {};
  const defStr = String(meta.definition || '');
  let defNum = 0;
  const m = defStr.match(/(\d+)\s*p/i);
  if (m) {
    defNum = parseInt(m[1], 10);
  } else {
    const map = { '4k': 2160, '2k': 1440, 'fhd': 1080, 'fullhd': 1080, 'hd': 720, 'sd': 480, 'ld': 360 };
    defNum = map[defStr.toLowerCase()] || 0;
  }
  const w = parseInt(meta.vwidth, 10) || 0;
  const h = parseInt(meta.vheight, 10) || 0;
  if (w > 0 && h > 0) defNum = Math.min(w, h);
  const bitrate = parseInt(meta.bitrate || meta.real_bitrate, 10) || 0;
  return { defNum, pixels: w * h, bitrate };
}

/**
 * 解析单个 video_model JSON
 * 选流优先级：H.264 兼容性 > 短边分辨率（无尺寸时用标签） > 像素 > 码率
 */
function parseModelVideo(vm) {
  if (typeof vm !== 'string') return [null, null, null];
  let vmj;
  try {
    vmj = JSON.parse(vm);
  } catch (e) {
    return [null, null, null];
  }
  const vl = vmj.video_list || [];
  const rank = (codec) => {
    if (['h264', 'avc', 'avc1'].includes(codec)) return 0;
    if (['h265', 'h265_hvc1', 'hevc', 'hvc1', 'hev1', 'bytevc1'].includes(codec)) return 1;
    return 2;
  };
  // 比较两条流：返回 >0 表示 a 更适合播放
  const cmp = (a, b) => {
    if (a.codecRank !== b.codecRank) return b.codecRank - a.codecRank; // rank 越小越好
    if (a.defNum !== b.defNum) return a.defNum - b.defNum;
    if (a.pixels !== b.pixels) return a.pixels - b.pixels;
    return a.bitrate - b.bitrate;
  };
  let best = null;
  let bestScore = null;
  for (const v of Object.values(vl)) {
    let url;
    for (const raw of [v.main_url, v.backup_url]) {
      try {
        const candidate = new URL(normalizeVideoUrl(raw));
        if (['https:', 'http:'].includes(candidate.protocol) && !candidate.username && !candidate.password) {
          url = candidate.href;
          break;
        }
      } catch (_) {}
    }
    if (!url) continue;
    const codec = String(v.video_meta?.codec_type || '').toLowerCase();
    const ei = v.encrypt_info || {};
    const s = { ...streamScore(v), codecRank: rank(codec) };
    if (!bestScore || cmp(s, bestScore) > 0) {
      bestScore = s;
      best = [url, ei.spade_a || null, codec];
    }
  }
  return best || [null, null, null];
}

/**
 * 获取单集播放直链与 spade_a 加密 key
 */
async function fetchPlayUrlSingle(vid, sid, options = {}) {
  try {
    const quality = normalizeDownloadQuality(options.quality);
    if (String(vid).startsWith('custom:') || String(sid).startsWith('custom:')) return require('./custom-source').fetchPlayUrlSingle(vid, sid, options);
    if (String(vid).startsWith('hema:') || String(sid).startsWith('hema:')) return require('./hema').fetchPlayUrlSingle(vid, sid);
    if (String(vid).startsWith('xifan:') || String(sid).startsWith('xifan:')) return require('./xifan').fetchPlayUrlSingle(vid, sid);
    const catalogEpisode = responseCache.get(`episodes:${sid}`)?.value.episodes.find(ep => ep.vid === String(vid));
    const contentType = String(options.contentType ?? catalogEpisode?.content_type) === '1001' ? '1001' : '1004';
    const cacheKey = `play:app-hd:${sid || ''}:${vid}:${quality}:${contentType}`;
    const deferredRoutes = new Set(options.deferRoutes);
    return await cachedRequest(cacheKey, 30000, async () => {
      const app = require('./app-source');
      const routes = [
        ['app-current', app.fetchCurrentAppPlayUrl],
        ['app-video-tab-upstream', app.fetchUpstreamVideoTabPlayUrl],
        ['app-video-tab', app.fetchVideoTabPlayUrl],
        ['app-preload-backup', app.fetchBackupPreloadPlayUrl],
        ['app-player', app.fetchAppPlayerPlayUrl],
        ['app-legacy', app.fetchAppPlayUrl],
      ].filter(([, fetchModel]) => typeof fetchModel === 'function')
        .sort(([a], [b]) => Number(deferredRoutes.has(a)) - Number(deferredRoutes.has(b)));
      const attempts = [];
      const deadline = Date.now() + 26000;
      const requests = routes.map(([, fetchModel]) => async signal => {
        if (Date.now() >= deadline) throw Object.assign(new Error('取源超时'), { code: 'ETIMEDOUT' });
        const result = await fetchModel(String(vid), { quality, preferQuality: true, deadline, contentType, signal });
        if (!result?.url || (result.vid != null && String(result.vid) !== String(vid))) {
          throw Object.assign(new Error('未返回所选分集'), { code: 'INVALID_RESPONSE' });
        }
        return result;
      });
      let failure;
      try {
        const result = await firstUsable(requests, {
          delay: options.background ? Infinity : 1000,
          onFailure(error, index) {
            failure = sourceFailure('app', error);
            attempts.push({ route: routes[index][0], code: failure.code });
          },
          mayContinue: error => !error.locked && error.code !== 'DEVICE_REGISTRATION_FAILED' && Date.now() < deadline &&
            /^(?:EMPTY_RESPONSE|MISSING_MODEL|INVALID_RESPONSE|NO_PLAYABLE_SOURCE|QUALITY_UNAVAILABLE|RESOLUTION_UNKNOWN|UNSUPPORTED_CODEC|TIMEOUT|NETWORK_ERROR|HTTP_(?:408|5\d\d))$/.test(failure.code),
        });
        return attempts.length ? { ...result, attempts } : result;
      } catch (error) {
        throw Object.assign(unavailableSources([failure || sourceFailure('app', error)], quality), { attempts });
      }
    }, {
      force: options.force || deferredRoutes.size > 0,
      maxStale: 2 * 60 * 1000,
      // An empty model can be temporary. Keep the existing same-episode/quality
      // URL only if no route reported a denial, limit, or incompatible rendition.
      canUseStale: error => !options.freshOnly && error.attempts?.some(attempt => attempt.code === 'EMPTY_RESPONSE') &&
        error.attempts.every(attempt => ['EMPTY_RESPONSE', 'MISSING_MODEL'].includes(attempt.code)),
    });
  } catch (error) {
    return { url: null, spadeA: null, codec: null, error: error.message,
      ...(error.code === 'SOURCE_UNAVAILABLE' ? { code: error.code, sources: error.sources, attempts: error.attempts } : {}) };
  }
}

function sourceFailure(source, error) {
  const message = String(error?.message || '');
  const code = String(error?.code || '');
  if (code === 'DEVICE_REGISTRATION_FAILED') {
    const reason = String(error.registrationFailure || '');
    const descriptions = { TIMEOUT: '请求超时', NETWORK_ERROR: '网络连接失败', EMPTY_RESPONSE: '上游返回空响应',
      INVALID_RESPONSE: '上游未返回有效设备编号', BUSINESS_REJECTED: '上游拒绝注册', SECURITY_BLOCKED: '注册请求被安全校验阻止' };
    const detail = Object.hasOwn(descriptions, reason) ? descriptions[reason]
      : /^HTTP_[3-5]\d{2}$/.test(reason) ? `HTTP ${reason.slice(5)}` : '';
    return { source, code: /^(?:TIMEOUT|NETWORK_ERROR|HTTP_[3-5]\d{2})$/.test(reason) ? reason : code,
      message: `匿名播放设备注册失败${detail ? `（${detail}）` : ''}，请检查网络，10 秒后重试` };
  }
  const status = Number(error?.status || error?.response?.status || message.match(/HTTP\s+(\d{3})/)?.[1]);
  if (status >= 300 && status <= 599) return { source, code: `HTTP_${status}`, message: `请求失败（HTTP ${status}）` };
  if (code === 'SECURITY_BLOCKED' || code.startsWith('ERR_WEB_MEDIA_')) return { source, code: 'SECURITY_BLOCKED', message: '片源地址被安全校验阻止' };
  if (['ECONNABORTED', 'ETIMEDOUT', 'TIMEOUT'].includes(code) || /超时|timeout/i.test(message)) return { source, code: 'TIMEOUT', message: '请求超时' };
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_NETWORK', 'ERR_CANCELED'].includes(code)) return { source, code: 'NETWORK_ERROR', message: '网络连接失败，请稍后重试' };
  if (code === 'EMPTY_RESPONSE') return { source, code, message: '接口返回空响应（HTTP 200）' };
  if (code === 'RATE_LIMITED') return { source, code, message: '接口要求稍后重试' };
  if (code === 'PREVIEW_ONLY') return { source, code, message: '网页仅提供预览，未作为完整片源' };
  if (code === 'BUSINESS_REJECTED') return { source, code, message: '接口暂时拒绝本次请求' };
  if (code === 'MISSING_MODEL' || /未返回目录数据/.test(message)) return { source, code: 'MISSING_MODEL', message: '接口未返回本集片源模型' };
  if (code === 'INVALID_RESPONSE' || /空响应|有效数据|目录数据不完整|JSON/.test(message)) return { source, code: 'INVALID_RESPONSE', message: '片源数据无法解析' };
  if (code === 'QUALITY_UNAVAILABLE') {
    const dimensions = [error.width, error.height].map(Number);
    const size = dimensions.every(value => Number.isSafeInteger(value) && value > 0 && value <= 32768)
      ? `（最高可用兼容片源 ${dimensions[0]}×${dimensions[1]}）` : '';
    return { source, code, message: `本集片源尺寸不满足所选清晰度${size}，清晰度标签不代表实际尺寸；可手动改用 App 最高可用画质` };
  }
  if (code === 'RESOLUTION_UNKNOWN') return { source, code, message: '接口未提供可验证的视频尺寸，无法确认所选清晰度；可手动改用 App 最高可用画质' };
  if (code === 'UNSUPPORTED_CODEC') return { source, code, message: '本集仅返回暂不支持的编码，没有可用的 H.264/HEVC 片源' };
  return { source, code: 'NO_PLAYABLE_SOURCE', message: '暂未取得有效片源' };
}

function unavailableSources(sources, quality = 'auto') {
  const names = { web: '官网', app: 'App', api: '旧接口' };
  const error = new Error(`本集取源失败${quality === 'auto' ? '' : `（所选清晰度 ${quality}，未降级）`}：${sources.map(item => `${names[item.source]}：${item.message}`).join('；')}。请重试或在官方 App 确认可播情况。`);
  error.code = 'SOURCE_UNAVAILABLE';
  error.sources = sources;
  return error;
}

function avBase64Decode(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = {};
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  const dst = [];
  let i = 0;
  while (i + 4 <= s.length) {
    const vals = [];
    let ok = true;
    for (let j = 0; j < 4; j++) {
      const c = s.charCodeAt(i + j);
      if (c in table) {
        vals.push(table[c]);
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) {
      let v = 0;
      for (let j2 = 0; j2 < vals.length; j2++) {
        v = (v << 6) | vals[j2];
      }
      if (vals.length === 3) {
        dst.push((v >> 10) & 0xff);
        dst.push((v >> 2) & 0xff);
      } else if (vals.length === 2) {
        dst.push((v >> 4) & 0xff);
      }
      break;
    }
    const v = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
    dst.push((v >> 16) & 0xff);
    dst.push((v >> 8) & 0xff);
    dst.push(v & 0xff);
    i += 4;
  }
  return Buffer.from(dst);
}

/**
 * spade_a -> 16 字节 AES Key
 */
function deriveKey(spadeA) {
  if (!spadeA) return null;
  const buf = avBase64Decode(spadeA);
  const L = buf.length;
  if (L < 3) return null;

  const key0 = buf[0] ^ buf[1] ^ buf[2];
  const x27 = key0 - 0x30;
  const w22 = L - key0 + 0x2f;
  if (x27 < 2 || w22 < 2 || w22 > L - 1) return null;

  const x21 = Buffer.from(buf.subarray(1, 1 + w22));
  let w11 = 0x55, w12 = 0xfa, w10 = 0xeb;
  for (let i = 0; i < x21.length; i++) {
    const w13 = x21[i];
    const pc = i.toString(2).split('1').length - 1;
    const w14 = (i & 1) === 0 ? w12 : w11;
    if ((i & 1) === 1) {
      w11 = w13;
    } else {
      w12 = w13;
    }
    const w13_xor = w14 ^ x21[i];
    const w14_sub = w10 - pc;
    x21[i] = (w14_sub + w13_xor) & 0xff;
  }

  const c0 = x21[0];
  let hval = 0;
  if (0x30 <= c0 && c0 <= 0x39) {
    hval = c0 - 0x30;
  } else if (0x61 <= c0 && c0 <= 0x7a) {
    hval = c0 - 0x57;
  } else {
    return null;
  }

  const w9 = w22 - hval;
  if (w9 < 2) return null;

  const strA = x21.subarray(1, 1 + w9 - 1).toString('ascii');
  if (strA.length !== 32) return null;

  try {
    return Buffer.from(strA, 'hex');
  } catch (e) {
    return null;
  }
}

/**
 * AES-128-ECB 加密
 */
function aes128EcbEncrypt(key16, data) {
  const cipher = crypto.createCipheriv('aes-128-ecb', key16, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

/**
 * CENC-AES-CTR 解密 sample
 */
function decryptSample(key, nonce, cipher) {
  if (!cipher || cipher.length === 0) return Buffer.alloc(0);
  const nblocks = Math.ceil(cipher.length / 16);
  const full = Buffer.alloc(nblocks * 16);
  for (let k = 0; k < nblocks; k++) {
    nonce.copy(full, k * 16, 0, 8);
    full.writeBigUInt64BE(BigInt(k), k * 16 + 8);
  }
  const ks = aes128EcbEncrypt(key, full);
  const plain = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i++) {
    plain[i] = cipher[i] ^ ks[i];
  }
  return plain;
}

/**
 * MP4 Box 结构解析
 */
function parseBoxes(data, start, end) {
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < hdr || off + size > end) break;
    let children = null;
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'meta'].includes(typ)) {
      children = parseBoxes(data, off + hdr, off + size);
    }
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  return boxes;
}

/**
 * 重建 moov box
 */
function rebuildMoov(data, moovOff, moovSize, top) {
  const moovBox = top.find(b => b.typ === 'moov');
  if (!moovBox) throw new Error('no moov box');

  function clone(box) {
    return {
      typ: box.typ,
      off: box.off,
      size: box.size,
      hdr: box.hdr,
      children: box.children ? box.children.map(clone) : null
    };
  }

  function prune(box) {
    if (!box.children) return box;
    const keep = [];
    for (const c of box.children) {
      if (['senc', 'saio', 'saiz', 'sgpd', 'sbgp'].includes(c.typ)) continue;
      keep.push(prune(c));
    }
    box.children = keep;
    return box;
  }

  const tree = prune(clone(moovBox));

  function* walkChildren(box) {
    for (const c of (box.children || [])) {
      yield c;
      for (const x of walkChildren(c)) yield x;
    }
  }

  const patches = {};
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stsd') {
      const content = b.off + 8;
      const count = data.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        let esize = data.readUInt32BE(p);
        const etyp = data.subarray(p + 4, p + 8).toString('latin1');
        if (etyp === 'encv' || etyp === 'enca') {
          const hdrSize = etyp === 'encv' ? 78 : 28;
          const children = parseBoxes(data, p + 8 + hdrSize, p + esize);
          let newType = 'mp4a';
          if (etyp === 'encv') {
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            const original = frma && frma.size === frma.hdr + 4
              ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            const avc = children.some(child => child.typ === 'avcC');
            const hevc = children.some(child => child.typ === 'hvcC');
            newType = original || (avc && !hevc ? 'avc1' : hevc && !avc ? 'hvc1' : null);
            if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(newType)
              || (newType.startsWith('avc') ? !avc || hevc : !hevc || avc)) {
              throw new Error('无法确定加密视频的原始编码（codec），请更换片源重试。');
            }
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.writeUInt32BE(0, 0);
          entry.write(newType, 4, 4, 'latin1');
          data.copy(entry, 8, p + 8, p + 8 + hdrSize);

          const entryExtra = Buffer.concat(children.filter(child => child.typ !== 'sinf')
            .map(child => data.subarray(child.off, child.off + child.size)));
          const fullEntry = Buffer.concat([entry, entryExtra]);
          fullEntry.writeUInt32BE(fullEntry.length, 0);
          entries.push(fullEntry);
        } else {
          entries.push(data.subarray(p, p + esize));
        }
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      data.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }

  function serialize(box) {
    if (!box.children) {
      return patches[box.off] || data.subarray(box.off, box.off + box.size);
    }
    const body = Buffer.concat(box.children.map(serialize));
    const hdrb = Buffer.alloc(box.hdr);
    data.copy(hdrb, 0, box.off, box.off + box.hdr);
    if (box.hdr === 8) {
      hdrb.writeUInt32BE(8 + body.length, 0);
    } else {
      hdrb.writeUInt32BE(1, 0);
      hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8);
    }
    return Buffer.concat([hdrb, body]);
  }

  const first = serialize(tree);
  const delta = moovSize - first.length;

  for (const b of walkChildren(tree)) {
    if (b.typ === 'stco') {
      const nc = data.readUInt32BE(b.off + 12);
      for (let i = 0; i < nc; i++) {
        const v = data.readUInt32BE(b.off + 16 + i * 4);
        if (v >= delta) {
          data.writeUInt32BE(v - delta, b.off + 16 + i * 4);
        }
      }
    }
  }

  return serialize(tree);
}

/**
 * 解密 CENC-AES-CTR 加密的 MP4（内存版）
 * 输入一个完整的加密 MP4 Buffer，返回解密并重建过 moov 的 Buffer。
 * 注意：会就地修改传入的 Buffer（调用方应独占它）。
 */
function decryptMp4Buffer(data, key) {
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find(b => b.typ === 'moov');
  if (!moov) throw new Error('no moov box found in MP4');

  function getBox(boxes, typ) {
    return (boxes || []).find(b => b.typ === typ);
  }

  function* walkBoxes(boxes) {
    for (const b of boxes) {
      if (b.children) {
        for (const x of walkBoxes(b.children)) yield x;
      }
      yield b;
    }
  }

  const stbls = Array.from(walkBoxes(top)).filter(b => b.typ === 'stbl');
  const trackInfo = [];
  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, 'stsz');
    const stco = getBox(stbl.children, 'stco');
    const stsc = getBox(stbl.children, 'stsc');
    const senc = getBox(stbl.children, 'senc');
    if (!stsz || !stco || !stsc) continue;

    const ss = data.readUInt32BE(stsz.off + 12);
    const n = data.readUInt32BE(stsz.off + 16);
    let sizes = [];
    if (ss === 0) {
      for (let i = 0; i < n; i++) {
        sizes.push(data.readUInt32BE(stsz.off + 20 + i * 4));
      }
    } else {
      sizes = new Array(n).fill(ss);
    }

    const nc = data.readUInt32BE(stco.off + 12);
    const chunkOffs = [];
    for (let i = 0; i < nc; i++) {
      chunkOffs.push(data.readUInt32BE(stco.off + 16 + i * 4));
    }

    const ns = data.readUInt32BE(stsc.off + 12);
    const stscTab = [];
    for (let i = 0; i < ns; i++) {
      stscTab.push([
        data.readUInt32BE(stsc.off + 16 + i * 12),
        data.readUInt32BE(stsc.off + 20 + i * 12),
        data.readUInt32BE(stsc.off + 24 + i * 12),
      ]);
    }

    const ivs = [];
    if (senc) {
      const sc = data.readUInt32BE(senc.off + 12);
      for (let i = 0; i < sc; i++) {
        ivs.push(data.subarray(senc.off + 16 + i * 8, senc.off + 24 + i * 8));
      }
    }

    const chunkSpc = {};
    for (let i = 0; i < stscTab.length; i++) {
      const fc = stscTab[i][0];
      const spc = stscTab[i][1];
      const nxt = (i + 1 < stscTab.length) ? stscTab[i + 1][0] : (nc + 1);
      for (let ci = fc - 1; ci < nxt - 1; ci++) {
        chunkSpc[ci] = spc;
      }
    }

    const sampleOffs = [];
    let si = 0;
    for (let ci = 0; ci < nc; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc; s++) {
        if (si >= n) break;
        sampleOffs.push(off);
        off += sizes[si];
        si++;
      }
    }

    trackInfo.push({ sizes, offs: sampleOffs, ivs, stco });
  }

  for (const ti of trackInfo) {
    for (let i = 0; i < ti.offs.length; i++) {
      const off = ti.offs[i];
      const sz = ti.sizes[i];
      if (off + sz > total) continue;
      if (i < ti.ivs.length) {
        const nonce = ti.ivs[i].subarray(0, 8);
        const cipher = data.subarray(off, off + sz);
        const plain = decryptSample(key, nonce, cipher);
        plain.copy(data, off);
      }
    }
  }

  const newMoov = rebuildMoov(data, moov.off, moov.size, top);
  const out = [];
  let off = 0;
  while (off < total) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = total - off;
    }
    if (typ === 'moov') {
      out.push(newMoov);
    } else {
      out.push(data.subarray(off, off + size));
    }
    off += size;
  }

  return Buffer.concat(out);
}

/**
 * 解密 MP4 文件并保存
 */
function decryptMp4File(srcPath, dstPath, key) {
  const data = fs.readFileSync(srcPath);
  const finalBuf = decryptMp4Buffer(data, key);
  fs.writeFileSync(dstPath, finalBuf);
}

module.exports = {
  resolveSeriesId,
  fetchEpisodeList,
  fetchPlayUrlSingle,
  markAppMediaSuccess,
  markAppMediaFailure,
  deriveKey,
  decryptMp4File,
  decryptMp4Buffer,
  VIDEO_REFERER,
  UA,
  WEB_UA,
  WEB_REFERER,
};
