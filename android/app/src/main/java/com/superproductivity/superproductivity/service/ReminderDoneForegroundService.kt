package com.superproductivity.superproductivity.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import com.superproductivity.superproductivity.R
import com.superproductivity.superproductivity.app.LaunchDecider
import com.superproductivity.superproductivity.receiver.ReminderActionReceiver
import com.superproductivity.superproductivity.widget.ReminderDoneQueue
import java.util.UUID

/** Keeps the existing app active long enough to save and sync a reminder action. */
class ReminderDoneForegroundService : Service() {
    companion object {
        private const val TAG = "ReminderDoneSync"
        private const val CHANNEL_ID = "sp_reminder_done_sync"
        private const val NOTIFICATION_ID = 1006
        // Allow a slow provider request to finish. The app stops the service
        // as soon as the current drain returns.
        private const val MAX_DRAIN_MS = 300_000L
        private const val STORE_CHECK_MS = 15_000L
        private const val ACTION_FINISHED = "com.superproductivity.REMINDER_DONE_DRAIN_FINISHED"
        const val ACTION_RECOVER = "com.superproductivity.REMINDER_DONE_RECOVER"
        const val EXTRA_REQUEST = "reminder_done_drain_request"

        // Activity callbacks and service starts run on the main thread. Only
        // the bridge's read of the current request crosses threads.
        private val appWebViews = mutableSetOf<Any>()
        @Volatile
        private var running: ReminderDoneForegroundService? = null

        fun appWebViewStarting(owner: Any) {
            appWebViews.add(owner)
            running?.releaseHeadless()
        }

        fun appWebViewDestroyed(owner: Any) {
            if (appWebViews.remove(owner) && appWebViews.isEmpty()) {
                running?.startHeadless()
            }
        }

        fun getActiveRequest(): String? = running?.request

        fun storageReady(request: String) {
            val service = running ?: return
            service.handler.post {
                if (service.request == request) {
                    service.canReadStore = true
                    service.handler.removeCallbacks(service.onStoreCheck)
                }
            }
        }

        fun shouldRecover(request: String): Boolean =
            running?.let { it.request == request && !it.canReadStore } == true

        fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, ReminderDoneForegroundService::class.java),
                )
            } catch (e: IllegalStateException) {
                Log.w(TAG, "Android did not allow a foreground sync")
                requestDrain(context)
            } catch (e: SecurityException) {
                Log.w(TAG, "Android did not allow a foreground sync")
                requestDrain(context)
            }
        }

        private fun requestDrain(context: Context, request: String? = null): Boolean =
            LocalBroadcastManager.getInstance(context).sendBroadcast(
                Intent(ReminderActionReceiver.ACTION_DONE_DRAIN).putExtra(EXTRA_REQUEST, request),
            )

        fun finish(context: Context, request: String) {
            LocalBroadcastManager.getInstance(context).sendBroadcast(
                Intent(ACTION_FINISHED).putExtra(EXTRA_REQUEST, request),
            )
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private var promoted = false
    @Volatile
    private var request: String? = null
    private var canReadStore = false
    private var latestStartId = 0
    private var headless: ReminderDoneHeadlessWebView? = null
    private val onDeadline = Runnable {
        Log.w(TAG, "Reminder sync reached its time limit")
        stopSelfResult(latestStartId)
    }
    private val onStoreCheck = Runnable {
        val token = request
        if (token != null && !canReadStore && ReminderDoneQueue.peek(this) != null) {
            LocalBroadcastManager.getInstance(this).sendBroadcast(
                Intent(ACTION_RECOVER).putExtra(EXTRA_REQUEST, token),
            )
        }
    }
    private val finishedReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val finished = intent.getStringExtra(EXTRA_REQUEST)
            if (finished != null && finished == request) {
                request = null
                handler.removeCallbacks(onDeadline)
                handler.removeCallbacks(onStoreCheck)
                releaseHeadless()
                stopSelfResult(latestStartId)
                Log.d(TAG, "Reminder drain finished")
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
        LocalBroadcastManager.getInstance(this)
            .registerReceiver(finishedReceiver, IntentFilter(ACTION_FINISHED))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.reminder_done_sync_channel),
                    NotificationManager.IMPORTANCE_LOW,
                ),
            )
        }
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_sp)
            .setContentTitle(getString(R.string.reminder_done_sync_title))
            .setSilent(true)
            .setOngoing(true)
            .build()
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
            promoted = true
        } catch (_: IllegalStateException) {
            Log.w(TAG, "Android denied foreground promotion")
        } catch (_: SecurityException) {
            Log.w(TAG, "Android denied foreground promotion")
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!promoted) {
            requestDrain(this)
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        latestStartId = startId
        val token = UUID.randomUUID().toString()
        request = token
        canReadStore = false
        handler.removeCallbacks(onDeadline)
        handler.removeCallbacks(onStoreCheck)
        handler.postDelayed(onDeadline, MAX_DRAIN_MS)
        val worker = headless
        if (worker != null) {
            worker.requestDrain(token)
        } else if (appWebViews.isEmpty()) {
            startHeadless()
        } else {
            requestDrain(this, token)
            Log.d(TAG, "Requested a drain from the existing app")
            handler.postDelayed(onStoreCheck, STORE_CHECK_MS)
        }
        return START_NOT_STICKY
    }

    private fun startHeadless() {
        if (!promoted || request == null || headless != null || appWebViews.isNotEmpty()) return
        if (!LaunchDecider(this).shouldSwitchToNewActivity() || ReminderDoneQueue.peek(this) == null) {
            stopSelfResult(latestStartId)
            return
        }
        // A callback from the retired page must not stop its replacement.
        request = UUID.randomUUID().toString()
        handler.removeCallbacks(onStoreCheck)
        try {
            val worker = ReminderDoneHeadlessWebView(this, { request }) { finish(this, it) }
            headless = worker
            worker.start()
            Log.d(TAG, "Started a fresh background app")
        } catch (_: RuntimeException) {
            Log.w(TAG, "Could not start the background app")
            releaseHeadless()
            stopSelfResult(latestStartId)
        }
    }

    private fun releaseHeadless() {
        val worker = headless ?: return
        headless = null
        if (request != null) request = UUID.randomUUID().toString()
        worker.close()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf()
    }

    override fun onDestroy() {
        if (running === this) running = null
        request = null
        releaseHeadless()
        handler.removeCallbacks(onDeadline)
        handler.removeCallbacks(onStoreCheck)
        LocalBroadcastManager.getInstance(this).unregisterReceiver(finishedReceiver)
        super.onDestroy()
    }
}
