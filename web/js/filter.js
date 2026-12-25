// Which recipes the library shows. Pure functions, so they can be tested without a page.

import { filmById, isMono } from './fuji.js';

// Tags that have their own filter (Color, Black & white), so they get no tag button.
const TYPE_TAGS = new Set(['color', 'bw']);

// filters: { q, film, source: 'all' | 'popular' | 'mine', type: '' | 'color' | 'bw', tags: Set }.
// A recipe must have every selected tag.
export function matchesFilters(r, filters) {
  if (filters.source === 'mine' && r.source !== 'mine') return false;
  if (filters.source === 'popular' && r.source !== 'popular') return false;
  if (filters.type) {
    const mono = isMono(r.film);
    if (filters.type === 'color' && mono) return false;
    if (filters.type === 'bw' && !mono) return false;
  }
  const tags = r.tags || [];
  for (const t of filters.tags || []) if (!tags.includes(t)) return false;
  if (filters.film && r.film !== filters.film) return false;
  if (filters.q) {
    const hay = [r.name, r.description, r.by, filmById[r.film]?.label, ...tags].join(' ').toLowerCase();
    if (!filters.q.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
  }
  return true;
}

// [tag, count] for every tag the recipes use, except color and bw: most used first, then by name.
export function tagCounts(recipes) {
  const counts = new Map();
  for (const r of recipes) {
    for (const t of new Set(r.tags || [])) if (!TYPE_TAGS.has(t)) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
