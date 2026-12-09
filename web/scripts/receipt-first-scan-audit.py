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
    matched = {}

    def assign(i, visited):
        for j, item in enumerate(got):
            if j in visited or item not in options[i]:
                continue
            visited.add(j)
            if j not in matched or assign(matched[j], visited):
                matched[j] = i
                return True
        return False

    if len(got) != len(options) or not all(assign(i, set()) for i in range(len(options))):
        bad.append("lines")
    return bad


def valid_time(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def audit(refs, attempts):
    seen = {}
    repeats = 0
    hashes = [r["sha256"] for r in refs.values()]
    if not refs or len(set(hashes)) != len(hashes):
        raise ValueError("Expected unique reference images")
    for x in attempts:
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
    return dict(routes=routes, correct_fields_lost_on_save=lost,
                timing={k:timing(v) for k,v in stages.items()}, images=len(refs), repeats_ignored=repeats, counts=counts, mismatches=failures,
                completed_p95_ms=times[math.ceil(.95*len(times))-1] if times else None,
                passed=counts["both_correct_under_10s"]*100 >= 95*len(refs) and counts["under_10s"] == len(refs))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("logs", nargs="+", type=Path)
    args = parser.parse_args()
    data = args.manifest.read_bytes()
    if hashlib.sha256(data).hexdigest() != args.sha256:
        parser.error("Reference manifest changed")
    def records():
        for path in args.logs:
            with path.open() as stream:
                for line in stream:
                    yield json.loads(line)
    result = audit(json.loads(data), records())
    print(json.dumps(dict(manifest_sha256=args.sha256, **result), indent=2))
    raise SystemExit(0 if result["passed"] else 1)
