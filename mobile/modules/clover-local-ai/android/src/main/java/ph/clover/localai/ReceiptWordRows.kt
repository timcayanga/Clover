package ph.clover.localai

import android.graphics.Rect
import com.google.mlkit.vision.text.Text
import kotlin.math.abs

private data class ReceiptWord(val label: String, val rect: Rect, val source: Rect, val baseline: Double)

internal fun receiptWordRows(lines: List<Text.Line>, width: Double, height: Double, originalBox: (List<Double>) -> List<Double> = { it }): List<Map<String, Any>> {
    val elements = lines.flatMap { it.elements }
    if (elements.size !in 3..900) return emptyList()
    // ML Kit can recognize a sideways receipt without rotating its boxes.
    // Use its ordered line corners to group in reading coordinates, then
    // publish the original photo coordinates for overlays and audit evidence.
    val votes = IntArray(4)
    for (line in lines) {
        val c = line.cornerPoints ?: continue
        if (c.size < 2 || line.text.count { it.isLetterOrDigit() } < 3) continue
        val dx = c[1].x - c[0].x
        val dy = c[1].y - c[0].y
        if (maxOf(abs(dx), abs(dy)) < minOf(width, height) * .025) continue
        when {
            abs(dx) > 2 * abs(dy) -> votes[if (dx > 0) 0 else 2]++
            abs(dy) > 2 * abs(dx) -> votes[if (dy > 0) 1 else 3]++
        }
    }
    val winner = votes.indices.maxByOrNull { votes[it] } ?: 0
    val direction = if (votes[winner] >= 6 && votes[winner] >= votes.sum() * .8) winner else 0
    fun readingBox(box: Rect) = when(direction) {
        1 -> Rect(box.top, -box.right, box.bottom, -box.left)
        2 -> Rect(-box.right, -box.bottom, -box.left, -box.top)
        3 -> Rect(-box.bottom, box.left, -box.top, box.right)
        else -> box
    }
    val slopes = lines.mapNotNull { line ->
        val corners = line.cornerPoints ?: return@mapNotNull null
        if (corners.size < 2) return@mapNotNull null
        val x = corners[1].x - corners[0].x
        val y = corners[1].y - corners[0].y
        val dx = when (direction) { 1 -> y; 2 -> -x; 3 -> -y; else -> x }
        val dy = when (direction) { 1 -> -x; 2 -> -y; 3 -> x; else -> y }
        val readingWidth = if (direction % 2 == 0) width else height
        if (dx < readingWidth * .08) return@mapNotNull null
        (dy.toDouble() / dx).takeIf { abs(it) < .35 }
    }.sorted()
    val slope = slopes.getOrNull(slopes.size / 2) ?: 0.0
    val words = elements.mapNotNull { element ->
        val box = element.boundingBox ?: return@mapNotNull null
        if (box.isEmpty || element.text.isBlank()) return@mapNotNull null
        val logical = readingBox(box)
        ReceiptWord(element.text.trim(), logical, box, logical.exactCenterY() - slope * logical.exactCenterX())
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
        val box = Rect(ordered.first().source)
        ordered.forEach { box.union(it.source) }
        mapOf("text" to ordered.joinToString(" ") { it.label }, "box" to
            originalBox(listOf(box.left / width, box.top / height, box.right / width, box.bottom / height).map { it.coerceIn(0.0, 1.0) }))
    }
}
