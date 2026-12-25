import { CdkDropList, DropListRef } from '@angular/cdk/drag-drop';
import { Component, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { applyListPositionPatch } from './list-position-patch';

@Component({
  imports: [CdkDropList],
  template: `
    <div
      #source="cdkDropList"
      cdkDropList
      style="position: fixed; left: 0; top: 0; width: 100px; height: 50px"
    ></div>
    <div
      #target="cdkDropList"
      cdkDropList
      style="position: fixed; left: 0; top: 100px; width: 100px; height: 50px"
    ></div>
  `,
})
class DropListsHostComponent {
  readonly source = viewChild.required('source', { read: CdkDropList });
  readonly target = viewChild.required('target', { read: CdkDropList });
}

interface DropListRefInternals {
  _cacheParentPositions: () => void;
  _getSiblingContainerFromPosition: (item: unknown, x: number, y: number) => unknown;
  _isOverContainer: (x: number, y: number) => boolean;
}

describe('applyListPositionPatch', () => {
  const internals = (ref: DropListRef): DropListRefInternals =>
    ref as unknown as DropListRefInternals;
  const moveTo = (ref: DropListRef, top: string): void => {
    (ref.element as HTMLElement).style.top = top;
  };

  const setUp = (): {
    source: DropListRef;
    target: DropListRef;
    listAt: (y: number) => unknown;
  } => {
    const fixture = TestBed.createComponent(DropListsHostComponent);
    fixture.detectChanges();
    const list = fixture.componentInstance.source();
    const source = list._dropListRef;
    const target = fixture.componentInstance.target()._dropListRef;
    source.connectedTo([target]);
    applyListPositionPatch(list, () => undefined);
    return {
      source,
      target,
      listAt: (y) => internals(source)._getSiblingContainerFromPosition({}, 50, y),
    };
  };

  it('finds a list that CDK has not measured', () => {
    const { target, listAt } = setUp();

    expect(listAt(120) === target).toBe(true);
    expect(listAt(90)).toBeUndefined();
  });

  it('finds a list that shifted after CDK measured it', () => {
    const { target, listAt } = setUp();
    internals(target)._cacheParentPositions();

    moveTo(target, '300px');

    expect(listAt(320) === target).toBe(true);
    expect(listAt(120)).toBeUndefined();
  });

  it('follows the list the drag started in, so the item can go back', () => {
    const { source, listAt } = setUp();
    internals(source)._cacheParentPositions();

    moveTo(source, '300px');
    listAt(320);

    expect(internals(source)._isOverContainer(50, 320)).toBe(true);
  });

  it('keeps the position from the last move for the check after the drop', () => {
    const { target, listAt } = setUp();
    listAt(120);

    moveTo(target, '300px');

    expect(internals(target)._isOverContainer(50, 120)).toBe(true);
  });

  it('leaves a list alone when CDK renamed its internals', () => {
    const list = { _dropListRef: {} } as unknown as CdkDropList;

    expect(() => applyListPositionPatch(list, () => undefined)).not.toThrow();
    expect(Object.keys(list._dropListRef)).toEqual([]);
  });
});
