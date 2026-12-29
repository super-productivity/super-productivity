package com.superproductivity.superproductivity.widget

import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull
import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.format.DateUtils
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.CapacitorMainActivity
import com.superproductivity.superproductivity.R
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch

/**
 * Home screen widget listing Today's tasks, or the open tasks of one project (#9518),
 * tag or the Overdue list picked per widget instance (a task checked there stays
 * listed for five seconds),
 * from the `widget_data` KeyValStore snapshot pushed
 * by Angular. Checkbox taps enqueue the task ID in [WidgetDoneQueue]; Angular
 * drains the queue (instantly via the local drain broadcast when alive, otherwise
 * on next resume/cold start).
 */
class TaskListWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        updateAsync { updateAll(context, appWidgetManager, appWidgetIds) }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        prefs(context).edit().apply {
            appWidgetIds.forEach { remove(selectionKey(it)) }
            apply()
        }
        clearPendingProjectToOpen(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_DONE_GRACE_REFRESH) {
            updateAsync { refreshAll(context) }
            return
        }
        if (intent.action != ACTION_CLICK) {
            return
        }
        // A collection view has a single PendingIntent template, so both row
        // outcomes arrive here; the fill-in extras decide which one was tapped.
        val taskId = intent.getStringExtra(EXTRA_TASK_ID)
        when {
            taskId != null -> {
                // Target state computed at render time from the DISPLAYED state
                // (incl. pending overlay), so repeated taps toggle back and forth.
                val setDone = intent.getBooleanExtra(EXTRA_SET_DONE, true)
                Log.d(TAG, "Toggle done from widget: taskId=$taskId setDone=$setDone")
                WidgetDoneQueue.setTarget(context, taskId, setDone)
                // Re-render so the pending-done overlay shows the checked box. Full
                // refresh, not rows-only: the tap cannot change the blob, but the
                // verdict is a function of *now*, and this is the one interaction that
                // reaches our code while the app process is dead — so a tap on a new
                // day must not redraw rows under a header still claiming "Today".
                refreshAll(context)
                // Contentless "drain now" signal for a live app; Angular always
                // pulls the IDs from the queue itself (single delivery path).
                LocalBroadcastManager.getInstance(context)
                    .sendBroadcast(Intent(ACTION_WIDGET_DONE_DRAIN))
                scheduleDoneGraceRefresh(context, taskId, setDone)
            }

            intent.getBooleanExtra(EXTRA_OPEN_APP, false) -> {
                // Queued before the launch: a blocked background launch is silent
                // (startActivity returns normally), so the entry carries its own
                // timestamp and goes stale instead of hijacking a later app start.
                val projectId = intent.getStringExtra(EXTRA_OPEN_PROJECT_ID)
                if (projectId != null) {
                    queueProjectToOpen(context, projectId)
                }
                try {
                    // A project or tag row is opened through the queued entry above;
                    // a Today or Overdue row opens Today, not whatever the start page is.
                    context.startActivity(
                        if (projectId != null) openAppIntent(context) else openTodayIntent(context)
                    )
                    if (projectId != null) {
                        LocalBroadcastManager.getInstance(context)
                            .sendBroadcast(Intent(ACTION_WIDGET_PROJECT_OPEN_DRAIN))
                    }
                } catch (e: Exception) {
                    // Background-activity-launch restrictions may block this on some
                    // API levels/OEMs; the header tap (direct activity PendingIntent)
                    // remains as the reliable way in.
                    if (projectId != null) {
                        clearPendingProjectToOpen(context)
                    }
                    Log.w(TAG, "Failed to open app from widget row tap", e)
                }
            }
        }
    }

    /**
     * Pushes widget updates from a background thread (#12437): the binder call to
     * the widget service can stall in system_server, and on the main thread that
     * was a broadcast ANR in Play vitals. goAsync() keeps the process alive while
     * the update runs, but it does not extend the broadcast timeout, so the wait
     * ends on budget; a stalled update keeps running and is simply late.
     */
    private fun updateAsync(update: () -> Unit) {
        val pendingResult = goAsync()
        // The wait runs off the update thread, or a stalled update would also
        // hold back the timeout that ends it.
        CoroutineScope(Dispatchers.IO).launch {
            try {
                if (awaitWithin(UPDATE_BUDGET_MS, updateScope) { update() } == null) {
                    Log.w(TAG, "Widget update over budget, finishing broadcast")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to update widget", e)
            } finally {
                if (!finishBroadcast { pendingResult.finish() }) {
                    Log.w(TAG, "Widget broadcast was already finished")
                }
            }
        }
    }

    companion object {
        private const val TAG = "TaskListWidget"

        // Below the ~10s foreground broadcast timeout, as for reminder alarms.
        private const val UPDATE_BUDGET_MS = 8_000L

        // One thread: these background updates run in order, so one reading an
        // older snapshot cannot push it after a later one. Direct refreshAll
        // callers (app push, row tap) are not queued here; a rare stale header
        // from that race is redrawn by the next refresh.
        private val updateScope = CoroutineScope(
            Executors.newSingleThreadExecutor().asCoroutineDispatcher() + SupervisorJob()
        )
        const val ACTION_CLICK = "com.superproductivity.superproductivity.WIDGET_CLICK"
        const val ACTION_WIDGET_DONE_DRAIN =
            "com.superproductivity.superproductivity.WIDGET_DONE_DRAIN"
        const val ACTION_WIDGET_PROJECT_OPEN_DRAIN =
            "com.superproductivity.superproductivity.WIDGET_PROJECT_OPEN_DRAIN"
        const val EXTRA_TASK_ID = "WIDGET_TASK_ID"
        const val EXTRA_SET_DONE = "WIDGET_SET_DONE"
        const val EXTRA_OPEN_APP = "WIDGET_OPEN_APP"
        /** A project id or tag key ([WidgetSource.openKey]); the name predates tags. */
        const val EXTRA_OPEN_PROJECT_ID = "WIDGET_OPEN_PROJECT_ID"
        private const val ACTION_DONE_GRACE_REFRESH =
            "com.superproductivity.superproductivity.WIDGET_DONE_GRACE_REFRESH"

        // Excluded from backup and device transfer (backup_rules.xml,
        // data_extraction_rules.xml): widget ids are not preserved across a restore.
        private const val PREFERENCES_NAME = "task_list_widget"
        private const val PENDING_OPEN_PROJECT_KEY = "pending_open_project"
        private const val PENDING_OPEN_PROJECT_AT_KEY = "pending_open_project_at"

        /**
         * The app URL that opens Today, handled by parse-app-uri-quick-action.ts like
         * the launcher shortcut's (tools/verify-android-url-hosts.test.js checks the
         * host is declared and parsed).
         */
        private const val TODAY_URI = "com.super-productivity.app://today"

        private fun openAppIntent(context: Context): Intent =
            Intent(context, CapacitorMainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }

        /**
         * Opens the app on Today, as a project widget opens its project. The start
         * page can be another view (#11961). A recents relaunch drops the URL
         * (CapacitorMainActivity.onNewIntent), so it is not replayed.
         */
        private fun openTodayIntent(context: Context): Intent =
            openAppIntent(context).apply {
                action = Intent.ACTION_VIEW
                data = Uri.parse(TODAY_URI)
            }

        private fun widgetIds(context: Context, appWidgetManager: AppWidgetManager): IntArray =
            appWidgetManager.getAppWidgetIds(
                ComponentName(context, TaskListWidgetProvider::class.java)
            )

        private fun prefs(context: Context) =
            context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

        private fun selectionKey(appWidgetId: Int): String = "project_$appWidgetId"

        /**
         * One read of the blob per refresh, shared by every widget id: the Today
         * header (or its #9098 outdated form), the current-task row, and the raw
         * JSON so a project widget can look up its own title without reading again.
         */
        private data class Snapshot(
            val json: String?,
            val todayHeader: CharSequence,
            val currentTask: WidgetCurrentTask?
        )

        /**
         * "Today" while the snapshot still describes the current logical day,
         * otherwise the snapshot's own date. Only Angular can compute today's list —
         * today's repeat instances do not exist as entities until its day-change
         * effects have run, and overdue tasks are carried over there too — so a
         * process that stayed dead across midnight leaves yesterday's blob in place.
         * Name the day actually on screen rather than mislabelling it "Today" (#9098).
         * The blob's `nextDays` cover the following days, so that case starts only
         * once they have run out ([WidgetData.parseMeta], #11944).
         *
         * Reads the blob itself: the header lives in the provider's RemoteViews while
         * the rows are built in a separate RemoteViewsFactory, with no shared lifetime
         * to hand it down.
         */
        private fun readSnapshot(context: Context): Snapshot {
            val json = try {
                (context.applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}")
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read widget data for header", e)
                // Unknown stamp: keep the pre-#9098 behaviour rather than cry stale.
                return Snapshot(null, context.getString(R.string.widget_header_title), null)
            }
            val nowMs = System.currentTimeMillis()
            val meta = WidgetData.parseMeta(json, nowMs)
            // The verdict lives in WidgetData.headerFor (pure, tested); this only renders it.
            val header = when (val h = WidgetData.headerFor(meta, nowMs)) {
                is WidgetHeader.Today -> context.getString(R.string.widget_header_title)
                is WidgetHeader.Outdated -> h.dayMs?.let { dayMs ->
                    context.getString(
                        R.string.widget_header_outdated,
                        DateUtils.formatDateTime(
                            context,
                            dayMs,
                            DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_WEEKDAY or
                                DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_ABBREV_WEEKDAY
                        )
                    )
                } ?: context.getString(R.string.widget_header_outdated_unknown)
            }
            return Snapshot(json, header, WidgetData.parseCurrentTask(json, nowMs))
        }

        /**
         * Refreshes rows and header — every caller needs both. A push can change the day
         * the blob describes (it is how a widget stops being outdated), and a tap, though
         * it cannot change the blob, still re-renders at a later *now* than the last
         * verdict was computed at. The header is not part of the collection, so neither
         * can be a rows-only reload.
         *
         * A full update is deliberate, not lazy. It costs a few PendingIntents on a
         * debounced-and-deduped path, and it does NOT cost scroll position: the host
         * reapplies onto the recycled view (same layout id) and AbsListView keeps the
         * bound adapter when the adapter intent is unchanged, which it always is here.
         * The obvious "cheaper" partiallyUpdateAppWidget is a trap — despite its docs it
         * does not ignore a widget with no cached views, it *replaces* them, so it would
         * install a header with no adapter and no click targets on any widget whose views
         * the system has dropped (an app upgrade clears them explicitly).
         */
        fun refreshAll(context: Context) {
            val appWidgetManager = AppWidgetManager.getInstance(context)
            val ids = widgetIds(context, appWidgetManager)
            // Every push reaches here; without a widget there is nothing to read for.
            if (ids.isEmpty()) {
                return
            }
            updateAll(context, appWidgetManager, ids)
        }

        /** Re-renders one widget, e.g. after its project was picked. */
        fun refresh(context: Context, appWidgetId: Int) {
            updateAll(context, AppWidgetManager.getInstance(context), intArrayOf(appWidgetId))
        }

        /**
         * Re-renders the widgets once a row checked on a project widget has had its
         * [WidgetData.PROJECT_DONE_TASK_GRACE_MS], so the row goes even if the app
         * never pushes again. One alarm per task keeps each tap's own deadline; an
         * undo cancels it. Nothing is scheduled while every widget shows Today:
         * Today keeps its done rows, so the refresh would change nothing.
         *
         * The non-waking alarm still reaches the provider after process death while
         * the device is awake. Without exact-alarm access (the default for this app
         * on Android 14+) it is inexact, so an in-process Handler gives the timely
         * refresh while the app stays alive. Neither wakes a sleeping device for
         * this cosmetic update.
         */
        private fun scheduleDoneGraceRefresh(context: Context, taskId: String, setDone: Boolean) {
            val appContext = context.applicationContext
            val alarmManager = appContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val pendingIntent = doneGraceRefreshPendingIntent(appContext, taskId)
            if (!setDone) {
                alarmManager.cancel(pendingIntent)
                return
            }
            val ids = widgetIds(appContext, AppWidgetManager.getInstance(appContext))
            if (ids.none { selectedSource(appContext, it) != null }) {
                return
            }
            val refreshAtMs = WidgetDoneQueue.peekDoneTapTimes(appContext)[taskId]
                ?.plus(WidgetData.PROJECT_DONE_TASK_GRACE_MS)
                ?: return
            val delayMs = (refreshAtMs - System.currentTimeMillis()).coerceAtLeast(0L)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    !alarmManager.canScheduleExactAlarms()
                ) {
                    alarmManager.set(AlarmManager.RTC, refreshAtMs, pendingIntent)
                    postDoneGraceRefresh(appContext, delayMs)
                } else {
                    alarmManager.setExact(AlarmManager.RTC, refreshAtMs, pendingIntent)
                }
            } catch (e: Exception) {
                // Exact-alarm access can be revoked between the check and the call.
                // Try the inexact alarm first, so process death still gets a refresh.
                Log.e(TAG, "Failed to schedule widget done-grace refresh", e)
                try {
                    alarmManager.set(AlarmManager.RTC, refreshAtMs, pendingIntent)
                } catch (fallback: Exception) {
                    Log.e(TAG, "Failed to schedule inexact widget done-grace refresh", fallback)
                }
                postDoneGraceRefresh(appContext, delayMs)
            }
        }

        private fun postDoneGraceRefresh(context: Context, delayMs: Long) {
            Handler(Looper.getMainLooper()).postDelayed(
                {
                    try {
                        refreshAll(context)
                    } catch (e: Exception) {
                        Log.e(TAG, "Failed to refresh widget after done grace", e)
                    }
                },
                delayMs
            )
        }

        private fun doneGraceRefreshPendingIntent(context: Context, taskId: String): PendingIntent {
            val intent = Intent(context, TaskListWidgetProvider::class.java).apply {
                action = ACTION_DONE_GRACE_REFRESH
                // Only PendingIntent identity, one per task; never logged or shown.
                data = Uri.parse("widget-done-grace:$taskId")
            }
            return PendingIntent.getBroadcast(
                context,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        /** Rebuilds each passed widget from one read of the blob. */
        private fun updateAll(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetIds: IntArray
        ) {
            val snapshot = readSnapshot(context)
            for (appWidgetId in appWidgetIds) {
                // A selection can outlive its list (project deleted, archived or
                // hidden, tag deleted, possibly on another device): header and list
                // then both fall back to Today, and the selection is kept so
                // un-hiding restores it.
                val selected = selectedList(context, appWidgetId, snapshot.json)
                updateWidget(
                    context,
                    appWidgetManager,
                    appWidgetId,
                    header = selected?.second ?: snapshot.todayHeader,
                    source = selected?.first,
                    currentTask = snapshot.currentTask
                )
            }
            // setRemoteAdapter alone does not re-invoke the factory's onDataSetChanged()
            // when the adapter intent is unchanged (it always is — same widget id, same
            // Uri), so the rows would otherwise be whatever the adapter last built.
            appWidgetManager.notifyAppWidgetViewDataChanged(appWidgetIds, R.id.widget_task_list)
        }

        /**
         * The widget's selected list with its header, or null for Today — also when
         * the snapshot no longer offers that list. Tags read "#title", like in the
         * app, so a tag and a project of the same name stay apart.
         */
        private fun selectedList(
            context: Context,
            appWidgetId: Int,
            json: String?
        ): Pair<WidgetSource, CharSequence>? {
            val source = selectedSource(context, appWidgetId) ?: return null
            if (json == null) {
                return null
            }
            return try {
                when {
                    !WidgetData.isAvailable(json, source) -> null
                    source == WidgetSource.Overdue ->
                        source to context.getString(R.string.widget_overdue_title)
                    else -> WidgetData.listTitle(json, source)?.let { title ->
                        source to if (source is WidgetSource.Tag) "#$title" else title
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read selected list for widget header", e)
                null
            }
        }

        private fun updateWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int,
            header: CharSequence,
            source: WidgetSource?,
            currentTask: WidgetCurrentTask?
        ) {
            val views = RemoteViews(context.packageName, R.layout.widget_task_list)

            views.setTextViewText(R.id.widget_header_title, header)

            if (currentTask != null) {
                views.setViewVisibility(R.id.widget_tracking_row, View.VISIBLE)
                views.setTextViewText(
                    R.id.widget_tracking_title,
                    context.getString(R.string.widget_tracking_title, currentTask.title)
                )
                views.setTextViewText(
                    R.id.widget_tracking_device,
                    context.getString(R.string.widget_tracking_device, currentTask.deviceLabel)
                )
            } else {
                views.setViewVisibility(R.id.widget_tracking_row, View.GONE)
            }

            val serviceIntent = Intent(context, TaskListWidgetService::class.java).apply {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                data = Uri.parse(toUri(Intent.URI_INTENT_SCHEME))
            }
            views.setRemoteAdapter(R.id.widget_task_list, serviceIntent)
            views.setEmptyView(R.id.widget_task_list, R.id.widget_empty)

            // Single template for all row clicks (explicit component — needs no
            // manifest intent-filter entry). MUTABLE is required for fill-ins.
            val clickIntent = Intent(context, TaskListWidgetProvider::class.java).apply {
                action = ACTION_CLICK
            }
            val clickPendingIntent = PendingIntent.getBroadcast(
                context, 0, clickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            )
            views.setPendingIntentTemplate(R.id.widget_task_list, clickPendingIntent)

            // Tracking row tap → open app
            val openAppPendingIntent = PendingIntent.getActivity(
                context, 0, openAppIntent(context),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            // Header/empty tap on a Today or Overdue widget → open Today, which
            // also lists the overdue tasks. Its own identity
            // (action and data differ from the plain open-app intent above).
            val openTodayPendingIntent = PendingIntent.getActivity(
                context, 0, openTodayIntent(context),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            // Header/empty tap on a project or tag widget → open that list. Still a
            // direct activity PendingIntent (background-activity-launch restrictions
            // do not apply); the per-widget data Uri and request code keep one
            // widget's extra from overwriting another's under FLAG_UPDATE_CURRENT.
            val openSourcePendingIntent = WidgetSource.openKey(source)?.let { listKey ->
                PendingIntent.getActivity(
                    context,
                    appWidgetId,
                    openAppIntent(context).apply {
                        putExtra(EXTRA_OPEN_PROJECT_ID, listKey)
                        data = Uri.parse("widget-open:$appWidgetId")
                    },
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            } ?: openTodayPendingIntent
            views.setOnClickPendingIntent(R.id.widget_header, openSourcePendingIntent)
            views.setOnClickPendingIntent(R.id.widget_empty, openSourcePendingIntent)
            views.setOnClickPendingIntent(R.id.widget_tracking_row, openAppPendingIntent)

            // "+" → quick add dialog; the app itself stays closed. The capture goes
            // to this widget's project, or to Today (also from a tag or Overdue
            // widget: a capture carries no tag). One PendingIntent per widget
            // (request code), so each keeps its own project extra.
            val quickAddIntent = Intent(context, QuickAddActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
                (source as? WidgetSource.Project)?.let {
                    putExtra(QuickAddActivity.EXTRA_PROJECT_ID, it.id)
                }
            }
            val quickAddPendingIntent = PendingIntent.getActivity(
                context, appWidgetId, quickAddIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_add, quickAddPendingIntent)

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }

        /** The list this widget shows, or null for Today. */
        fun selectedSource(context: Context, appWidgetId: Int): WidgetSource? =
            WidgetSource.decode(prefs(context).getString(selectionKey(appWidgetId), null))

        fun setSelectedSource(context: Context, appWidgetId: Int, source: WidgetSource?) {
            prefs(context).edit().apply {
                if (source == null) {
                    remove(selectionKey(appWidgetId))
                } else {
                    putString(selectionKey(appWidgetId), WidgetSource.encode(source))
                }
                apply()
            }
        }

        /** @param projectId a project id or tag key, see [WidgetSource.openKey]. */
        @Synchronized
        fun queueProjectToOpen(context: Context, projectId: String) {
            // commit (not apply): a row tap queues from a short-lived broadcast.
            prefs(context).edit()
                .putString(PENDING_OPEN_PROJECT_KEY, projectId)
                .putLong(PENDING_OPEN_PROJECT_AT_KEY, System.currentTimeMillis())
                .commit()
        }

        /** The queued project, unless it is older than a tap the app could still be serving. */
        @Synchronized
        fun getAndClearProjectToOpen(context: Context): String? {
            val prefs = prefs(context)
            val projectId = prefs.getString(PENDING_OPEN_PROJECT_KEY, null) ?: return null
            val queuedAtMs = prefs.getLong(PENDING_OPEN_PROJECT_AT_KEY, 0L)
            clearPendingProjectToOpen(context)
            return projectId.takeIf {
                WidgetData.isProjectOpenRequestFresh(queuedAtMs, System.currentTimeMillis())
            }
        }

        @Synchronized
        fun clearPendingProjectToOpen(context: Context) {
            prefs(context).edit()
                .remove(PENDING_OPEN_PROJECT_KEY)
                .remove(PENDING_OPEN_PROJECT_AT_KEY)
                .commit()
        }
    }
}

/**
 * Runs [finish] (PendingResult.finish) and returns false if it threw because the
 * broadcast was already finished. We finish each one once, but a Vivo device
 * (API 33) still threw here in Play vitals, presumably because its framework had
 * finished it first. Uncaught on this thread, that crashes the app. A finish that
 * Android defers behind pending SharedPreferences writes is out of reach here.
 */
internal fun finishBroadcast(finish: () -> Unit): Boolean =
    try {
        finish()
        true
    } catch (e: IllegalStateException) {
        false
    }

/**
 * Waits at most [budgetMs] for [block], which runs in [scope] so blocking work
 * that ignores cancellation (system DNS) cannot hold the caller past budget.
 * Returns null on timeout; the work keeps running in [scope]. Failures from
 * [block] are rethrown.
 */
internal suspend fun <T> awaitWithin(
    budgetMs: Long,
    scope: CoroutineScope,
    block: suspend () -> T,
): T? {
    val work = scope.async { block() }
    return withTimeoutOrNull(budgetMs) { work.await() }
}
