// Capture the stills that show a temperature control from the unmodified Core
// demo build. No physical Pod is contacted. PROMOTE=1 publishes reviewed stills.
import { chromium } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

const dir = '.capture/temperature-controls/'
const commit = process.env.CORE_SOURCE_COMMIT
if (!/^[a-f0-9]{40}$/.test(commit || '')) throw Error('Pin CORE_SOURCE_COMMIT')

if (process.env.PROMOTE) {
  const meta = JSON.parse(await readFile(dir + 'capture.json', 'utf8'))
  if (meta.sourceCommit !== commit) throw Error('Reviewed capture revision must match')
  const manifest = JSON.parse(await readFile('capture/manifest.json', 'utf8'))
  for (const { output, path } of meta.captures) {
    const bytes = await readFile(dir + output)
    const { width, height } = await sharp(bytes).metadata()
    const entry = manifest.assets.find((a) => a.output === output)
    if (!entry) throw Error('Not in manifest: ' + output)
    Object.assign(entry, {
      commit,
      source: path,
      method: 'scripts/capture-temperature-controls.mjs; ' + meta.method,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      width,
      height,
    })
    await copyFile(dir + output, 'public/media/' + output)
  }
  await writeFile('capture/manifest.json', JSON.stringify(manifest, null, 2) + '\n')
  process.exit(0)
}

const origin = new URL(process.env.CORE_CAPTURE_URL || 'http://127.0.0.1:3212')
if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw Error('Loopback only')
await mkdir(dir, { recursive: true })
// Only a complete run may be promoted, so drop the last run's record first.
await rm(dir + 'capture.json', { force: true })
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
const captures = []
const errors = []
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
    timezoneId: 'America/Los_Angeles',
  })
  await context.route('**/*', (r) => {
    const u = new URL(r.request().url())
    return u.origin === origin.origin && !u.pathname.startsWith('/api/') ? r.continue() : r.abort()
  })
  await context.addInitScript(() => {
    localStorage.setItem('sleepypod-pref-control', 'stepper')
    localStorage.setItem('sleepypod-pref-temp-display', 'degrees')
    localStorage.setItem('sleepypod.base.stageZones', 'always')
    localStorage.setItem('sleepypod.base.stageAutoReturn', 'false')
  })
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date('2026-10-08T04:30:00Z'))
  page.on('pageerror', (e) => {
    // The server clock differs from the fixed example clock (hydration text only).
    if (!e.message.startsWith('Minified React error #418')) errors.push(e.message)
  })
  const goto = async (path) => {
    const response = await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' })
    if (!response.ok()) throw Error('HTTP ' + response.status())
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(2500)
  }
  const shot = async (target, output, path) => {
    await target.screenshot({ path: dir + output, animations: 'disabled' })
    captures.push({ output, path })
    console.log('Captured', output)
  }
  await goto('/en')
  await page.getByRole('button', { name: 'Cards', exact: true }).click()
  await page.waitForTimeout(600)
  await shot(page, 'core-temperature.png', '/en')
  const card = page.getByRole('group', { name: /\(left\)$/ })
  for (const control of ['dial', 'slider', 'stepper']) {
    await page.evaluate((value) => {
      localStorage.setItem('sleepypod-pref-control', value)
      window.dispatchEvent(new Event('sleepypod-prefs-change'))
    }, control)
    if (control === 'stepper') await card.getByRole('tab', { name: /Now$/ }).waitFor()
    else await card.getByRole('slider').waitFor()
    await shot(card, `core-control-${control}.png`, '/en')
  }
  await goto('/en/settings?section=appearance')
  await shot(page, 'core-appearance.png', '/en/settings?section=appearance')
} finally {
  await browser.close()
}
if (errors.length) throw Error(errors.join('\n'))
await writeFile(
  dir + 'capture.json',
  JSON.stringify(
    {
      sourceCommit: commit,
      method:
        'Unmodified Core production build with NEXT_PUBLIC_DEMO=1; built-in in-browser simulation; loopback only; API network requests blocked',
      captures,
    },
    null,
    2,
  ) + '\n',
)
