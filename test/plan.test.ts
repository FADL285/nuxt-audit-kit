import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { loadConfig } from '../src/config/load.js'
import { pageKey, planPages } from '../src/pages/plan.js'
import { runCommand, tempFolder, validConfig } from './stand-ins.js'

const slugs = (count: number) => Array.from({ length: count }, (_, i) => `p${i + 1}`)
const product = (values: string[]) => ({ path: '/en/products/[slug]', params: { slug: values } })

function plan(config: object, settings = { rounds: 3, pagesPerType: 2 }) {
  const file = join(tempFolder(), 'config.json')
  writeFileSync(file, JSON.stringify({ ...validConfig, noFreshPages: false, ...config }))
  return planPages(loadConfig(file), settings)
}

describe('page plan', () => {
  test('every round has the same number of pages of each type, in the same order', () => {
    const { repeat, fresh, freshProblems } = plan({
      routes: [
        { path: '/en' },
        product(slugs(7)),
        { path: '/[a]/[b]', params: { a: slugs(6), b: slugs(6) } },
      ],
    })
    const round = ['/en', '/en', '/en/products/p1', '/en/products/p2', '/p1/p1', '/p2/p2']
    expect(repeat).toEqual([round, round, round])
    expect(fresh).toEqual([
      ['/en/products/p1', '/en/products/p2', '/p1/p1', '/p2/p2'],
      ['/en/products/p3', '/en/products/p4', '/p3/p3', '/p4/p4'],
      ['/en/products/p5', '/en/products/p6', '/p5/p5', '/p6/p6'],
    ])
    expect(freshProblems).toEqual([])
  })

  test('no fresh page is used twice, even when the config repeats it', () => {
    const values = ['p1', 'p1', ...slugs(6)]
    const { fresh } = plan({
      routes: [{ path: '/en/products/p6' }, product([...values, 'p7', 'p%37', 'p1/'])],
    })
    expect(fresh.flat()).toEqual(
      ['p1', 'p2', 'p3', 'p4', 'p5', 'p7'].map((p) => `/en/products/${p}`),
    )
  })

  test('skipped pages never appear, however they are written', () => {
    const { repeat, fresh } = plan({
      routes: [{ path: '/en' }, { path: '/en/logout/' }, product(slugs(8))],
      skip: ['/en/logout', '/en/products/p1/', '/en/products/%702'],
    })
    const pages = [...repeat, ...fresh].flat().join(' ')
    expect(pages).not.toMatch(/logout|p1|p2/)
    expect(fresh.flat()).toHaveLength(6)
  })

  test('too few fresh pages: the type is left out, with the number needed', () => {
    const news = { path: '/en/news/[slug]', params: { slug: slugs(5) } }
    const { fresh, freshProblems } = plan({ routes: [news, product(slugs(6))] })
    expect(fresh.flat().every((page) => page.startsWith('/en/products/'))).toBe(true)
    expect(freshProblems).toHaveLength(1)
    expect(freshProblems[0]).toContain('/en/news/[slug] has 5 different pages and needs 6')
  })

  test('an app without varied pages has to say so', () => {
    expect(plan({}).freshProblems[0]).toContain('set noFreshPages')
    const quiet = plan({ noFreshPages: true, routes: [product(slugs(9))] })
    expect(quiet).toMatchObject({ fresh: [], freshProblems: [] })
  })

  test('a value in a query stays one value', () => {
    const terms = ['R&D', 'C++', 'what?', 'a b', '50%', 'x=1']
    const { fresh } = plan({ routes: [{ path: '/[x]?q=[q]', params: { x: terms, q: terms } }] })
    const urls = fresh.flat().map((page) => new URL(page, 'http://localhost'))
    expect(urls.map(({ searchParams }) => [...searchParams])).toEqual(
      terms.map((term) => [['q', term]]),
    )
    expect(urls[1]?.pathname).toBe('/C++')
  })

  test.each([
    ['?q=C%2B%2B', '?q=C%2b%2b', true],
    ['?rate=50%&q=%41', '?rate=50%25&q=A', true],
    ['?q=a b', '?q=a+b', true],
    ['?q=a,b', '?q=a%2Cb', true],
    ['?q=x=1', '?q=x%3D1', true],
    ['?a=b', '?a%3Db', false],
    ['?q=%2B', '?q=%26', false],
    ['?q=%23', '?q=%25', false],
    ['a+b', 'a%2Bb', false],
    ['a+b', 'a b', false],
    ['a/b', 'a%2Fb', false],
    ['?q=a+b', '?q=a%2Bb', false],
    ['?q=%252B', '?q=%2B', false],
    ['?q=%252b', '?q=%2B', false],
    ['?q=a&b', '?q=a%26b', false],
  ])('/%s and /%s are the same page: %s', (one, other, same) => {
    expect(pageKey(`/${one}`) === pageKey(`/${other}`)).toBe(same)
  })

  test('a value can hold any text, and stays on the app', () => {
    const values = ['a b', 'é', 'a/b', 'what?', '#1', '/other.test/x']
    const { fresh } = plan({ routes: [{ path: '/[x]', params: { x: values } }] })
    expect(fresh.flat()).toEqual([
      '/a%20b',
      '/%C3%A9',
      '/a/b',
      '/what%3F',
      '/%231',
      '/other.test/x',
    ])
  })
})

test('a check gets its plan, and problems are printed before it starts', async () => {
  const config = { ...validConfig, noFreshPages: false, routes: [product(slugs(4))] }
  const result = await runCommand({ checks: 'plan', config })
  expect(result.stdout).toMatch(/^plan: \/en\/products\/\[slug\] has 4 different pages and needs 6/)
  expect(result.summary().checks[0]?.details.plan).toMatchObject({ fresh: [] })
})

test('skipping every page is a config mistake', async () => {
  const result = await runCommand({ config: { ...validConfig, skip: ['/en'] } })
  expect(result.status).toBe(3)
  expect(result.stderr).toContain('every page is in the skip list')
  expect(result.runs()).toEqual([])
})
