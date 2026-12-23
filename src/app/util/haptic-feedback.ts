import { registerPlugin } from '@capacitor/core';
import { IS_IOS_NATIVE } from './is-native-platform';

/**
 * Short tactile confirmation for touch gestures, in the Android and iOS apps.
 *
 * Android goes through the native shell's `View.performHapticFeedback`, which
 * follows the system "touch feedback" setting, rather than `navigator.vibrate`,
 * which would ignore it. Reads `window` lazily: online-only mode can run this
 * bundle in an older APK without the method, where this is a no-op.
 *
 * iOS goes through the in-app `HapticFeedback` plugin
 * (`ios/App/App/HapticFeedbackPlugin.swift`), whose `UIFeedbackGenerator`s
 * follow the system "System Haptics" setting.
 *
 * Call only from a local user gesture, never from effects or state changes —
 * remote/replayed ops must not buzz the device.
 */
export type HapticFeedbackType = 'confirm' | 'threshold' | 'longPress';

interface HapticAndroidInterface {
  performHapticFeedback?(type: HapticFeedbackType): void;
}

export interface IosHapticFeedbackPlugin {
  perform(options: { type: HapticFeedbackType }): Promise<void>;
}

const IOS_HAPTIC_FEEDBACK = IS_IOS_NATIVE
  ? registerPlugin<IosHapticFeedbackPlugin>('HapticFeedback')
  : null;

/** Body of `performHapticFeedback`, with the iOS plugin passed in for specs. */
export const performHapticFeedbackWith = (
  type: HapticFeedbackType,
  iosPlugin: IosHapticFeedbackPlugin | null,
): void => {
  try {
    if (iosPlugin) {
      // Fire and forget: the gesture must not wait on the bridge round trip.
      iosPlugin.perform({ type }).catch(() => undefined);
      return;
    }
    const android = (window as { SUPAndroid?: HapticAndroidInterface }).SUPAndroid;
    android?.performHapticFeedback?.(type);
  } catch {
    // Feedback is cosmetic; a failing bridge call must never break the gesture.
  }
};

export const performHapticFeedback = (type: HapticFeedbackType): void =>
  performHapticFeedbackWith(type, IOS_HAPTIC_FEEDBACK);
