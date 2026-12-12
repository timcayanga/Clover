package ph.clover.localai

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Rect
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognizer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import java.io.File
import kotlin.math.ceil
import kotlin.math.floor

internal suspend fun receiptPieceRows(file: File, lines: List<Map<String,Any>>, width: Int,
                                     height: Int, reader: TextRecognizer): List<String> {
    data class Line(val text: String, val box: List<Double>)
    val cells = lines.mapNotNull { row ->
        val box = (row["box"] as? List<*>)?.mapNotNull { (it as? Number)?.toDouble() }
        if (box?.size == 4) Line(row["text"].toString(), box) else null
    }
    val start = cells.singleOrNull { it.text.startsWith("Transaction Number",ignoreCase=true) } ?: return emptyList()
    val end = cells.singleOrNull { it.text.startsWith("Items Purchased",ignoreCase=true) } ?: return emptyList()
    val body = cells.filter { it.box[1] > start.box[1] && it.box[1] < end.box[1] }
    if (body.size !in 6..180 || end.box[1] - start.box[1] !in .06.. .60) return emptyList()
    val rect = Rect(floor((body.minOf { it.box[0] }-.02)*width).toInt().coerceAtLeast(0),
        floor(start.box[1]*height).toInt().coerceAtLeast(0),
        ceil((body.maxOf { it.box[2] }+.02)*width).toInt().coerceAtMost(width),
        ceil((end.box[3]+.005)*height).toInt().coerceAtMost(height))
    if (rect.isEmpty || rect.width().toLong()*rect.height() >= width.toLong()*height*.55) return emptyList()
    return try {
        var sample = 1
        while (rect.width().toLong()*rect.height()/sample/sample > 2400000) sample *= 2
        @Suppress("DEPRECATION")
        val decoder = BitmapRegionDecoder.newInstance(file.path, false) ?: return emptyList()
        val decoded = try { decoder.decodeRegion(rect, BitmapFactory.Options().apply { inSampleSize=sample; inMutable=true }) }
            finally { decoder.recycle() }
        if (decoded == null) return emptyList()
        val bitmap = if (decoded.isMutable) decoded else try {
            decoded.copy(Bitmap.Config.ARGB_8888,true) ?: return emptyList()
        } finally { decoded.recycle() }
        try {
            enhanceStripPrint(bitmap)
            val result = reader.process(InputImage.fromBitmap(bitmap,0)).await()
            receiptWordRows(result.textBlocks.flatMap { it.lines },bitmap.width.toDouble(),bitmap.height.toDouble())
                .map { it["text"].toString() }.takeIf { it.size <= 160 } ?: emptyList()
        } finally { bitmap.recycle() }
    } catch (e: CancellationException) { throw e }
      catch (_: Exception) { emptyList() }
}

// Use the same bounded bitmap for a single grayscale, contrast-adjusted read.
// A three-row window avoids allocating another full camera-sized bitmap.
private fun enhanceStripPrint(bitmap: Bitmap) {
    if (!bitmap.isMutable || bitmap.width < 3 || bitmap.height < 3) return
    val w = bitmap.width
    val h = bitmap.height
    val hist = IntArray(256)
    fun gray(px:Int) = (Color.red(px)*77 + Color.green(px)*150 + Color.blue(px)*29) ushr 8
    val buf = IntArray(w)
    for (y in 0 until h step 8) {
        bitmap.getPixels(buf,0,w,0,y,w,1)
        for (x in 0 until w step 4) hist[gray(buf[x])]++
    }
    val trim = hist.sum()/200
    var lo = 0; var hi = 255; var seen = 0
    while (lo < 254 && seen+hist[lo] <= trim) seen += hist[lo++]
    seen = 0
    while (hi > lo && seen+hist[hi] <= trim) seen += hist[hi--]
    if (hi - lo < 32) return
    val lut = IntArray(256) { ((it-lo)*255/(hi-lo)).coerceIn(0,255) }
    fun row(y:Int, dest:IntArray) {
        bitmap.getPixels(dest,0,w,0,y,w,1)
        for (i in dest.indices) dest[i] = lut[gray(dest[i])]
    }
    var prev = IntArray(w); var current = IntArray(w); var next = IntArray(w)
    row(0,current); current.copyInto(prev)
    for (y in 0 until h) {
        if (y+1 < h) row(y+1,next) else current.copyInto(next)
        for (x in 0 until w) {
            val left = current[maxOf(x-1,0)]
            val right = current[minOf(x+1,w-1)]
            val v = (current[x] + (4*current[x]-left-right-prev[x]-next[x])/4).coerceIn(0,255)
            buf[x] = Color.rgb(v,v,v)
        }
        bitmap.setPixels(buf,0,w,0,y,w,1)
        val swap = prev; prev=current; current=next; next=swap
    }
}
