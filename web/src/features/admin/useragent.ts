// A user agent in words for the audit details: "Chrome 131 on macOS", "curl 8.5.0", "OpenAI Python SDK 1.54.3".
// Only what the string plainly says: anything it does not recognise returns null, and the page shows the raw
// string instead of a guess. The string comes from whoever made the request, so it is rendered as text only.

export type ClientKind = 'browser' | 'cli' | 'library' | 'kera'
export type Device = 'desktop' | 'phone' | 'tablet'

export interface Client {
  kind: ClientKind
  /** with its version: "Chrome 131", "Python requests 2.31.0" */
  name: string
  os?: string
  device?: Device
}

/** Command-line tools, HTTP libraries and SDKs: [pattern, kind, name]; the first group, if any, is the version. */
const tools: [RegExp, ClientKind, string][] = [
  [/^kera-pipeline\/v?(\S+)/i, 'kera', 'Kera command line'],
  [/^curl\/([\d.]+)/i, 'cli', 'curl'],
  [/^Wget\/([\d.]+)/i, 'cli', 'Wget'],
  [/^HTTPie\/([\d.]+)/i, 'cli', 'HTTPie'],
  [/PowerShell\/([\d.]+)/, 'cli', 'PowerShell'], // also WindowsPowerShell/5.1
  [/^PostmanRuntime\/([\d.]+)/, 'cli', 'Postman'],
  [/^insomnia\/([\d.]+)/i, 'cli', 'Insomnia'],
  [/^python-requests\/([\d.]+)/i, 'library', 'Python requests'],
  [/^python-httpx\/([\d.]+)/i, 'library', 'Python httpx'],
  [/^Python-urllib\/([\d.]+)/i, 'library', 'Python urllib'],
  [/\baiohttp\/([\d.]+)/i, 'library', 'Python aiohttp'],
  [/^axios\/([\d.]+)/i, 'library', 'axios'],
  [/^node-fetch(?:\/([\d.]+))?/i, 'library', 'node-fetch'],
  [/^(?:node|undici)$/i, 'library', 'Node.js fetch'],
  [/^Go-http-client\//, 'library', 'Go HTTP client'], // its number is the HTTP version, not Go's
  [/^okhttp\/([\d.]+)/i, 'library', 'OkHttp'],
  [/^Java\/([\d.]+)/, 'library', 'Java'],
]

/** Browsers, most specific first: Edge, Opera and Samsung Internet also say Chrome, Chrome also says Safari. */
const browsers: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
  [/\b(?:OPR|OPiOS)\/(\d+)/, 'Opera'],
  [/\bSamsungBrowser\/(\d+)/, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
  [/\bHeadlessChrome\/(\d+)/, 'Headless Chrome'], // automation: worth saying so
  [/\b(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
  [/\bVersion\/(\d+(?:\.\d+)?)(?: Mobile\/\S+)? Safari\//, 'Safari'],
]

const dotted = (v?: string) => v?.replace(/_/g, '.')

function os(ua: string): string | undefined {
  let m: RegExpMatchArray | null
  if ((m = ua.match(/iPad;.*? OS ([\d_]+)/))) return `iPadOS ${dotted(m[1])}`
  if ((m = ua.match(/iPhone;.*? OS ([\d_]+)/))) return `iOS ${dotted(m[1])}`
  if ((m = ua.match(/Android (\d+(?:\.\d+)?)/))) return `Android ${m[1]}`
  if (/CrOS/.test(ua)) return 'ChromeOS'
  if (/Mac OS X/.test(ua)) return 'macOS' // its version number has been frozen at 10.15.7 for years: not shown
  if (/Windows NT/.test(ua)) return 'Windows' // 10 and 11 send the same string
  if (/Linux/.test(ua)) return 'Linux'
}

export function parseUserAgent(ua: string): Client | null {
  ua = ua.trim()
  if (!ua) return null
  const sdk = ua.match(/^(OpenAI|Anthropic)\/(Python|JS) ([\d.]+)/i) // the official SDKs: "OpenAI/Python 1.54.3"
  if (sdk) return { kind: 'library', name: `${sdk[1]} ${sdk[2].toUpperCase() === 'JS' ? 'JavaScript' : 'Python'} SDK ${sdk[3]}` }
  for (const [re, kind, name] of tools) {
    const m = ua.match(re)
    if (m) return { kind, name: m[1] ? `${name} ${m[1]}` : name }
  }
  if (!ua.startsWith('Mozilla/5.0 (')) return null
  for (const [re, name] of browsers) {
    const m = ua.match(re)
    if (m) {
      const device: Device = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'tablet' : /Mobile|iPhone|Android/.test(ua) ? 'phone' : 'desktop'
      return { kind: 'browser', name: `${name} ${m[1]}`, os: os(ua), device }
    }
  }
  return null
}

/** "Chrome 131 on macOS", "curl 8.5.0". */
export const clientText = (c: Client) => c.name + (c.os ? ` on ${c.os}` : '')
