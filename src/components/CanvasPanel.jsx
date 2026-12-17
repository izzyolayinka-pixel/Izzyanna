import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchStrokes, addStroke, clearCanvas, subscribeCanvas } from '../lib/game'

const COLORS = ['#e8b4b8', '#b48ce8', '#7ec8e3', '#5fd68a', '#f2eefc', '#ff8f8f']
const WIDTHS = [3, 6, 12]

export default function CanvasPanel({ roomId, me, partner }) {
  const canvasRef = useRef(null)
  const wrapRef = useRef(null)
  const [strokes, setStrokes] = useState([])
  const [color, setColor] = useState(COLORS[0])
  const [width, setWidth] = useState(WIDTHS[1])
  const [drawing, setDrawing] = useState(false)
  const current = useRef([])
  const partnerName = partner?.name || 'Partner'

  const redraw = useCallback(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return
    const dpr = window.devicePixelRatio || 1
    const w = wrap.clientWidth, h = wrap.clientHeight
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr; canvas.height = h * dpr
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px'
    }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    for (const s of strokes) {
      const pts = s.points
      if (!pts?.length) continue
      ctx.strokeStyle = s.color || '#e8b4b8'
      ctx.lineWidth = s.width || 4
      ctx.beginPath()
      pts.forEach(([x, y], i) => {
        const px = x * w, py = y * h
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)
      })
      if (pts.length === 1) ctx.lineTo(pts[0][0] * w + 0.1, pts[0][1] * h + 0.1)
      ctx.stroke()
    }
    // live in-progress stroke
    if (current.current.length > 1) {
      ctx.strokeStyle = color; ctx.lineWidth = width
      ctx.beginPath()
      current.current.forEach(([x, y], i) => {
        i === 0 ? ctx.moveTo(x * w, y * h) : ctx.lineTo(x * w, y * h)
      })
      ctx.stroke()
    }
  }, [strokes, color, width])

  const load = useCallback(async () => {
    try { setStrokes(await fetchStrokes(roomId)) } catch (e) { console.error(e) }
  }, [roomId])

  useEffect(() => {
    load()
    const unsub = subscribeCanvas(roomId, load)
    return unsub
  }, [roomId, load])

  useEffect(() => { redraw() }, [redraw])

  const normPoint = (e) => {
    const rect = canvasRef.current.getBoundingClientRect()
    return [
      Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    ]
  }

  const onDown = (e) => {
    e.preventDefault()
    canvasRef.current.setPointerCapture?.(e.pointerId)
    setDrawing(true)
    current.current = [normPoint(e)]
    redraw()
  }
  const onMove = (e) => {
    if (!drawing) return
    current.current.push(normPoint(e))
    redraw()
  }
  const onUp = async () => {
    if (!drawing) return
    setDrawing(false)
    const pts = current.current
    current.current = []
    redraw()
    if (pts.length < 2) return
    try { await addStroke(roomId, me.id, pts, color, width) } catch (err) { console.error(err) }
  }

  const onClear = async () => {
    if (!window.confirm(`Clear the canvas for both of you?`)) return
    try { await clearCanvas(roomId); await load() } catch (e) { console.error(e) }
  }

  return (
    <div className="canvas-wrap">
      <div className="canvas-frame" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="draw-canvas"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={onUp}
        />
        {strokes.length === 0 && (
          <p className="canvas-empty">Draw together — anything! ✏️<br /><small>{partnerName} sees it live</small></p>
        )}
      </div>
      <div className="canvas-tools">
        <div className="color-row">
          {COLORS.map((c) => (
            <button key={c} className={`color-dot ${color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
        </div>
        <div className="width-row">
          {WIDTHS.map((w) => (
            <button key={w} className={`width-btn ${width === w ? 'on' : ''}`} onClick={() => setWidth(w)}>
              <span style={{ width: w + 2, height: w + 2, borderRadius: '50%', background: 'currentColor', display: 'inline-block' }} />
            </button>
          ))}
        </div>
        <button className="btn ghost" onClick={onClear}>🧹 Clear</button>
      </div>
    </div>
  )
}
