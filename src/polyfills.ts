/**
 * This file loads application polyfills and setup before the app.
 *
 * angular.json names it without its extension ("./src/polyfills"): the builder
 * takes any polyfill given as a .ts or .js file for zone.js and then compiles
 * async/await down to generators across the whole app, which slowed startup
 * by about a fifth.
 *
 */

/***************************************************************************************************
 * APPLICATION IMPORTS
 */

import './app/rxjs-to-promise.polyfill';

// fix ical.js
// @see https://github.com/mozilla-comm/ical.js/issues/329
const globalScope = globalThis as typeof globalThis & {
  ICAL?: unknown;
  global?: typeof globalThis;
};
globalScope.ICAL = {};
globalScope.global = globalThis;
