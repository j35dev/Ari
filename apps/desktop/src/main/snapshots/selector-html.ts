/**
 * The region selector's page. It is a frozen desktop frame the user drags a
 * region over, then annotates with a small set of tools so the agent sees what
 * the user means (a red box around a broken layout, an arrow at the wrong
 * value). The page resolves `window.awaitSnapshotSelection()` with
 * `{ dataUrl, selection }` (or null on cancel); main crops nothing itself.
 *
 * The page works in frame pixels, not CSS pixels: the canvas backing store is
 * the frame's native size, so a HiDPI display gets the desktop at native
 * sharpness while the frozen backdrop and annotations stay in sync. While the
 * frame is still being grabbed the page is a transparent scrim, which lets the
 * selector window freeze the screen the moment it is shown.
 *
 * Offline and sandboxed like the feedback overlay: no navigation, network or
 * filesystem access. The only data it receives is the raw frame main hands to
 * `window.ariSnapshot.onFrame`.
 */
export const SNAPSHOT_SELECTOR_HTML = String.raw`<!doctype html><html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color:#eee;font:12px system-ui;-webkit-user-select:none;user-select:none}
canvas{position:fixed;left:0;top:0;width:100%;height:100%}
#view{cursor:crosshair}
#ink{pointer-events:none}
#toolbar{position:fixed;display:none;align-items:center;gap:2px;padding:4px;border-radius:10px;background:#1b1b1bf2;border:1px solid #ffffff26;box-shadow:0 8px 28px #0007;z-index:10}
#toolbar button{display:flex;align-items:center;justify-content:center;width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:#ddd;font:13px system-ui;cursor:pointer;padding:0}
#toolbar button:hover{background:#ffffff14}
#toolbar button[data-active="true"]{background:#7c6cf0;color:#fff}
#toolbar .swatch{width:16px;height:16px;border-radius:50%;border:1px solid #ffffff40;margin:0 1px}
#toolbar .swatch[data-active="true"]{outline:2px solid #fff;outline-offset:1px}
#toolbar .sep{width:1px;height:18px;background:#ffffff26;margin:0 3px}
#badge{position:fixed;display:none;padding:2px 7px;border-radius:5px;background:#18181be6;border:1px solid #ffffff22;font:11px ui-monospace,monospace;z-index:10;pointer-events:none}
#hint{position:fixed;left:50%;top:16px;transform:translateX(-50%);padding:5px 10px;border-radius:7px;background:#18181be6;border:1px solid #ffffff22;font:12px system-ui;z-index:10;white-space:nowrap;pointer-events:none}
#text{position:fixed;display:none;z-index:11;background:transparent;border:1px dashed #8b7cf6;outline:none;color:#fff;font:600 16px system-ui;padding:1px 3px;min-width:60px}
</style></head><body>
<canvas id="view"></canvas>
<canvas id="ink"></canvas>
<div id="badge"></div>
<div id="hint">Preparing snapshot…</div>
<div id="toolbar" role="toolbar" aria-label="Annotate snapshot"></div>
<input id="text" aria-label="Annotation text" spellcheck="false">
<script>
(function(){
  var view = document.getElementById('view')
  var ink = document.getElementById('ink')
  var toolbar = document.getElementById('toolbar')
  var badge = document.getElementById('badge')
  var hint = document.getElementById('hint')
  var textInput = document.getElementById('text')
  var image = null
  var frameToken = 0
  var ready = false
  var selection = null
  var strokes = []
  var tool = 'pen'
  var color = '#ff3b30'
  var baseWidth = 3
  var drag = null
  var drawing = null
  var textAt = null
  var resolveResult = null
  var READY_HINT = 'Drag to select a region · Enter to save · Esc to cancel'

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value))
  }

  /** Frame pixels per CSS pixel; keeps strokes the same visual weight at any DPI. */
  function density() {
    var rect = view.getBoundingClientRect()
    return rect.width > 0 && view.width > 0 ? view.width / rect.width : 1
  }

  function toFrame(event) {
    var rect = view.getBoundingClientRect()
    if (!rect.width || !rect.height) return { x: 0, y: 0 }
    return {
      x: clamp((event.clientX - rect.left) * (view.width / rect.width), 0, view.width),
      y: clamp((event.clientY - rect.top) * (view.height / rect.height), 0, view.height)
    }
  }

  function cssX(value) {
    var rect = view.getBoundingClientRect()
    return rect.width > 0 ? value * rect.width / view.width : value
  }

  function cssY(value) {
    var rect = view.getBoundingClientRect()
    return rect.height > 0 ? value * rect.height / view.height : value
  }

  function inside(x, y) {
    return selection !== null && x >= selection.x && y >= selection.y && x <= selection.x + selection.w && y <= selection.y + selection.h
  }

  function sizeCanvases() {
    var width = image && image.width ? image.width : window.innerWidth
    var height = image && image.height ? image.height : window.innerHeight
    view.width = ink.width = Math.max(1, Math.round(width))
    view.height = ink.height = Math.max(1, Math.round(height))
  }

  function drawView() {
    var ctx = view.getContext('2d')
    ctx.clearRect(0, 0, view.width, view.height)
    if (image) ctx.drawImage(image, 0, 0, view.width, view.height)
    ctx.fillStyle = 'rgba(9,9,12,0.55)'
    ctx.fillRect(0, 0, view.width, view.height)
    if (selection && selection.w > 0 && selection.h > 0) {
      if (image) ctx.drawImage(image, selection.x, selection.y, selection.w, selection.h, selection.x, selection.y, selection.w, selection.h)
      ctx.strokeStyle = '#8b7cf6'
      ctx.lineWidth = 1.5 * density()
      ctx.strokeRect(selection.x + 0.75, selection.y + 0.75, selection.w - 1.5, selection.h - 1.5)
    }
  }

  function drawStroke(ctx, stroke) {
    var unit = density()
    ctx.save()
    ctx.strokeStyle = stroke.color
    ctx.fillStyle = stroke.color
    ctx.lineWidth = stroke.width * unit
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (stroke.tool === 'highlight') {
      ctx.globalAlpha = 0.35
      ctx.lineWidth = stroke.width * unit * 5
    }
    if (stroke.tool === 'pen' || stroke.tool === 'highlight') {
      ctx.beginPath()
      stroke.points.forEach(function(point, index) {
        if (index === 0) ctx.moveTo(point.x, point.y)
        else ctx.lineTo(point.x, point.y)
      })
      ctx.stroke()
    } else if (stroke.tool === 'rect') {
      var a = stroke.points[0]
      var b = stroke.to || a
      var x = Math.min(a.x, b.x)
      var y = Math.min(a.y, b.y)
      var w = Math.abs(b.x - a.x)
      var h = Math.abs(b.y - a.y)
      if (stroke.fill) {
        ctx.globalAlpha = 0.18
        ctx.fillRect(x, y, w, h)
        ctx.globalAlpha = 1
      }
      ctx.strokeRect(x, y, w, h)
    } else if (stroke.tool === 'arrow') {
      var from = stroke.points[0]
      var to = stroke.to || from
      var angle = Math.atan2(to.y - from.y, to.x - from.x)
      var head = Math.max(10, stroke.width * unit * 4)
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(to.x, to.y)
      ctx.lineTo(to.x - head * Math.cos(angle - 0.5), to.y - head * Math.sin(angle - 0.5))
      ctx.lineTo(to.x - head * Math.cos(angle + 0.5), to.y - head * Math.sin(angle + 0.5))
      ctx.closePath()
      ctx.fill()
    } else if (stroke.tool === 'text') {
      ctx.font = '600 ' + Math.max(1, Math.round(16 * unit)) + 'px system-ui, sans-serif'
      ctx.textBaseline = 'top'
      ctx.fillText(stroke.text, stroke.x, stroke.y)
    }
    ctx.restore()
  }

  function drawInk() {
    var ctx = ink.getContext('2d')
    ctx.clearRect(0, 0, ink.width, ink.height)
    if (!selection) return
    ctx.save()
    ctx.beginPath()
    ctx.rect(selection.x, selection.y, selection.w, selection.h)
    ctx.clip()
    var all = drawing ? strokes.concat([drawing]) : strokes
    for (var i = 0; i < all.length; i++) drawStroke(ctx, all[i])
    ctx.restore()
  }

  function positionBadge() {
    if (!selection) return
    badge.style.display = 'block'
    badge.textContent = Math.round(selection.w) + ' × ' + Math.round(selection.h)
    badge.style.left = Math.max(4, cssX(selection.x)) + 'px'
    badge.style.top = Math.max(4, cssY(selection.y) - 24) + 'px'
  }

  function positionToolbar() {
    if (!selection) return
    var w = toolbar.offsetWidth || 320
    var h = toolbar.offsetHeight || 36
    var left = cssX(selection.x)
    var top = cssY(selection.y)
    var right = cssX(selection.x + selection.w)
    var bottom = cssY(selection.y + selection.h)
    var x = clamp(right - w, 8, window.innerWidth - w - 8)
    var y = top - h - 10
    if (y < 8) y = Math.min(window.innerHeight - h - 8, bottom + 10)
    toolbar.style.left = x + 'px'
    toolbar.style.top = Math.max(8, y) + 'px'
  }

  function updateToolbar() {
    var buttons = toolbar.querySelectorAll('[data-tool]')
    for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute('data-active', buttons[i].getAttribute('data-tool') === tool)
    var swatches = toolbar.querySelectorAll('.swatch')
    for (var j = 0; j < swatches.length; j++) swatches[j].setAttribute('data-active', swatches[j].getAttribute('data-color') === color)
  }

  function setTool(next) {
    tool = next
    if (next === 'highlight') baseWidth = 4
    else if (next !== 'text') baseWidth = 3
    view.style.cursor = !ready ? 'crosshair' : next === 'select' ? 'move' : next === 'text' ? 'text' : 'crosshair'
    updateToolbar()
  }

  function addButton(glyph, title, onclick) {
    var button = document.createElement('button')
    button.type = 'button'
    button.title = title
    button.setAttribute('aria-label', title)
    button.textContent = glyph
    button.addEventListener('click', onclick)
    toolbar.appendChild(button)
    return button
  }

  var tools = [
    ['select', 'Move region', '\u2b1a'],
    ['pen', 'Pen', '\u270e'],
    ['rect', 'Rectangle', '\u25ad'],
    ['arrow', 'Arrow', '\u2197'],
    ['highlight', 'Highlight', '\u25ac'],
    ['text', 'Text', 'T']
  ]
  tools.forEach(function(entry) {
    addButton(entry[2], entry[1], function() { setTool(entry[0]) }).setAttribute('data-tool', entry[0])
  })
  var separator = document.createElement('div')
  separator.className = 'sep'
  toolbar.appendChild(separator)
  ;['#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#ffffff'].forEach(function(swatchColor) {
    var button = addButton('', swatchColor, function() { color = swatchColor; updateToolbar() })
    button.className = 'swatch'
    button.setAttribute('data-color', swatchColor)
    button.style.background = swatchColor
  })
  var separator2 = document.createElement('div')
  separator2.className = 'sep'
  toolbar.appendChild(separator2)
  addButton('\u21b6', 'Undo', function() { strokes.pop(); drawInk() })
  addButton('\u2715', 'Cancel', function() { finish(null) })
  addButton('\u2713', 'Save to Ari', function() { save() })
  updateToolbar()

  document.addEventListener('mousedown', function(event) {
    if (event.button !== 0 || !ready) return
    if (toolbar.contains(event.target) || event.target === textInput) return
    if (textInput.style.display === 'block') { commitText(); return }
    var point = toFrame(event)
    if (!inside(point.x, point.y)) {
      drag = { mode: 'new', x0: point.x, y0: point.y }
      selection = { x: point.x, y: point.y, w: 0, h: 0 }
      strokes = []
      toolbar.style.display = 'none'
      badge.style.display = 'none'
      hint.style.display = 'none'
      drawView()
      drawInk()
      return
    }
    if (tool === 'select') {
      drag = { mode: 'move', x0: point.x, y0: point.y, sx: selection.x, sy: selection.y }
      return
    }
    if (tool === 'text') { openText(point.x, point.y); return }
    drawing = { tool: tool, color: color, width: baseWidth, points: [point], to: null }
  })

  document.addEventListener('mousemove', function(event) {
    if (drag && drag.mode === 'new') {
      var point = toFrame(event)
      selection.x = Math.min(drag.x0, point.x)
      selection.y = Math.min(drag.y0, point.y)
      selection.w = Math.abs(point.x - drag.x0)
      selection.h = Math.abs(point.y - drag.y0)
      drawView()
      positionBadge()
    } else if (drag && drag.mode === 'move') {
      var moved = toFrame(event)
      selection.x = clamp(drag.sx + moved.x - drag.x0, 0, view.width - selection.w)
      selection.y = clamp(drag.sy + moved.y - drag.y0, 0, view.height - selection.h)
      drawView()
      positionBadge()
      positionToolbar()
    } else if (drawing) {
      var inkPoint = toFrame(event)
      if (drawing.tool === 'pen' || drawing.tool === 'highlight') drawing.points.push(inkPoint)
      else drawing.to = inkPoint
      drawInk()
    }
  })

  document.addEventListener('mouseup', function() {
    if (drag && drag.mode === 'new') {
      drag = null
      var smallest = 8 * density()
      if (selection.w < smallest || selection.h < smallest) {
        selection = null
        badge.style.display = 'none'
        drawView()
        return
      }
      toolbar.style.display = 'flex'
      positionBadge()
      positionToolbar()
      drawView()
    } else if (drag && drag.mode === 'move') {
      drag = null
    } else if (drawing) {
      var significant = drawing.tool === 'pen' || drawing.tool === 'highlight'
        ? drawing.points.length > 1
        : drawing.to && (Math.abs(drawing.to.x - drawing.points[0].x) + Math.abs(drawing.to.y - drawing.points[0].y)) > 2 * density()
      if (significant) strokes.push(drawing)
      drawing = null
      drawInk()
    }
  })

  function openText(x, y) {
    textAt = { x: x, y: y }
    textInput.style.display = 'block'
    textInput.style.left = cssX(x) + 'px'
    textInput.style.top = (cssY(y) - 12) + 'px'
    textInput.value = ''
    textInput.focus()
  }

  function commitText() {
    var text = textInput.value.trim()
    if (text && textAt) strokes.push({ tool: 'text', x: textAt.x, y: textAt.y, text: text, color: color, width: baseWidth })
    cancelText()
    drawInk()
  }

  function cancelText() {
    textAt = null
    textInput.style.display = 'none'
    textInput.value = ''
    textInput.blur()
  }

  textInput.addEventListener('keydown', function(event) {
    event.stopPropagation()
    if (event.key === 'Enter') { event.preventDefault(); commitText() }
    else if (event.key === 'Escape') { event.preventDefault(); cancelText() }
  })

  window.addEventListener('keydown', function(event) {
    if (textInput.style.display === 'block') return
    if (event.key === 'Escape') { event.preventDefault(); finish(null) }
    else if (event.key === 'Enter' && ready && selection) { event.preventDefault(); save() }
    else if (ready && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); strokes.pop(); drawInk() }
  })

  document.addEventListener('contextmenu', function(event) {
    event.preventDefault()
    // Snipping-tool habit: right-click drops the region, then the whole overlay.
    if (!selection) { finish(null); return }
    selection = null
    strokes = []
    toolbar.style.display = 'none'
    badge.style.display = 'none'
    hint.style.display = ''
    drawView()
    drawInk()
  })

  window.addEventListener('resize', function() {
    sizeCanvases()
    if (selection) {
      selection.x = clamp(selection.x, 0, Math.max(0, view.width - selection.w))
      selection.y = clamp(selection.y, 0, Math.max(0, view.height - selection.h))
      positionToolbar()
      positionBadge()
    }
    drawView()
    drawInk()
  })

  /** The saved crop: native pixels, capped to the attachment box, annotations baked in. */
  function render() {
    var cap = Math.min(1, 2560 / selection.w, 1600 / selection.h)
    var outputWidth = Math.max(1, Math.round(selection.w * cap))
    var outputHeight = Math.max(1, Math.round(selection.h * cap))
    var output = document.createElement('canvas')
    output.width = outputWidth
    output.height = outputHeight
    var ctx = output.getContext('2d')
    ctx.drawImage(image, selection.x, selection.y, selection.w, selection.h, 0, 0, outputWidth, outputHeight)
    ctx.save()
    ctx.scale(outputWidth / selection.w, outputHeight / selection.h)
    ctx.translate(-selection.x, -selection.y)
    ctx.beginPath()
    ctx.rect(selection.x, selection.y, selection.w, selection.h)
    ctx.clip()
    strokes.forEach(function(stroke) { drawStroke(ctx, stroke) })
    ctx.restore()
    return output.toDataURL('image/png')
  }

  /** Selection in CSS pixels, the coordinate space main adds the desktop origin to. */
  function selectionInCss() {
    var rect = view.getBoundingClientRect()
    var scaleX = rect.width > 0 ? rect.width / view.width : 1
    var scaleY = rect.height > 0 ? rect.height / view.height : 1
    return {
      x: Math.round(selection.x * scaleX),
      y: Math.round(selection.y * scaleY),
      width: Math.max(1, Math.round(selection.w * scaleX)),
      height: Math.max(1, Math.round(selection.h * scaleY))
    }
  }

  function save() {
    if (!ready || !selection || !image) return
    finish({ dataUrl: render(), selection: selectionInCss() })
  }

  function finish(result) {
    var resolve = resolveResult
    resolveResult = null
    if (resolve) resolve(result)
  }

  /** GDI hands over BGRA; swap red and blue in place and force opaque alpha. */
  function acceptFrame(frame) {
    if (!frame || !frame.width || !frame.height || !frame.pixels) return
    var token = ++frameToken
    var width = Math.max(1, frame.width | 0)
    var height = Math.max(1, frame.height | 0)
    var bytes = frame.pixels
    if (bytes.length < width * height * 4) return
    if (bytes.byteOffset % 4 !== 0) {
      var copy = new Uint8Array(width * height * 4)
      copy.set(bytes.subarray(0, copy.length))
      bytes = copy
    }
    var words = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height)
    for (var index = 0; index < words.length; index++) {
      var value = words[index]
      words[index] = 0xff000000 | ((value & 0xff) << 16) | (value & 0xff00) | ((value >>> 16) & 0xff)
    }
    var data = new ImageData(
      new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, width * height * 4),
      width,
      height
    )
    var next = document.createElement('canvas')
    next.width = width
    next.height = height
    next.getContext('2d').putImageData(data, 0, 0)
    if (token !== frameToken) return
    image = next
    ready = true
    view.style.cursor = tool === 'select' ? 'move' : tool === 'text' ? 'text' : 'crosshair'
    hint.textContent = READY_HINT
    sizeCanvases()
    drawView()
    drawInk()
  }

  window.resetSnapshotSelector = function() {
    frameToken++
    image = null
    ready = false
    selection = null
    strokes = []
    drag = null
    drawing = null
    textAt = null
    cancelText()
    toolbar.style.display = 'none'
    badge.style.display = 'none'
    view.style.cursor = 'crosshair'
    hint.textContent = 'Preparing snapshot…'
    hint.style.display = ''
    setTool('pen')
    sizeCanvases()
    drawView()
    drawInk()
  }

  window.awaitSnapshotSelection = function() {
    return new Promise(function(resolve) { resolveResult = resolve })
  }

  sizeCanvases()
  drawView()
  drawInk()
  if (window.ariSnapshot && typeof window.ariSnapshot.onFrame === 'function') {
    window.ariSnapshot.onFrame(acceptFrame)
  }
})()
</script></body></html>`
