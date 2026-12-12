import React, { useEffect, useRef, useState } from 'react';
import { posterSources } from '../native/cover-url.mjs';

function CoverAttempt({ sources, fallback, retryKey, ...props }) {
  const [attempt, setAttempt] = useState(0);
  const image = useRef(null);
  const src = sources[attempt];
  const previousRetry = useRef(retryKey);
  useEffect(() => {
    if (previousRetry.current !== retryKey && !src) setAttempt(0);
    previousRetry.current = retryKey;
  }, [retryKey, src]);

  useEffect(() => {
    const node = image.current;
    if (!src) {
      if (!sources.length) return;
      const retry = () => setAttempt(0);
      window.addEventListener('online', retry);
      return () => window.removeEventListener('online', retry);
    }
    if (!node || node.complete) return;
    // Lazy images in hidden pages must not spend their timeout off screen.
    let timer;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry.isIntersecting && !node.complete) {
        timer = setTimeout(() => {
          if (!node.complete && node === image.current) setAttempt(attempt + 1);
        }, 6000);
      }
    });
    const stop = () => { clearTimeout(timer); observer.disconnect(); };
    observer.observe(node);
    node.addEventListener('load', stop, { once: true });
    return () => { stop(); node.removeEventListener('load', stop); };
  }, [attempt, src, sources.length]);

  return src ? <img {...props} key={src} ref={image} src={src} decoding="async"
    referrerPolicy="no-referrer" onError={() => setAttempt(attempt + 1)} /> : fallback;
}

export default function CoverImage({ cover, alternate, fallback = null, ...props }) {
  const sources = posterSources(cover, alternate);
  return <CoverAttempt key={JSON.stringify(sources)} sources={sources} fallback={fallback} {...props} />;
}
