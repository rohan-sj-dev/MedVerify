// A web search for the AI agent that needs no key: DuckDuckGo's plain HTML
// results page, opened with our own safe opener (link.js).
//
// Gemini has its own Google Search, but the free tier does not include it
// (the API refuses the request), so on the free tier the agent searches here.
// It returns only links and their titles: a search result is never an answer,
// the agent must open the page itself.

import { fetchPage, pageLinks } from './link.js';

const MAX_RESULTS = 8;

// DuckDuckGo wraps each result: https://duckduckgo.com/l/?uddg=<the real address>
function target(url) {
  try {
    const u = new URL(url.replace(/&amp;/g, '&'));
    if (!/duckduckgo\.com$/.test(u.hostname)) return null;
    const real = u.searchParams.get('uddg');
    return real && /^https?:\/\//.test(real) ? real : null;
  } catch {
    return null;
  }
}

/**
 * @param query  what to search for
 * @param open   opens a page (fetchPage by default)
 * @returns      [{ url, title }], at most 8, without ads or repeats
 */
export async function searchWeb(query, open = fetchPage) {
  const page = await open(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
  const seen = new Set();
  const results = [];
  for (const link of pageLinks(page, 200)) {
    const url = target(link.url);
    if (!url || !link.label || seen.has(url) || /duckduckgo\.com\/y\.js|ad_domain|ad_provider/.test(url)) continue;
    seen.add(url);
    results.push({ url, title: link.label });
    if (results.length === MAX_RESULTS) break;
  }
  return results;
}
