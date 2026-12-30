/* global FetchEvent */
// Service worker entry point: Angular's ngsw-worker plus two transport fixes
// (blob-backed cached bodies; real network errors for cross-origin requests).
//
// ngsw answers each prefetched asset with the Response that cache.match()
// returned. Chromium streams that body to the page through a data pipe, and a
// garbage collection in the worker can abort the stream mid-flight: the page
// gets net::ERR_ABORTED, one failed static import fails main.js's whole module
// graph, and the app never leaves the splash screen (#10715). A blob-backed
// copy goes through Chromium's blob path, which a collection does not abort.
//
// Once released, this file must stay deployed: installed clients check it for
// updates, and a missing sw.js leaves them on the old worker.
importScripts('./ngsw-worker.js');

const ngswRespondWith = FetchEvent.prototype.respondWith;

const toBlobBacked = async (response) => {
  // Opaque, partial (206), redirected and body-less responses pass through.
  if (
    !(response instanceof Response) ||
    response.type !== 'basic' ||
    response.status !== 200 ||
    response.redirected ||
    response.body === null
  ) {
    return response;
  }
  return new Response(await response.blob(), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};

// When a network fetch fails, ngsw answers with a made-up "504 Gateway
// Timeout" instead of a network error. For cross-origin requests that hid the
// real cause: a WebDAV server without CORS headers showed up as "Sync operation
// timed out" instead of the CORS hint (#12000). Remember which requests really
// failed and give the page the network error it gets without a worker.
// Same-origin requests keep ngsw's behavior.
const failedRequests = new WeakSet();
const workerFetch = self.fetch.bind(self);
self.fetch = (request, init) =>
  workerFetch(request, init).catch((error) => {
    if (request instanceof Request) failedRequests.add(request);
    throw error;
  });

const toNetworkErrorIfFailed = (request, response) =>
  response instanceof Response &&
  response.status === 504 &&
  failedRequests.has(request) &&
  new URL(request.url).origin !== self.location.origin
    ? Response.error()
    : response;

FetchEvent.prototype.respondWith = function (response) {
  return ngswRespondWith.call(
    this,
    Promise.resolve(response)
      .then((res) => toNetworkErrorIfFailed(this.request, res))
      .then(toBlobBacked),
  );
};
