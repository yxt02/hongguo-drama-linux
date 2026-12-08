const seasons = require('./season-groups');

function totalEpisodes(series) {
  return Math.max(Number(series?.total) || 0, series?.episodes?.length || 0);
}

function isWatched(record) {
  return record && (record.watched === true || Number(record.currentTime) > 0)
    && Number.isFinite(record.updatedAt) && Number.isInteger(record.vid_index) && record.vid_index > 0;
}

function listHistory(series, playback, showSequels = true) {
  return series.filter(item => isWatched(playback[item.series_id])).map(item => {
    const record = playback[item.series_id];
    const sequels = showSequels && Array.isArray(record.sequels) ? record.sequels : [];
    const seen = new Set(record.seenSequelIds || []);
    return {
      series_id: item.series_id, series_title: item.series_title, cover: item.cover || '',
      total: Math.max(totalEpisodes(item), record.knownTotal || 0),
      vid_index: record.vid_index, currentTime: record.currentTime, updatedAt: record.updatedAt,
      unreadEpisodes: record.unreadEpisodes || 0, sequels,
      hasUpdates: record.unreadEpisodes > 0 || sequels.some(candidate => !seen.has(candidate.series_id)),
      lastCheckedAt: record.lastCheckedAt || 0, lastCheckError: record.lastCheckError || '',
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}

function recordPlayback(previous, series, index, time, now = Date.now()) {
  if (!Number.isInteger(index) || index < 1 || !Number.isFinite(time) || time < 0) throw new Error('无效的播放进度');
  const baseline = previous?.knownTotal ?? totalEpisodes(series);
  return { ...previous, vid_index: index, currentTime: time, updatedAt: now, watched: true,
    knownTotal: baseline, acknowledgedTotal: previous?.acknowledgedTotal ?? baseline };
}

function applyEpisodeUpdate(record, oldSeries, freshSeries, now = Date.now()) {
  const baseline = record.knownTotal ?? totalEpisodes(oldSeries);
  const knownTotal = Math.max(baseline, totalEpisodes(freshSeries));
  const acknowledgedTotal = record.acknowledgedTotal ?? baseline;
  return { ...record, knownTotal, acknowledgedTotal,
    unreadEpisodes: Math.max(0, knownTotal - acknowledgedTotal), lastCheckedAt: now, lastCheckError: '' };
}

function findSequels(series, candidates) {
  const id = String(series.series_id);
  if (!/^(?:\d{6,30}|xifan:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|hema:\d+)$/.test(id)) return [];
  const view = seasons.view([{ ...series, dismissed: false }], id, candidates);
  return view.related.filter(candidate => candidate.number > view.currentNumber).slice(0, 10)
    .map(({ series_id, series_title }) => ({ series_id, series_title }));
}

function sequelKeyword(series) { return seasons.titleInfo(series.series_title).base; }

function acknowledge(record, snapshot) {
  const knownTotal = record.knownTotal || 0;
  const visibleTotal = snapshot ? Number(snapshot.total) || 0 : knownTotal;
  const acknowledgedTotal = Math.max(record.acknowledgedTotal || 0, Math.min(knownTotal, visibleTotal));
  const knownIds = new Set((record.sequels || []).map(item => item.series_id));
  const visibleIds = snapshot ? (Array.isArray(snapshot.sequelIds) ? snapshot.sequelIds : []) : [...knownIds];
  return { ...record, acknowledgedTotal, unreadEpisodes: Math.max(0, knownTotal - acknowledgedTotal),
    seenSequelIds: [...new Set([...(record.seenSequelIds || []), ...visibleIds.filter(id => knownIds.has(id))])] };
}

module.exports = { listHistory, recordPlayback, applyEpisodeUpdate, findSequels, sequelKeyword, acknowledge };
