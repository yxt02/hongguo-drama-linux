import CoverImage from './CoverImage';
import React, { useState, useRef, useEffect } from 'react';
import './HongguoDownload.css';
import { Film, Download, CheckSquare, Square, RefreshCw, Folder, Link2, Search, Play } from './icons';
import SearchPanel from './SearchPanel';
import useMediaSources from './useMediaSources';
import { mediaSourceLabel } from './mediaSourcesModel.mjs';
import { isSubmitKey, parseEpisodeRange } from './episodeRange';


function HongguoDownload({ onNavigate, active = true, searchFocus = 0 }) {
  const { sources: mediaSources, revision: sourceRevision } = useMediaSources();
  const [tab, setTab] = useState('search'); // 'search' | 'input' | 'detail'
  const [inputUrl, setInputUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // 短剧解析结果
  const [seriesData, setSeriesData] = useState(null); // { series_id, series_title, cover, total, episodes: [...] }
  const [selectedVids, setSelectedVids] = useState(new Set());
  const [rangeInput, setRangeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [downloadQuality, setDownloadQuality] = useState('auto');
  const [qualityLoading, setQualityLoading] = useState(true);
  const [openingPlayer, setOpeningPlayer] = useState(false);
  const playPending = useRef(false);
  const [playIndex, setPlayIndex] = useState(null);
  const playbackEpisode = seriesData?.episodes.find(ep => !ep.locked && (playIndex == null || ep.vid_index === playIndex));
  const resolveRequest = useRef(0);
  const pendingResolve = useRef(null);
  const searchVersion = resolveRequest.current;
  const lastRevision = useRef(sourceRevision);

  useEffect(() => () => { resolveRequest.current++; }, []);
  useEffect(() => {
    if (lastRevision.current === sourceRevision) return;
    lastRevision.current = sourceRevision;
    resolveRequest.current++; pendingResolve.current = null; setLoading(false);
    if (seriesData?.series_id?.startsWith('custom:')) {
      setSeriesData(null);
      setTab(current => current === 'detail' ? 'search' : current);
    }
  }, [sourceRevision]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setQualityLoading(true);
    window.electronAPI.getSettings().then((settings) => {
      if (!cancelled) setDownloadQuality(['1080p', '720p'].includes(settings?.download_quality) ? settings.download_quality : 'auto');
    }).catch(() => {
      if (!cancelled) setErrorMsg('默认下载清晰度读取失败，请确认清晰度后再下载');
    }).finally(() => { if (!cancelled) setQualityLoading(false); });
    return () => { cancelled = true; };
  }, [active]);

  const switchTab = (next) => {
    if (next === tab) return;
    resolveRequest.current++;
    pendingResolve.current = null;
    setLoading(false);
    setTab(next);
    setSuccessMsg('');
    setErrorMsg('');
  };

  useEffect(() => {
    if (searchFocus) switchTab('search');
  }, [searchFocus]);

  // 搜索选中一部剧后：复用既有的选集下载界面
  const handleSeriesFromSearch = (data) => {
    if (searchVersion !== resolveRequest.current) return;
    resolveRequest.current++;
    setLoading(false);
    setRangeInput('');
    setErrorMsg('');
    setTab('detail');
    setPlayIndex(null);
    setSeriesData(data);
    setSelectedVids(new Set(data.episodes.filter((ep) => !ep.locked).map((ep) => ep.vid)));
    setSuccessMsg('');
    document.querySelector('.main-content:not([hidden])')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 解析红果短剧
  const handleResolve = async () => {
    if (!inputUrl.trim()) {
      setErrorMsg('请输入红果短剧分享链接或剧集 ID');
      return;
    }
    const value = inputUrl.trim();
    if (pendingResolve.current?.value === value) return;
    const request = ++resolveRequest.current;
    pendingResolve.current = { value, request };
    setRangeInput('');
    setLoading(true);
    setErrorMsg('');
    setSuccessMsg('');
    setSeriesData(null);
    setSelectedVids(new Set());

    try {
      const res = await window.electronAPI.hongguoResolve(value);
      if (request !== resolveRequest.current) return;
      if (res?.success && res.data) {
        setSeriesData(res.data);
        setPlayIndex(null);
        setTab('detail');
        const allVids = new Set(res.data.episodes.filter((ep) => !ep.locked).map((ep) => ep.vid));
        setSelectedVids(allVids);
      } else {
        setErrorMsg(res?.error || '解析失败，请检查链接或网络');
      }
    } catch (err) {
      if (request === resolveRequest.current) setErrorMsg('解析过程出现错误: ' + err.message);
    } finally {
      if (pendingResolve.current?.request === request) pendingResolve.current = null;
      if (request === resolveRequest.current) setLoading(false);
    }
  };

  // 勾选/取消勾选单集
  const toggleVid = (vid) => {
    if (!seriesData?.episodes.some((ep) => ep.vid === vid && !ep.locked)) return;
    const next = new Set(selectedVids);
    if (next.has(vid)) {
      next.delete(vid);
    } else {
      next.add(vid);
    }
    setSelectedVids(next);
  };

  // 全选
  const handleSelectAll = () => {
    if (!seriesData) return;
    setSelectedVids(new Set(seriesData.episodes.filter((ep) => !ep.locked).map((ep) => ep.vid)));
  };

  // 反选
  const handleInvertSelect = () => {
    if (!seriesData) return;
    const next = new Set();
    for (const ep of seriesData.episodes) {
      if (!ep.locked && !selectedVids.has(ep.vid)) {
        next.add(ep.vid);
      }
    }
    setSelectedVids(next);
  };

  // 清空选择
  const handleDeselectAll = () => {
    setSelectedVids(new Set());
  };

  // 快捷集数选择
  const handleQuickSelect = (type) => {
    if (!seriesData || !seriesData.episodes) return;
    const eps = seriesData.episodes;
    const total = eps.length;
    let targetEps = [];
    if (type === 'first10') {
      targetEps = eps.slice(0, 10);
    } else if (type === 'first30') {
      targetEps = eps.slice(0, 30);
    } else if (type === 'last30') {
      targetEps = eps.slice(Math.max(0, total - 30));
    }
    setSelectedVids(new Set(targetEps.filter((ep) => !ep.locked).map((ep) => ep.vid)));
  };

  // 根据区间字符串应用筛选 (如 "1-30" 或 "1,5,10-20")
  const handleApplyRange = () => {
    if (!seriesData?.episodes) return;
    try {
      const nums = parseEpisodeRange(rangeInput, seriesData.episodes.length);
      setSelectedVids(new Set(seriesData.episodes.filter((ep) => !ep.locked && nums.has(ep.vid_index)).map((ep) => ep.vid)));
      setErrorMsg('');
    } catch (error) { setErrorMsg(error.message); }
  };

  const handlePlay = async () => {
    if (!seriesData || !playbackEpisode || playPending.current) return;
    const request = resolveRequest.current;
    playPending.current = true;
    setOpeningPlayer(true);
    setErrorMsg('');
    try {
      const res = await window.electronAPI.playSeries({ seriesId: seriesData.series_id, vidIndex: playbackEpisode.vid_index });
      if (!res?.success && request === resolveRequest.current) setErrorMsg(res?.error || '打开播放器失败，请重试');
    } catch (error) {
      if (request === resolveRequest.current) setErrorMsg('打开播放器失败: ' + error.message);
    } finally {
      playPending.current = false;
      setOpeningPlayer(false);
    }
  };

  // 提交批量下载
  const handleBatchDownload = async () => {
    if (!seriesData || selectedVids.size === 0) {
      setErrorMsg('请至少勾选一集欲下载的短剧');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const selectedEps = seriesData.episodes.filter((ep) => !ep.locked && selectedVids.has(ep.vid));
      const res = await window.electronAPI.hongguoDownloadBatch({
        seriesId: seriesData.series_id,
        seriesTitle: seriesData.series_title,
        episodes: selectedEps,
        quality: downloadQuality,
      });
      if (res.success) {
        setSuccessMsg(`已成功将 ${res.count} 集提交至下载队列！点击下方按钮跳转至“下载管理”查看实时进度。`);
      } else {
        setErrorMsg(res.error || '提交下载失败');
      }
    } catch (err) {
      setErrorMsg('提交下载异常: ' + err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="hongguo-container">
      {/* 头部 Banner 区 */}
      <div className="hongguo-hero">
        <div className="hero-icon">
          <Film size={32} />
        </div>
        <div className="hero-text">
          <h2>搜索与下载</h2>
        </div>
      </div>

      {/* 方式切换 */}
      <div className="mode-tabs">
        <button
          className={`mode-tab ${tab === 'search' ? 'active' : ''}`}
          aria-pressed={tab === 'search'} onClick={() => switchTab('search')}
        >
          <Search size={16} />
          <span>搜索剧集</span>
        </button>
        <button
          className={`mode-tab ${tab === 'input' ? 'active' : ''}`}
          aria-pressed={tab === 'input'} onClick={() => switchTab('input')}
        >
          <Link2 size={16} />
          <span>粘贴链接 / ID</span>
        </button>
        {seriesData && <button className={`mode-tab ${tab === 'detail' ? 'active' : ''}`}
          aria-pressed={tab === 'detail'} onClick={() => switchTab('detail')}>
          <Film size={16} />剧集详情
        </button>}
      </div>

      <div hidden={tab !== 'search'}>
        <SearchPanel searchFocus={searchFocus}
          active={active && tab === 'search'}
          onSelectSeries={handleSeriesFromSearch}
          onSwitchToInput={() => switchTab('input')}
        />
      </div>
      {tab === 'input' && (
        /* 解析输入卡片 */
        <div className="hongguo-card">
          <div className="card-header-title">
            <Link2 size={18} />
            <span>输入短剧链接或 ID</span>
          </div>
          <div className="input-group">
            <input
              type="text"
              className="input-field"
              aria-label="短剧分享链接或剧集 ID"
              placeholder="粘贴短剧分享链接，或输入剧集 ID"
              value={inputUrl}
              onChange={(e) => { resolveRequest.current++; pendingResolve.current = null; setLoading(false); setInputUrl(e.target.value); }}
              onKeyDown={(e) => isSubmitKey(e) && handleResolve()}
            />
            <button className="btn btn-outline" disabled={loading} onClick={async () => {
              try {
                const text = (await navigator.clipboard.readText()).trim();
                if (!text || text.length > 4096) throw new Error('剪贴板为空或内容过长，请手动粘贴短剧链接');
                resolveRequest.current++;
                pendingResolve.current = null;
                setInputUrl(text);
                setErrorMsg('');
                setSuccessMsg('已粘贴，请确认链接后获取剧集');
              } catch (error) { setErrorMsg(error.message || '读取剪贴板失败，请手动粘贴'); }
            }}>粘贴链接</button>
            <button className="btn btn-primary" onClick={handleResolve} disabled={loading}>
              {loading ? (
                <>
                  <RefreshCw size={16} className="spin" />
                  <span>解析中...</span>
                </>
              ) : (
                <>
                  <Film size={16} />
                  <span>获取剧集</span>
                </>
              )}
            </button>
          </div>

          {errorMsg && <div className="alert alert-error" role="alert">{errorMsg}</div>}
          {successMsg && <div className="alert alert-success" role="status">{successMsg}</div>}
        </div>
      )}

      {/* 搜索模式下的提示信息（解析卡片被替换了，这里单独显示） */}
      {tab === 'detail' && (errorMsg || successMsg) && (
        <div className="hongguo-card" style={{ marginTop: 0 }}>
          {errorMsg && <div className="alert alert-error" role="alert">{errorMsg}</div>}
          {successMsg && <div className="alert alert-success" role="status">{successMsg}</div>}
        </div>
      )}

      {/* 剧集列表与选择控制 */}
      {seriesData && tab === 'detail' && (
        <div className="hongguo-card episode-section">
          {/* 短剧元信息 */}
          <div className="series-header">
            <div className="series-info">
              <CoverImage cover={seriesData.cover} alternate={seriesData.alternate || seriesData.episodes[0]?.cover} alt="" className="series-cover"
                fallback={<div className="series-cover-placeholder"><Film size={28} /></div>} />
              <div className="series-meta">
                <h3 className="series-title">《{seriesData.series_title}》</h3>
                <div className="series-tags">
                  <span className="badge">{mediaSourceLabel(seriesData.series_id, mediaSources)}</span>
                  <span className="badge">共 {seriesData.total} 集</span>
                  <span className="badge badge-secondary">已选 {selectedVids.size} 集</span>
                </div>
                {seriesData.stale && <p className="settings-hint" role="status">当前显示本地保存的分集目录。</p>}
                {seriesData.switchedFrom && <p className="settings-hint" role="status">{mediaSourceLabel(seriesData.switchedFrom, mediaSources)}目录暂不可用，已切换到{mediaSourceLabel(seriesData.series_id, mediaSources)}。</p>}
              </div>
            </div>

            <div className="batch-action-bar">
              <select className="input-field play-index" aria-label="选择播放起始集" disabled={!playbackEpisode}
                value={playbackEpisode?.vid_index ?? ''} onChange={event => setPlayIndex(Number(event.target.value))}>
                {seriesData.episodes.map(ep => <option key={ep.vid} value={ep.vid_index} disabled={ep.locked}>
                  第 {ep.vid_index} 集{ep.locked ? '（锁定）' : ''}
                </option>)}
              </select>
              <button className="btn btn-primary" onClick={handlePlay}
                disabled={openingPlayer || !playbackEpisode}
                title={playbackEpisode ? '在我的剧库播放，未下载的分集会在线播放' : '当前剧集没有可播放的分集'}>
                {openingPlayer ? <RefreshCw size={16} className="spin" /> : <Play size={16} />}
                <span>{openingPlayer ? '正在打开…' : '立即播放'}</span>
              </button>
            </div>
          </div>
          <div className="batch-action-bar download-selection">
              <h3>选择下载集数</h3>
              <label className="batch-quality-control">
                <span>下载清晰度</span>
                <select className="input-field" value={downloadQuality}
                  aria-describedby="batch-quality-hint" disabled={qualityLoading || submitting}
                  onChange={(event) => setDownloadQuality(event.target.value)}>
                  <option value="auto">自动（App 最高画质）</option>
                  <option value="1080p">1080P</option>
                  <option value="720p">720P</option>
                </select>
              </label>
              <button
                className="btn btn-outline"
                onClick={handleBatchDownload}
                disabled={qualityLoading || submitting || selectedVids.size === 0}
              >
                <Download size={16} />
                <span>下载选中集数 ({selectedVids.size}/{seriesData.total})</span>
              </button>
              {onNavigate && (
                <button className="btn btn-outline" onClick={() => onNavigate('manager')}>
                  <Folder size={16} />
                  <span>查看下载管理</span>
                </button>
              )}
          </div>
          <p className="settings-hint batch-quality-hint" id="batch-quality-hint">仅影响新建任务。所选画质不可用时会提示，已有文件会保留。</p>


          {seriesData.episodes.some((ep) => ep.locked) && <p className="settings-hint">锁定集需在来源平台解锁，本应用不提供解锁；全选和范围选择会自动跳过。</p>}

          {/* 筛选与操作栏 */}
          <div className="controls-row">
            <div className="select-buttons">
              <button className="btn-chip" onClick={handleSelectAll}>全选</button>
              <button className="btn-chip" onClick={handleInvertSelect}>反选</button>
              <button className="btn-chip" onClick={handleDeselectAll}>取消全选</button>
              <span className="divider"></span>
              <button className="btn-chip" onClick={() => handleQuickSelect('first10')}>前 10 集</button>
              <button className="btn-chip" onClick={() => handleQuickSelect('first30')}>前 30 集</button>
              <button className="btn-chip" onClick={() => handleQuickSelect('last30')}>后 30 集</button>
            </div>

            <div className="range-filter">
              <span className="range-label">范围筛选:</span>
              <input
                type="text"
                className="range-input"
                aria-label="选择集数范围"
                placeholder="如 1-30 或 1,5,10"
                value={rangeInput}
                onChange={(e) => setRangeInput(e.target.value)}
                onKeyDown={(e) => isSubmitKey(e) && handleApplyRange()}
              />
              <button className="btn-chip btn-chip-primary" onClick={handleApplyRange}>应用</button>
            </div>
          </div>

          {/* 剧集网格列表 */}
          <div className="episode-grid">
            {seriesData.episodes.map((ep) => {
              const isChecked = selectedVids.has(ep.vid);
              return (
                <button
                  type="button"
                  disabled={ep.locked === true}
                  title={ep.locked ? '需在来源平台解锁' : undefined}
                  aria-pressed={isChecked}
                  key={ep.vid}
                  className={`episode-card ${isChecked ? 'selected' : ''}`}
                  onClick={() => toggleVid(ep.vid)}
                >
                  <div className="checkbox-icon">
                    {isChecked ? <CheckSquare size={18} className="icon-checked" /> : <Square size={18} className="icon-unchecked" />}
                  </div>
                  <div className="episode-info">
                    <span className="episode-num">第 {String(ep.vid_index).padStart(2, '0')} 集</span>
                    {ep.locked ? <span className="episode-title">锁定 · 需在来源解锁</span> : ep.title && <span className="episode-title">{ep.title}</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default HongguoDownload;
