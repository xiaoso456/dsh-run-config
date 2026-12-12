/**
 * Capture the hero-page RunCombo for visual review: one shot of the control
 * as-is, one with the run-segment tooltip visible. Writes
 * tests/screenshots/combo-{static,tooltip}.png.
 */
import { writeFileSync } from 'node:fs'
import { CDP_HTTP } from './lib/cdp-endpoint.mjs'
import { authenticatedUrl } from './lib/web-session.mjs'

const BASE = process.env.DSH_BASE ?? 'http://127.0.0.1:3190'

async function closeAllTabs() {
  try {
    const list = await fetch(`${CDP_HTTP}/json`).then((r) => r.json())
    for (const tab of list) {
      if (tab.type === 'page') await fetch(`${CDP_HTTP}/json/close/${tab.id}`).catch(() => {})
    }
  } catch {
    /* browser may not be reachable yet */
  }
}

async function main() {
  await closeAllTabs()
  const target = await fetch(`${CDP_HTTP}/json/new?about:blank`, {
    method: 'PUT',
  }).then((r) => r.json())
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
    })
    return res.result?.result?.value
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await send('Page.navigate', { url: authenticatedUrl(BASE) })

  for (let i = 0; i < 60; i++) {
    await sleep(2000)
    const ok = await evaluate(
      `[...document.querySelectorAll('button')].some(b => b.getAttribute('aria-label') === '运行')`,
    )
    if (ok) break
  }

  const shot = async (name) => {
    const res = await send('Page.captureScreenshot', { format: 'png' })
    if (!res.result?.data)
      throw new Error(`screenshot failed: ${JSON.stringify(res).slice(0, 200)}`)
    writeFileSync(`tests/screenshots/${name}`, Buffer.from(res.result.data, 'base64'))
    console.log(`saved tests/screenshots/${name}`)
  }

  await shot('combo-static.png')

  // Hover the run segment with REAL pointer input: the official Tooltip listens
  // to React's onMouseEnter, which a synthetic DOM `mouseover` never triggers —
  // that is why the tooltip pair used to be saved as two identical frames. Park
  // the pointer first, then move onto the button, retry while the bubble is
  // absent, and fail loudly instead of writing a second copy of the static shot.
  let bubbleShown = false
  for (let attempt = 0; attempt < 6 && !bubbleShown; attempt += 1) {
    const centre = await evaluate(`(() => {
      const run = document.querySelector('[aria-label="运行"], [aria-label="Run"]')
      if (run === null) return null
      const r = run.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    if (centre === null) break
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 })
    await sleep(150)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: centre.x, y: centre.y })
    await sleep(400)
    bubbleShown =
      (await evaluate(`document.querySelectorAll('[role="tooltip"]').length > 0`)) === true
  }
  if (!bubbleShown) {
    throw new Error('run-segment tooltip never appeared; refusing to save a duplicate frame')
  }
  await shot('combo-tooltip.png')

  ws.close()
  process.exit(0)
}

main().catch((error) => {
  console.error('shot failed:', error)
  process.exit(1)
})
