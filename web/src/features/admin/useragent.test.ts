import { describe, expect, it } from 'vitest'
import { clientText, parseUserAgent } from './useragent'

// Real user agents, as browsers, tools and SDKs send them.
const cases: [string, string | null, string?, string?][] = [
  // [user agent, text, kind, device]
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome 131 on macOS', 'browser', 'desktop'],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge 131 on Windows', 'browser', 'desktop'],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 OPR/114.0.0.0', 'Opera 114 on Windows', 'browser', 'desktop'],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox 133 on Linux', 'browser', 'desktop'],
  ['Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0', 'Firefox 120 on Linux', 'browser', 'desktop'],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari 18.1 on macOS', 'browser', 'desktop'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1', 'Safari 17.6 on iOS 17.6', 'browser', 'phone'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1', 'Chrome 131 on iOS 18.1', 'browser', 'phone'],
  ['Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 'Safari 17.5 on iPadOS 17.5', 'browser', 'tablet'],
  ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 'Chrome 131 on Android 10', 'browser', 'phone'],
  ['Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Safari/537.36', 'Samsung Internet 26 on Android 14', 'browser', 'tablet'],
  ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome 131 on ChromeOS', 'browser', 'desktop'],
  ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36', 'Headless Chrome 131 on Linux', 'browser', 'desktop'],
  ['curl/8.5.0', 'curl 8.5.0', 'cli'],
  ['Wget/1.21.4', 'Wget 1.21.4', 'cli'],
  ['HTTPie/3.2.4', 'HTTPie 3.2.4', 'cli'],
  ['Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0.19045; en-US) PowerShell/7.4.6', 'PowerShell 7.4.6', 'cli'],
  ['Mozilla/5.0 (Windows NT; Windows NT 10.0; en-US) WindowsPowerShell/5.1.19041.5007', 'PowerShell 5.1.19041.5007', 'cli'],
  ['PostmanRuntime/7.42.0', 'Postman 7.42.0', 'cli'],
  ['python-requests/2.32.3', 'Python requests 2.32.3', 'library'],
  ['python-httpx/0.27.2', 'Python httpx 0.27.2', 'library'],
  ['Python/3.12 aiohttp/3.10.10', 'Python aiohttp 3.10.10', 'library'],
  ['Python-urllib/3.12', 'Python urllib 3.12', 'library'],
  ['OpenAI/Python 1.54.3', 'OpenAI Python SDK 1.54.3', 'library'],
  ['OpenAI/JS 4.73.0', 'OpenAI JavaScript SDK 4.73.0', 'library'],
  ['Anthropic/Python 0.39.0', 'Anthropic Python SDK 0.39.0', 'library'],
  ['axios/1.7.7', 'axios 1.7.7', 'library'],
  ['node-fetch/1.0 (+https://github.com/bitinn/node-fetch)', 'node-fetch 1.0', 'library'],
  ['node', 'Node.js fetch', 'library'],
  ['Go-http-client/1.1', 'Go HTTP client', 'library'],
  ['okhttp/4.12.0', 'OkHttp 4.12.0', 'library'],
  ['kera-pipeline/v1.2.0-3-gabc1234', 'Kera command line 1.2.0-3-gabc1234', 'kera'],
  // not sure: the page shows the raw string
  ['Mozilla/5.0 Test', null],
  ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', null],
  ['MyInternalTool/2.0', null],
  ['<script>alert(1)</script>', null],
  ['', null],
]

describe('parseUserAgent', () => {
  it.each(cases)('%s', (ua, text, kind, device) => {
    const c = parseUserAgent(ua)
    if (text === null) return expect(c).toBeNull()
    expect(c && clientText(c)).toBe(text)
    expect(c?.kind).toBe(kind)
    expect(c?.device).toBe(device)
  })
})
