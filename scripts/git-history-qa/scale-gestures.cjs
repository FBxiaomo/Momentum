// Runs inside the renderer. Exactly one animation-frame callback per sample; no synthetic sleep.
// Programmatic pan/zoom exercises the real scroller and React controls, not a GPU FPS estimate.
module.exports = async function probeFirstPage() {
    const scroller = document.querySelector('.gh-scroll');
    const zoomButtons = document.querySelectorAll('.gh-zoom button');
    const frame = () => new Promise(requestAnimationFrame);
    let before = await frame();
    const intervals = [], zoom = [], long = [];
    const observer = PerformanceObserver.supportedEntryTypes.includes('longtask') ? new PerformanceObserver(x => long.push(...x.getEntries().map(e => e.duration))) : null;
    observer?.observe({ entryTypes: ['longtask'] });
    let surfaceUpdates=0;
    const surfaceObserver=new MutationObserver(records=>{if(records.some(r=>r.attributeName==='viewBox')) surfaceUpdates++;});
    surfaceObserver.observe(scroller.querySelector('.gh-lines'),{attributes:true});
    const end = scroller.scrollWidth - scroller.clientWidth;
    for (let i = 0; i < 100; i++) {
        scroller.scrollLeft = Math.max(0, end - i * 35);
        let stamp = null;
        if (i < 96 && i % 16 === 0) {
            stamp = performance.now();
            zoomButtons[(i / 16) % 2 === 0 ? 1 : 0].click();
        }
        const next = await frame();
        intervals.push(next - before);
        if (stamp != null)
            zoom.push(performance.now() - stamp);
        before = next;
    }
    if (observer) {
        long.push(...observer.takeRecords().map(e => e.duration));
        observer.disconnect();
    }
    surfaceObserver.disconnect(); return { intervals, zoom, long, surfaceUpdates };
};
