import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BodyClass } from '../../../../app.constants';
import { AddTaskBarPanelService } from '../add-task-bar-panel.service';
import { AddTaskBarStateService } from '../add-task-bar-state.service';
import { AddTaskBarChoice } from '../add-task-bar.const';
import {
  ADD_TASK_BAR_TEST_NOW,
  provideAddTaskBar,
  typeInAddTaskBar,
} from '../add-task-bar.test-helper';
import { AddTaskBarPanelComponent } from './add-task-bar-panel.component';

const TODAY = '2026-10-02';
const TOMORROW = '2026-10-03';

describe('AddTaskBarPanelComponent', () => {
  let fixture: ComponentFixture<AddTaskBarPanelComponent>;
  let component: AddTaskBarPanelComponent;
  let panel: AddTaskBarPanelService;

  const getChoice = (id: string): HTMLButtonElement =>
    fixture.nativeElement.querySelector(`[data-test="add-task-bar-choice-${id}"]`);
  const getFocused = (): string | undefined =>
    (document.activeElement as HTMLElement).dataset['test']?.replace(
      'add-task-bar-choice-',
      '',
    );
  const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    document.activeElement!.dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    sessionStorage.clear();
    jasmine.clock().install().mockDate(ADD_TASK_BAR_TEST_NOW);
    TestBed.configureTestingModule({
      imports: [AddTaskBarPanelComponent],
      providers: provideAddTaskBar(),
    });
    panel = TestBed.inject(AddTaskBarPanelService);
    fixture = TestBed.createComponent(AddTaskBarPanelComponent);
    // Four days in a row, and the times in a row of their own
    fixture.nativeElement.style.width = '400px';
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => jasmine.clock().uninstall());

  it('is empty while closed', () => {
    expect(fixture.nativeElement.querySelector('.panel')).toBeNull();
  });

  it('shows which choice is set and which one Enter takes', async () => {
    TestBed.inject(AddTaskBarStateService).updateProjectId('WORK');
    await typeInAddTaskBar('Anna +ope');
    fixture.detectChanges();

    expect(getChoice('OPEN_SOURCE').classList).toContain('isMarked');
    expect(
      fixture.nativeElement.querySelector('[aria-live="polite"]').textContent,
    ).toContain('Open Source');

    panel.toggle('project');
    panel.toggle('project');
    TestBed.inject(AddTaskBarStateService).updateProjectId('WORK');
    fixture.detectChanges();
    expect(getChoice('WORK').getAttribute('aria-pressed')).toBe('true');
    expect(getChoice('WORK').textContent).toContain('Office');
  });

  it('emits the picked choice', () => {
    const picked: AddTaskBarChoice[] = [];
    component.picked.subscribe((choice) => picked.push(choice));
    panel.toggle('due');
    fixture.detectChanges();

    getChoice(TOMORROW).click();

    expect(picked.map(({ id }) => id)).toEqual([TOMORROW]);
  });

  it('lists the fields without a button, then the other actions, under "More"', () => {
    fixture.componentRef.setInput('moreChoices', [{ id: 'NOTE', label: 'Note' }]);
    panel.hiddenFields.set(['repeat']);
    panel.toggle('more');
    fixture.detectChanges();

    const ids = Array.from<HTMLElement>(
      fixture.nativeElement.querySelectorAll('.choice'),
    ).map((el) => el.dataset['test']);
    expect(ids).toEqual(['add-task-bar-choice-repeat', 'add-task-bar-choice-NOTE']);
  });

  it('comes into view when it opens or grows, for a bar at the end of a list', () => {
    const scrolled: Element[] = [];
    spyOn(Element.prototype, 'scrollIntoView').and.callFake(function (this: Element) {
      scrolled.push(this);
    });
    panel.toggle('tags');
    fixture.detectChanges();
    panel.toggle('due');
    fixture.detectChanges();
    const panelEl = fixture.nativeElement.querySelector('.panel');
    expect(scrolled).toEqual([panelEl, panelEl]);
  });

  describe('glide to a new height', () => {
    let isMotionReduced: boolean;

    // Keeps out the system's own setting, and a page that is longer than the window
    // because of what other tests left there: it would scroll for the panel
    beforeEach(() => {
      isMotionReduced = false;
      spyOn(window, 'matchMedia').and.callFake(
        () => ({ matches: isMotionReduced }) as MediaQueryList,
      );
      fixture.nativeElement.style.position = 'fixed';
      fixture.nativeElement.style.top = '0';
    });

    const getGlide = (): { from: number; to: number } | undefined => {
      const [glide] = (fixture.nativeElement as HTMLElement).getAnimations();
      const heights = (glide?.effect as KeyframeEffect | undefined)
        ?.getKeyframes()
        .map(({ height }) => parseFloat(height as string));
      return heights && { from: heights[0], to: heights[1] };
    };

    it('starts where the edge is, also in the middle of another glide', () => {
      panel.toggle('due');
      fixture.detectChanges();
      const { offsetHeight } = fixture.nativeElement.querySelector('.panel');
      expect(getGlide()).toEqual({ from: 0, to: offsetHeight });
      // The choices are all there, only the edge is not
      expect(getChoice(TOMORROW).offsetHeight).toBeGreaterThan(0);

      fixture.nativeElement.getAnimations()[0].currentTime = 20;
      panel.close();
      fixture.detectChanges();
      const glide = getGlide()!;
      expect(glide.from).toBeGreaterThan(0);
      expect(glide.from).toBeLessThan(offsetHeight);
      expect(glide.to).toBe(0);
    });

    it('is left out with animations turned off in the app', () => {
      document.body.classList.add(BodyClass.isDisableAnimations);
      panel.toggle('due');
      fixture.detectChanges();
      expect(getGlide()).toBeUndefined();
      document.body.classList.remove(BodyClass.isDisableAnimations);
    });

    it('is left out with reduced motion in the system', () => {
      isMotionReduced = true;
      panel.toggle('due');
      fixture.detectChanges();
      expect(getGlide()).toBeUndefined();
    });

    it('is left out where the list has to scroll for the panel', () => {
      const list = document.createElement('div');
      list.style.cssText =
        'position: fixed; top: 0; height: 150px; overflow: auto; padding-top: 140px';
      document.body.append(list);
      list.append(fixture.nativeElement);
      fixture.nativeElement.style.position = '';
      panel.toggle('due');
      fixture.detectChanges();
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(getGlide()).toBeUndefined();
      list.remove();
    });
  });

  describe('in a bar that is full', () => {
    let host: HTMLElement;
    let panelEl: HTMLElement;

    beforeEach(() => {
      host = fixture.nativeElement;
      host.style.width = '150px';
      host.style.height = '100px';
      panel.toggle('tags');
      fixture.detectChanges();
      host.getAnimations({ subtree: true }).forEach((glide) => glide.finish());
      panelEl = host.querySelector('.panel')!;
    });

    it('keeps the choices in place when set values take the room from them', () => {
      host.style.height = '60px';
      TestBed.inject(AddTaskBarStateService).updateTagIds(['CALLS']);
      fixture.detectChanges();
      expect(panelEl.scrollTop).toBe(40);
    });

    it('starts at the top for another field', () => {
      panelEl.scrollTop = 20;
      expect(panelEl.scrollTop).toBe(20);
      panel.toggle('due');
      fixture.detectChanges();
      expect(panelEl.scrollTop).toBe(0);
    });
  });

  it('leaves the focus in the title when pressed with a pointer', () => {
    panel.toggle('due');
    fixture.detectChanges();
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    getChoice(TOMORROW).dispatchEvent(event);
    expect(event.defaultPrevented).toBeTrue();
  });

  describe('keys', () => {
    const open = (field: 'due' | 'tags'): void => {
      panel.toggle(field);
      fixture.detectChanges();
      component.focusChoice();
    };

    it('starts at the set value, else at the first', () => {
      open('due');
      expect(getFocused()).toBe(TODAY);

      TestBed.inject(AddTaskBarStateService).updateDate(TOMORROW);
      fixture.detectChanges();
      component.focusChoice();
      expect(getFocused()).toBe(TOMORROW);
    });

    it('moves by position', () => {
      open('due');
      press('ArrowRight');
      expect(getFocused()).toBe(TOMORROW);
      press('ArrowDown');
      expect(getFocused()).toBe('2026-10-07');
      press('ArrowDown');
      expect(getFocused()).toBe('12:00');
      press('ArrowUp');
      expect(getFocused()).toBe('2026-10-07');
      press('ArrowUp');
      press('ArrowLeft');
      press('ArrowLeft');
      expect(getFocused()).toBe('OTHER_TIME');
      press('ArrowRight');
      expect(getFocused()).toBe(TODAY);
    });

    it('jumps to the next choice with a letter', () => {
      open('tags');
      press('d');
      expect(getFocused()).toBe('DEEP');
      press('c');
      expect(getFocused()).toBe('CPP');
      press('c');
      expect(getFocused()).toBe('CALLS');
    });

    it('takes no key for the start of a title, like Enter for "Enterprise"', () => {
      fixture.componentRef.setInput('moreChoices', [
        { id: 'NOTE', label: 'Note' },
        { id: 'ENTER', label: 'Enterprise' },
        { id: 'TAB', label: 'Tabs' },
      ]);
      panel.toggle('more');
      fixture.detectChanges();
      component.focusChoice();

      expect(press('Enter').defaultPrevented).toBeFalse();
      expect(press('Tab').defaultPrevented).toBeFalse();
      expect(getFocused()).toBe('NOTE');
    });

    it('closes with Escape', () => {
      const closed = jasmine.createSpy('closed');
      component.closed.subscribe(closed);
      open('due');
      press('Escape');
      expect(closed).toHaveBeenCalledTimes(1);
    });

    it('keeps letters from the app shortcuts, but not key combinations', () => {
      const onKeydown = jasmine.createSpy('onKeydown');
      document.addEventListener('keydown', onKeydown);
      open('due');
      press('d');
      press('Enter');
      expect(onKeydown).not.toHaveBeenCalled();
      press('4', { ctrlKey: true });
      expect(onKeydown).toHaveBeenCalledTimes(1);
      document.removeEventListener('keydown', onKeydown);
    });
  });
});
