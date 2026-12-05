package com.example.hyenaapp

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.example.hyenaapp.domain.model.Experience
import com.example.hyenaapp.domain.model.NearbyLocation
import com.example.hyenaapp.saved.SavedExperienceCodec
import com.example.hyenaapp.saved.rememberSavedEvents
import com.example.hyenaapp.settings.AppPreferences
import com.example.hyenaapp.ui.details.ExperienceDetailsScreen
import com.example.hyenaapp.discovery.DEFAULT_DISCOVERY_RADIUS_MILES
import com.example.hyenaapp.discovery.DiscoveryFilters
import com.example.hyenaapp.ui.home.DiscoveryFiltersPanel
import com.example.hyenaapp.ui.home.HomeScreen
import com.example.hyenaapp.ui.home.LocationControls
import com.example.hyenaapp.ui.home.LocationTracker
import com.example.hyenaapp.discovery.displaySchedule
import com.example.hyenaapp.ui.saved.CalendarImport
import com.example.hyenaapp.ui.saved.ReminderControls
import com.example.hyenaapp.ui.saved.SavedScreen
import com.example.hyenaapp.ui.submit.SubmitEventScreen
import java.time.ZoneId

private val experienceSaver = Saver<Experience?, String>(
    save = { event -> event?.let { SavedExperienceCodec.encode(listOf(it)) } },
    restore = { snapshot -> runCatching { SavedExperienceCodec.decode(snapshot).singleOrNull() }.getOrNull() },
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HyenaApp(preferences: AppPreferences = AppPreferences(), onPreferencesChange: (AppPreferences) -> Unit = {}) {
    val context = LocalContext.current
    val saved = rememberSavedEvents()
    val savedExperiences = saved.experiences
    val savedIds = savedExperiences.map { it.id }.toSet()

    var nearby by remember { mutableStateOf<NearbyLocation?>(null) }
    val radiusMiles = preferences.radiusMiles
    var showAppearance by remember { mutableStateOf(false) }
    var timeZone by remember { mutableStateOf(ZoneId.systemDefault().id) }
    var resetKey by remember { mutableStateOf(0) }
    var locationMessage by remember { mutableStateOf("Finding your location…") }
    LocationTracker(resetKey, { nearby = it }, { locationMessage = it })
    val locationControls: @Composable () -> Unit = {
        LocationControls(nearby, radiusMiles, locationMessage, { onPreferencesChange(preferences.copy(radiusMiles = it)) }, { resetKey++ })
    }
    val filters = preferences.filters
    val updateFilters: (DiscoveryFilters) -> Unit = { onPreferencesChange(preferences.copy(filters = it)) }
    val filterControls: @Composable () -> Unit = {
        DiscoveryFiltersPanel(filters, updateFilters, onClear = {
            onPreferencesChange(preferences.copy(filters = DiscoveryFilters(), radiusMiles = DEFAULT_DISCOVERY_RADIUS_MILES))
        })
    }

    val screenState = rememberSaveableStateHolder()
    var selectedTab by rememberSaveable { mutableStateOf(if ((context as? android.app.Activity)?.intent?.action == "com.example.hyenaapp.OPEN_SAVED") "Saved" else "Home") }
    LaunchedEffect(selectedTab) { if (selectedTab == "Saved") saved.reload() }
    var showingSubmission by rememberSaveable { mutableStateOf(false) }
    var selectedExperience by rememberSaveable(stateSaver = experienceSaver) { mutableStateOf<Experience?>(null) }
    var detailWasSaved by rememberSaveable { mutableStateOf(false) }
    val openExperience: (Experience) -> Unit = {
        detailWasSaved = it.id in savedIds
        selectedExperience = it
    }
    val detail = selectedExperience
    LaunchedEffect(savedIds, detail, saved.ready) {
        if (detail != null && detailWasSaved && saved.ready && detail.id !in savedIds) selectedExperience = null
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(context, lifecycleOwner) {
        val updateZone = {
            val current = ZoneId.systemDefault().id
            if (current != timeZone) { timeZone = current; selectedExperience = null }
        }
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) updateZone()
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) { updateZone() }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        ContextCompat.registerReceiver(context, receiver, IntentFilter(Intent.ACTION_TIMEZONE_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer); context.unregisterReceiver(receiver) }
    }
    BackHandler(enabled = detail != null || showingSubmission) {
        if (showingSubmission) showingSubmission = false else selectedExperience = null
    }

    if (showAppearance) {
        AlertDialog(onDismissRequest = { showAppearance = false }, title = { Text("Appearance") }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Choose your preferred theme. Your choice is saved on this phone.")
                listOf("light" to "Light", "dark" to "Dark").forEach { (value, label) ->
                    Row(Modifier.fillMaxWidth().selectable(selected = preferences.theme == value,
                        onClick = { onPreferencesChange(preferences.copy(theme = value)) }, role = Role.RadioButton),
                        verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = preferences.theme == value, onClick = null)
                        Text(label)
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = { showAppearance = false }) { Text("Done") } })
    }
    Scaffold(topBar = {
        TopAppBar(title = { Text("Hyena", style = MaterialTheme.typography.titleLarge) }, actions = {
            TextButton(onClick = { showAppearance = true }) { Text("Appearance") }
        })
    }, bottomBar = {
        if (detail == null && !showingSubmission) {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                listOf("Home", "Saved").forEach { tab ->
                    NavigationBarItem(
                        selected = if (tab == "Home") selectedTab != "Saved" else selectedTab == "Saved", onClick = { selectedTab = tab },
                        icon = { Icon(painterResource(if (tab == "Home") R.drawable.ic_home else R.drawable.ic_saved), contentDescription = null) }, label = { Text(tab) }
                    )
                }
            }
        }
    }, floatingActionButton = {
        if (detail == null && !showingSubmission && selectedTab != "Saved") {
            ExtendedFloatingActionButton(onClick = { showingSubmission = true }, containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary) { Text("+ Submit event") }
        }
    }) { innerPadding ->
        Column(Modifier.padding(innerPadding).fillMaxSize()) {
            saved.error?.let { message ->
                Text(message, modifier = Modifier.padding(horizontal = 24.dp))
                TextButton(enabled = !saved.busy, onClick = { saved.reload() }) { Text("Retry saved storage") }
            }
            Box(Modifier.weight(1f)) {
                if (showingSubmission) {
                    SubmitEventScreen(nearby = nearby, radiusMiles = radiusMiles, onDone = { showingSubmission = false })
                } else if (detail != null) {
                    val experience = savedExperiences.firstOrNull { it.id == detail.id } ?: detail
                    ExperienceDetailsScreen(
                        eventId = experience.id, priceLabel = experience.priceLabel,
                        title = experience.title, businessName = experience.businessName,
                        latitude = experience.latitude, longitude = experience.longitude,
                        schedule = displaySchedule(experience, timeZone), offer = experience.offer,
                        onBack = { selectedExperience = null }, isSaved = detail.id in savedIds,
                        savingEnabled = saved.canEdit, onToggleSave = { saved.toggle(experience) },
                        reminderSettings = {
                            savedExperiences.firstOrNull { it.id == detail.id }?.let { event ->
                                ReminderControls(saved.reminders, savedExperiences, event, saved.canEdit)
                            }
                        }
                    )
                } else when (selectedTab) {
                    "Saved" -> screenState.SaveableStateProvider("saved") {
                        SavedScreen(
                            experiences = savedExperiences.map { it.copy(distanceMiles = distanceFrom(nearby, it)) }.sortedBy { it.distanceMiles ?: Double.MAX_VALUE }, timeZone = timeZone, loading = saved.loading, available = saved.ready,
                            savingEnabled = saved.canEdit, onToggleSave = saved.toggle,
                            onExperienceClick = openExperience,
                            reminderSettings = {
                                TextButton(onClick = { saved.reload() }, enabled = !saved.loading) { Text("Refresh saved events") }
                                ReminderControls(saved.reminders, savedExperiences, enabled = saved.canEdit)
                                CalendarImport(saved.canEdit, saved.importStatus, saved.importCalendars)
                            }
                        )
                    }
                    else -> HomeScreen(
                        nearby = nearby, radiusMiles = radiusMiles,
                        timeZone = timeZone, locationControls = locationControls,
                        filters = filters, filterControls = filterControls,
                        onWindowChange = { window -> updateFilters(filters.copy(window = window, date = null)) },
                        onDateChange = { date -> updateFilters(filters.copy(window = "date", date = date)) },
                        savedIds = savedIds,
                        savingEnabled = saved.canEdit, onToggleSave = saved.toggle,
                        onExperienceClick = openExperience
                    )
                }
            }
        }
    }
}

private fun distanceFrom(location: NearbyLocation?, experience: Experience): Double? {
    if (location == null || experience.latitude == null || experience.longitude == null) return null
    val result = FloatArray(1)
    android.location.Location.distanceBetween(location.latitude, location.longitude, experience.latitude, experience.longitude, result)
    return result[0] / 1609.344
}
