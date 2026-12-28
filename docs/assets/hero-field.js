/* The website uses the desktop app's dark field without its centered logo. */
(function () {
  'use strict'
  const intro = document.querySelector('.intro')
  const fields = window.MomentumLight?.fields
  if (!intro || !fields) return

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const fine = matchMedia('(hover:hover) and (pointer:fine)')
  const screen = intro.querySelector('.screen')
  let canvas = intro.querySelector('.hero-field')
  let index, preset, phase, tint, renderer
  let frame = 0, last = 0, visible = 1, dirty = true
  let targetX = .5, targetY = .5, x = .5, y = .5, energy = 0, movedAt = -Infinity

  function selectField() {
    let previous = preset?.id
    try { previous ||= sessionStorage.getItem('momentum-last-field') } catch {}
    const choices = fields.presets.filter(item => item.id !== previous)
    preset = choices[Math.floor(Math.random() * choices.length)] || fields.presets[0]
    try { sessionStorage.setItem('momentum-last-field', preset.id) } catch {}
    index = fields.presets.indexOf(preset)
    phase = Math.random()
    tint = preset.colors[0].slice(1).match(/../g).map(c => parseInt(c,16)/255)
    canvas.dataset.field = preset.id
    dirty = true
  }

  function gpuRenderer(gl) {
    const program = gl.createProgram()
    function addShader(type, source) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    addShader(gl.VERTEX_SHADER, `attribute vec2 pos;
      void main() { gl_Position = vec4(pos, 0., 1.); }`)
    addShader(gl.FRAGMENT_SHADER, `precision highp float;
      uniform vec2 size, pointer, lag;
      uniform float fieldId, phase, strength;
      uniform vec3 tint;
      ${fields.glsl}
      void main() {
        vec2 uv = gl_FragCoord.xy / size;
        uv.y = 1. - uv.y;
        float aspect = size.x / size.y;
        vec2 delta = uv - pointer;
        float d = length(delta * vec2(aspect, 1.));
        float halo = exp(-d*d*21.) * strength;
        // Pull the local field along the pointer, then let it settle back into its own cycle.
        vec2 bend = delta * (.56 + .16*cos(d*24.)) + lag*.42;
        vec3 color = momentumColor(fieldId, false, uv - halo*bend, aspect, phase);
        color += halo * (tint*.40 + color*.32);
        gl_FragColor = vec4(color, 1.);
      }`)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      return null
    }
    gl.useProgram(program)
    const quad = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, quad)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW)
    const pos = gl.getAttribLocation(program, 'pos')
    gl.enableVertexAttribArray(pos)
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0)
    const u = {}
    for (const name of ['size','pointer','lag','fieldId','phase','strength','tint']) {
      u[name] = gl.getUniformLocation(program, name)
    }
    return {
      fps: 30, limit: 960,
      paint() {
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.uniform2f(u.size, canvas.width, canvas.height)
        gl.uniform1f(u.fieldId, index)
        gl.uniform1f(u.phase, phase)
        gl.uniform2f(u.pointer, x, y)
        gl.uniform2f(u.lag, targetX-x, targetY-y)
        gl.uniform1f(u.strength, energy)
        gl.uniform3fv(u.tint, tint)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
    }
  }

  function softwareRenderer() {
    const ctx = canvas.getContext('2d', {alpha:false})
    return {
      fps: 12, limit: 288,
      paint() {
        const {width, height} = canvas
        const {data} = fields.render(preset.id, width, height, 'dark', phase)
        ctx.putImageData(new ImageData(data, width, height), 0, 0)
        if (energy < .01) return
        const glow = ctx.createRadialGradient(x*width,y*height,0,x*width,y*height,height*.32)
        glow.addColorStop(0, preset.colors[0] + '99')
        glow.addColorStop(1, preset.colors[0] + '00')
        ctx.globalAlpha = energy
        ctx.fillStyle = glow
        ctx.fillRect(0,0,width,height)
        ctx.globalAlpha = 1
      }
    }
  }

  function fallback() {
    const next = canvas.cloneNode(false)
    canvas.replaceWith(next)
    canvas = next
    renderer = softwareRenderer()
    resize()
  }

  function schedule() {
    if (!frame && !document.hidden && visible > 0) frame = requestAnimationFrame(draw)
  }
  function draw(now) {
    frame = 0
    if (!visible || document.hidden) return
    const dt = last ? Math.min(150, now-last) : 0
    if (!dirty && dt && dt < 1000 / renderer.fps - 1) return schedule()
    dirty = false
    last = now
    const ease = 1 - Math.exp(-dt/85)
    x += (targetX-x)*ease
    y += (targetY-y)*ease
    const active = now - movedAt < 125
    energy += ((active ? 1 : 0)-energy)*(1-Math.exp(-dt/(active ? 65 : 420)))
    if (!reduced.matches) phase = (phase + dt / (1000*preset.period)) % 1
    renderer.paint()
    canvas.classList.add('ready')
    if (!reduced.matches) schedule()
  }

  function scroll() {
    const ratio = Math.max(0, Math.min(1, scrollY / (intro.offsetHeight*.92)))
    visible = 1 - ratio*ratio*(3 - 2*ratio)
    intro.style.setProperty('--hero-light', String(visible))
    if (visible === 0 || document.hidden) {
      energy = 0
      cancelAnimationFrame(frame)
      frame = last = 0
      resetPointer()
    } else if (!frame && (!reduced.matches || dirty)) schedule()
  }
  function resize() {
    const w = intro.clientWidth, h = intro.clientHeight
    const scale = Math.min(1, renderer.limit / Math.max(w,h))
    canvas.width = Math.max(2,Math.round(w*scale))
    canvas.height = Math.max(2,Math.round(h*scale))
    dirty = true
    scroll()
  }
  function resetPointer() {
    movedAt = -Infinity
    intro.classList.remove('tracking')
    for (const key of ['--drift-x','--drift-y']) intro.style.removeProperty(key)
  }
  function move(e) {
    if (!visible || reduced.matches || !fine.matches || e.pointerType !== 'mouse') return
    if (!intro.contains(e.target) && !e.target.closest('.mast')) {
      if (intro.classList.contains('tracking')) resetPointer()
      return
    }
    const rect = intro.getBoundingClientRect()
    targetX = (e.clientX-rect.left)/rect.width
    targetY = (e.clientY-rect.top)/rect.height
    if (energy < .03) { x = targetX; y = targetY }
    movedAt = performance.now()
    const bounds = screen.getBoundingClientRect()
    screen.style.setProperty('--light-x', (e.clientX-bounds.left)+'px')
    screen.style.setProperty('--light-y', (e.clientY-bounds.top)+'px')
    intro.style.setProperty('--drift-x', (targetX-.5)*24*visible+'px')
    intro.style.setProperty('--drift-y', (targetY-.5)*17*visible+'px')
    intro.classList.add('tracking')
  }

  selectField()
  const gl = canvas.getContext('webgl', {alpha:false,antialias:false,depth:false,powerPreference:'low-power'})
  renderer = gl && gpuRenderer(gl)
  if (renderer) {
    canvas.addEventListener('webglcontextlost', fallback, {once:true})
    resize()
  } else fallback()
  addEventListener('pointermove', move, {passive:true})
  addEventListener('blur', resetPointer)
  document.addEventListener('pointerleave', resetPointer)
  fine.addEventListener('change', resetPointer)
  reduced.addEventListener('change', () => { resetPointer(); energy = 0; dirty = true; scroll() })
  document.addEventListener('visibilitychange', scroll)
  addEventListener('resize', resize)
  addEventListener('scroll', scroll, {passive:true})
  addEventListener('pageshow', e => {
    if (e.persisted) { selectField(); resize() }
  })
})()
