// Explicit operator search. Never fetch a URL supplied by a participant or
// model. Only the search field is sent to Wikipedia, without credentials.
export async function research(keywords, signal, fetchImpl = fetch) {
  const query = keywords.trim()
  if (!query || query.length > 90) throw Error('请输入 1 至 90 字的检索词')
  const url = new URL('https://zh.wikipedia.org/w/api.php')
  url.search = new URLSearchParams({ action: 'query', format: 'json', origin: '*',
    list: 'search', srsearch: query, srlimit: '3', srprop: 'snippet' })
  const res = await fetchImpl(url.href, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
  if (!res.ok) throw Error('检索失败')
  const rows = (await res.json()).query?.search || []
  return rows.filter(row => Number.isSafeInteger(row.pageid) && row.pageid > 0).slice(0,3).map(row => ({
    url: 'https://zh.wikipedia.org/?curid=' + row.pageid,
    text: (String(row.title) + ' · ' + String(row.snippet).replace(/<[^>]*>/g, '')).slice(0, 650),
  }))
}
