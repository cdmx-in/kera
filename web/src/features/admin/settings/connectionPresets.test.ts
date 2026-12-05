import { describe, expect, it } from 'vitest'
import type { Connection } from '../api'
import { applyPreset, backendLabel, connectionPresets } from './connectionPresets'

const blank: Connection = { id: '', kind: 'openai', base_url: '', prefix: '', model_ids: [], enabled: true, headers: {}, options: {}, sort: 0, managed: false, has_key: false }
const preset = (k: string) => connectionPresets.find((p) => p.key === k)!

describe('connection presets', () => {
  it('fills an empty draft with the vLLM and llama.cpp settings', () => {
    const v = applyPreset(blank, preset('vllm'))
    expect(v).toMatchObject({ id: 'vllm', kind: 'openai', base_url: 'http://127.0.0.1:8000/v1', options: { backend: 'vllm', local: true } })
    const l = applyPreset(blank, preset('llamacpp'))
    expect(l.options).toEqual({ backend: 'llamacpp', local: true })
    expect(backendLabel(l)).toBe('llama.cpp')
  })
  it('keeps a typed URL and id, and drops the previous preset options when switching', () => {
    const typed = applyPreset({ ...blank, id: 'gpu1', base_url: 'http://gpu1:8000/v1' }, preset('vllm'))
    expect(typed.id).toBe('gpu1')
    expect(typed.base_url).toBe('http://gpu1:8000/v1')
    const back = applyPreset(applyPreset(blank, preset('vllm')), preset('ollama'))
    expect(back).toMatchObject({ id: 'ollama', kind: 'ollama', base_url: 'http://127.0.0.1:11434', options: {} })
  })
  it('keeps forwarded headers', () => {
    const c = applyPreset({ ...blank, options: { forward_user_headers: { email: 'X-E' } } }, preset('vllm'))
    expect(c.options.forward_user_headers).toEqual({ email: 'X-E' })
  })
})
