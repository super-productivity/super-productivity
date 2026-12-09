import { ChangeDetectorRef, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  AbstractControl,
  FormArray,
  FormGroup,
  ReactiveFormsModule,
} from '@angular/forms';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { FormlyMaterialModule } from '@ngx-formly/material';
import { provideTranslateService } from '@ngx-translate/core';
import { RepeatSectionTypeComponent } from './repeat-section-type.component';

interface Row {
  id: string;
  title: string;
}

interface HostModel {
  items: Row[];
}

@Component({
  template: `
    <form [formGroup]="form">
      <formly-form
        [form]="form"
        [fields]="fields"
        [model]="model"
        (modelChange)="onModelChange($event)"
      ></formly-form>
    </form>
  `,
  imports: [ReactiveFormsModule, FormlyModule],
  standalone: true,
})
class HostComponent {
  form = new FormGroup<Record<string, AbstractControl>>({});
  model: HostModel = {
    items: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
      { id: 'c', title: 'C' },
    ],
  };
  fields: FormlyFieldConfig[] = [
    {
      key: 'items',
      type: 'repeat',
      props: { addText: 'ADD' },
      fieldArray: {
        fieldGroup: [{ key: 'title', type: 'input' }],
      },
    },
  ];
  modelChanges: HostModel[] = [];

  onModelChange(model: HostModel): void {
    this.modelChanges.push(model);
  }
}

describe('RepeatSectionTypeComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let repeat: RepeatSectionTypeComponent;

  // Row actions run from click handlers in the OnPush template, which mark
  // the view for check; calling them directly needs the same.
  const render = async (): Promise<void> => {
    fixture.debugElement
      .query(By.directive(RepeatSectionTypeComponent))
      .injector.get(ChangeDetectorRef)
      .markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
  };

  const renderedTitles = (): string[] =>
    Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>(
        'repeat-section-type input',
      ),
    ).map((input) => input.value);

  const ids = (): string[] => host.model.items.map((row) => row.id);

  const itemsArray = (): FormArray => host.form.get('items') as FormArray;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        HostComponent,
        FormlyModule.forRoot({
          types: [{ name: 'repeat', component: RepeatSectionTypeComponent }],
        }),
        FormlyMaterialModule,
        NoopAnimationsModule,
      ],
      providers: [provideTranslateService()],
    }).compileComponents();

    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    repeat = fixture.debugElement.query(By.directive(RepeatSectionTypeComponent))
      .componentInstance as RepeatSectionTypeComponent;
    host.modelChanges = [];
  });

  it('renders one row per model entry', () => {
    expect(renderedTitles()).toEqual(['A', 'B', 'C']);
  });

  describe('moveItem()', () => {
    it('moves a row forward and keeps model, controls and rows aligned', async () => {
      repeat.moveItem(0, 1);
      await render();

      expect(ids()).toEqual(['b', 'a', 'c']);
      expect(itemsArray().value).toEqual([
        { title: 'B' },
        { title: 'A' },
        { title: 'C' },
      ]);
      expect(renderedTitles()).toEqual(['B', 'A', 'C']);
      expect(itemsArray().dirty).toBe(true);
    });

    it('moves a row backward', async () => {
      repeat.moveItem(2, 1);
      await render();

      expect(ids()).toEqual(['a', 'c', 'b']);
      expect(renderedTitles()).toEqual(['A', 'C', 'B']);
    });

    it('binds each row to its own model entry after the move', async () => {
      repeat.moveItem(0, 1);
      await render();

      itemsArray().at(1).get('title')!.setValue('A2');
      await render();

      expect(host.model.items).toEqual([
        { id: 'b', title: 'B' },
        { id: 'a', title: 'A2' },
        { id: 'c', title: 'C' },
      ]);
      expect(renderedTitles()).toEqual(['B', 'A2', 'C']);
    });

    it('emits modelChange so the owning form can save', async () => {
      repeat.moveItem(0, 1);
      await render();

      expect(host.modelChanges.length).toBeGreaterThan(0);
      expect(
        host.modelChanges[host.modelChanges.length - 1].items.map((r) => r.id),
      ).toEqual(['b', 'a', 'c']);
    });

    it('ignores out-of-range indices', async () => {
      repeat.moveItem(-1, 0);
      repeat.moveItem(0, 4);
      repeat.moveItem(3, 0);
      await render();

      expect(ids()).toEqual(['a', 'b', 'c']);
      expect(host.modelChanges).toEqual([]);
    });
  });

  describe('removeItem()', () => {
    it('removes a middle row and keeps the following rows bound', async () => {
      repeat.removeItem(1);
      await render();

      expect(ids()).toEqual(['a', 'c']);
      expect(itemsArray().value).toEqual([{ title: 'A' }, { title: 'C' }]);
      expect(renderedTitles()).toEqual(['A', 'C']);
      expect(itemsArray().dirty).toBe(true);

      itemsArray().at(1).get('title')!.setValue('C2');
      await render();

      expect(host.model.items).toEqual([
        { id: 'a', title: 'A' },
        { id: 'c', title: 'C2' },
      ]);
      expect(
        host.modelChanges[host.modelChanges.length - 1].items.map((r) => r.id),
      ).toEqual(['a', 'c']);
    });
  });
});
