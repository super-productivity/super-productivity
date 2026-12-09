package com.superproductivity.superproductivity.service

import android.app.Notification
import android.app.Service
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.ServiceCompat

// Why: on Android 14+ the FGS type must match the manifest's `specialUse`
// declaration. Passing it explicitly via ServiceCompat is Google's documented
// best practice and removes OEM-dependent fallback ambiguity. Both
// FocusModeForegroundService and TrackingForegroundService declare
// `specialUse` and share this helper.
fun Service.startForegroundSpecialUse(id: Int, notification: Notification): Boolean {
    return try {
        ServiceCompat.startForeground(
            this,
            id,
            notification,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            else 0,
        )
        true
    } catch (e: IllegalArgumentException) {
        Log.e(javaClass.simpleName, "Unable to start foreground service: invalid notification", e)
        false
    } catch (e: IllegalStateException) {
        Log.e(javaClass.simpleName, "Unable to start foreground service: start not allowed", e)
        false
    } catch (e: SecurityException) {
        Log.e(javaClass.simpleName, "Unable to start foreground service: missing permission", e)
        false
    }
}

// Why stopSelf(startId), never stopSelf(): the JS bridge thread can call
// startForegroundService() while the main thread is stopping the service.
// stopSelf() tears the service down even with that newer start queued. If it
// lands in the gap between the stopForeground() and stopSelf() binder calls,
// Android still waits for its startForeground() and crashes the app with
// ForegroundServiceDidNotStartInTimeException (AOSP bringDownServiceLocked
// with fgRequired set, #12047); if it arrived before, the new session is
// silently dropped. stopSelf(startId) does nothing while a newer start exists,
// so that start runs and promotes the service itself.
fun Service.stopForegroundAndSelf(tag: String, lastStartId: Int) {
    stopForeground(Service.STOP_FOREGROUND_REMOVE)
    if (!stopSelfResult(lastStartId)) {
        // Logcat evidence for #12047: shows the stop/start race happening in the field.
        Log.d(tag, "Stop deferred: a newer start is pending")
    }
}
