import { motionTiming } from '../../lib/material-motion';

/** 光潮下沉。保留画布上的实时折射，用弧形透明边缘露出真实聊天底色。 */
export function sinkField(stage: HTMLElement, canvas: HTMLCanvasElement, done: () => void) {
  const { spatialSlow, effectsDefault, effectsSlow, exit } = motionTiming(stage);
  const duration = spatialSlow.duration;
  const animations: Animation[] = [];
  const greeting = stage.querySelector<HTMLElement>('.chat-empty-greeting');
  const content = stage.parentElement?.querySelector<HTMLElement>(':scope > .chat-message-content');
  // 300% 高的遮罩中，椭圆纵半径为舞台高度的 183%。首帧整幅不透明，末帧完全透明。
  // Keep the bottom fade anchored to the dock as the glass moves past it.
  const bottom = getComputedStyle(canvas).maskImage;
  canvas.style.maskImage = 'none';
  stage.style.maskComposite = 'intersect';
  stage.style.maskImage = `radial-gradient(ellipse 140% 61% at 50% 0%, transparent 66%, #0001 72%, #000b 89%, black), ${bottom}`;
  stage.style.maskSize = '100% 300%, 100% 100%';
  stage.style.maskRepeat = 'no-repeat';
  // Smooth the tide's acceleration independently from the shorter text transition.
  const frames = Array.from({ length: 33 }, (_, i) => {
    const p = i / 32;
    const t = 1 - (1 - p) ** 1.35;
    const progress = t * t * (3 - 2 * t);
    return { maskPosition: `50% ${91.5 * (1 - progress)}%, 0 0`, opacity: 1 - progress ** 3 };
  });
  const wave = stage.animate(frames, { duration, fill: 'both' });
  animations.push(wave);
  // 先将画布上沿固定，让玻璃和倒影轻微拉长。等潮线没过上沿再整体沉降。
  animations.push(canvas.animate([
    { transform: 'translateY(0) scaleY(1)', transformOrigin: 'top' },
    { transform: 'translateY(0) scaleY(1.045)', transformOrigin: 'top', offset: .35 },
    { transform: 'translateY(5%) scaleY(1.035)', transformOrigin: 'top', offset: .64 },
    { transform: 'translateY(8%) scaleY(1)', transformOrigin: 'top' },
  ], { duration, fill: 'both' }));
  if (greeting) animations.push(greeting.animate([
    { opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(9px)' },
  ], { duration: effectsDefault.duration, easing: exit.easing, fill: 'both' }));
  if (content) animations.push(content.animate([{ opacity: 0 }, { opacity: 1 }],
    { delay: effectsDefault.duration * .85, duration: effectsSlow.duration, easing: effectsDefault.easing, fill: 'backwards' }));
  wave.onfinish = done;
  wave.oncancel = done;
  document.addEventListener('visibilitychange', done);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  reduced.addEventListener('change', done);
  return () => {
    document.removeEventListener('visibilitychange', done);
    reduced.removeEventListener('change', done);
    wave.onfinish = wave.oncancel = null;
    animations.forEach(animation => animation.cancel());
    canvas.style.removeProperty('mask-image');
    stage.style.removeProperty('mask-composite');
    stage.style.removeProperty('mask-image');
    stage.style.removeProperty('mask-size');
    stage.style.removeProperty('mask-repeat');
  };
}
