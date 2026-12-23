import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { By } from '@angular/platform-browser';
import { FormControl } from '@angular/forms';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { MatAutocompleteTrigger } from '@angular/material/autocomplete';
import { DOWN_ARROW, ENTER, ESCAPE } from '@angular/cdk/keycodes';
import { IconInputComponent } from './icon-input.component';
import { MaterialIconsLoaderService } from '../../../ui/material-icons-loader.service';

const ICONS = [
  'access_alarm',
  'arrow_back',
  'arrow_forward',
  'delete',
  'home',
  'settings',
];

describe('IconInputComponent', () => {
  let fixture: ComponentFixture<IconInputComponent>;
  let component: IconInputComponent;
  let loadIconsSpy: jasmine.Spy;
  let trigger: MatAutocompleteTrigger;

  const getInput = (): HTMLInputElement =>
    fixture.nativeElement.querySelector('input') as HTMLInputElement;

  // A real click focuses the input first, a synthetic one does not
  const clickInput = (): void => {
    getInput().focus();
    getInput().click();
  };

  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    // MatAutocomplete updates panel state in timers and after-render hooks.
    await new Promise((resolve) => setTimeout(resolve, 20));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const type = async (text: string): Promise<void> => {
    const input = getInput();
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };

  const pressKey = async (key: string, keyCode: number): Promise<KeyboardEvent> => {
    const ev = new KeyboardEvent('keydown', {
      key,
      code: key,
      keyCode,
      bubbles: true,
      cancelable: true,
    });
    getInput().dispatchEvent(ev);
    await settle();
    return ev;
  };

  const countOptionElements = (): number =>
    document.querySelectorAll('mat-option').length;

  const createDeferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };

  beforeEach(async () => {
    loadIconsSpy = jasmine.createSpy('loadIcons').and.returnValue(Promise.resolve(ICONS));

    await TestBed.configureTestingModule({
      imports: [IconInputComponent, NoopAnimationsModule, FormlyModule.forRoot()],
      providers: [
        {
          provide: MaterialIconsLoaderService,
          useValue: { loadIcons: loadIconsSpy },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(IconInputComponent);
    component = fixture.componentInstance;
    component.field = {
      key: 'icon',
      type: 'icon',
      formControl: new FormControl(null),
      props: {},
    } as FormlyFieldConfig;
    fixture.detectChanges();
    trigger = fixture.debugElement
      .query(By.directive(MatAutocompleteTrigger))
      .injector.get(MatAutocompleteTrigger);
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('does not open suggestions on plain focus', async () => {
    getInput().focus();
    await settle();

    expect(trigger.panelOpen).toBeFalse();
    expect(loadIconsSpy).not.toHaveBeenCalled();
  });

  it('opens suggestions on click', async () => {
    clickInput();
    await settle();

    expect(trigger.panelOpen).toBeTrue();
    expect(component.filteredIcons().length).toBe(ICONS.length);
    expect(countOptionElements()).toBe(ICONS.length);
  });

  it('keeps suggestions open on repeated clicks', async () => {
    clickInput();
    await settle();
    clickInput();
    await settle();

    expect(trigger.panelOpen).toBeTrue();
    expect(countOptionElements()).toBe(ICONS.length);
  });

  it('reopens suggestions on click after Escape closed the panel', async () => {
    clickInput();
    await settle();
    await pressKey('Escape', ESCAPE);
    expect(trigger.panelOpen).toBeFalse();

    clickInput();
    await settle();

    expect(trigger.panelOpen).toBeTrue();
    expect(countOptionElements()).toBe(ICONS.length);
  });

  it('does not reopen on focus after the panel was closed', async () => {
    const input = getInput();

    clickInput();
    await settle();
    await pressKey('Escape', ESCAPE);
    input.blur();
    await settle();

    input.focus();
    await settle();

    expect(trigger.panelOpen).toBeFalse();
  });

  it('opens filtered suggestions on typing', async () => {
    await type('arrow');

    expect(trigger.panelOpen).toBeTrue();
    expect(component.filteredIcons()).toEqual(['arrow_back', 'arrow_forward']);
    expect(countOptionElements()).toBe(2);
  });

  it('selects a suggestion with arrow keys and Enter', async () => {
    await type('arrow');
    await pressKey('ArrowDown', DOWN_ARROW);
    await pressKey('Enter', ENTER);

    expect(component.formControl.value).toBe('arrow_back');
    expect(trigger.panelOpen).toBeFalse();
  });

  it('reopens suggestions on click after a suggestion was selected', async () => {
    await type('arrow');
    await pressKey('ArrowDown', DOWN_ARROW);
    await pressKey('Enter', ENTER);

    clickInput();
    await settle();

    expect(trigger.panelOpen).toBeTrue();
    expect(component.filteredIcons()).toEqual(['arrow_back']);
  });

  it('ignores a pending typed icon load after Escape', async () => {
    const input = getInput();
    clickInput();
    await settle();
    expect(trigger.panelOpen).toBeTrue();

    const pending = createDeferred<string[]>();
    loadIconsSpy.and.returnValue(pending.promise);
    input.value = 'arrow';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    await pressKey('Escape', ESCAPE);
    expect(trigger.panelOpen).toBeFalse();

    pending.resolve(ICONS);
    await settle();

    expect(trigger.panelOpen).toBeFalse();
    expect(component.filteredIcons()).toEqual([]);
    expect(countOptionElements()).toBe(0);
  });

  it('ignores a pending click icon load after Escape', async () => {
    const pending = createDeferred<string[]>();
    loadIconsSpy.and.returnValue(pending.promise);
    clickInput();
    fixture.detectChanges();

    await pressKey('Escape', ESCAPE);
    expect(trigger.panelOpen).toBeFalse();

    pending.resolve(ICONS);
    await settle();

    expect(trigger.panelOpen).toBeFalse();
    expect(component.filteredIcons()).toEqual([]);
    expect(countOptionElements()).toBe(0);
  });

  it('does not open suggestions when a click icon load finishes after blur', async () => {
    const pending = createDeferred<string[]>();
    loadIconsSpy.and.returnValue(pending.promise);
    clickInput();
    fixture.detectChanges();

    getInput().blur();
    pending.resolve(ICONS);
    await settle();

    expect(trigger.panelOpen).toBeFalse();
    expect(component.filteredIcons()).toEqual([]);
  });

  it('does not open on the next focus when a typed icon load finishes after blur', async () => {
    const pending = createDeferred<string[]>();
    loadIconsSpy.and.returnValue(pending.promise);
    await type('arrow');

    getInput().blur();
    pending.resolve(ICONS);
    await settle();
    expect(component.filteredIcons()).toEqual([]);

    getInput().focus();
    await settle();

    expect(trigger.panelOpen).toBeFalse();
  });

  it('still saves a typed emoji when the icon load finishes after blur', async () => {
    const pending = createDeferred<string[]>();
    loadIconsSpy.and.returnValue(pending.promise);
    await type('😀');

    getInput().blur();
    pending.resolve(ICONS);
    await settle();

    expect(component.formControl.value).toBe('😀');
  });

  it('reopens suggestions with ArrowDown after Escape', async () => {
    clickInput();
    await settle();
    await pressKey('Escape', ESCAPE);
    expect(trigger.panelOpen).toBeFalse();
    expect(component.filteredIcons()).toEqual([]);

    await pressKey('ArrowDown', DOWN_ARROW);

    expect(trigger.panelOpen).toBeTrue();
    expect(component.filteredIcons().length).toBe(ICONS.length);
  });

  it('closes the panel on Escape when it is open', async () => {
    clickInput();
    await settle();

    await pressKey('Escape', ESCAPE);

    expect(trigger.panelOpen).toBeFalse();
  });

  it('lets Escape propagate when the panel is closed', async () => {
    const documentKeydownSpy = jasmine.createSpy('documentKeydown');
    const listener = (event: KeyboardEvent): void => documentKeydownSpy(event);
    document.addEventListener('keydown', listener);
    try {
      getInput().focus();
      await settle();
      await pressKey('Escape', ESCAPE);

      expect(trigger.panelOpen).toBeFalse();
      expect(documentKeydownSpy).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', listener);
    }
  });

  it('keeps Escape inside the open panel', async () => {
    const documentKeydownSpy = jasmine.createSpy('documentKeydown');
    const listener = (event: KeyboardEvent): void => documentKeydownSpy(event);
    clickInput();
    await settle();
    document.addEventListener('keydown', listener);
    try {
      await pressKey('Escape', ESCAPE);

      expect(trigger.panelOpen).toBeFalse();
      expect(documentKeydownSpy).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', listener);
    }
  });
});
