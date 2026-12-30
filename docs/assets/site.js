(function () {
  'use strict'

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const repo = 'FBxiaomo/Momentum'
  const releases = 'https://github.com/' + repo + '/releases'
  const pad = n => String(n).padStart(2, '0')
  const clamp = n => Math.min(1, Math.max(0, n))

  function isStable(release) {
    return release && !release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name)
  }
  async function readJSON(url) {
    const signal = AbortSignal.timeout?.(5500)
    const response = await fetch(url, { cache:'no-cache', signal })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return response.json()
  }
  function apkAssets(release) {
    return (release?.assets || []).filter(file =>
      /^Momentum[\w.-]*\.apk$/i.test(file.name) && !/debug|unsigned|[-.]rc[.-]/i.test(file.name)
      && file.size > 0 && (!file.state || file.state === 'uploaded'))
  }
  function showSize(link, bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return
    const mb = bytes / 1e6
    const size = mb.toFixed(mb < 10 ? 1 : 0) + ' MB'
    link.querySelector('small').textContent = size
    link.setAttribute('aria-label', link.getAttribute('aria-label') + '，' + size)
  }
  function showAndroid(container, release, latest) {
    const files = apkAssets(release)
    if (!files.length) return
    const links = files.map(file => {
      const a = document.createElement('a')
      // APK filenames include a version. Pin each link to the release that actually has this file.
      a.href = releases + '/download/' + release.tag_name + '/' + encodeURIComponent(file.name)
      a.className = 'file'
      const label = document.createElement('span')
      label.textContent = files.length > 1 ? file.name : 'APK 安装包'
      a.setAttribute('aria-label', '下载 Android ' + release.tag_name + ' ' + label.textContent)
      a.append(label, document.createElement('small'), document.querySelector('.file .icon').cloneNode(true))
      showSize(a,file.size)
      return a
    })
    if (release.tag_name !== latest.tag_name) {
      const version = document.createElement('span')
      version.className = 'version-note'
      version.textContent = 'Android ' + release.tag_name
      links.push(version)
    }
    container.replaceChildren(...links)
  }
  function showRelease(release) {
    document.querySelector('[data-version]').textContent = release.tag_name
    const sizes = new Map((release.assets || []).map(file => [file.name, file.size]))
    for (const link of document.querySelectorAll('[data-package]')) {
      showSize(link, sizes.get(link.dataset.package))
    }
  }
  async function loadRelease() {
    const android = document.querySelector('[data-android]')
    let current
    try {
      const data = await readJSON('https://api.github.com/repos/' + repo + '/releases/latest')
      if (isStable(data)) {
        current = data
        showRelease(data)
        if (!android) return
        if (apkAssets(data).length) return showAndroid(android,data,data)
      }
    } catch { /* The published Pages index can still supply the version and Android package. */ }

    // Keep desktop links usable without either API. The Pages index also contains RC builds.
    if (!/^https?:$/.test(location.protocol)) return
    try {
      const index = await readJSON('releases.json')
      const stable = index.filter(isStable).sort((a,b) => Date.parse(b.published_at) - Date.parse(a.published_at))
      if (!stable.length) return
      if (!current) showRelease(stable[0])
      if (!android) return
      const mobile = stable.find(item => apkAssets(item).length)
      if (mobile) showAndroid(android,mobile,current || stable[0])
      else android.querySelector('a').firstChild.textContent = '查看 Android 发布进度 '
    } catch { /* Retain the static release link on network failure. */ }
  }

  function markCurrentSystem() {
    const platform = navigator.userAgentData?.platform || navigator.platform
    const os = /Android/i.test(navigator.userAgent) ? 'android'
      : /Win/i.test(platform) ? 'windows'
      : /Mac/i.test(platform) && navigator.maxTouchPoints < 2 ? 'mac'
      : /Linux/i.test(platform) ? 'linux' : null
    if (!os) return
    const section = document.getElementById(os)
    section.classList.add('current')
    document.querySelector('.platform-links [href="#' + os + '"]')?.setAttribute('aria-current','true')
    if (os === 'android') {
      section.querySelector('.build').classList.add('suggested')
      return
    }
    // Do not infer an Intel chip from "MacIntel" or a CPU from "Win64".
    navigator.userAgentData?.getHighEntropyValues?.(['architecture','bitness']).then(info => {
      if (info.bitness !== '64') return
      const arch = info.architecture === 'arm' ? 'arm64' : info.architecture === 'x86' ? 'x64' : null
      if (arch) section.querySelector('[data-arch="' + arch + '"]')?.classList.add('suggested')
    }).catch(() => {})
  }

  function initNavigation() {
    const menu = document.querySelector('.menu')
    const nav = document.querySelector('#links')
    const open = () => menu.getAttribute('aria-expanded') === 'true'
    const close = () => menu.setAttribute('aria-expanded','false')
    menu.addEventListener('click', () => menu.setAttribute('aria-expanded', String(!open())))
    document.addEventListener('click', event => {
      if (open() && !menu.contains(event.target)) close()
    })
    document.addEventListener('focusin', event => {
      if (open() && event.target !== menu && !nav.contains(event.target)) close()
    })
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && open()) {
        close()
        menu.focus()
      }
    })
    matchMedia('(max-width:900px)').addEventListener('change',close)
    function openAnswer() {
      const target = document.getElementById(location.hash.slice(1))
      if (target?.matches('.questions details')) target.open = true
    }
    openAnswer()
    addEventListener('hashchange',openAnswer)
    document.querySelector('.pair-link')?.addEventListener('click', () => {
      document.getElementById('pairing').open = true
    })
  }

  function initControls(intro) {
    const controls = intro.querySelector('.field-controls')
    const cycle = controls.querySelector('.cycle')
    const pause = controls.querySelector('.pause')
    let paused = false
    intro.addEventListener('fieldchange', ({detail}) => {
      const {name,index,total} = detail
      controls.hidden = false
      const label = cycle.querySelector('.field-name')
      label.textContent = name
      cycle.querySelector('.field-index').textContent = pad(index+1) + ' / ' + total
      cycle.setAttribute('aria-label', '切换光场，当前为' + name + '，第' + (index+1) + '款，共' + total + '款')
      if (!reduced.matches) label.animate?.([{opacity:.35,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:300})
    })
    cycle.addEventListener('click', () => intro.dispatchEvent(new CustomEvent('fieldnext')))
    function syncPlayback() {
      const covered = document.querySelector('.viewer').open
      intro.dispatchEvent(new CustomEvent('fieldpause',{detail:paused || covered}))
    }
    pause.addEventListener('click', () => {
      paused = !paused
      pause.setAttribute('aria-pressed',String(paused))
      pause.title = paused ? '继续播放光场' : '暂停光场'
      pause.setAttribute('aria-label',pause.title)
      syncPlayback()
    })
    return syncPlayback
  }

  function initGallery(syncPlayback) {
    const dialog = document.querySelector('.viewer')
    const caption = dialog.querySelector('.caption')
    const viewport = dialog.querySelector('.viewport')
    const image = viewport.querySelector('img')
    const zoom = dialog.querySelector('.zoom')
    const slides = []
    // Decode the upcoming scene before a fast scroll or a jump via the chapter bar.
    const preload = new IntersectionObserver(entries => {
      for (const {target, isIntersecting} of entries) {
        if (!isIntersecting) continue
        preload.unobserve(target)
        const img = target.nextElementSibling.querySelector('.preview img')
        img.loading = 'eager'
        img.decode().catch(() => {})
      }
    }, {rootMargin:'110% 0px'})
    document.querySelectorAll('.scene-anchor').forEach(anchor => preload.observe(anchor))
    let current = 0
    let serial = 0

    function fit() {
      dialog.classList.remove('zoomed','dragging')
      image.style.width = ''
      zoom.setAttribute('aria-label','放大图片')
      viewport.scrollTo(0,0)
    }
    function toggleZoom(point) {
      if (dialog.classList.contains('zoomed')) return fit()
      const bounds = image.getBoundingClientRect()
      if (!bounds.width || !image.naturalWidth) return
      const x = point ? (point.clientX-bounds.left)/bounds.width : .5
      const y = point ? (point.clientY-bounds.top)/bounds.height : .5
      dialog.classList.add('zoomed')
      zoom.setAttribute('aria-label','适应窗口')
      image.style.width = Math.min(image.naturalWidth, bounds.width * (innerWidth < 700 ? 3 : 2)) + 'px'
      viewport.scrollTo(x * image.clientWidth - viewport.clientWidth/2, y * image.clientHeight - viewport.clientHeight/2)
    }
    async function show(at) {
      current = (at + slides.length) % slides.length
      const {src, alt} = slides[current]
      const request = ++serial
      fit()
      caption.textContent = alt
      viewport.setAttribute('aria-busy', 'true')
      dialog.querySelector('.position').textContent = pad(current+1) + ' / ' + pad(slides.length)
      const next = new Image()
      next.src = src
      try { await next.decode() } catch {
        if (request === serial) {
          caption.textContent = '图片未加载，请切换后重试'
          image.removeAttribute('src')
          image.alt = ''
          viewport.removeAttribute('aria-busy')
        }
        return
      }
      if (request !== serial || !dialog.open) return
      viewport.removeAttribute('aria-busy')
      image.src = next.src
      image.alt = alt
      if (!reduced.matches) image.animate?.([{opacity:.65, transform:'scale(.985)'},{opacity:1, transform:'none'}],{duration:210,easing:'ease-out'})
    }
    function openAt(src) {
      dialog.showModal()
      syncPlayback()
      show(Math.max(0,slides.findIndex(slide => slide.src === src)))
    }

    for (const button of document.querySelectorAll('.preview, .phone')) {
      const shot = button.querySelector('img')
      const choices = [...button.closest('article, .phones').querySelectorAll('[data-shot]')]
      let selected = shot.getAttribute('src')
      if (!choices.length) slides.push({src:selected, alt:shot.alt})
      const group = choices[0]?.parentElement
      if (group) {
        group.style.setProperty('--count',choices.length)
        group.classList.add('sliding')
      }
      for (const choice of choices) {
        const {shot:src,caption:alt} = choice.dataset
        slides.push({src,alt})
        choice.addEventListener('click', async () => {
          if (selected === src) return
          selected = src
          const next = new Image()
          next.src = src
          try { await next.decode() } catch {
            if (selected === src) selected = shot.getAttribute('src')
            return
          }
          if (selected !== src) return
          group.style.setProperty('--choice', choices.indexOf(choice)*100 + '%')
          choices.forEach(item => item.setAttribute('aria-pressed',String(item === choice)))
          if (!reduced.matches && shot.animate) {
            button.querySelector('.previous-shot')?.remove()
            const old = shot.cloneNode()
            old.alt = ''
            old.className = 'previous-shot'
            shot.after(old)
            const fade = old.animate([{opacity:1},{opacity:0}],{duration:340,easing:'ease-out'})
            fade.onfinish = () => old.remove()
          }
          shot.src = src
          shot.alt = alt
        })
      }
      button.addEventListener('click', () => openAt(selected))
    }
    const laptop = document.querySelector('.screen')
    laptop.addEventListener('click', () => openAt(laptop.dataset.full))
    dialog.querySelector('.prev').addEventListener('click', () => show(current-1))
    dialog.querySelector('.next').addEventListener('click', () => show(current+1))
    dialog.querySelector('.close').addEventListener('click', () => dialog.close())
    dialog.addEventListener('close', () => {
      ++serial
      fit()
      image.removeAttribute('src')
      image.alt = ''
      syncPlayback()
    })
    dialog.addEventListener('keydown', e => {
      if (dialog.classList.contains('zoomed')) {
        if (e.key.startsWith('Arrow')) {
          e.preventDefault()
          viewport.scrollBy((Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * 90,
            (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * 90)
        }
        return
      }
      if (e.key === 'ArrowLeft') show(current-1)
      if (e.key === 'ArrowRight') show(current+1)
    })
    zoom.addEventListener('click', () => toggleZoom())
    let start
    let swiped = false
    viewport.addEventListener('pointerdown', e => {
      start = e.isPrimary ? {
        x:e.clientX, y:e.clientY, left:viewport.scrollLeft, top:viewport.scrollTop,
      } : null
      swiped = false
    })
    viewport.addEventListener('pointermove', e => {
      if (!start || e.pointerType !== 'mouse' || !e.buttons || !dialog.classList.contains('zoomed')) return
      if (Math.hypot(e.clientX-start.x,e.clientY-start.y) < 5 && !swiped) return
      if (!swiped) {
        viewport.setPointerCapture(e.pointerId)
        dialog.classList.add('dragging')
        swiped = true
      }
      viewport.scrollTo(start.left + start.x - e.clientX,start.top + start.y - e.clientY)
    })
    viewport.addEventListener('pointercancel', () => {
      start = null
      dialog.classList.remove('dragging')
    })
    viewport.addEventListener('pointerup', e => {
      dialog.classList.remove('dragging')
      if (!start || dialog.classList.contains('zoomed')) return
      const dx = e.clientX-start.x
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(e.clientY-start.y)*1.4) {
        swiped = true
        show(current + (dx < 0 ? 1 : -1))
      }
    })
    viewport.addEventListener('click', e => {
      if (swiped) return
      if (e.target === image) toggleZoom(e)
      else dialog.close()
    })
    addEventListener('resize', () => { if (dialog.open) fit() })
  }

  function initMarquee() {
    const track = document.querySelector('.track')
    const belt = track.parentElement
    const copy = track.cloneNode(true)
    copy.setAttribute('aria-hidden','true')
    track.after(copy)
    belt.classList.add('running')

    let rate = 1, ramp = 0
    function glide(target) {
      cancelAnimationFrame(ramp)
      if (reduced.matches || !belt.getAnimations) { rate = 1; return }
      if (rate === target) return
      const start = performance.now(), from = rate
      const loops = belt.getAnimations({subtree:true}).filter(a => a.animationName === 'slide')
      function tick(now) {
        const t = clamp((now-start)/480)
        rate = from + (target-from)*t*(2-t)
        for (const loop of loops) loop.playbackRate = rate
        if (t < 1) ramp = requestAnimationFrame(tick)
      }
      ramp = requestAnimationFrame(tick)
    }
    // Only the actual logo row slows down, never its surrounding whitespace.
    belt.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') glide(.2) })
    belt.addEventListener('pointerleave', () => glide(1))
    function syncBelt() {
      if (reduced.matches) belt.tabIndex = 0
      else {
        belt.removeAttribute('tabindex')
        belt.scrollLeft = 0
      }
      glide(1)
    }
    reduced.addEventListener('change',syncBelt)
    syncBelt()
    const visibility = new IntersectionObserver(([entry]) => {
      belt.classList.toggle('offscreen',!entry.isIntersecting)
    })
    visibility.observe(belt)
  }

  function initReveals() {
    if (reduced.matches) return
    const end = document.querySelector('.end')
    const heading = end.querySelector('h2')
    const label = heading.textContent
    heading.setAttribute('aria-label', label)
    heading.replaceChildren(...Array.from(label, (letter, i) => {
      const span = document.createElement('span')
      span.setAttribute('aria-hidden','true')
      span.style.setProperty('--n',i)
      span.textContent = letter
      return span
    }))
    function launch() {
      launchObserver.disconnect()
      end.classList.remove('waiting')
      if (!reduced.matches) end.classList.add('launched')
      end.removeEventListener('focusin',launch)
      reduced.removeEventListener('change',launch)
    }
    const launchObserver = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && entry.intersectionRatio >= .32) launch()
    }, {threshold:.32})
    end.classList.add('waiting')
    launchObserver.observe(end)
    end.addEventListener('focusin',launch)
    reduced.addEventListener('change',launch)

    const observer = new IntersectionObserver(entries => {
      for (const {target,isIntersecting} of entries) {
        if (!isIntersecting) continue
        observer.unobserve(target)
        target.classList.remove('pending')
        if (target.classList.contains('phones')) target.classList.add('enter')
        if (!target.dataset.count || reduced.matches) continue
        const start = performance.now()
        function count(now) {
          const progress = clamp((now-start)/730)
          const value = String(Math.round((1 - (1-progress)**2)*Number(target.dataset.count)))
          if (target.textContent !== value) target.textContent = value
          if (progress < 1) requestAnimationFrame(count)
        }
        requestAnimationFrame(count)
      }
    },{rootMargin:'0px 0px -5% 0px'})
    document.querySelectorAll('.reveal, [data-count], .phones').forEach(node => {
      if (node.classList.contains('reveal')) node.classList.add('pending')
      observer.observe(node)
    })
  }

  function initStack(intro) {
    const stack = document.querySelector('.stack')
    const tabs = document.querySelector('.chapters')
    const links = [...tabs.querySelectorAll('a')]
    const cards = [...stack.querySelectorAll('.scene')]
    const anchors = [...stack.querySelectorAll('.scene-anchor')]
    const machine = intro.querySelector('.machine')
    const desktop = matchMedia('(min-width:701px) and (min-height:631px)')
    let starts = [], heights = [], markers = [], heroHeight = 0
    let current = -1, frame = 0, pinned = false, lastPosition
    function measure() {
      heroHeight = intro.offsetHeight
      const pin = parseFloat(getComputedStyle(anchors[0]).scrollMarginTop) + parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)
      markers = links.map(link => ({left:link.offsetLeft, width:link.offsetWidth}))
      heights = cards.map(card => card.offsetHeight)
      starts = anchors.map(node => node.getBoundingClientRect().top + scrollY - pin)
      // Tall cards must clear the viewport on short landscape devices and at large text sizes.
      pinned = !reduced.matches && innerHeight > 630 && heights.every(h => h + pin + 8 <= innerHeight)
      stack.classList.toggle('pinned',pinned)
      lastPosition = undefined
      if (current >= 0) underline(current)
      update()
    }
    function underline(index) {
      tabs.style.setProperty('--tab-x',markers[index].left + 'px')
      tabs.style.setProperty('--tab-width',markers[index].width + 'px')
      tabs.classList.add('measured')
    }
    function paint() {
      frame = 0
      const y = scrollY
      const offset = clamp(y/heroHeight)
      if (offset !== lastPosition) {
        machine.style.translate = !reduced.matches && desktop.matches ? '0 ' + (-offset*58) + 'px' : ''
        intro.inert = desktop.matches && !reduced.matches && offset === 1
        lastPosition = offset
      }
      let active = 0
      for (let i=0; i<cards.length-1; i++) {
        const distance = starts[i+1]-y
        const overlap = clamp(1-distance/heights[i])
        if (overlap > .55) active = i+1
        const scale = pinned && overlap ? String(1-Math.round(500*overlap)/10000) : ''
        const card = cards[i]
        if (card.style.scale !== scale) card.style.scale = scale
        // The next card may be shorter. Fade the remaining edge rather than exposing an old screenshot.
        const opacity = pinned && overlap > .75 ? String(Math.round((1-overlap)*400)/100) : ''
        if (card.style.opacity !== opacity) card.style.opacity = opacity
        const covered = pinned && distance <= 1
        if (card.inert !== covered) card.inert = covered
      }
      if (current !== active) {
        links[current]?.removeAttribute('aria-current')
        links[active].setAttribute('aria-current','location')
        underline(active)
        current = active
      }
    }
    function update() {
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const resizer = new ResizeObserver(measure)
    for (const element of [intro,stack,tabs,document.querySelector('.overview'),...cards]) resizer.observe(element)
    reduced.addEventListener('change',measure)
    addEventListener('resize',measure)
    addEventListener('scroll',update,{passive:true})
    measure()
  }

  loadRelease()
  initNavigation()
  const intro = document.querySelector('.intro')
  if (intro) {
    const syncPlayback = initControls(intro)
    initGallery(syncPlayback)
    initMarquee()
    initReveals()
    initStack(intro)
  } else if (document.querySelector('.packages')) {
    markCurrentSystem()
  }
})()
