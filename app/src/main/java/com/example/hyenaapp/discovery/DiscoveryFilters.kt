package com.example.hyenaapp.discovery

/** The picker and restored preferences use the same supported windows. */
internal val discoveryWindows = listOf(
    "today" to "Today",
    "tomorrow" to "Tomorrow",
    "date" to "Calendar",
    "all" to "All dates"
)

/** Shared visitor choices; coordinates are kept separately in memory. */
data class DiscoveryFilters(
    val query: String = "",
    val categoryIds: List<String> = emptyList(),
    val window: String = "today",
    val date: String? = null,
    val priceMode: String = "any",
    val maxPrice: String = "25.00"
)

internal const val DEFAULT_DISCOVERY_RADIUS_MILES = 10
internal val discoveryRadiiMiles = listOf(DEFAULT_DISCOVERY_RADIUS_MILES, 25, 50, 100)
internal val discoveryRadiusRange = 1..100

internal fun parseDiscoveryRadiusMiles(value: String): Int? =
    value.trim().toIntOrNull()?.takeIf { it in discoveryRadiusRange }
