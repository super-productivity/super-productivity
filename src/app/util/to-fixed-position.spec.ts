import { toFixedPosition } from './to-fixed-position';

describe('toFixedPosition', () => {
  let wrapper: HTMLElement;
  let el: HTMLElement;

  beforeEach(() => {
    wrapper = document.createElement('div');
    wrapper.style.cssText = 'position: fixed; left: 60px; top: 30px';
    el = document.createElement('div');
    el.style.cssText = 'position: fixed; left: 5px; top: 7px';
    wrapper.append(el);
    document.body.append(wrapper);
  });

  afterEach(() => wrapper.remove());

  it('keeps the point when nothing holds the element', () => {
    expect(toFixedPosition(el, { x: 100, y: 120 })).toEqual({ x: 100, y: 120 });
  });

  it('subtracts the origin of a transformed ancestor', () => {
    wrapper.style.transform = 'translateY(8px)';
    expect(toFixedPosition(el, { x: 100, y: 120 })).toEqual({ x: 40, y: 82 });
  });
});
