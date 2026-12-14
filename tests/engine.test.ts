import { describe, expect, it } from 'vitest'
import { applyHunksToContent, applyPatch, isPureMove, verifyPatch } from '../src/apply/engine.js'
import type { Hunk, PatchLine } from '../src/parse/types.js'
import { PatchError } from '../src/errors.js'

const line = (kind: PatchLine['kind'], text: string): PatchLine => ({ kind, text })
const hunk = (lines: PatchLine[], extra: Partial<Hunk> = {}): Hunk => ({ lines, endOfFile: false, ...extra })
const target = (key: string) => ({ targetKey: key, displayPath: key.replace('/work/', '') }) as never
const exec = { signal: new AbortController().signal } as never
const cfg = { deleteBackend: 'shell', shellDialect: 'posix', maxFiles: 64, followSymlinks: false } as never

interface Harness {
  ctx: never
  writes: { key: string; content: string; sandboxPolicy: unknown }[]
}

function harness(files: Record<string, string> = {}): Harness {
  const writes: Harness['writes'] = []
  const ctx = {
    fs: {
      stat: async (t: { targetKey: string }) => (files[t.targetKey] === undefined ? undefined : { targetKey: t.targetKey, kind: 'file' }),
      readText: async (t: { targetKey: string }) => {
        const value = files[t.targetKey]
        if (value === undefined) throw new Error('missing')
        return value
      },
      writeText: async (t: { targetKey: string }, content: string, _intent: unknown, _signal: unknown, policy: unknown) => {
        writes.push({ key: t.targetKey, content, sandboxPolicy: policy })
        return { version: 'v:test' }
      },
    },
    waterfall: async (_event: string, _t: unknown, _x: unknown, next: () => unknown) => next(),
    emit: () => {},
    shell: {
      resolve: (path: string) => ({ path }),
      execute: async () => ({ result: async () => ({ exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 0, stdout: { text: '' }, stderr: { text: '' } }) }),
    },
  }
  return { ctx: ctx as never, writes }
}

const plan = (entries: { op: unknown; key: string }[]) =>
  ({ format: 'unified', entries: entries.map((e) => ({ op: e.op, target: target(e.key) })) }) as never

describe('applyHunksToContent', () => {
  it('replaces context-matched lines and keeps the file tail newline', () => {
    const after = applyHunksToContent('a.txt', 'one\ntwo\nthree\n', [hunk([
      line('context', 'one'), line('delete', 'two'), line('add', 'TWO'), line('context', 'three'),
    ], { oldStart: 1 })])
    expect(after).toBe('one\nTWO\nthree\n')
    expect(after.endsWith('\n')).toBe(true)
  })

  it('normalizes CRLF for matching and writes the file back in CRLF', () => {
    const after = applyHunksToContent('a.txt', 'a\r\nb\r\n', [hunk([line('delete', 'b'), line('add', 'B')])])
    expect(after).toBe('a\r\nB\r\n')
    expect(after.includes('\r\n')).toBe(true)
  })

  it('appends a tail insertion with a terminating newline', () => {
    expect(applyHunksToContent('a.txt', 'x\n', [hunk([line('context', 'x'), line('add', 'y')])])).toBe('x\ny\n')
    expect(applyHunksToContent('a.txt', 'x\n', [hunk([line('add', 'y'), line('context', 'x')])])).toBe('y\nx\n')
  })

  it('honours the new-side no-newline marker on a tail insertion', () => {
    expect(applyHunksToContent('a.txt', 'x\n', [hunk([line('context', 'x'), line('add', 'y')], { newNoNewline: true })])).toBe('x\ny')
    expect(applyHunksToContent('a.txt', 'x', [hunk([line('context', 'x'), line('add', 'y')], { newNoNewline: true })])).toBe('x\ny')
  })

  it('preserves a missing tail newline when the hunk does not reach the end', () => {
    const after = applyHunksToContent('a.txt', 'a\nb', [hunk([line('delete', 'a'), line('add', 'A')])])
    expect(after).toBe('A\nb')
    expect(after.endsWith('b')).toBe(true)
  })

  it('keeps a missing tail newline when the last hunk ends on a context line', () => {
    const after = applyHunksToContent('a.txt', 'a\nb', [hunk([line('delete', 'a'), line('add', 'A'), line('context', 'b')])])
    expect(after).toBe('A\nb')
    expect(after.endsWith('\n')).toBe(false)
  })

  it('applies several hunks in order, once each', () => {
    const after = applyHunksToContent('a.txt', 'a\nb\nc\nd\n', [
      hunk([line('delete', 'b'), line('add', 'B')], { oldStart: 2 }),
      hunk([line('delete', 'd'), line('add', 'D')], { oldStart: 4 }),
    ])
    expect(after).toBe('a\nB\nc\nD\n')
    expect(after.split('\n').filter((l) => l === 'B')).toHaveLength(1)
  })

  it('pins a hunk to end of file when the marker is present', () => {
    const after = applyHunksToContent('a.txt', 'same\nsame\n', [hunk([line('delete', 'same'), line('add', 'last')], { endOfFile: true })])
    expect(after).toBe('same\nlast\n')
    expect(after.startsWith('same\n')).toBe(true)
  })

  it('throws a VALIDATION error with the four-part diagnostic on mismatch', () => {
    try {
      applyHunksToContent('dir/a.txt', 'one\n', [hunk([line('delete', 'nope'), line('add', 'x')])])
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(PatchError)
      const failure = error as PatchError
      expect(failure.code).toBe('VALIDATION')
      expect(failure.message).toContain('Hunk 1 of "dir/a.txt"')
      expect(failure.message).toContain('Search started at line 1')
      expect(failure.message).toContain('Expected lines:')
    }
  })
})

describe('verifyPatch', () => {
  it('computes an add in memory and writes nothing', async () => {
    const rig = harness()
    const changes = await verifyPatch(rig.ctx, exec, plan([{
      key: '/work/a.txt',
      op: { kind: 'add', path: 'a.txt', lines: ['x', 'y'], trailingNewline: true },
    }]), cfg)
    expect(changes).toHaveLength(1)
    expect(changes[0].before).toBeNull()
    expect(changes[0].after).toBe('x\ny\n')
    expect(rig.writes).toHaveLength(0)
  })

  it('drops the terminating newline for an add without trailingNewline', async () => {
    const rig = harness()
    const changes = await verifyPatch(rig.ctx, exec, plan([{
      key: '/work/a.txt',
      op: { kind: 'add', path: 'a.txt', lines: ['x'], trailingNewline: false },
    }]), cfg)
    expect(changes[0].after).toBe('x')
    expect((changes[0].after ?? '').endsWith('\n')).toBe(false)
  })

  it('refuses an add over an existing file with CONFLICT', async () => {
    const rig = harness({ '/work/a.txt': 'old\n' })
    await expect(verifyPatch(rig.ctx, exec, plan([{
      key: '/work/a.txt',
      op: { kind: 'add', path: 'a.txt', lines: ['x'], trailingNewline: true },
    }]), cfg)).rejects.toThrowError(/already exists/)
    expect(rig.writes).toHaveLength(0)
  })

  it('refuses a delete of a missing file with CONFLICT', async () => {
    const rig = harness()
    const failing = verifyPatch(rig.ctx, exec, plan([{
      key: '/work/gone.txt',
      op: { kind: 'delete', path: 'gone.txt' },
    }]), cfg)
    await expect(failing).rejects.toThrowError(/Cannot delete "gone.txt"/)
    await expect(failing).rejects.toHaveProperty('code', 'CONFLICT')
  })

  it('recomputes an update against the file content already on disk', async () => {
    const rig = harness({ '/work/a.txt': 'one\ntwo\n' })
    const changes = await verifyPatch(rig.ctx, exec, plan([{
      key: '/work/a.txt',
      op: { kind: 'update', path: 'a.txt', hunks: [hunk([line('delete', 'two'), line('add', 'TWO')], { oldStart: 2 })] },
    }]), cfg)
    expect(changes[0].before).toBe('one\ntwo\n')
    expect(changes[0].after).toBe('one\nTWO\n')
    expect(rig.writes).toHaveLength(0)
  })

  it('leaves unchanged content untouched for a hunk-less update', async () => {
    const rig = harness({ '/work/a.txt': 'same\n' })
    const changes = await verifyPatch(rig.ctx, exec, plan([{
      key: '/work/a.txt',
      op: { kind: 'update', path: 'a.txt', moveTo: 'b.txt', hunks: [] },
    }]), cfg)
    expect(changes[0].after).toBe('same\n')
    expect(changes[0].after).toBe(changes[0].before)
  })
})

describe('applyPatch', () => {
  it('writes adds and changed updates, skipping an unchanged update', async () => {
    const rig = harness()
    const changes = [
      { entry: { op: { kind: 'add', path: 'n.txt' }, target: target('/work/n.txt') }, before: null, after: 'x\n' },
      { entry: { op: { kind: 'update', path: 'a.txt', hunks: [] }, target: target('/work/a.txt') }, before: 'a\n', after: 'b\n' },
      { entry: { op: { kind: 'update', path: 's.txt', hunks: [] }, target: target('/work/s.txt') }, before: 'same\n', after: 'same\n' },
    ] as never
    await applyPatch(rig.ctx, exec, changes, cfg, undefined)
    expect(rig.writes).toHaveLength(2)
    expect(rig.writes[0]).toMatchObject({ key: '/work/n.txt', content: 'x\n' })
    expect(rig.writes[1]).toMatchObject({ key: '/work/a.txt', content: 'b\n' })
  })
})

describe('isPureMove', () => {
  const change = (op: Record<string, unknown>, withMoveTarget = true) => ({
    entry: { op, target: target('/work/a.txt'), ...(withMoveTarget ? { moveToTarget: target('/work/b.txt') } : {}) },
    before: 'x\n',
    after: 'x\n',
  }) as never

  it('is true for an update with no hunks and a move destination', () => {
    const pure = change({ kind: 'update', path: 'a.txt', moveTo: 'b.txt', hunks: [] })
    expect(isPureMove(pure)).toBe(true)
    expect((pure.entry.op as { hunks: unknown[] }).hunks).toHaveLength(0)
  })

  it('is false once the update carries hunks', () => {
    expect(isPureMove(change({ kind: 'update', path: 'a.txt', moveTo: 'b.txt', hunks: [hunk([line('add', 'x')])] }))).toBe(false)
    expect(isPureMove(change({ kind: 'update', path: 'a.txt', hunks: [hunk([line('add', 'x')])] }, false))).toBe(false)
  })

  it('is false for a non-update op or a missing move destination', () => {
    expect(isPureMove(change({ kind: 'add', path: 'a.txt', lines: [], trailingNewline: true }))).toBe(false)
    expect(isPureMove(change({ kind: 'update', path: 'a.txt', moveTo: 'b.txt', hunks: [] }, false))).toBe(false)
  })
})
