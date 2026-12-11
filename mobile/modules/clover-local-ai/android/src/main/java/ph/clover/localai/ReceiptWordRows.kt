package ph.clover.localai

import android.graphics.Rect
import com.google.mlkit.vision.text.Text
import kotlin.math.abs

private data class ReceiptWord(val label: String, val rect: Rect, val baseline: Double)

internal fun receiptWordRows(lines: List<Text.Line>, width: Double, height: Double): List<Map<String, Any>> {
    val elements = lines.flatMap { it.elements }
    if (elements.size !in 3..900) return emptyList()
    val slopes = lines.mapNotNull { line ->
        val corners = line.cornerPoints ?: return@mapNotNull null
        if (corners.size < 2) return@mapNotNull null
        val dx = corners[1].x - corners[0].x
        if (dx < width * .08) return@mapNotNull null
        ((corners[1].y - corners[0].y).toDouble() / dx).takeIf { abs(it) < .35 }
    }.sorted()
    val slope = slopes.getOrNull(slopes.size / 2) ?: 0.0
    val words = elements.mapNotNull { element ->
        val box = element.boundingBox ?: return@mapNotNull null
        if (box.isEmpty || element.text.isBlank()) return@mapNotNull null
        ReceiptWord(element.text.trim(), box, box.exactCenterY() - slope * box.exactCenterX())
    }.sortedBy { it.baseline }
    if (words.isEmpty()) return emptyList()
    val heights = words.map { it.rect.height() }.sorted()
    val gap = heights[heights.size / 2] * .5
    val rows = mutableListOf<MutableList<ReceiptWord>>()
    for (word in words) {
        val row = rows.lastOrNull()
        if (row == null || word.baseline - row.first().baseline > gap) rows.add(mutableListOf(word))
        else row.add(word)
    }
    if (rows.size > 180) return emptyList()
    return rows.map { row ->
        val ordered = row.sortedBy { it.rect.left }
        val box = Rect(ordered.first().rect)
        ordered.forEach { box.union(it.rect) }
        mapOf("text" to ordered.joinToString(" ") { it.label }, "box" to
            listOf(box.left / width, box.top / height, box.right / width, box.bottom / height).map { it.coerceIn(0.0, 1.0) })
    }
}
