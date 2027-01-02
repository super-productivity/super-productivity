package com.superproductivity.superproductivity.service

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/**
 * Texts of reminder notifications in the user's app language. Reminders fire
 * while the WebView, which owns the language setting and the translations, may
 * be gone, so AndroidReminderTextsEffects hands them over in advance and
 * [ReminderNotificationTextsStore] keeps them. The defaults cover a WebView
 * that never sent any, or not all of them.
 */
data class ReminderNotificationTexts(
    val task: String = "Task reminder",
    val dueDate: String = "Due date reminder",
    val deadline: String = "Deadline reminder",
    val summary: String = "Task reminders",
    val done: String = "Done",
    val snooze10m: String = "Snooze 10m",
    val snooze: String = "Snooze",
    val oneHour: String = "in an hour",
    val threeHours: String = "in 3 hours",
    val tomorrow: String = "Tomorrow",
) {
    fun bodyFor(reminderType: String): String = when (reminderType) {
        "DUE_DATE" -> dueDate
        "DEADLINE" -> deadline
        else -> task
    }

    companion object {
        fun fromJson(json: String?): ReminderNotificationTexts {
            val defaults = ReminderNotificationTexts()
            if (json == null) return defaults
            val obj = try {
                JSONObject(json)
            } catch (e: JSONException) {
                return defaults
            }
            fun text(key: String, default: String) = obj.optString(key).ifBlank { default }
            return ReminderNotificationTexts(
                task = text("task", defaults.task),
                dueDate = text("dueDate", defaults.dueDate),
                deadline = text("deadline", defaults.deadline),
                summary = text("summary", defaults.summary),
                done = text("done", defaults.done),
                snooze10m = text("snooze10m", defaults.snooze10m),
                snooze = text("snooze", defaults.snooze),
                oneHour = text("oneHour", defaults.oneHour),
                threeHours = text("threeHours", defaults.threeHours),
                tomorrow = text("tomorrow", defaults.tomorrow),
            )
        }
    }
}

object ReminderNotificationTextsStore {
    private const val PREFS_NAME = "SuperProductivityReminderTexts"
    private const val KEY_TEXTS = "TEXTS"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun save(context: Context, json: String) {
        prefs(context).edit().putString(KEY_TEXTS, json).apply()
    }

    fun get(context: Context): ReminderNotificationTexts =
        ReminderNotificationTexts.fromJson(prefs(context).getString(KEY_TEXTS, null))
}
