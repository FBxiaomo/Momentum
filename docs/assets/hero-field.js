/* Keep the desktop app's field engine and the website's interaction layer separate. */
(function () {
  'use strict'

  // The renderer is self-contained: local file previews cannot import a file:// worker.
  // Pass the app's shader as data and transfer only one finished frame at a time.
  function renderField() {
    const surface = new OffscreenCanvas(2, 2)
    const gl = surface.getContext('webgl', {
      alpha:false, antialias:false, depth:false, powerPreference:'low-power'
    })
    if (!gl) return self.postMessage(null)

    const quad = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, quad)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW)
    let source, program, uniforms, current
    function setup(index) {
      // A constant field ID lets the shader compiler discard the other 15 branches.
      // Keep the quad, but release the previous program when switching presets.
      if (program) gl.deleteProgram(program)
      program = gl.createProgram()
      function shader(type, code) {
        const item = gl.createShader(type)
        gl.shaderSource(item, code)
        gl.compileShader(item)
        gl.attachShader(program, item)
        gl.deleteShader(item)
      }
      shader(gl.VERTEX_SHADER, `attribute vec2 pos;
        void main() { gl_Position = vec4(pos, 0., 1.); }`)
      shader(gl.FRAGMENT_SHADER, `precision highp float;
        uniform vec2 size, pointer, lag;
        const float fieldId = ${index.toFixed(1)};
        uniform float phase, strength;
        uniform vec3 tint;
        ${source}
        void main() {
          vec2 uv = gl_FragCoord.xy / size;
          uv.y = 1. - uv.y;
          float aspect = size.x / size.y;
          vec2 delta = uv - pointer;
          float d = length(delta * vec2(aspect, 1.));
          float halo = exp(-d*d*21.) * strength;
          // Limit refraction when the pointer suddenly crosses the viewport.
          vec2 bend = delta * (.56 + .16*cos(d*24.)) + lag*.42/(1.+4.*length(lag));
          vec3 color = momentumColor(fieldId, false, uv - halo*bend, aspect, phase);
          color += halo * (tint*.40 + color*.32);
          // A stationary, sub-pixel dither softens bands in large, dark gradients.
          float grain = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.06711, .00584)))) - .5;
          gl_FragColor = vec4(color + grain/255., 1.);
        }`)
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false
      gl.useProgram(program)
      const pos = gl.getAttribLocation(program, 'pos')
      gl.enableVertexAttribArray(pos)
      gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0)
      uniforms = {}
      for (const name of ['size','pointer','lag','phase','strength','tint']) {
        uniforms[name] = gl.getUniformLocation(program, name)
      }
      current = index
      return true
    }
    self.onmessage = ({data}) => {
      if (data.source) {
        source = data.source
        return
      }
      if (gl.isContextLost()) return self.postMessage(null)
      const {width, height, index, phase, x, y, dx, dy, energy, tint, version} = data
      if (current !== index && !setup(index)) return self.postMessage(null)
      if (surface.width !== width || surface.height !== height) {
        surface.width = width
        surface.height = height
        gl.viewport(0, 0, width, height)
      }
      gl.uniform2f(uniforms.size, width, height)
      gl.uniform1f(uniforms.phase, phase)
      gl.uniform2f(uniforms.pointer, x, y)
      gl.uniform2f(uniforms.lag, dx, dy)
      gl.uniform1f(uniforms.strength, energy)
      gl.uniform3fv(uniforms.tint, tint)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const image = surface.transferToImageBitmap()
      self.postMessage({image, version}, [image])
    }
  }

  const intro = document.querySelector('.intro')
  const fields = window.MomentumLight?.fields
  if (!intro || !fields) return
  const canvas = intro.querySelector('.hero-field')
  const ctx = canvas?.getContext('2d', {alpha:false})
  if (!ctx) return
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const fine = matchMedia('(hover:hover) and (pointer:fine)')
  const screen = intro.querySelector('.screen')
  let index, preset, phase, tint, worker, previousFrame
  let width = 0, height = 0, version = 0, fadeStart = 0
  let busy = false, paused = false, dirty = true
  let frame = 0, last = 0, visible = 1, pointer = null
  let targetX = .5, targetY = .5, x = .5, y = .5, energy = 0, movedAt = -Infinity

  // Select a different scene on entry. Manual stepping visits all 16 in order.
  function randomField() {
    let previous = preset?.id
    try { previous ||= sessionStorage.getItem('momentum-last-field') } catch {}
    const choices = fields.presets.filter(item => item.id !== previous)
    selectField(choices[Math.floor(Math.random() * choices.length)] || fields.presets[0])
  }
  function selectField(next) {
    preset = next
    try { sessionStorage.setItem('momentum-last-field', preset.id) } catch {}
    index = fields.presets.indexOf(preset)
    phase = Math.random()
    tint = preset.colors[0].slice(1).match(/../g).map(c => parseInt(c,16)/255)
    canvas.dataset.field = preset.id
    // Freeze what is actually visible, including any previous crossfade in progress.
    if (!reduced.matches && visible && canvas.classList.contains('ready')) {
      previousFrame ||= document.createElement('canvas')
      previousFrame.width = canvas.width
      previousFrame.height = canvas.height
      previousFrame.getContext('2d').drawImage(canvas, 0, 0)
      fadeStart = 0
    }
    version++
    dirty = true
    intro.dispatchEvent(new CustomEvent('fieldchange', {
      detail: {id:preset.id, name:preset.name, index, total:fields.presets.length}
    }))
    schedule()
  }

  function present(image) {
    // Never clear the visible buffer before a complete replacement is available.
    if (canvas.width !== image.width) canvas.width = image.width
    if (canvas.height !== image.height) canvas.height = image.height
    if (image instanceof ImageData) {
      ctx.putImageData(image, 0, 0)
      if (energy > .01) {
        const cx = x*canvas.width, cy = y*canvas.height
        const glow = ctx.createRadialGradient(cx,cy,0,cx,cy,canvas.height*.32)
        glow.addColorStop(0, preset.colors[0] + '99')
        glow.addColorStop(1, preset.colors[0] + '00')
        ctx.globalAlpha = energy
        ctx.fillStyle = glow
        ctx.fillRect(0,0,canvas.width,canvas.height)
        ctx.globalAlpha = 1
      }
    } else {
      ctx.drawImage(image, 0, 0)
    }
    if (previousFrame) {
      const now = performance.now()
      fadeStart ||= now
      const t = Math.min(1, (now-fadeStart)/550)
      ctx.globalAlpha = 1 - t*t*(3-2*t)
      ctx.drawImage(previousFrame, 0, 0, canvas.width, canvas.height)
      ctx.globalAlpha = 1
      if (t === 1) previousFrame = null
    }
    if (!canvas.classList.contains('ready')) canvas.classList.add('ready')
  }

  function fallback() {
    worker?.terminate()
    worker = null
    busy = false
    dirty = true
    schedule()
  }
  function startWorker() {
    if (!window.OffscreenCanvas || !window.Worker) return
    const source = new Blob(['(',renderField.toString(),')()'], {type:'text/javascript'})
    const url = URL.createObjectURL(source)
    try {
      worker = new Worker(url)
      worker.onerror = worker.onmessageerror = fallback
      worker.onmessage = ({data}) => {
        if (!data) return fallback()
        busy = false
        if (version === data.version && visible && !document.hidden) present(data.image)
        data.image.close()
        schedule()
      }
      worker.postMessage({source:fields.glsl})
    } catch {
      fallback()
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  function schedule() {
    if (!frame && visible && !document.hidden && (!busy || pointer) &&
        (dirty || previousFrame || (!reduced.matches && !paused))) {
      frame = requestAnimationFrame(draw)
    }
  }

  function draw(now) {
    frame = 0
    if (pointer) {
      const bounds = screen.getBoundingClientRect()
      const rect = intro.getBoundingClientRect()
      targetX = (pointer.clientX-rect.left) / width
      targetY = (pointer.clientY-rect.top) / height
      if (energy < .03) { x = targetX; y = targetY }
      screen.style.setProperty('--light-x', (pointer.clientX-bounds.left)+'px')
      screen.style.setProperty('--light-y', (pointer.clientY-bounds.top)+'px')
      screen.style.setProperty('--drift-x', (targetX-.5)*24*visible+'px')
      screen.style.setProperty('--drift-y', (targetY-.5)*17*visible+'px')
      intro.classList.add('tracking')
      pointer = null
    }
    if (busy) return
    const dt = last ? Math.min(150, now-last) : 0
    const active = now-movedAt < 125
    const fps = !worker ? 10 : (active || energy > .08 || previousFrame) ? 60 : 30
    if (!dirty && dt && dt < 1000/fps - 1) return schedule()
    dirty = false
    last = now
    const ease = 1 - Math.exp(-dt/85)
    x += (targetX-x)*ease
    y += (targetY-y)*ease
    energy += ((active ? 1 : 0)-energy)*(1-Math.exp(-dt/(active ? 65 : 420)))
    if (!reduced.matches && !paused) phase = (phase + dt / (1000*preset.period)) % 1

    // The gradients have no fine edges. Limit fill rate independently of device pixel ratio.
    const limit = worker ? 800 : 128
    const scale = Math.min(1, limit / Math.max(width,height))
    const w = Math.max(2,Math.round(width*scale)), h = Math.max(2,Math.round(height*scale))
    if (worker) {
      busy = true
      worker.postMessage({width:w,height:h,index,phase,x,y,dx:targetX-x,dy:targetY-y,energy,tint,version})
    } else {
      const {data} = fields.render(preset.id, w, h, 'dark', phase)
      present(new ImageData(data,w,h))
      schedule()
    }
  }

  function resetPointer() {
    movedAt = -Infinity
    pointer = null
    intro.classList.remove('tracking')
    screen.style.removeProperty('--drift-x')
    screen.style.removeProperty('--drift-y')
  }
  function scroll() {
    const ratio = Math.max(0, Math.min(1, scrollY / Math.max(1, height*.92)))
    const next = 1 - ratio*ratio*(3 - 2*ratio)
    if (next === visible) return
    visible = next
    intro.style.setProperty('--hero-light', String(visible))
    if (visible) schedule()
    else stop()
  }
  function stop() {
    cancelAnimationFrame(frame)
    frame = last = energy = 0
    // An outstanding frame belongs to the old viewport or motion mode.
    version++
    dirty = true
    previousFrame = null
    resetPointer()
  }
  function resize() {
    const w = intro.clientWidth, h = intro.clientHeight
    if (width === w && height === h) return
    width = w
    height = h
    dirty = true
    version++
    scroll()
    schedule()
  }
  function updateMotion() {
    stop()
    schedule()
  }

  intro.addEventListener('fieldnext', () => selectField(fields.presets[(index+1) % fields.presets.length]))
  intro.addEventListener('fieldpause', e => { paused = !!e.detail; updateMotion() })
  resize()
  randomField()
  startWorker()
  addEventListener('pointermove', e => {
    if (!visible || reduced.matches || paused || !fine.matches || e.pointerType !== 'mouse') return
    if (!intro.contains(e.target) && !e.target.closest('.mast')) {
      if (pointer || intro.classList.contains('tracking')) resetPointer()
      return
    }
    pointer = e
    movedAt = performance.now()
    schedule()
  }, {passive:true})
  addEventListener('blur', resetPointer)
  document.addEventListener('pointerleave', resetPointer)
  fine.addEventListener('change', resetPointer)
  reduced.addEventListener('change', updateMotion)
  document.addEventListener('visibilitychange', () => document.hidden ? stop() : schedule())
  addEventListener('resize', resize)
  addEventListener('scroll', scroll, {passive:true})
  addEventListener('pageshow', e => { if (e.persisted) randomField() })
})()
