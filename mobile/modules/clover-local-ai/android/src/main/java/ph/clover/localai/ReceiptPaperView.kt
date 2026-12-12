package ph.clover.localai

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Reframe a light, narrow till slip on a darker surface before the single OCR read. */
internal class ReceiptPaperView(val bitmap: Bitmap, private val inverse: Matrix,
                                private val originalWidth: Int, private val originalHeight: Int) {
    private val width = bitmap.width
    private val height = bitmap.height
    fun originalBox(box: List<Double>): List<Double> {
        val r = RectF((box[0] * width).toFloat(), (box[1] * height).toFloat(),
            (box[2] * width).toFloat(), (box[3] * height).toFloat())
        inverse.mapRect(r)
        return listOf(r.left / originalWidth, r.top / originalHeight,
            r.right / originalWidth, r.bottom / originalHeight).map { it.toDouble().coerceIn(0.0, 1.0) }
    }
}

internal fun receiptPaperView(source: Bitmap): ReceiptPaperView? {
    val w = source.width
    val h = source.height
    if (w < 360 || h < w || h > w * 3.5) return null
    val edges = mutableListOf<Triple<Double, Double, Double>>()
    for (row in 2..46) {
        val y = row / 48.0
        var start = -1
        var last = -6
        var bestStart = 0
        var bestEnd = 0
        var wideRuns = 0
        for (x in 0..159) {
            val pixel = source.getPixel(x * w / 160, (y * h).toInt())
            val r = Color.red(pixel)
            val g = Color.green(pixel)
            val b = Color.blue(pixel)
            if (299*r + 587*g + 114*b < 120000 || maxOf(r,g,b) - minOf(r,g,b) > 58) continue
            if (x - last > 5) {
                if (start >= 0 && last - start >= 25) wideRuns++
                start = x
            }
            last = x
            if (x - start > bestEnd - bestStart) { bestStart = start; bestEnd = x }
        }
        if (start >= 0 && last - start >= 25) wideRuns++
        if (wideRuns > 1) continue
        if (bestEnd - bestStart in 32..138)
            edges.add(Triple(y, bestStart / 160.0, (bestEnd + 1) / 160.0))
    }
    if (edges.size < 34) return null
    fun fit(select: (Triple<Double, Double, Double>) -> Double): Pair<Double,Double>? {
        // Median pairwise slopes tolerate labels, dark logos and folded corners.
        val slopes = edges.flatMapIndexed { i, a -> edges.drop(i+1).mapNotNull { b ->
            if (b.first - a.first > .25) (select(b) - select(a)) / (b.first - a.first) else null
        } }.sorted()
        if (slopes.isEmpty()) return null
        val slope = slopes[slopes.size/2]
        val offsets = edges.map { select(it) - it.first * slope }.sorted()
        val intercept = offsets[offsets.size/2]
        val inliers = edges.filter { abs(select(it) - intercept - slope * it.first) <= .035 }
        if (inliers.size < edges.size * .78 || inliers.last().first - inliers.first().first < .74) return null
        return intercept to intercept + slope
    }
    val (lt, lb) = fit { it.second } ?: return null
    val (rt, rb) = fit { it.third } ?: return null
    if (min(rt-lt, rb-lb) < .22 || max(rt-lt, rb-lb) > .84 ||
        min(lt,lb) < -.015 || max(rt,rb) > 1.015 || max(abs(lt-lb),abs(rt-rb)) < .045) return null
    // Include the edge even when the fit was shifted by a shadow.
    val margin = max(.035, (rt-lt + rb-lb) * .035)
    val fraction = ((rt-lt + rb-lb) * .5 + 2*margin)
    val scale = min(2.3, min(1150.0 / (fraction * w), 3400.0 / h))
    val nw = (fraction * w * scale).roundToInt()
    val nh = (h * scale).roundToInt()
    val quad = floatArrayOf(((lt-margin)*w).toFloat(),0f, ((rt+margin)*w).toFloat(),0f,
        ((rb+margin)*w).toFloat(),h.toFloat(), ((lb-margin)*w).toFloat(),h.toFloat())
    val m = Matrix()
    if (!m.setPolyToPoly(quad,0,floatArrayOf(0f,0f,nw.toFloat(),0f,nw.toFloat(),nh.toFloat(),0f,nh.toFloat()),0,4)) return null
    val inv = Matrix()
    if (!m.invert(inv)) return null
    val bitmap = Bitmap.createBitmap(nw,nh,Bitmap.Config.ARGB_8888)
    Canvas(bitmap).apply { drawColor(Color.WHITE); drawBitmap(source,m,Paint(Paint.FILTER_BITMAP_FLAG)) }
    return ReceiptPaperView(bitmap, inv, w, h)
}
