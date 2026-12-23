package com.superproductivity.superproductivity

import android.app.AlertDialog
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import com.superproductivity.superproductivity.receiver.ReminderActionReceiver
import com.superproductivity.superproductivity.service.ReminderNotificationTextsStore
import com.superproductivity.superproductivity.service.SnoozePreset

class SnoozePickerActivity : AppCompatActivity() {
    private var dialog: AlertDialog? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val presets = SnoozePreset.entries
        dialog = AlertDialog.Builder(this)
            .setTitle(ReminderNotificationTextsStore.get(this).snooze)
            .setItems(presets.map { it.label }.toTypedArray()) { _, which ->
                val triggerAt = presets[which].triggerAt(System.currentTimeMillis())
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
