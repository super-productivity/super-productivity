import { FormlyFieldConfig } from '@ngx-formly/core';
import { stringToMs } from '../ui/duration/string-to-ms.pipe';
import { isImeKeyEvent } from './is-ime-key-event';

export const adjustToLiveFormlyForm = (
  items: FormlyFieldConfig[],
): FormlyFieldConfig[] => {
  // Filter out undefined/null items to prevent "Cannot read properties of undefined" errors
  // This can happen during race conditions when forms are rebuilt during state changes
  const validItems = items.filter((item): item is FormlyFieldConfig => item != null);

  return validItems.map((item) => {
    if (item.type === 'checkbox') {
      return {
        ...item,
        type: 'toggle',
      };
    }
    // `updateOn: 'blur'` is load-bearing, not a nicety. formly runs with
    // `extras: { immutable: true }` (formly-config.module.ts), so a new `[model]`
    // object identity replaces the root field config and formly re-creates every
    // rendered field. The store returns a fresh object per update, so committing
    // per keystroke destroyed the focused element mid-edit — losing any state the
    // browser keeps on the node itself. For `time` that ate the first digit of
    // every hour typed (#9548). `ConfigFormComponent` now keeps its model when
    // the section comes back unchanged (#8447), but replaces it when the reducer
    // normalizes a value, so input-like types still opt in here.
    //
    // The cost is not always visible state loss. `image-input` is a plain text
    // input used for the project/tag background image, and the settings dialog
    // assigns the emitted model straight back, so no field rebuild happens
    // there — but every keystroke still reached `updateProject`, which is
    // op-log captured, emitting one persisted and synced op per character
    // typed (#9591).
    if (
      item.type === 'input' ||
      item.type === 'textarea' ||
      item.type === 'duration' ||
      item.type === 'icon' ||
      item.type === 'color' ||
      item.type === 'time' ||
      item.type === 'image-input'
    ) {
      return {
        ...item,
        templateOptions: {
          ...item.templateOptions,
          keydown: (field: FormlyFieldConfig, event: KeyboardEvent) => {
            if (isImeKeyEvent(event)) return;
            const target = event.target as HTMLInputElement | HTMLTextAreaElement | null;
            if (event.key === 'Enter' && target?.tagName !== 'TEXTAREA') {
              event.preventDefault();
              const value = target?.value;
              // For duration fields, convert the string to milliseconds
              if (item.type === 'duration') {
                field.formControl?.setValue(value ? stringToMs(value) : null);
              } else if (item?.templateOptions?.type === 'number') {
                field.formControl?.setValue(value ? Number(value) : 0);
              } else {
                field.formControl?.setValue(value);
              }
            }
          },
        },
        modelOptions: {
          ...item.modelOptions,
          updateOn: 'blur',
        },
      };
    }

    if (Array.isArray(item?.fieldGroup)) {
      return {
        ...item,
        fieldGroup: adjustToLiveFormlyForm(item?.fieldGroup),
      };
    }

    if (item.type === 'repeat' && item.fieldArray) {
      const fieldArray = item.fieldArray as FormlyFieldConfig;

      // Handle fieldArray with fieldGroup (complex repeat items)
      if (fieldArray.fieldGroup && Array.isArray(fieldArray.fieldGroup)) {
        return {
          ...item,
          fieldArray: {
            ...fieldArray,
            fieldGroup: adjustToLiveFormlyForm(fieldArray.fieldGroup),
          },
        };
      }

      // Handle simple fieldArray with just a type (e.g., { type: 'input' })
      if (fieldArray.type) {
        const adjusted = adjustToLiveFormlyForm([fieldArray]);
        return {
          ...item,
          fieldArray: adjusted[0],
        };
      }
    }

    return item;
  });
};
