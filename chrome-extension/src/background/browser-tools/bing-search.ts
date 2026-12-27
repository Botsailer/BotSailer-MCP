export function buildBingSearchUrl(query: string, language: string) {
  const url = new URL('https://www.bing.com/search');
  if (/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(language)) {
    url.searchParams.set('setlang', language);
    const region = language.split('-')[1];
    if (region?.length === 2) url.searchParams.set('cc', region.toUpperCase());
  }
  url.searchParams.set('q', query);
  return url;
}

// This function runs in the newly opened results tab and must have no module dependencies.
export function extractBingResults(query: string, limit: number) {
  const page = new URL(location.href);
  if (page.origin !== 'https://www.bing.com' || page.pathname !== '/search' || page.searchParams.get('q') !== query)
    return [];
  const results: { title: string; url: string; snippet: string }[] = [];
  const seen = new Set<string>();
  for (const card of document.querySelectorAll('#b_results .b_algo')) {
    const anchor = card.querySelector<HTMLAnchorElement>('h2 a[href]');
    if (!anchor) continue;
    try {
      let url = new URL(anchor.href);
      const encoded = url.searchParams.get('u');
      if (url.hostname === 'www.bing.com' && url.pathname === '/ck/a' && encoded?.startsWith('a1')) {
        const decoded = atob(encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/'));
        url = new URL(new TextDecoder().decode(Uint8Array.from(decoded, c => c.charCodeAt(0))));
      }
      if (!['https:', 'http:'].includes(url.protocol) || seen.has(url.href)) continue;
      seen.add(url.href);
      results.push({
        title: (anchor.innerText || '').trim().slice(0, 200),
        url: url.href,
        snippet: (card.querySelector<HTMLElement>('p')?.innerText || '').trim().slice(0, 360),
      });
      if (results.length >= limit) break;
    } catch {
      // Skip malformed links.
    }
  }
  return results;
}
