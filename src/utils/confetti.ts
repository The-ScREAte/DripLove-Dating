/**
 * A short confetti burst over the whole screen (about 4.5 s, a gentle fall of fine pieces), used when Premium switches on. It draws plain DOM
 * pieces with the Web Animations API (transform + opacity only), never blocks a tap, and cleans up after itself.
 * Nothing is drawn for people who asked for reduced motion.
 */
const COLORS = ['#f472b6', '#ec4899', '#c084fc', '#a855f7', '#facc15', '#fbbf24', '#ffffff'];

const prefersReducedMotion = (): boolean => {
  try {
    if (document.documentElement.getAttribute('data-motion') === 'reduced') return true;
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

export function fireConfetti(count = 150): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  const lite = document.documentElement.getAttribute('data-motion') === 'lite';
  const total = lite ? Math.round(count / 2) : count;
  const w = window.innerWidth;
  const h = window.innerHeight;

  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none;overflow:hidden;';
  document.body.appendChild(layer);

  let pending = total;
  const done = () => {
    pending -= 1;
    if (pending <= 0) layer.remove();
  };

  for (let i = 0; i < total; i++) {
    const piece = document.createElement('span');
    const size = 4.5 + Math.random() * 4; // fine pieces
    const round = Math.random() < 0.3;
    piece.style.cssText = `position:absolute;left:0;top:0;width:${size}px;height:${round ? size : size * 0.5}px;background:${COLORS[i % COLORS.length]};border-radius:${round ? '50%' : '2px'};will-change:transform,opacity;`;
    layer.appendChild(piece);

    // two cannons from the bottom corners, fired up and inwards, then falling with a little sway
    const fromLeft = i % 2 === 0;
    const startX = fromLeft ? w * 0.08 : w * 0.92;
    const startY = h * 0.92;
    const peakX = startX + (fromLeft ? 1 : -1) * (w * (0.12 + Math.random() * 0.45));
    const peakY = h * (0.2 + Math.random() * 0.35);
    const endX = peakX + (Math.random() - 0.5) * w * 0.4; // a little sideways drift on the way down
    const endY = h * 1.05;
    const spin = (Math.random() < 0.5 ? -1 : 1) * (240 + Math.random() * 360);
    const delay = Math.random() * 500;
    const duration = 3300 + Math.random() * 1500; // slower: it floats up, hangs, then drifts down

    const anim = piece.animate(
      [
        { transform: `translate3d(${startX}px, ${startY}px, 0) rotate(0deg)`, opacity: 1, offset: 0, easing: 'cubic-bezier(0.2, 0.75, 0.4, 1)' }, // the burst: fast, then slowing to the top
        { transform: `translate3d(${peakX}px, ${peakY}px, 0) rotate(${spin * 0.5}deg)`, opacity: 1, offset: 0.35, easing: 'cubic-bezier(0.35, 0, 0.7, 1)' }, // hangs for a moment, then starts to drift down
        // still fully visible for most of the fall, fading only at the very end
        { transform: `translate3d(${peakX + (endX - peakX) * 0.8}px, ${peakY + (endY - peakY) * 0.75}px, 0) rotate(${spin * 0.85}deg)`, opacity: 1, offset: 0.8, easing: 'linear' },
        { transform: `translate3d(${endX}px, ${endY}px, 0) rotate(${spin}deg)`, opacity: 0, offset: 1 },
      ],
      { duration, delay, easing: 'linear', fill: 'forwards' },
    );
    anim.onfinish = done;
    anim.oncancel = done;
  }
}
