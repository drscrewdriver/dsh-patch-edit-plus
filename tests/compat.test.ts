import { afterEach, describe, expect, it, vi } from 'vitest'
import { installSettingsCompat, maybeVolatile } from '../src/compat.js'
import type { Config } from '../src/config.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('maybeVolatile', () => {
  it('wraps a schema field when the host line implements volatile()', () => {
    const wrapped = { volatile: true }
    const schema = { volatile: () => wrapped }
    expect(maybeVolatile(schema)).toBe(wrapped)
    expect(maybeVolatile(schema as unknown as object)).not.toBe(schema)
  })

  it('returns the field untouched when volatile() is absent', () => {
    const schema = { type: 'string' }
    expect(maybeVolatile(schema)).toBe(schema)
    expect(maybeVolatile(undefined as unknown as object)).toBeUndefined()
  })

  it('falls back to the original field when volatile() throws', () => {
    const schema = { volatile: () => { throw new TypeError('not on this line') } }
    expect(maybeVolatile(schema)).toBe(schema)
    expect(() => maybeVolatile(schema)).not.toThrow()
  })
})

describe('installSettingsCompat', () => {
  const entry = { conflictPolicy: 'fail' } as unknown as Config
  const schema = { marker: 'schema' }

  it('registers through settings.installSection when the instance exposes it', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const installSection = vi.fn()
    const settingsCtx = { settings: { installSection } }
    const ctx = { inject: (names: string[], callback: (sc: unknown) => void) => { expect(names).toEqual(['settings']); callback(settingsCtx) } }
    const hooks = { setSource: vi.fn(), onChange: vi.fn() }

    installSettingsCompat(ctx as never, 'dsh-patch-edit-plus', schema, entry, hooks)

    expect(installSection).toHaveBeenCalledTimes(1)
    const args = installSection.mock.calls[0]
    expect(args[0]).toBe(ctx)
    expect(args[1]).toBe('dsh-patch-edit-plus')
    expect(args[2]).toBe(schema)
    expect(args[3]).toBe(entry)
    expect(args[4]).toBe(hooks)
  })

  it('wires source and change hooks through settings.register when only register exists', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const scopeValue = { conflictPolicy: 'rename' } as unknown as Config
    let watcher: (() => void) | undefined
    const register = vi.fn(() => ({ get: () => scopeValue, watch: (cb: () => void) => { watcher = cb } }))
    const settingsCtx = { settings: { register } }
    const ctx = { inject: (_names: string[], callback: (sc: unknown) => void) => callback(settingsCtx) }
    const setSource = vi.fn()
    const onChange = vi.fn()

    installSettingsCompat(ctx as never, 'ns', schema, entry, { setSource, onChange })

    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0].slice(0, 3)).toEqual(['ns', schema, { base: entry }])
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(setSource).toHaveBeenCalledTimes(1)
    const source = setSource.mock.calls[0][0] as () => Config
    expect(source()).toBe(scopeValue)
    expect(typeof watcher).toBe('function')
    watcher?.()
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('does not throw when the settings face exposes neither API', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const installSection = vi.fn()
    const register = vi.fn()
    const ctx = { inject: (_names: string[], callback: (sc: unknown) => void) => callback({}) }

    expect(() => installSettingsCompat(ctx as never, 'ns', schema, entry, { setSource: vi.fn(), onChange: vi.fn() })).not.toThrow()
    await Promise.resolve()
    expect(installSection).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
  })

  it('survives a host without the sub-inject seam and warns once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const ctx = { inject: () => { throw new Error('no sub-inject') } }

    expect(() => installSettingsCompat(ctx as never, 'ns', schema, entry, { setSource: vi.fn(), onChange: vi.fn() })).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('settings sub-inject unavailable')
  })

  it('swallows a throwing settings callback and keeps the tool usable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const settingsCtx = { settings: { installSection: () => { throw new Error('boom') } } }
    const ctx = { inject: (_names: string[], callback: (sc: unknown) => void) => callback(settingsCtx) }

    expect(() => installSettingsCompat(ctx as never, 'ns', schema, entry, { setSource: vi.fn(), onChange: vi.fn() })).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('installSection unavailable')
  })
})
