// The app's engine and reducers in Node, as the review set them up, and what its list of
// actions lacks. `review-device` is tools/field-sync/review/device.ts of the checkout that is
// tested, see build.mjs.
export * from 'review-device';
export * as plugins from 'src/app/plugins/store/plugin.actions';
export { SCHEMA } from 'src/app/field-sync/core/field-rules';
export { IssueProviderActions } from 'src/app/features/issue/store/issue-provider.actions';
export {
  roundTimeSpentForDay,
  setCurrentTask,
} from 'src/app/features/tasks/store/task.actions';
import { setArgon2ParamsForTesting } from '@sp/sync-core';

// Making the key from the password would take four fifths of the time, and isn't tested here.
setArgon2ParamsForTesting({ iterations: 1, memorySize: 8 });
