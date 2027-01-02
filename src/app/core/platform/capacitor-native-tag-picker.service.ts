import { Injectable } from '@angular/core';
import { registerPlugin } from '@capacitor/core';

export interface NativeTagPickerOption {
  id: string;
  label: string;
}

export interface NativeTagPickerOptions {
  title: string;
  applyText: string;
  cancelText: string;
  tags: NativeTagPickerOption[];
  selectedTagIds: string[];
}

interface NativeTagPickerPlugin {
  show(options: NativeTagPickerOptions): Promise<{ selectedTagIds: string[] | null }>;
}

const NativeTagPicker = registerPlugin<NativeTagPickerPlugin>('NativeTagPicker');

@Injectable({ providedIn: 'root' })
export class CapacitorNativeTagPickerService {
  async show(options: NativeTagPickerOptions): Promise<string[] | null> {
    const result = await NativeTagPicker.show(options);
    return result.selectedTagIds;
  }
}
