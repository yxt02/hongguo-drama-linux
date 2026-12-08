import React, { useState } from 'react';
import { coverCandidates } from '../native/cover-url.mjs';

function CoverAttempt({ cover, fallback, ...props }) {
  const [attempt, setAttempt] = useState(0);
  const src = coverCandidates(cover)[attempt];
  return src ? <img {...props} src={src} referrerPolicy="no-referrer" onError={() => setAttempt(attempt + 1)} /> : fallback;
}

export default function CoverImage({ cover, fallback = null, ...props }) {
  return <CoverAttempt key={cover || ''} cover={cover} fallback={fallback} {...props} />;
}
