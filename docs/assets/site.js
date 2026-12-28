(function () {
  'use strict';

  const repo = 'FBxiaomo/Momentum'
  const android = document.querySelector('#android')

  async function latest(repository) {
    const response = await fetch('https://api.github.com/repos/' + repository + '/releases/latest', {
      cache: 'no-cache', signal: AbortSignal.timeout(8000)
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error('GitHub ' + response.status)
    return response.json()
  }

  async function loadRelease() {
    const desktop = latest(repo)
    desktop.then(release => {
      if (release?.tag_name) document.querySelector('[data-version]').textContent = release.tag_name
    }).catch(() => {}) // Stable desktop URLs also work without API access.
    if (!android) return
    const results = await Promise.allSettled([desktop, latest(repo + 'Mobile')])
    for (const [index, result] of results.entries()) {
      const packages = result.value?.assets?.filter(asset =>
        /\.apk$/i.test(asset.name) && !/debug|unsigned/i.test(asset.name) && asset.size > 0)
      if (!packages?.length) continue
      android.replaceChildren()
      for (const asset of packages) {
        const link = document.createElement('a')
        link.href = 'https://github.com/' + repo + (index ? 'Mobile' : '') +
          '/releases/latest/download/' + encodeURIComponent(asset.name)
        link.textContent = (packages.length === 1 ? '下载 APK ' + result.value.tag_name : asset.name) + ' ↓'
        android.append(link)
      }
      return
    }
    android.textContent = results.some(r => r.status === 'rejected')
      ? '暂时无法查询 APK，请稍后重试' : '暂未发布公开 APK'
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
    const keys = document.querySelector('.keys')
    if (!keys) return
    for (const row of ['esc 1 2 3 4 5 6 7 8 9 0 - + ⌫','tab Q W E R T Y U I O P [ ] ׀','caps A S D F G H J K L : “ ↵','shift Z X C V B N M , . / shift','fn ⌃ ⌥ ⌘ _ ⌘ ⌥ ◀ ▲ ▶']) {
      const line = document.createElement('div')
      for (const label of row.split(' ')) {
        const key = document.createElement('span')
        if (label === '_') key.style.flex = 6
        else key.textContent = label
        line.append(key)
      }
      keys.append(line)
    }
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
    const dialog = document.querySelector('dialog')
    const image = dialog.querySelector('img')
    for (const button of document.querySelectorAll('.screen, .preview')) {
      button.addEventListener('click', () => {
        const source = button.querySelector('img')
        image.src = source.src
        image.alt = source.alt
        dialog.showModal()
      })
    }
    dialog.addEventListener('click', event => {
      if (event.target !== image) dialog.close()
    })
  }

  function initMotion() {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const track = document.querySelector('.track')
    const copy = track.cloneNode(true)
    copy.setAttribute('aria-hidden', 'true')
    track.after(copy)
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
      machine.style.translate = motion && innerWidth > 650 ? '0 ' + (-offset * 95) + 'px' : ''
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
