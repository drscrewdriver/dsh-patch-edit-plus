import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile, statFile, writeFile } from '../src/fsops.js'
import { PatchError } from '../src/errors.js'
import { sandboxDenied } from './helpers.js'

const target = { targetKey: '/work/a.txt', displayPath: 'a.txt' } as never
const exec = { signal: new AbortController().signal } as never

afterEach(() => {
  vi.restoreAllMocks()
})

describe('writeFile intent dance', () => {
  it('runs waterfall -> writeText -> emit and forwards every seam value', async () => {
    const intent = { kind: 'replaceIfVersion', version: 'v:1' }
    const writeText = vi.fn(async (_t: unknown, _c: string, _i: unknown, _s: unknown, _p: unknown) => ({ version: 'v:2' }))
    const emit = vi.fn()
    const waterfall = vi.fn(async (_event: string, _t: unknown, _x: unknown, _next: () => unknown) => intent)
    const ctx = { fs: { writeText }, waterfall, emit } as never

    const outcome = await writeFile(ctx, exec, target, 'hello', 'policy' as never)

    expect(outcome).toEqual({ version: 'v:2' })
    expect(waterfall).toHaveBeenCalledTimes(1)
    expect(waterfall.mock.calls[0][0]).toBe('fs/write-intent')
    expect(waterfall.mock.calls[0][1]).toBe(target)
    expect(waterfall.mock.calls[0][2]).toBe(exec)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0].slice(0, 2)).toEqual([target, 'hello'])
    expect(writeText.mock.calls[0][2]).toBe(intent)
    expect(writeText.mock.calls[0][3]).toBe(exec.signal)
    expect(writeText.mock.calls[0][4]).toBe('policy')
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0]).toBe('fs/observed')
    expect(emit.mock.calls[0][1]).toBe(target)
    expect(emit.mock.calls[0][2]).toEqual({ kind: 'present', version: 'v:2' })
    expect(emit.mock.calls[0][3]).toBe(exec)
  })

  it('degrades to a plain 2-arg write on an old host line and warns only once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const writeText = vi.fn(async (_t: unknown, _c: string) => ({ version: 'v:1' }))
    const waterfall = vi.fn()
    const ctx = { fs: { writeText }, waterfall, emit: () => {} } as never

    const first = await writeFile(ctx, exec, target, 'a', undefined)
    const second = await writeFile(ctx, exec, target, 'b', undefined)

    expect(first).toEqual({ version: 'v:1' })
    expect(second).toEqual({ version: 'v:1' })
    expect(waterfall).not.toHaveBeenCalled()
    expect(writeText.mock.calls.map((c) => c[1])).toEqual(['a', 'b'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('read-before-write intent gate is unavailable')
  })

  it('rethrows a sandbox denial unchanged instead of wrapping it as IO', async () => {
    const denial = sandboxDenied('a.txt', 'workspace-write')
    const ctx = {
      fs: { writeText: async () => { throw denial } },
      waterfall: async (_event: string, _t: unknown, _x: unknown, next: () => unknown) => next(),
      emit: () => {},
    } as never
    let caught: unknown
    try {
      await writeFile(ctx, exec, target, 'x', undefined)
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(denial)
    expect(caught instanceof PatchError).toBe(false)
    expect((caught as { code?: string }).code).toBe('FS_SANDBOX_DENIED')
  })

  it('wraps a genuine backend failure as an IO PatchError naming the file', async () => {
    const ctx = {
      fs: { writeText: async () => { throw new Error('disk full') } },
      waterfall: async (_event: string, _t: unknown, _x: unknown, next: () => unknown) => next(),
      emit: () => {},
    } as never
    const failing = writeFile(ctx, exec, target, 'x', undefined)
    await expect(failing).rejects.toThrowError(/failed to write "a.txt": disk full/)
    await expect(failing).rejects.toHaveProperty('code', 'IO')
  })
})

describe('read/stat seams', () => {
  it('returns the file text from the provider', async () => {
    const readText = vi.fn(async (_t: unknown, _s: unknown) => 'body')
    const ctx = { fs: { readText } } as never
    expect(await readFile(ctx, exec, target)).toBe('body')
    expect(readText.mock.calls[0][1]).toBe((exec as { signal: unknown }).signal)
  })

  it('wraps a read failure as an IO PatchError', async () => {
    const ctx = { fs: { readText: async () => { throw new Error('gone') } } } as never
    try {
      await readFile(ctx, exec, target)
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(PatchError)
      expect((error as PatchError).code).toBe('IO')
      expect((error as PatchError).message).toContain('failed to read "a.txt": gone')
    }
  })

  it('passes through an absent stat and wraps a stat failure as IO', async () => {
    const absent = { fs: { stat: async () => undefined } } as never
    expect(await statFile(absent, exec, target)).toBeUndefined()
    const broken = { fs: { stat: async () => { throw new Error('eacces') } } } as never
    await expect(statFile(broken, exec, target)).rejects.toThrowError(/failed to stat "a.txt": eacces/)
  })
})
