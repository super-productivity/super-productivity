import { ScheduleEdgeAutoScrollService } from './schedule-edge-auto-scroll.service';

describe('ScheduleEdgeAutoScrollService', () => {
  // A 200px high scroller at the top left of the window, with a 40px sticky
  // header: the grid shows from 40px to 200px, the edge zones are 48px deep.
  let scroller: HTMLElement;
  let service: ScheduleEdgeAutoScrollService;
  let frames: FrameRequestCallback[];
  let onScroll: jasmine.Spy;
  let time: number;

  const runFrames = (count: number): void => {
    for (let i = 0; i < count; i++) {
      const frame = frames.shift();
      time += 16;
      frame?.(time);
    }
  };

  beforeEach(() => {
    scroller = document.createElement('div');
    scroller.style.cssText =
      'position: fixed; top: 0; left: 0; width: 300px; height: 200px; overflow-y: scroll;';
    const header = document.createElement('div');
    header.style.cssText = 'position: sticky; top: 0; height: 40px;';
    const grid = document.createElement('div');
    grid.style.height = '2000px';
    scroller.append(header, grid);
    document.body.append(scroller);

    frames = [];
    time = 1000;
    spyOn(window, 'requestAnimationFrame').and.callFake((frame) => {
      frames.push(frame);
      return frames.length;
    });
    spyOn(window, 'cancelAnimationFrame').and.callFake(() => {
      frames = [];
    });
    onScroll = jasmine.createSpy('onScroll');

    service = new ScheduleEdgeAutoScrollService();
    service.setElements(() => ({ grid, header }));
  });

  afterEach(() => {
    service.ngOnDestroy();
    scroller.remove();
  });

  it('scrolls down while the pointer is near the bottom, faster nearer the edge', () => {
    service.follow({ x: 100, y: 100 }, onScroll);
    expect(frames.length).toBe(0);

    service.follow({ x: 100, y: 170 }, onScroll);
    runFrames(5);
    const scrolledNearZoneStart = scroller.scrollTop;
    expect(scrolledNearZoneStart).toBeGreaterThan(0);

    service.follow({ x: 100, y: 199 }, onScroll);
    runFrames(5);
    expect(scroller.scrollTop - scrolledNearZoneStart).toBeGreaterThan(
      scrolledNearZoneStart,
    );
  });

  it('scrolls up while the pointer is near the header', () => {
    scroller.scrollTop = 500;
    service.follow({ x: 100, y: 120 }, onScroll);
    service.follow({ x: 100, y: 45 }, onScroll);
    runFrames(5);

    expect(scroller.scrollTop).toBeLessThan(500);
  });

  it('does not scroll up when a drag from just below the header goes down', () => {
    scroller.scrollTop = 500;
    service.follow({ x: 100, y: 50 }, onScroll);
    service.follow({ x: 100, y: 70 }, onScroll);
    runFrames(5);

    expect(scroller.scrollTop).toBe(500);
  });

  it('scrolls towards the edge a drag started near once the pointer moves to it', () => {
    service.follow({ x: 100, y: 180 }, onScroll);
    runFrames(5);
    expect(scroller.scrollTop).toBe(0);

    service.follow({ x: 100, y: 186 }, onScroll);
    runFrames(5);
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });

  it('does not scroll while the pointer is over the header', () => {
    scroller.scrollTop = 500;
    service.follow({ x: 100, y: 120 }, onScroll);
    service.follow({ x: 100, y: 20 }, onScroll);
    runFrames(5);

    expect(scroller.scrollTop).toBe(500);
  });

  it('does not scroll while the pointer is beside the schedule', () => {
    service.follow({ x: 100, y: 100 }, onScroll);
    service.follow({ x: 400, y: 199 }, onScroll);
    runFrames(5);

    expect(scroller.scrollTop).toBe(0);
  });

  it('stops when the pointer is released', () => {
    service.follow({ x: 100, y: 100 }, onScroll);
    service.follow({ x: 100, y: 199 }, onScroll);
    runFrames(2);
    const scrollTop = scroller.scrollTop;

    document.dispatchEvent(new MouseEvent('mouseup'));
    runFrames(5);

    expect(scroller.scrollTop).toBe(scrollTop);
  });

  it('stops at the end of the day, and scrolls on if the day grows while held', () => {
    scroller.scrollTop = scroller.scrollHeight;
    const endScrollTop = scroller.scrollTop;
    service.follow({ x: 100, y: 100 }, onScroll);
    service.follow({ x: 100, y: 199 }, onScroll);
    runFrames(3);

    expect(scroller.scrollTop).toBe(endScrollTop);

    // a block redrawn past midnight after the last scroll adds rows
    const grid = scroller.lastElementChild as HTMLElement;
    grid.style.height = '2100px';
    runFrames(3);

    expect(scroller.scrollTop).toBeGreaterThan(endScrollTop);
  });

  it('lets the drag redraw itself for every scroll, the wheel included', async () => {
    service.follow({ x: 100, y: 100 }, onScroll);
    const scrolled = new Promise((resolve) =>
      scroller.addEventListener('scroll', resolve, { once: true }),
    );
    scroller.scrollTop = 300;
    await scrolled;

    expect(onScroll).toHaveBeenCalled();
  });
});
