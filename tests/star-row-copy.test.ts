import { afterEach, describe, expect, it } from 'vitest'
import { mountStarRow } from '../src/client/star-row-copy.js'

interface FakeElement {
  tagName: string
  id: string
  className: string
  textContent: string
  attributes: Record<string, string>
  dataset: Record<string, string>
  children: FakeElement[]
  appendChild(child: FakeElement): FakeElement
  setAttribute(name: string, value: string): void
}

class FakeDocument {
  readonly head: FakeElement
  readonly documentElement: { lang: string }
  private readonly byId = new Map<string, FakeElement>()

  constructor(lang = 'en') {
    this.head = this.element('head')
    this.documentElement = { lang }
    this.head.appendChild = (child: FakeElement) => {
      if (child.id !== '') this.byId.set(child.id, child)
      this.head.children.push(child)
      return child
    }
  }

  private element(tagName: string): FakeElement {
    const node: FakeElement = {
      tagName,
      id: '',
      className: '',
      textContent: '',
      attributes: {},
      dataset: {},
      children: [],
      appendChild(child: FakeElement) {
        node.children.push(child)
        return child
      },
      setAttribute(name: string, value: string) {
        node.attributes[name] = value
      },
    }
    return node
  }

  createElement(tagName: string): FakeElement {
    return this.element(tagName)
  }

  createElementNS(_ns: string, tagName: string): FakeElement {
    return this.element(tagName)
  }

  getElementById(id: string): FakeElement | undefined {
    return this.byId.get(id)
  }
}

afterEach(() => {
  delete (globalThis as { document?: unknown }).document
})

const row = (doc: FakeDocument) => mountStarRow(doc as unknown as Document) as unknown as FakeElement
/** Mount against a fake document that is also the ambient one (language detection reads the global). */
const rowIn = (lang: string): FakeElement => {
  const doc = new FakeDocument(lang)
  ;(globalThis as { document?: unknown }).document = doc
  return row(doc)
}

describe('mountStarRow', () => {
  it('builds a single anchor row pointing at the repository', () => {
    const node = row(new FakeDocument())
    const link = node as unknown as { href?: string; target?: string; rel?: string }
    expect(node.tagName).toBe('a')
    expect(node.className).toBe('dsh-star-row')
    expect(link.href).toBe('https://github.com/drscrewdriver/dsh-patch-edit-plus')
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noreferrer')
    expect(node.dataset.starNs).toBe('patch-edit')
  })

  it('renders the GitHub mark svg before the owner/name label', () => {
    const node = row(new FakeDocument())
    const [svg, label] = node.children
    expect(svg.tagName).toBe('svg')
    expect(svg.attributes.viewBox).toBe('0 0 24 24')
    expect(svg.attributes['aria-hidden']).toBe('true')
    expect(svg.children[0].tagName).toBe('path')
    expect(svg.children[0].attributes.fill).toBe('currentColor')
    expect(svg.children[0].attributes.d.startsWith('M12')).toBe(true)
    expect(label.tagName).toBe('span')
    expect(label.textContent).toBe('drscrewdriver/dsh-patch-edit-plus')
  })

  it('injects the stylesheet exactly once across repeated mounts', () => {
    const doc = new FakeDocument()
    row(doc)
    row(doc)
    const styles = doc.head.children.filter((child) => child.tagName === 'style')
    expect(styles).toHaveLength(1)
    expect(styles[0].id).toBe('dsh-star-row-style')
    expect(styles[0].textContent).toContain('.dsh-star-row:hover')
  })

  it('appends the localized ask line for the document language (variant A)', () => {
    const node = rowIn('pt-BR')
    const ask = node.children.at(-1)
    expect(ask?.className).toBe('dsh-star-ask')
    expect(ask?.textContent).toBe('Achou útil? Uma estrela ajuda mais pessoas a descobrir a ferramenta')
  })

  it('falls back to English copy for an unknown language', () => {
    const ask = rowIn('xx').children.at(-1)
    expect(ask?.className).toBe('dsh-star-ask')
    expect(ask?.textContent).toContain('A star helps more people discover this tool')
  })

  it('reads the ambient document language when mounting without an explicit document', () => {
    ;(globalThis as { document?: unknown }).document = new FakeDocument('ja-JP')
    const node = mountStarRow() as unknown as FakeElement
    const ask = node.children.at(-1)
    expect(ask?.className).toBe('dsh-star-ask')
    expect(ask?.textContent).toBe('便利でしたら⭐で、このツールがもっと届きます')
  })
})
