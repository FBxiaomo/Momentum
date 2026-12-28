(function () {
  'use strict';

  const repo = 'FBxiaomo/Momentum'
  const android = document.querySelector('#android')

  async function latest() {
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
      cache: 'no-cache', signal: AbortSignal.timeout(8000)
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error('GitHub ' + response.status)
    return response.json()
  }

  async function loadRelease() {
    try {
      const release = await latest()
      if (release?.tag_name) document.querySelector('[data-version]').textContent = release.tag_name
      if (!android) return
      const packages = release?.assets?.filter(asset =>
        /\.apk$/i.test(asset.name) && !/debug|unsigned/i.test(asset.name) && asset.size > 0)
      if (!packages?.length) {
        android.textContent = '暂未发布公开 APK'
        return
      }
      android.replaceChildren()
      for (const asset of packages) {
        const link = document.createElement('a')
        link.href = 'https://github.com/' + repo + '/releases/latest/download/' + encodeURIComponent(asset.name)
        link.textContent = (packages.length === 1 ? '下载 APK ' + release.tag_name : asset.name) + ' ↓'
        android.append(link)
      }
    } catch {
      // Desktop links resolve through GitHub even when its API is unavailable.
      if (android) android.textContent = '暂时无法查询 APK，请稍后重试'
    }
  }

  function initDownloads() {
    const variants = document.querySelectorAll('.variants button')
    variants.forEach((button, index) => button.addEventListener('click', () => {
      variants.forEach(item => item.setAttribute('aria-pressed', String(item === button)))
      document.querySelectorAll('[data-package]').forEach(link => {
        const name = link.dataset.package
        link.href = 'https://github.com/' + repo + '/releases/latest/download/' +
          (index ? name.replace('Momentum-', 'Momentum-Lite-') : name)
      })
    }))
  }

  function initNavigation() {
    const menu = document.querySelector('.menu')
    const close = () => menu.setAttribute('aria-expanded', 'false')
    menu.addEventListener('click', () => {
      menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'))
    })
    document.addEventListener('click', event => {
      if (!menu.contains(event.target)) close()
    })
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
        close()
        menu.focus()
      }
    })
    for (const link of document.querySelectorAll('.mast nav a')) {
      const roll = document.createElement('span')
      roll.className = 'roll'
      const text = document.createElement('span')
      text.textContent = link.firstChild.textContent
      roll.append(text)
      link.firstChild.replaceWith(roll)
    }
  }

  function initGallery() {
    const choices = document.querySelectorAll('[data-shot]')
    choices.forEach(choice => choice.addEventListener('click', () => {
      choices.forEach(button => button.setAttribute('aria-pressed', String(button === choice)))
      const shot = choice.closest('.scene').querySelector('.preview img')
      shot.src = 'assets/' + choice.dataset.shot + '.png?v=14'
      shot.alt = 'Momentum 新聊天 · ' + choice.textContent
    }))
    const dialog = document.querySelector('dialog')
    const image = dialog.querySelector('img')
    for (const button of document.querySelectorAll('.screen, .preview')) {
      button.addEventListener('click', () => {
        const source = button.querySelector('img')
        image.src = button.dataset.full || source.src
        image.alt = source.alt
        dialog.showModal()
      })
    }
    dialog.addEventListener('click', event => {
      if (event.target !== image) dialog.close()
    })
  }

  function initLaunch(reduced) {
    const end = document.querySelector('.end')
    if (reduced.matches) return
    const heading = end.querySelector('h2')
    const label = heading.textContent
    heading.setAttribute('aria-label', label)
    heading.replaceChildren(...Array.from(label, (letter, i) => {
      const span = document.createElement('span')
      span.setAttribute('aria-hidden','true')
      span.style.setProperty('--n', i)
      span.textContent = letter
      return span
    }))
    end.classList.add('waiting')
    const reveal = () => {
      observer.disconnect()
      end.classList.remove('waiting')
      if (!reduced.matches) end.classList.add('launched')
      end.removeEventListener('focusin', reveal)
      reduced.removeEventListener('change', reveal)
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && entry.intersectionRatio >= .32) reveal()
    }, {threshold:.32})
    observer.observe(end)
    end.addEventListener('focusin', reveal)
    reduced.addEventListener('change', reveal)
  }


  function initMotion() {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    initLaunch(reduced)
    const track = document.querySelector('.track')
    const copy = track.cloneNode(true)
    copy.setAttribute('aria-hidden', 'true')
    track.after(copy)

    // Change the playback rate of the whole loop, keeping its current position.
    const belt = track.parentElement
    let rate = 1
    let ramp = 0
    function glide(target) {
      cancelAnimationFrame(ramp)
      const start = performance.now()
      const from = rate
      const loops = belt.getAnimations({subtree:true}).filter(a => a.animationName === 'slide')
      function tick(now) {
        const t = Math.min(1, Math.max(0, (now - start) / 480))
        rate = from + (target - from) * t * (2 - t)
        for (const loop of loops) loop.playbackRate = rate
        if (t < 1) ramp = requestAnimationFrame(tick)
      }
      ramp = requestAnimationFrame(tick)
    }
    belt.addEventListener('pointerenter', e => {
      if (e.pointerType !== 'touch' && !reduced.matches) glide(.2)
    })
    belt.addEventListener('pointerleave', () => glide(1))
    reduced.addEventListener('change', () => glide(1))
    const headings = document.querySelectorAll('.reveal')
    const observer = new IntersectionObserver(entries => {
      for (const {target, isIntersecting} of entries) {
        if (!isIntersecting) continue
        observer.unobserve(target)
        target.classList.remove('pending')
        if (!target.dataset.count || reduced.matches) continue
        const start = performance.now()
        function count(now) {
          const progress = Math.min(1, (now - start) / 800)
          target.textContent = Math.round(progress * Number(target.dataset.count))
          if (progress < 1) requestAnimationFrame(count)
        }
        requestAnimationFrame(count)
      }
    })
    headings.forEach(node => {
      node.classList.add('pending')
      observer.observe(node)
    })
    document.querySelectorAll('[data-count]').forEach(node => observer.observe(node))

    const cards = [...document.querySelectorAll('.scene')]
    const machine = document.querySelector('.machine')
    const intro = document.querySelector('.intro')
    let frame = 0
    function paint() {
      frame = 0
      const motion = !reduced.matches && innerHeight > 630
      const offset = Math.min(1, Math.max(0, scrollY / innerHeight))
      machine.style.translate = motion && innerWidth > 650 ? '0 ' + (-offset * 62) + 'px' : ''
      const bounds = cards.map(card => card.getBoundingClientRect())
      const anchor = innerHeight * (innerWidth > 900 ? .08 : .04)
      cards.forEach((card, i) => {
        const next = bounds[i + 1]
        const overlap = motion && next ? Math.max(0, 1 - (next.top - anchor) / bounds[i].height) : 0
        card.style.scale = overlap ? String(1 - .055 * overlap) : ''
        card.style.filter = overlap ? 'brightness(' + (1 - .12 * overlap) + ')' : ''
        card.inert = Boolean(next && motion && next.top <= anchor + 1)
      })
      intro.inert = motion && innerWidth > 650 && scrollY >= intro.offsetHeight
    }
    function update() {
      if (!frame) frame = requestAnimationFrame(paint)
    }
    addEventListener('scroll', update, {passive:true})
    addEventListener('resize', update)
    reduced.addEventListener('change', update)
    update()
  }

  loadRelease()
  initNavigation()
  initDownloads()
  if (document.querySelector('.intro')) {
    initGallery()
    initMotion()
  }
})()
