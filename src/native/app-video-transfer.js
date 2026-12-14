'use strict';
const { firstUsable } = require('./app-routes');

// Headers alone do not mean a CDN is delivering video. Wait in paused mode so
// the complete body, including the first packet, reaches the existing pipeline.
function waitForBytes(stream, signal) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      stream.off('readable', ready);
      stream.off('error', finish);
      stream.off('close', empty);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const empty = () => finish(Object.assign(new Error('视频响应为空'), { mediaRetryable: true }));
    const abort = () => finish(Object.assign(new Error('已取消播放'), { code: 'ERR_CANCELED' }));
    const ready = () => {
      if (stream.readableLength) finish();
      else empty();
    };
    stream.once('error', finish);
    stream.once('close', empty);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else if (stream.readableLength || stream.readableEnded || stream.destroyed) ready();
    else stream.once('readable', ready);
  });
}

async function openAppVideo(info, options, request, delay = 1000) {
  const backup = info.source === 'app' && info.rendition != null && info.variants?.find(item =>
    item.source === 'app' && item.vid === info.vid && item.url !== info.url &&
    item.rendition === info.rendition && item.contentKey === info.contentKey &&
    item.width === info.width && item.height === info.height && item.codec === info.codec);
  if (!backup) return request(info, options);

  let competing = false;
  const open = (candidate, index) => async signal => {
    if (index) competing = true;
    const combined = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
    const response = await request(candidate, { ...options, signal: combined });
    try {
      await waitForBytes(response.data, combined);
      return response;
    } catch (error) {
      response.data.destroy();
      throw error;
    }
  };
  return firstUsable([info, backup].map(open), {
    delay, signal: options.signal,
    // Fast failures are handled by the normal bounded transfer loop. Never
    // replace a transfer after bytes have started, or mix two response bodies.
    mayContinue: error => competing && (error.mediaRetryable || ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN'].includes(error.code)),
  });
}

module.exports = { openAppVideo };
