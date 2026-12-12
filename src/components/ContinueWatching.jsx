import React, { useEffect, useState } from 'react';
import CoverImage from './CoverImage';
import { Play, ChevronRight, Film } from './icons';

export default function ContinueWatching({ active, onNavigate, onError, retryKey }) {
  const [rows, setRows] = useState([]);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    window.electronAPI.getWatchHistory().then(result => {
      if (!cancelled && result?.success) setRows(result.results.slice(0, 3));
    }).catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [active]);

  async function resume(row) {
    setOpening(true);
    try {
      const result = await window.electronAPI.playSeries({ seriesId: row.series_id, vidIndex: row.vid_index, resume: true });
      if (!result?.success) throw new Error(result?.error || '无法继续播放，请重新打开剧集');
    } catch (error) { onError(error.message, 'error'); }
    finally { setOpening(false); }
  }

  if (!rows.length) return null;
  return <section className="continue-section" aria-label="继续观看">
    <div className="continue-heading">
      <h3>继续观看</h3>
      <button className="history-link" onClick={() => onNavigate('history')}>全部记录<ChevronRight size={15} /></button>
    </div>
    <div className="continue-list">
      {rows.map(row => <button className="continue-item" key={row.series_id} disabled={opening}
        onClick={() => resume(row)} title={row.series_title} aria-label={`继续观看 ${row.series_title} 第${row.vid_index}集`}>
        <span className="continue-poster"><CoverImage retryKey={retryKey} cover={row.cover} alt="" fallback={<Film />} /></span>
        <span className="continue-info">
          <strong>{row.series_title}</strong>
          <span>第 {row.vid_index} 集{row.total > 0 && ` / 共 ${row.total} 集`}</span>
          {row.total > 0 && <progress aria-label="剧集进度" value={row.vid_index} max={row.total} />}
        </span>
        <span className="continue-play"><Play size={14} /></span>
      </button>)}
    </div>
  </section>;
}
