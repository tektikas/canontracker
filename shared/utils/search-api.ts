// How research's web search is run (NUXT_SEARCH_API, runtimeConfig `searchApi`): `responses` (default) is the Responses API's
// built-in web_search tool at the provider; `aiproxy` is our own function tool `web_search` that the agent loop runs against
// the main AI connection's POST /search (aiproxy's Brave search), so no separate search connection is used.
export const searchViaAiproxy = (c: { searchApi?: unknown }) => String(c.searchApi ?? '').trim().toLowerCase() === 'aiproxy'
