import type { Connection } from '../api'

/** Ready-made starting points for the Add connection dialog. Only fields the admin would otherwise have to know are set. */
export interface ConnectionPreset {
  key: string
  label: string
  id: string
  kind: Connection['kind']
  base_url: string
  options: Connection['options']
  help: string
}

export const connectionPresets: ConnectionPreset[] = [
  { key: 'custom', label: 'Other', id: '', kind: 'openai', base_url: '', options: {}, help: 'Any OpenAI-compatible server, a gateway such as LiteLLM, or the Ollama and Responses kinds.' },
  { key: 'ollama', label: 'Ollama', id: 'ollama', kind: 'ollama', base_url: 'http://127.0.0.1:11434', options: {}, help: 'Ollama on this host or another one.' },
  {
    key: 'vllm',
    label: 'vLLM',
    id: 'vllm',
    kind: 'openai',
    base_url: 'http://127.0.0.1:8000/v1',
    options: { backend: 'vllm', local: true },
    help: 'vllm serve. For tools add --enable-auto-tool-choice and --tool-call-parser; see docs/vllm-llamacpp.md.',
  },
  {
    key: 'llamacpp',
    label: 'llama.cpp (llama-server)',
    id: 'llamacpp',
    kind: 'openai',
    base_url: 'http://127.0.0.1:8080/v1',
    options: { backend: 'llamacpp', local: true },
    help: 'llama-server with --jinja for tools and --alias for a readable model name; see docs/vllm-llamacpp.md.',
  },
]

/** The label of the server behind an OpenAI-compatible connection, or '' when none is named. */
export function backendLabel(c: Pick<Connection, 'options'>): string {
  return c.options.backend === 'vllm' ? 'vLLM' : c.options.backend === 'llamacpp' ? 'llama.cpp' : ''
}

/** Applies a preset to a draft. The URL is replaced only while it is empty or still another preset's address. */
export function applyPreset(c: Connection, p: ConnectionPreset): Connection {
  const own = connectionPresets.some((x) => x.base_url && x.base_url === c.base_url)
  return { ...c, id: c.id === '' || connectionPresets.some((x) => x.id && x.id === c.id) ? p.id : c.id, kind: p.kind, base_url: c.base_url === '' || own ? p.base_url : c.base_url, options: { ...stripBackend(c.options), ...p.options } }
}

function stripBackend(o: Connection['options']): Connection['options'] {
  const { backend: _b, local: _l, embedding: _e, ...rest } = o
  void _b
  void _l
  void _e
  return rest
}
