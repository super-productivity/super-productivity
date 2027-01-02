package com.superproductivity.superproductivity.service

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.AssetManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import com.superproductivity.superproductivity.widget.ReminderDoneQueue
import java.io.IOException
import java.net.URLConnection
import org.json.JSONObject

/**
 * One fresh WebView for the foreground service. Construct and call it on main.
 * The caller owns the app's local-engine lease and the foreground deadline.
 */
internal class ReminderDoneHeadlessWebView(
    context: Context,
    private val currentRequest: () -> String?,
    private val finished: (String) -> Unit,
) {
    companion object {
        private const val TAG = "ReminderDoneSync"
        private const val APP_HOST = "localhost"
        private const val ENTRY = "https://localhost/index.html"
        private const val BRIDGE = "SUPAndroid"
        private const val SIGNAL_RETRY_MS = 250L
        // JavascriptInterface is visible to frames. Limit executable content
        // to the packaged page and keep provider requests available to fetch.
        private const val CONTENT_POLICY =
            "frame-src 'none'; object-src 'none'; base-uri 'self'; " +
                "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'"
    }

    init {
        checkMainThread()
    }

    private val context = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val retrySignal = Runnable { signalPendingRequest() }
    private var webView: WebView? = null
    private var pendingSignal: String? = null
    private var signalInFlight = false
    private var closed = false

    // The JavascriptInterface runs off main. Only main invokes currentRequest.
    @Volatile
    private var activeRequest: String? = null

    fun start() {
        checkMainThread()
        check(!closed && webView == null)
        activeRequest = currentRequest()
        val view = WebView(context)
        webView = view
        configure(view)
        view.loadUrl(ENTRY)
    }

    fun requestDrain(request: String) {
        checkMainThread()
        if (closed || request != currentRequest()) return
        activeRequest = request
        pendingSignal = request
        signalPendingRequest()
    }

    fun close() = retire()

    private fun signalPendingRequest() {
        val request = pendingSignal ?: return
        val view = webView ?: return
        if (signalInFlight || closed || request != currentRequest()) return
        main.removeCallbacks(retrySignal)
        signalInFlight = true
        val token = JSONObject.quote(request)
        val script = "(() => {const drains = window.SUPAndroid?.onReminderDoneDrainRequest$;" +
            "if (!drains) return false; drains.next($token); return true;})()"
        view.evaluateJavascript(script) { reached ->
            signalInFlight = false
            if (closed) return@evaluateJavascript
            if (pendingSignal == request && reached == "true") pendingSignal = null
            if (pendingSignal != null) main.postDelayed(retrySignal, SIGNAL_RETRY_MS)
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    private fun configure(view: WebView) {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url
                if (request.isForMainFrame && url.toString() != ENTRY) return denied()
                if (url.host != APP_HOST) return null // Let the existing provider fetch run.
                if (!isLocalAsset(url)) return denied()
                val response = openAsset(url) ?: return denied()
                if (request.isForMainFrame) {
                    response.responseHeaders = response.responseHeaders.orEmpty() +
                        ("Content-Security-Policy" to CONTENT_POLICY)
                }
                return response
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame) failLoad()
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (request.isForMainFrame) failLoad()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "Headless reminder renderer exited")
                val request = activeRequest
                retire(rendererGone = true)
                request?.let(finished)
                return true
            }
        }
        view.addJavascriptInterface(Bridge(), BRIDGE)
    }

    private fun isLocalAsset(url: Uri): Boolean =
        url.scheme == "https" && url.encodedAuthority == APP_HOST

    private fun openAsset(url: Uri): WebResourceResponse? {
        val path = url.path?.removePrefix("/") ?: return null
        if (path.isEmpty() || path.split('/').any { it == "." || it == ".." }) return null
        val mimeType = when {
            path.endsWith(".js") || path.endsWith(".mjs") -> "application/javascript"
            path.endsWith(".wasm") -> "application/wasm"
            else -> URLConnection.guessContentTypeFromName(path) ?: "application/octet-stream"
        }
        return try {
            WebResourceResponse(mimeType, null, context.assets.open("public/$path", AssetManager.ACCESS_STREAMING))
        } catch (_: IOException) {
            null
        }
    }

    private fun denied() = WebResourceResponse(
        "text/plain", "UTF-8", 403, "Forbidden", emptyMap(), "".byteInputStream(),
    )

    private fun failLoad() {
        Log.w(TAG, "Headless reminder assets could not load")
        val request = activeRequest
        close()
        request?.let(finished)
    }

    private fun retire(rendererGone: Boolean = false) {
        checkMainThread()
        if (closed) return
        closed = true
        activeRequest = null
        pendingSignal = null
        main.removeCallbacks(retrySignal)
        webView?.let { view ->
            if (!rendererGone) {
                view.removeJavascriptInterface(BRIDGE)
                view.stopLoading()
            }
            view.destroy()
        }
        webView = null
    }

    private fun checkMainThread() {
        check(Looper.myLooper() == Looper.getMainLooper())
    }

    private inner class Bridge {
        @JavascriptInterface
        fun isReminderDoneHeadless(): Boolean = true

        @JavascriptInterface
        fun getActiveReminderDoneRequest(): String? = activeRequest

        @JavascriptInterface
        fun peekReminderDoneQueue(): String? {
            if (activeRequest == null) return null
            val pending = ReminderDoneQueue.peek(context)
            if (pending != null) Log.d(TAG, "Read pending Done actions in the background app")
            return pending
        }

        @JavascriptInterface
        fun acknowledgeReminderDone(id: String): Boolean {
            val saved = activeRequest != null && ReminderDoneQueue.acknowledge(context, id)
            if (saved) Log.d(TAG, "Acknowledged a Done action")
            return saved
        }

        @JavascriptInterface
        fun finishReminderDoneDrain(request: String) {
            main.post {
                if (!closed && request == activeRequest && request == currentRequest()) {
                    finished(request)
                }
            }
        }
    }
}
