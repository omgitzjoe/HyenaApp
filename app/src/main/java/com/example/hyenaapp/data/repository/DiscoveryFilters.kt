package com.example.hyenaapp.data.repository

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
