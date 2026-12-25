package com.superproductivity.superproductivity

import android.app.AlertDialog
import android.os.Bundle
import android.text.format.DateFormat
import androidx.appcompat.app.AppCompatActivity
import com.superproductivity.superproductivity.receiver.ReminderActionReceiver
import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import com.superproductivity.superproductivity.service.ReminderNotificationTextsStore
import com.superproductivity.superproductivity.service.SnoozePreset

class SnoozePickerActivity : AppCompatActivity() {
    private var dialog: AlertDialog? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val presets = SnoozePreset.entries
        val texts = ReminderNotificationTextsStore.get(this)
        val offset = BackgroundReminderSettingsStore.get(this).startOfNextDayDiffMs
        val labels = presets.map {
            when (it) {
                SnoozePreset.ONE_HOUR -> texts.oneHour
                SnoozePreset.THREE_HOURS -> texts.threeHours
                SnoozePreset.TOMORROW -> {
                    val time = it.triggerAt(System.currentTimeMillis(), startOfNextDayDiffMs = offset)
                    "${texts.tomorrow} ${DateFormat.getTimeFormat(this).format(time)}"
                }
            }
        }
        val title = intent.getStringExtra(ReminderActionReceiver.EXTRA_TITLE)
        dialog = AlertDialog.Builder(this)
            .setTitle("${texts.snooze} – $title")
            .setItems(labels.toTypedArray()) { _, which ->
                val triggerAt = presets[which].triggerAt(
                    System.currentTimeMillis(), startOfNextDayDiffMs = offset
                )
                ReminderActionReceiver.snooze(this, intent, triggerAt)
                finish()
            }
            .setOnCancelListener { finish() }
            .show()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        super.onDestroy()
    }
}
