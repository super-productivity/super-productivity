import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class ImexViewService {
  private _isDataImportInProgress$: BehaviorSubject<boolean> =
    new BehaviorSubject<boolean>(false);
  isDataImportInProgress$: Observable<boolean> =
    this._isDataImportInProgress$.asObservable();

  setDataImportInProgress(isInProgress: boolean): void {
    this._isDataImportInProgress$.next(isInProgress);
  }
}
