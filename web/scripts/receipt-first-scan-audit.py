"""Score the first observed phone attempt for each preselected image.

Supply an independently pinned manifest digest and chronological NDJSON logs.
Use a separate manifest for held-out images. This cannot establish that a
receipt was unseen before the logs began. Output contains aggregate counts only.
"""
import argparse
import collections
import hashlib
import json
import math
import re
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path


def norm(value):
    return "".join(c for c in unicodedata.normalize("NFC", value or "").lower() if c.isalnum())


def label(value):
    key = norm(re.sub(r"^1\s+(?:×\s*)?", "", value.strip()))
    if re.fullmatch(r"(?:salestax|tax|taxtotal|totaltaxes|totaltax|tax1|gst|hst)(?:tx|\d+)?", key):
        return "tax"
    if re.fullmatch(r"(?:optional)?(?:servicecharge|svcchg|svcc|servcharge)\d*", key):
        return "fee"
    return key


def cents(value):
    try:
        result = Decimal(str(value)) * 100
        return int(result) if result.is_finite() and result == result.to_integral_value() else None
    except (InvalidOperation, ValueError):
        return None


def differences(ref, fields):
    bad = []
    if not fields:
        return ["missing"]
    merchant, date, currency, total, items = fields
    if not norm(merchant) or norm(merchant) not in map(norm, ref["merchant"].split("|")):
        bad.append("merchant")
    if (date or "")[:10] != ref["date"]:
        bad.append("date")
    if currency != ref["currency"]:
        bad.append("currency")
    if cents(total) != ref["cents"]:
        bad.append("total")
    # Match one occurrence per charge. Augment earlier matches when a label
    # alias would otherwise consume the sole match for a more specific row.
    got = [(label(name), cents(price)) for name, price in items]
    options = [{(label(alias), price) for alias in names.split("|")} for names, price in ref["items"]]
    edges = [[j for j, item in enumerate(got) if item in allowed] for allowed in options]
    if len(got) != len(options) or distinct_matches(edges) != len(options):
        bad.append("lines")
    return bad


def distinct_matches(edges):
    """Return the number of references supported by distinct observations."""
    owners = {}

    def assign(i, visited):
        for j in edges[i]:
            if j in visited:
                continue
            visited.add(j)
            if j not in owners or assign(owners[j], visited):
                owners[j] = i
                return True
        return False

    return sum(assign(i, set()) for i in range(len(edges)))


def optical_pairs(reference_items, rows):
    """Diagnostic only. Co-location does not establish the role of a price."""
    observations = []
    for row in rows:
        text = unicodedata.normalize("NFKC", row["text"]).casefold()
        prices = {int(a + b) for a, b in re.findall(r"(?<!\d)(\d{1,7})[.,] *(\d\d)(?!\d)", text)}
        # Keep token boundaries so that Tea cannot match Steak.
        words = " " + " ".join(re.findall(r"[^\W_]+", text)) + " "
        observations.append((words, prices))
    edges = []
    for names, price in reference_items:
        aliases = [" ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", a).casefold()))
                   for a in names.split("|")]
        edges.append([j for j, (text, prices) in enumerate(observations)
                      if price in prices and any(a and " " + a + " " in text for a in aliases)])
    return distinct_matches(edges)


def valid_time(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def audit(refs, attempts, parser_sha256=None):
    if parser_sha256 is not None and not re.fullmatch(r"[0-9a-f]{64}", parser_sha256):
        raise ValueError("Expected a SHA-256 for the bundled parser")
    seen = {}
    repeats = 0
    hashes = [r["sha256"] for r in refs.values()]
    if not refs or len(set(hashes)) != len(hashes):
        raise ValueError("Expected unique reference images")
    for x in attempts:
        if parser_sha256 is not None and x.get("parserSha256") != parser_sha256:
            raise ValueError("Phone result came from an unknown or unexpected parser bundle")
        n = x["n"]
        if n not in refs:
            raise ValueError("Unexpected receipt outside the frozen manifest")
        digest = (x.get("evidence") or {}).get("sha256")
        if digest and digest != refs[n]["sha256"]:
            raise ValueError("Image digest mismatch")
        if n in seen:
            repeats += 1
        else:
            seen[n] = x
    counts = collections.Counter()
    failures = {"first": collections.Counter(), "saved": collections.Counter()}
    times = []
    routes = collections.Counter()
    lost = collections.Counter()
    stages = collections.defaultdict(list)
    row_evidence = collections.Counter()
    for n, ref in refs.items():
        x = seen.get(n, {})
        f = x.get("firstFields")
        z = x.get("reload")
        first = differences(ref, f and (f.get("title"), f.get("date"), f.get("currency"), f.get("total"),
            [(i.get("description") or "", i.get("amount")) for i in f.get("items", [])]))
        # Presence is only an upper bound on usable evidence. A number
        # elsewhere on a receipt can coincide with a missing item price.
        primary = (x.get("evidence") or {}).get("primary") or {}
        boxes = primary.get("opticalLines") or []
        word_rows = primary.get("wordRows")
        if word_rows:
            row_evidence["images_with_word_rows"] += 1
            row_evidence["reference_items"] += len(ref["items"])
            row_evidence["reference_items_with_label_and_price_together"] += optical_pairs(ref["items"], word_rows)
        if boxes:
            counts["with_boxes"] += 1
            text = "\n".join(b["text"] for b in boxes)
            prices = collections.Counter(int(a+b) for a,b in
                re.findall(r"(?<!\d)(\d{1,7})[.,] *(\d\d)(?!\d)", text))
            expected = collections.Counter(price for _,price in ref["items"])
            counts["total_seen_in_boxes"] += ref["cents"] in prices
            if expected and not (expected - prices):
                counts["all_prices_seen_in_boxes"] += 1
                if not f or collections.Counter(cents(i.get("amount")) for i in f.get("items", [])) != expected:
                    counts["prices_seen_but_first_list_differs"] += 1
        saved = differences(ref, z and (*z[1:5], z[6]))
        if f and z:
            lost.update(set(saved) - set(first))
        for field in ("firstAt", "previewAt"):
            if valid_time(x.get(field)):
                stages[field].append(x[field])
        for step in x.get("steps", []):
            if len(step) < 4 or not isinstance(step[3], str):
                continue
            header = step[3]
            # Only report known route names. Never output arbitrary headers.
            route = re.search(r"receipt_device;desc=([a-z_]+)", header)
            if not route:
                continue
            name = route[1]
            routes[name if name in {"checked_visual","server","accepted","partial_review","rotated_review","items_review"} else "other"] += 1
            for metric in ("receipt_ocr", "receipt_backup"):
                match = re.search(metric + r";dur=(\d+(?:\.\d+)?)", header)
                if match:
                    stages[metric].append(float(match[1]))
            break
        failures["first"].update(first)
        failures["saved"].update(saved)
        counts["first_correct"] += not first
        counts["saved_correct"] += not saved
        counts["correct_first_lost"] += int(not first and bool(saved))
        if not first and not z:
            counts["correct_first_without_save"] += 1
        elif not first and saved:
            counts["correct_first_changed_on_save"] += 1
        if n not in seen:
            counts["untested"] += 1
        elif not z:
            counts["held" if x.get("block") else "unsaved"] += 1
        elif not valid_time(z[0]) or not valid_time(x.get("firstAt")) or z[0] < x["firstAt"]:
            counts["invalid_clock"] += 1
        else:
            times.append(z[0])
            counts["under_10s" if z[0] < 10000 else "late"] += 1
            counts["saved_correct_under_10s"] += int(not saved and z[0] < 10000)
            counts["both_correct_under_10s"] += int(not first and not saved and z[0] < 10000)
    times.sort()
    def timing(values):
        ordered = sorted(values)
        return dict(observed=len(ordered), p50_ms=ordered[math.ceil(.5*len(ordered))-1],
                    p95_ms=ordered[math.ceil(.95*len(ordered))-1], maximum_ms=ordered[-1])
    if times:
        stages["readback"] = times
    return dict(routes=routes, correct_fields_lost_on_save=lost, optical_row_evidence=row_evidence,
                timing={k:timing(v) for k,v in stages.items()}, images=len(refs), repeats_ignored=repeats, counts=counts, mismatches=failures,
                completed_p95_ms=times[math.ceil(.95*len(times))-1] if times else None,
                passed=counts["both_correct_under_10s"]*100 >= 95*len(refs) and counts["under_10s"] == len(refs))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("logs", nargs="+", type=Path)
    parser.add_argument("--parser-sha256", help="Require the running phone bundle to report this parser source digest")
    args = parser.parse_args()
    data = args.manifest.read_bytes()
    if hashlib.sha256(data).hexdigest() != args.sha256:
        parser.error("Reference manifest changed")
    def records():
        for path in args.logs:
            with path.open() as stream:
                for line in stream:
                    yield json.loads(line)
    result = audit(json.loads(data), records(), args.parser_sha256)
    print(json.dumps(dict(manifest_sha256=args.sha256, parser_sha256=args.parser_sha256, **result), indent=2))
    raise SystemExit(0 if result["passed"] else 1)
