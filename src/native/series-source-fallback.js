const { sourceOf, titleInfo, seasonMetadata, seasonMatch } = require('./season-groups');

function sameEdition(anchor, candidate) {
  const a = titleInfo(anchor.series_title);
  const b = titleInfo(candidate.series_title);
  const aSeason = seasonMetadata(anchor).season_index ?? a.number;
  const bSeason = seasonMetadata(candidate).season_index ?? b.number;
  return a.key.length >= 2 && a.key === b.key && aSeason === bSeason && seasonMatch(anchor, candidate) > 0;
}

async function findAlternateDirectory(seriesId, selection, { sources, search, load }) {
  const title = selection?.series_title;
  const count = Number(selection?.episode_count);
  if (typeof title !== 'string' || !title.trim() || title.length > 80 || !Number.isSafeInteger(count) || count < 1) return null;

  const deadline = Date.now() + 6000;
  const queries = new Set([title, titleInfo(title).base]);
  const pending = sources.filter(source => source !== sourceOf(seriesId)).map(async source => {
    try {
      for (const query of queries) {
        if (deadline <= Date.now()) break;
        const response = await search(query, { source, deadline });
        if (!response?.success || !Array.isArray(response.results)) continue;
        const matches = new Map(response.results.filter(row => typeof row?.series_id === 'string' &&
          sourceOf(row.series_id) === source && Number(row.episode_count) === count && sameEdition(selection, row))
          .map(row => [row.series_id, row]));
        if (matches.size) return matches.size === 1 ? matches.values().next().value : null;
      }
    } catch (_) { return null; }
    return null;
  });

  for (const result of pending) {
    const match = await result;
    if (!match) continue;
    try {
      const data = await load(match.series_id);
      const episodes = data?.episodes;
      if (data?.series_id === match.series_id && data.total === count && episodes?.length === count &&
          sameEdition(selection, { ...match, ...data }) && episodes.some(ep => ep?.locked !== true) &&
          new Set(episodes.map(ep => ep?.vid)).size === count &&
          episodes.every((ep, index) => typeof ep?.vid === 'string' && ep.vid_index === index + 1 &&
            (!ep.series_id || ep.series_id === data.series_id) &&
            (sourceOf(data.series_id) === 'hongguo' ? /^[1-9]\d{0,29}$/.test(ep.vid) : ep.vid.startsWith(`${data.series_id}:`)))) {
        return { ...data, switchedFrom: seriesId };
      }
    } catch (_) { /* Try the next independently matched directory. */ }
  }
  return null;
}

module.exports = { findAlternateDirectory };
