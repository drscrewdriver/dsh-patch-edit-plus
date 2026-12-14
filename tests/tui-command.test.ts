import { describe, expect, it, vi } from 'vitest'
import {
  clip,
  describeSection,
  registerPatchCommand,
  renderLines,
  runPatchCommand,
} from '../src/tui-command.js'
import type { ConsoleDeps } from '../src/tui-command.js'

const deps = (section: Record<string, unknown> | undefined, line = (key: string, value: string) => `  ${key}: ${value}`): ConsoleDeps => ({
  ns: 'dsh-patch-edit-plus',
  line,
  section: () => section,
})

describe('clip', () => {
  it('flattens newlines and trims trailing whitespace', () => {
    expect(clip('a\r\nb\nc   ')).toBe('a b c')
    expect(clip('   ')).toBe('')
  })

  it('truncates past the width with a single ellipsis', () => {
    const clipped = clip('x'.repeat(50), 10)
    expect(clipped).toHaveLength(10)
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipped.startsWith('xxxxxxxxx')).toBe(true)
  })

  it('defaults to 100 columns', () => {
    expect(clip('y'.repeat(120))).toHaveLength(100)
    expect(clip('short')).toBe('short')
  })
})

describe('renderLines', () => {
  it('joins the lines when they fit the limit', () => {
    expect(renderLines(['a', 'b'], 5)).toBe('a\nb')
    expect(renderLines([], 5)).toBe('')
  })

  it('keeps limit-1 lines and reports the remainder', () => {
    const rendered = renderLines(['a', 'b', 'c', 'd'], 2)
    expect(rendered.split('\n')).toHaveLength(2)
    expect(rendered.split('\n')[0]).toBe('a')
    expect(rendered).toContain('… 还有 3 行，加 --all 查看')
  })
})

describe('describeSection', () => {
  const settings = (raw: unknown) => ({ get: (name: string) => (name === 'settings' ? { describe: () => raw } : undefined) })

  it('returns the value whose ns matches', () => {
    const ctx = settings([
      { ns: 'other', value: { toolName: 'x' } },
      { ns: 'dsh-patch-edit-plus', value: { toolName: 'apply_patch', conflictPolicy: 'fail' } },
    ])
    expect(describeSection(ctx as never, 'dsh-patch-edit-plus')).toEqual({ toolName: 'apply_patch', conflictPolicy: 'fail' })
    expect(describeSection(ctx as never, 'other')).toEqual({ toolName: 'x' })
  })

  it('accepts the { namespaces } envelope', () => {
    const ctx = settings({ namespaces: [{ ns: 'dsh-patch-edit-plus', value: { toolName: 'apply_patch' } }] })
    expect(describeSection(ctx as never, 'dsh-patch-edit-plus')).toEqual({ toolName: 'apply_patch' })
    expect(describeSection(ctx as never, 'other-ns')).toEqual({ toolName: 'apply_patch' })
  })

  it('falls back to the row that carries the needle', () => {
    const ctx = settings([
      { ns: 'unknown', value: { other: 1 } },
      { ns: 'unknown-2', value: { toolName: 'apply_patch' } },
    ])
    expect(describeSection(ctx as never, 'dsh-patch-edit-plus')).toEqual({ toolName: 'apply_patch' })
    expect(describeSection(ctx as never, 'dsh-patch-edit-plus', 'absent-needle')).toBeUndefined()
  })

  it('returns undefined without a settings service or a describable list', () => {
    expect(describeSection({} as never, 'ns')).toBeUndefined()
    expect(describeSection(settings(null) as never, 'ns')).toBeUndefined()
    expect(describeSection(settings({ namespaces: 'nope' }) as never, 'ns')).toBeUndefined()
  })
})

describe('runPatchCommand', () => {
  it('renders help with the flag summary', () => {
    const result = runPatchCommand('help', deps(undefined))
    expect(result.kind).toBe('success')
    expect(result.text).toContain('/patch config')
    expect(result.text).toContain('--json')
  })

  it('wraps help in the documented JSON envelope', () => {
    const parsed = JSON.parse(runPatchCommand('help --json', deps(undefined)).text) as { ok: boolean; cmd: string; data: { help: boolean } }
    expect(parsed.ok).toBe(true)
    expect(parsed.cmd).toBe('patch')
    expect(parsed.data.help).toBe(true)
  })

  it('rejects an unknown subcommand with a next step', () => {
    const result = runPatchCommand('wat', deps({ toolName: 'apply_patch' }))
    expect(result.kind).toBe('error')
    expect(result.text).toContain('未知子命令 "wat"')
    expect(result.text).toContain('/patch help')
  })

  it('reports a missing settings section as an error, and as JSON with ok:false', () => {
    const plain = runPatchCommand('config', deps(undefined))
    expect(plain.kind).toBe('error')
    expect(plain.text).toContain('dsh-patch-edit-plus')
    const parsed = JSON.parse(runPatchCommand('config --json', deps(undefined)).text) as { ok: boolean; error: { message: string } }
    expect(parsed.ok).toBe(false)
    expect(parsed.error.message).toContain('dsh-patch-edit-plus')
  })

  it('echoes every field of the settings section through the injected formatter', () => {
    const section = { toolName: 'apply_patch', conflictPolicy: 'fail', deleteBackend: 'shell' }
    const result = runPatchCommand('config', deps(section))
    expect(result.kind).toBe('success')
    expect(result.text).toContain('toolName: apply_patch')
    expect(result.text).toContain('conflictPolicy: fail')
    expect(result.text).toContain('deleteBackend: shell')
  })

  it('treats an empty invocation as config and never leaks more than 14 fields', () => {
    const section = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v']))
    const result = runPatchCommand('', deps(section))
    expect(result.kind).toBe('success')
    expect(result.text.split('\n')[0]).toBe('patch — 设置节（只读）')
    expect(result.text).toContain('… 还有 6 个字段')
  })

  it('returns the section itself as the JSON data payload', () => {
    const section = { toolName: 'apply_patch' }
    const parsed = JSON.parse(runPatchCommand('--json', deps(section)).text) as { ok: boolean; data: Record<string, unknown> }
    expect(parsed.ok).toBe(true)
    expect(parsed.data).toEqual(section)
  })
})

describe('registerPatchCommand', () => {
  it('does nothing when the host exposes no command registry', () => {
    expect(() => registerPatchCommand({} as never, deps(undefined))).not.toThrow()
    expect(() => registerPatchCommand({ commands: {} } as never, deps(undefined))).not.toThrow()
  })

  it('registers the patch command and routes input through the renderer', () => {
    const register = vi.fn()
    registerPatchCommand({ commands: { register } } as never, deps(undefined))
    expect(register).toHaveBeenCalledTimes(1)
    const definition = register.mock.calls[0][0] as { name: string; handler: (inv: { rawInput?: string }) => { kind: string; text: string } }
    expect(definition.name).toBe('patch')
    const answer = definition.handler({ rawInput: 'help' })
    expect(answer.kind).toBe('success')
    expect(answer.text).toContain('patch — apply_patch')
  })
})
