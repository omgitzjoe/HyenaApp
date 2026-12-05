package com.example.hyenaapp.saved

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.example.hyenaapp.domain.model.Experience
import com.example.hyenaapp.reminders.EventReminders
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal data class SavedEventsState(
    val experiences: List<Experience>,
    val loading: Boolean,
    val ready: Boolean,
    val busy: Boolean,
    val canEdit: Boolean,
    val error: String?,
    val importStatus: String?,
    val reminders: EventReminders,
    val reload: () -> Unit,
    val toggle: (Experience) -> Unit,
    val importCalendars: (List<DeviceCalendar>) -> Unit,
)

@Composable
internal fun rememberSavedEvents(): SavedEventsState {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val reminders = remember(context) { EventReminders(context) }
    val savedStore = remember(context) { SavedExperienceStore(context) }
    var savedExperiences by remember { mutableStateOf<List<Experience>>(emptyList()) }
    var savesLoading by remember { mutableStateOf(true) }
    var savesReady by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var savedError by remember { mutableStateOf<String?>(null) }
    var calendarImportStatus by rememberSaveable { mutableStateOf<String?>(null) }
    var savedReloadKey by remember { mutableStateOf(0) }
    LaunchedEffect(savedStore, savedReloadKey) {
        snapshotFlow { saving }.first { !it }
        savesLoading = true
        savesReady = false
        try {
            savedExperiences = savedStore.load()
            savedExperiences = SavedEventSync.refresh(context)
            reminders.restore()
            savedError = null
            savesReady = true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            savedError = "Couldn't read saved experiences. Your existing saved data has been kept."
        } finally { savesLoading = false }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_START) savedReloadKey++ }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) { delay(5 * 60_000L); savedReloadKey++ }
        }
    }
    val toggleSave: (Experience) -> Unit = { experience ->
        if (savesReady && !saving && !savesLoading) {
            saving = true
            scope.launch {
                try {
                    val updated = savedStore.update { SavedExperienceCodec.toggle(it, experience) }
                    savedExperiences = updated
                    if (updated.none { it.id == experience.id }) reminders.cancel(experience.id)
                    reminders.updateSaved(updated)
                    savedError = null
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    savedError = "Couldn't save that change on this phone. Please retry."
                } finally { saving = false }
            }
        }
    }
    val savingEnabled = savesReady && !saving && !savesLoading

    val importCalendars: (List<DeviceCalendar>) -> Unit = { calendars ->
        if (savesReady && !saving && !savesLoading) {
            saving = true
            calendarImportStatus = "Importing calendar events…"
            scope.launch {
                try {
                    val events = calendarExperiences(context, calendars)
                    var added = 0
                    var refreshed = 0
                    val updated = savedStore.update { current ->
                        val merged = mergeCalendarImport(current, events)
                        added = merged.size - current.size
                        refreshed = current.zip(merged).count { (before, after) -> before != after }
                        merged
                    }
                    savedExperiences = updated
                    calendarImportStatus = when {
                        events.isEmpty() -> "No upcoming events found."
                        added == 0 && refreshed == 0 -> "These calendar events are already up to date."
                        else -> "Added $added and updated $refreshed calendar events in Saved."
                    }
                    reminders.updateSaved(updated)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    calendarImportStatus = "Couldn't complete the calendar import. Check calendar access and try again."
                } finally {
                    saving = false
                }
            }
        }
    }
    return SavedEventsState(
        savedExperiences, savesLoading, savesReady, saving || savesLoading, savingEnabled, savedError,
        calendarImportStatus, reminders, { savedReloadKey++ }, toggleSave, importCalendars
    )
}
