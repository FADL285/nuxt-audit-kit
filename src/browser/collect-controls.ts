/** The parts of the page's own types that are used here. The kit isn't compiled with all of them. */
interface PageElement {
  tagName: string
  parentElement: PageElement | null
  children: ArrayLike<PageElement>
  form?: PageElement | null
  type?: string
  options?: ArrayLike<{ label: string }>
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  matches(css: string): boolean
  closest(css: string): PageElement | null
  querySelector(css: string): PageElement | null
}

interface PageScope {
  document: {
    title: string
    URL: string
    baseURI: string
    querySelectorAll(css: string): ArrayLike<PageElement>
  }
  CSS: { escape(text: string): string }
  getComputedStyle(element: PageElement): { cursor: string }
}

export interface FoundControl {
  css: string
  testId: string | null
  /** The type of an input, when it isn't plain text. */
  kind: string | null
  /** Only for something that opens and closes, and says so. */
  isExpanded?: boolean
  form?: number
  to?: string
  choices?: string[]
  onlyLooksClickable: boolean
}

export interface FoundForm {
  css: string
  /** Missing when the form doesn't say. A script then usually handles it. */
  sends?: { method: string; to: string }
}

/**
 * Lists what a visitor can use on a page. It runs inside the page. Playwright sends it as text, so
 * it can't use anything from outside its own body.
 */
export function collectControls(): {
  title: string
  forms: FoundForm[]
  found: FoundControl[]
  frames: number
} {
  const page = globalThis as unknown as PageScope
  const { document } = page
  const all = (css: string) => Array.from(document.querySelectorAll(css))
  const CONTROLS = [
    'a[href], button, input:not([type=hidden]), select, textarea, summary',
    '[contenteditable]:not([contenteditable=false])',
    ...['button', 'link', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'textbox'],
    ...['searchbox', 'combobox', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio'],
  ]
    .map((entry) => (/^\w+$/.test(entry) ? `[role=${entry}]` : entry))
    .join(', ')

  /** Starts at the nearest id that only one element has. Vue makes up ids such as `v-0`. */
  const cssOf = (element: PageElement): string => {
    const steps: string[] = []
    for (let at: PageElement | null = element; at; at = at.parentElement) {
      // Not `at.id`: in a form, a field with that name takes its place.
      const id = at.getAttribute('id') ?? ''
      const byId = /^(?!v-)[\w-]+$/.test(id) ? `#${page.CSS.escape(id)}` : ''
      if (byId && all(byId).length === 1) {
        steps.unshift(byId)
        break
      }
      const tag = at.tagName.toLowerCase()
      const same = Array.from(at.parentElement?.children ?? []).filter(
        ({ tagName }) => tagName === at?.tagName,
      )
      const place = same.length > 1 ? `:nth-of-type(${same.indexOf(at) + 1})` : ''
      steps.unshift(page.CSS.escape(tag) + place)
      if (tag === 'body') break
    }
    return steps.join(' > ')
  }
  /** Reads what is written there, because a link in an SVG has no plain `href`. It may be invalid. */
  const addressOf = (written: string) => {
    if (!URL.canParse(written, document.baseURI)) return written.replace(/[?#].*/s, '')
    const { origin, pathname, protocol } = new URL(written, document.baseURI)
    if (!/^https?:$/.test(protocol)) return protocol
    return origin === new URL(document.baseURI).origin ? pathname : origin + pathname
  }

  const forms = all('form')
  const controls = all(CONTROLS)
  const isPointed = (element: PageElement | null) =>
    element !== null && page.getComputedStyle(element).cursor === 'pointer'
  // Vue makes it easy to put a click on anything, and then only the mouse pointer gives it away.
  const clickable = all('body *').filter(
    (element) =>
      isPointed(element) &&
      !isPointed(element.parentElement) &&
      !element.closest(`${CONTROLS}, label`) &&
      !element.querySelector(CONTROLS),
  )

  const describe = (element: PageElement, onlyLooksClickable: boolean): FoundControl => {
    const tag = element.tagName.toLowerCase()
    const { type = 'text', options } = element
    const expanded = element.getAttribute('aria-expanded')
    const form = forms.indexOf(element.form ?? (element.closest('form') as PageElement))
    return {
      css: cssOf(element),
      testId: element.getAttribute('data-testid'),
      kind:
        tag === 'input' && !['text', 'button', 'submit', 'checkbox', 'radio'].includes(type)
          ? type
          : null,
      ...(expanded !== null && { isExpanded: expanded === 'true' }),
      ...(form !== -1 && { form }),
      ...(tag === 'a' &&
        element.hasAttribute('href') && { to: addressOf(element.getAttribute('href') ?? '') }),
      ...(tag === 'select' && {
        choices: Array.from(options ?? []).map(({ label }) => label),
      }),
      onlyLooksClickable,
    }
  }
  return {
    title: document.title,
    forms: forms.map((form) => ({
      css: cssOf(form),
      ...((form.hasAttribute('action') || form.hasAttribute('method')) && {
        sends: {
          method: (form.getAttribute('method') ?? 'get').toUpperCase(),
          to: addressOf(form.getAttribute('action') || document.URL),
        },
      }),
    })),
    found: [
      ...controls.map((element) => describe(element, false)),
      ...clickable.map((element) => describe(element, true)),
    ],
    frames: all('iframe').length,
  }
}
