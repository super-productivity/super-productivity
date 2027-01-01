package com.superproductivity.superproductivity.widget

import android.os.Bundle
import android.util.Log
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.superproductivity.superproductivity.R

/**
 * The widget's "+": a small dialog over the home screen. The title goes to the
 * [CaptureInbox] like a share, so no WebView loads. The widget lists it at
 * once; the app adds it (short syntax applied) when it next opens: to the
 * widget's project when started from a project widget ([EXTRA_PROJECT_ID]),
 * otherwise to Today.
 */
class QuickAddActivity : AppCompatActivity() {
    private lateinit var input: EditText
    private var isKeyboardRequested = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_quick_add)
        input = findViewById(R.id.quick_add_input)
        input.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) save()
            actionId == EditorInfo.IME_ACTION_DONE
        }
        findViewById<Button>(R.id.quick_add_save).setOnClickListener { save() }
        findViewById<Button>(R.id.quick_add_cancel).setOnClickListener { finish() }
        input.requestFocus()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // The manifest's stateAlwaysVisible does not open the keyboard on
        // current Android: the field has no focus in touch mode, so the user had
        // to tap it first. Ask once the window can take input, and only once, so
        // a keyboard the user closed stays closed (e.g. after the shade).
        if (hasFocus && !isKeyboardRequested) {
            isKeyboardRequested = true
            input.requestFocus()
            WindowCompat.getInsetsController(window, input).show(WindowInsetsCompat.Type.ime())
        }
    }

    private fun save() {
        // A double tap (button + IME action) must not save the title twice.
        if (isFinishing) return
        val title = input.text.toString()
        if (title.isBlank()) {
            finish()
            return
        }
        val id = try {
            CaptureInbox.forContext(this).add(
                title,
                CaptureInbox.SOURCE_WIDGET,
                projectId = intent.getStringExtra(EXTRA_PROJECT_ID)
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to save quick add", e)
            // Keep the dialog open so the typed title is not lost.
            toast(R.string.quick_add_failed)
            return
        }
        // Id only, never the title: logcat ends up in bug reports.
        Log.d(TAG, "Saved quick add $id")
        // Show it in the widget now, as pending (WidgetData.withPendingCaptures).
        // Own try: the capture is already saved, so a failed redraw must not crash.
        try {
            TaskListWidgetProvider.refreshAll(this)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to refresh widget after quick add", e)
        }
        toast(R.string.quick_add_saved)
        finish()
    }

    private fun toast(message: Int) {
        Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
    }

    companion object {
        /** The project of the widget whose "+" started this; absent for Today. */
        const val EXTRA_PROJECT_ID = "QUICK_ADD_PROJECT_ID"
        private const val TAG = "SP_QUICK_ADD"
    }
}
