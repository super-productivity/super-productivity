package com.superproductivity.superproductivity.widget

import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.R

/** Minimal per-instance list picker (Today, Overdue, a project or a tag) for the task widget. */
class TaskListWidgetConfigureActivity : AppCompatActivity() {
    private var dialog: AlertDialog? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)

        val appWidgetId = intent.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID
        )
        val appWidgetManager = AppWidgetManager.getInstance(this)
        if (
            appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID ||
            appWidgetManager.getAppWidgetInfo(appWidgetId)?.provider !=
                ComponentName(this, TaskListWidgetProvider::class.java)
        ) {
            finish()
            return
        }

        val json = try {
            (applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}")
        } catch (_: Exception) {
            "{}"
        }
        // Today first (null), then what the last snapshot offers: Overdue, the
        // projects, the tags. Before the app's first push that is Today alone.
        val sources: List<Pair<WidgetSource?, String>> = try {
            listOf<Pair<WidgetSource?, String>>(null to getString(R.string.widget_header_title)) +
                listOfNotNull(
                    (WidgetSource.Overdue to getString(R.string.widget_overdue_title))
                        .takeIf { WidgetData.isAvailable(json, WidgetSource.Overdue) }
                ) +
                WidgetData.parseProjects(json).map { WidgetSource.Project(it.id) to it.title } +
                WidgetData.parseTags(json).map { WidgetSource.Tag(it.id) to "#${it.title}" }
        } catch (_: Exception) {
            listOf(null to getString(R.string.widget_header_title))
        }
        val selectedSource = TaskListWidgetProvider.selectedSource(this, appWidgetId)
        val labels = sources.map { it.second }
        val checkedItem = sources.indexOfFirst { it.first == selectedSource }.coerceAtLeast(0)

        dialog = AlertDialog.Builder(this)
            .setTitle(R.string.widget_configure_title)
            .setSingleChoiceItems(labels.toTypedArray(), checkedItem) { _, which ->
                TaskListWidgetProvider.setSelectedSource(
                    this,
                    appWidgetId,
                    sources.getOrNull(which)?.first
                )
                TaskListWidgetProvider.refresh(this, appWidgetId)
                setResult(
                    RESULT_OK,
                    Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                )
                finish()
            }
            .setOnCancelListener { finish() }
            .show()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        dialog = null
        super.onDestroy()
    }
}
