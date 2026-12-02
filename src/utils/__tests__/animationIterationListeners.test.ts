import { describe, expect, it } from 'vitest';
import { skipAnimationIterationListeners } from '../animationIterationListeners';

describe('skipAnimationIterationListeners', () => {
  it('drops animationiteration registrations and keeps every other listener', () => {
    class Target extends EventTarget {}
    skipAnimationIterationListeners(Target.prototype);
    const t = new Target();
    const seen: string[] = [];
    for (const type of ['animationiteration', 'animationend', 'animationstart', 'click']) {
      t.addEventListener(type, () => seen.push(type));
    }
    for (const type of ['animationiteration', 'animationend', 'animationstart', 'click']) t.dispatchEvent(new Event(type));
    expect(seen).toEqual(['animationend', 'animationstart', 'click']);
  });

  it('patches a prototype only once', () => {
    class Target extends EventTarget {}
    skipAnimationIterationListeners(Target.prototype);
    const once = Target.prototype.addEventListener;
    skipAnimationIterationListeners(Target.prototype);
    expect(Target.prototype.addEventListener).toBe(once);
  });
});
