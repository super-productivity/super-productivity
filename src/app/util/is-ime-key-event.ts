/** What engines report as `keyCode` for a key that the input method handles. */
const IME_KEY_CODE = 229;

/**
 * True for a key that belongs to an input method (Japanese, Chinese, Korean …),
 * such as the Enter that confirms a candidate. A text field must not act on it.
 *
 * Both checks are needed: Safari ends the composition before it sends that Enter,
 * so there `isComposing` is already false and only the key code tells.
 */
export const isImeKeyEvent = (ev: { isComposing?: boolean; keyCode?: number }): boolean =>
  !!ev.isComposing || ev.keyCode === IME_KEY_CODE;
