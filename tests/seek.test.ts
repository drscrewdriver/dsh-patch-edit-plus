import { describe, expect, it } from 'vitest'
import { consumedLines, findSequence } from '../src/apply/seek.js'
import type { PatchLine } from '../src/parse/types.js'

const ctx = (text: string, kind: PatchLine['kind'] = 'context'): PatchLine => ({ kind, text })

describe('findSequence', () => {
  it('locates an exact sequence at the requested origin', () => {
    expect(findSequence(['a', 'b', 'c'], [ctx('b')], 0)).toBe(1)
    expect(findSequence(['a', 'b', 'c'], [ctx('b'), ctx('c')], 0)).toBe(1)
  })

  it('skips occurrences before the origin cursor', () => {
    expect(findSequence(['a', 'b', 'a'], [ctx('a')], 1)).toBe(2)
    expect(findSequence(['a', 'b', 'a'], [ctx('a')], 0)).toBe(0)
  })

  it('prefers an exact match over an earlier whitespace-tolerant one', () => {
    // Index 0 only matches after trimming; index 1 matches exactly, so the
    // exact comparator must win even though it is further away.
    expect(findSequence(['a  ', 'a'], [ctx('a')], 0)).toBe(1)
    expect(findSequence(['a  ', 'b'], [ctx('a')], 0)).toBe(0)
  })

  it('falls back to trimEnd tolerance when no exact match exists', () => {
    expect(findSequence(['a   ', 'b'], [ctx('a')], 0)).toBe(0)
    expect(findSequence(['b', 'a   '], [ctx('a')], 0)).toBe(1)
  })

  it('falls back to full trim when leading whitespace differs', () => {
    expect(findSequence(['  a'], [ctx('a')], 0)).toBe(0)
    expect(findSequence(['  a'], [ctx('b')], 0)).toBeNull()
  })

  it('returns null when the sequence is absent', () => {
    expect(findSequence(['a', 'b'], [ctx('zzz')], 0)).toBeNull()
    expect(findSequence(['a', 'b'], [ctx('a')], 0)).not.toBeNull()
  })

  it('returns null when the sequence is longer than the file', () => {
    expect(findSequence(['a'], [ctx('a'), ctx('b')], 0)).toBeNull()
    expect(findSequence([], [ctx('a')], 0)).toBeNull()
  })

  it('ignores add lines: only context and remove lines constrain the position', () => {
    expect(findSequence(['a', 'b'], [{ kind: 'add', text: 'new' }, ctx('b')], 0)).toBe(1)
    // The add line matches index 0 but must not pin the hunk there.
    expect(findSequence(['x', 'b'], [{ kind: 'add', text: 'x' }, ctx('b')], 0)).toBe(1)
  })

  it('returns the cursor for an all-add hunk and null past the end', () => {
    expect(findSequence(['a', 'b'], [{ kind: 'add', text: 'x' }], 1)).toBe(1)
    expect(findSequence(['a', 'b'], [{ kind: 'add', text: 'x' }], 3)).toBeNull()
  })

  it('endOfFile pins the search to the last possible position', () => {
    expect(findSequence(['a', 'a'], [ctx('a')], 0, { endOfFile: true })).toBe(1)
    expect(findSequence(['a', 'b', 'a'], [ctx('a')], 0, { endOfFile: true })).toBe(2)
  })

  it('endOfFile still fails when the tail does not match', () => {
    expect(findSequence(['a', 'b'], [ctx('a')], 0, { endOfFile: true })).toBeNull()
    expect(findSequence(['a', 'b'], [ctx('b')], 0, { endOfFile: true })).toBe(1)
  })
})

describe('consumedLines', () => {
  it('counts context and delete lines but not insertions', () => {
    expect(consumedLines({
      lines: [ctx('keep'), { kind: 'delete', text: 'gone' }, { kind: 'add', text: 'fresh' }, ctx('tail')],
    })).toBe(3)
    expect(consumedLines({ lines: [ctx('keep'), ctx('tail')] })).toBe(2)
  })

  it('is zero for an insertion-only hunk', () => {
    expect(consumedLines({ lines: [{ kind: 'add', text: 'x' }] })).toBe(0)
    expect(consumedLines({ lines: [] })).toBe(0)
  })
})
