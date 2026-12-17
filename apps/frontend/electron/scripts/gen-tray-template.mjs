/**
 * Build macOS tray template from logo.png → vector SVG → PNG @1x/@2x.
 *
 * Topology (from colorful logo):
 *   - Book pages (lavender/coral) → solid path
 *   - White town / bubble → holes (evenodd)
 *
 * Electron Tray still needs PNG; SVG is the editable source of truth.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'
import { tmpdir } from 'node:os'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const assets = join(root, 'assets')
const logoPath = join(assets, 'logo.png')
const svgPath = join(assets, 'trayTemplate.svg')

function readPng(path) {
  const data = readFileSync(path)
  let pos = 8
  let w = 0
  let h = 0
  const idat = []
  while (pos < data.length) {
    const length = data.readUInt32BE(pos)
    pos += 4
    const ctype = data.subarray(pos, pos + 4).toString('ascii')
    pos += 4
    const chunk = data.subarray(pos, pos + length)
    pos += length + 4
    if (ctype === 'IHDR') {
      w = chunk.readUInt32BE(0)
      h = chunk.readUInt32BE(4)
    } else if (ctype === 'IDAT') {
      idat.push(chunk)
    }
  }
  const raw = inflateSync(Buffer.concat(idat))
  const bpp = 4
  const stride = w * bpp
  const out = Buffer.alloc(stride * h)
  let i = 0
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < h; y++) {
    const ft = raw[i++]
    const scan = Buffer.from(raw.subarray(i, i + stride))
    i += stride
    if (ft === 1) {
      for (let x = 0; x < stride; x++) {
        scan[x] = (scan[x] + (x >= bpp ? scan[x - bpp] : 0)) & 255
      }
    } else if (ft === 2) {
      for (let x = 0; x < stride; x++) scan[x] = (scan[x] + prev[x]) & 255
    } else if (ft === 3) {
      for (let x = 0; x < stride; x++) {
        const left = x >= bpp ? scan[x - bpp] : 0
        scan[x] = (scan[x] + ((left + prev[x]) >> 1)) & 255
      }
    } else if (ft === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? scan[x - bpp] : 0
        const b = prev[x]
        const c = x >= bpp ? prev[x - bpp] : 0
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        scan[x] = (scan[x] + pr) & 255
      }
    } else if (ft !== 0) {
      throw new Error(`bad filter ${ft}`)
    }
    scan.copy(out, y * stride)
    prev = Buffer.from(scan)
  }
  return { w, h, rgba: out }
}

function isWhiteArt(r, g, b, a) {
  if (a < 30) return false
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  return max > 200 && max - min < 40
}

function isBookFill(r, g, b, a) {
  if (a < 30) return false
  if (isWhiteArt(r, g, b, a)) return false
  return r + g + b > 60
}

/** Moore neighborhood contour trace → list of closed rings (outer + holes). */
function traceContours(mask, w, h) {
  const visited = new Uint8Array(w * h)
  const rings = []
  // N, NE, E, SE, S, SW, W, NW
  const dx = [0, 1, 1, 1, 0, -1, -1, -1]
  const dy = [-1, -1, 0, 1, 1, 1, 0, -1]

  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!mask[i] || visited[i]) continue
      // start only on a boundary pixel that has empty left neighbor (outer or hole edge)
      if (inside(x - 1, y)) continue

      const ring = []
      let cx = x
      let cy = y
      let dir = 0 // coming from west → look north-first
      const startX = x
      const startY = y
      let guard = 0
      do {
        ring.push([cx, cy])
        visited[cy * w + cx] = 1
        // find next boundary step (clockwise relative to interior on right for outer...)
        let found = false
        // start search from dir-2 (turn left preference → outer clockwise)
        for (let k = 0; k < 8; k++) {
          const nd = (dir + 6 + k) % 8 // start at dir-2
          const nx = cx + dx[nd]
          const ny = cy + dy[nd]
          if (inside(nx, ny)) {
            cx = nx
            cy = ny
            dir = nd
            found = true
            break
          }
        }
        if (!found) break
        guard++
      } while ((cx !== startX || cy !== startY) && guard < w * h)

      if (ring.length >= 8) rings.push(ring)
    }
  }
  return rings
}

function simplifyRing(ring, epsilon) {
  if (ring.length < 3) return ring
  // Ramer–Douglas–Peucker
  const sq = (a, b) => {
    const dx = a[0] - b[0]
    const dy = a[1] - b[1]
    return dx * dx + dy * dy
  }
  const distSeg = (p, a, b) => {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    if (dx === 0 && dy === 0) return sq(p, a)
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    return sq(p, [a[0] + t * dx, a[1] + t * dy])
  }
  const rec = (pts) => {
    if (pts.length < 3) return pts
    let maxD = 0
    let idx = 0
    const a = pts[0]
    const b = pts[pts.length - 1]
    for (let i = 1; i < pts.length - 1; i++) {
      const d = distSeg(pts[i], a, b)
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (maxD < epsilon * epsilon) return [a, b]
    const left = rec(pts.slice(0, idx + 1))
    const right = rec(pts.slice(idx))
    return left.slice(0, -1).concat(right)
  }
  // close ring for RDP then reopen
  const closed = ring.concat([ring[0]])
  const simp = rec(closed)
  if (simp.length > 1 && simp[0][0] === simp[simp.length - 1][0] && simp[0][1] === simp[simp.length - 1][1]) {
    simp.pop()
  }
  return simp.length >= 3 ? simp : ring
}

function ringArea(ring) {
  let a = 0
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % ring.length]
    a += x1 * y2 - x2 * y1
  }
  return a / 2
}

function ringToPath(ring, ox, oy, scale) {
  const pts = ring.map(([x, y]) => [
    +((x - ox) * scale).toFixed(2),
    +((y - oy) * scale).toFixed(2),
  ])
  let d = `M${pts[0][0]} ${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) d += `L${pts[i][0]} ${pts[i][1]}`
  return `${d}Z`
}

const { w: lw, h: lh, rgba: lpx } = readPng(logoPath)
const mask = Buffer.alloc(lw * lh) // 1 = book fill kept in template
let minx = lw
let miny = lh
let maxx = -1
let maxy = -1
let bookN = 0
let cutN = 0
for (let y = 0; y < lh; y++) {
  for (let x = 0; x < lw; x++) {
    const o = (y * lw + x) * 4
    const r = lpx[o]
    const g = lpx[o + 1]
    const b = lpx[o + 2]
    const a = lpx[o + 3]
    if (isWhiteArt(r, g, b, a)) {
      cutN++
      continue
    }
    if (!isBookFill(r, g, b, a)) continue
    mask[y * lw + x] = 1
    bookN++
    if (x < minx) minx = x
    if (y < miny) miny = y
    if (x > maxx) maxx = x
    if (y > maxy) maxy = y
  }
}

console.log(`classify book=${bookN} cutoutPixels=${cutN} bbox=${maxx - minx + 1}x${maxy - miny + 1}`)

// Downsample mask for cleaner vectors (still retains house cutouts)
const DS = 2
const mw = Math.ceil(lw / DS)
const mh = Math.ceil(lh / DS)
const m2 = Buffer.alloc(mw * mh)
for (let y = 0; y < mh; y++) {
  for (let x = 0; x < mw; x++) {
    let hit = 0
    for (let dy = 0; dy < DS; dy++) {
      for (let dx = 0; dx < DS; dx++) {
        const sx = x * DS + dx
        const sy = y * DS + dy
        if (sx < lw && sy < lh && mask[sy * lw + sx]) hit++
      }
    }
    // majority → keeps solid book; cutouts stay empty
    if (hit >= (DS * DS) / 2) m2[y * mw + x] = 1
  }
}

let rings = traceContours(m2, mw, mh)
rings = rings
  .map((r) => simplifyRing(r, 1.2))
  .filter((r) => r.length >= 6 && Math.abs(ringArea(r)) > 40)

// Largest |area| is outer book; rest are holes (or noise)
rings.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))
if (!rings.length) throw new Error('no contours traced from logo')

// Extra inset so the mark reads ~10% smaller in the menu bar.
const pad = 13
const view = 100
// fit largest ring bbox into viewBox with padding
let bx0 = Infinity
let by0 = Infinity
let bx1 = -Infinity
let by1 = -Infinity
for (const [x, y] of rings[0]) {
  if (x < bx0) bx0 = x
  if (y < by0) by0 = y
  if (x > bx1) bx1 = x
  if (y > by1) by1 = y
}
const bw = bx1 - bx0 || 1
const bh = by1 - by0 || 1
const scale = (view - pad * 2) / Math.max(bw, bh)
const ox = bx0 - (view / scale - bw) / 2
const oy = by0 - (view / scale - bh) / 2

const pathD = rings.map((r) => ringToPath(r, ox, oy, scale)).join('')
const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" width="${view}" height="${view}" fill="none">
  <!-- macOS menu-bar: book solid + town/bubble holes; padded ~10% smaller -->
  <path fill="#000" fill-rule="evenodd" d="${pathD}"/>
</svg>
`

writeFileSync(svgPath, svg)
console.log(`wrote ${svgPath} (${rings.length} subpaths)`)

function rasterize(size, outFile) {
  const rsvg = 'rsvg-convert'
  if (!existsSync('/usr/local/bin/rsvg-convert') && !existsSync('/opt/homebrew/bin/rsvg-convert')) {
    throw new Error('rsvg-convert not found — brew install librsvg')
  }
  execFileSync(
    rsvg,
    ['-w', String(size), '-h', String(size), '-o', outFile, svgPath],
    { stdio: 'inherit' },
  )
}

rasterize(22, join(assets, 'trayTemplate.png'))
rasterize(44, join(assets, 'trayTemplate@2x.png'))
rasterize(512, join(tmpdir(), 'trayTemplate-preview.png'))
console.log('rasterized trayTemplate.png / @2x from SVG')
