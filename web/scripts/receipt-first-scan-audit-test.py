import runpy
import unittest
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).with_name("receipt-first-scan-audit.py")))["audit"]
ref = dict(sha256="a"*64, merchant="Cafe", date="2026-01-01", currency="PHP",
           cents=600, items=[["Tea|Milk",300],["Tea",300]])
items = [["Tea",3],["Milk",3]]
first = dict(title="Cafe",date=ref["date"],currency="PHP",total=6,
             items=[dict(description=n,amount=a) for n,a in items])
ok = dict(n="a",firstAt=100,firstFields=first,
          reload=[9999,"Cafe",ref["date"],"PHP",6,None,items])


class Audit(unittest.TestCase):
    def test_optical_row_evidence(self):
        rows = [{"text": "Steak $3.00"}, {"text": "Milk $3.00"}, {"text": "Tea $3.00"}]
        read = dict(ok, evidence={"primary": {"wordRows": rows}})
        result = audit({"a": ref}, [read])
        self.assertEqual(result["optical_row_evidence"]["reference_items_with_label_and_price_together"], 2)
        # An embedded substring or a matching amount on the next row is insufficient.
        rows[:] = [{"text": "Milk $3.00"}, {"text":"Steak $3.00"}, {"text":"Tea"}, {"text":"$3.00"}]
        result = audit({"a": ref}, [read])
        self.assertEqual(result["optical_row_evidence"]["reference_items_with_label_and_price_together"], 1)
        self.assertTrue(result["passed"])

    def test_running_phone_bundle(self):
        expected = "f"*64
        stamped = dict(ok, parserSha256=expected)
        self.assertTrue(audit({"a":ref},[stamped],expected)["passed"])
        for bad in [ok, dict(stamped, parserSha256="a"*64)]:
            with self.assertRaisesRegex(ValueError, "parser bundle"):
                audit({"a":ref},[bad,stamped],expected)

    def test_frozen(self):
        self.assertTrue(audit({"a":ref},[ok])["passed"])
        held = dict(ok,reload=None,block="review")
        result = audit({"a":ref,"b":dict(ref,sha256="b"*64)},[held,ok])
        self.assertFalse(result["passed"])
        self.assertEqual(result["counts"]["held"],1)
        self.assertEqual(result["counts"]["untested"],1)
        self.assertEqual(result["repeats_ignored"],1)

    def test_stage_loss(self):
        row = dict(ok, previewAt=800, reload=ok["reload"][:6]+[items[:1]],
                   steps=[[0,0,0,"receipt_device;desc=server, receipt_ocr;dur=47.5"]])
        result = audit({"a":ref}, [row,ok])
        self.assertEqual(result["routes"], {"server":1})
        self.assertEqual(result["timing"]["receipt_ocr"]["p95_ms"],47.5)
        self.assertEqual(result["timing"]["previewAt"]["observed"],1)
        self.assertEqual(result["correct_fields_lost_on_save"], {"lines":1})
        self.assertFalse(result["passed"])

    def test_review_and_regression_are_distinct_failures(self):
        held = audit({"a":ref}, [dict(ok, reload=None, block="review")])
        changed = audit({"a":ref}, [dict(ok, reload=ok["reload"][:6]+[items[:1]])])
        self.assertEqual(held["counts"]["correct_first_without_save"], 1)
        self.assertEqual(changed["counts"]["correct_first_changed_on_save"], 1)
        self.assertFalse(held["passed"] or changed["passed"])

    def test_boundary_and_lines(self):
        for ms in (10000,-1,None,"900",float("nan")):
            self.assertFalse(audit({"a":ref},[dict(ok,reload=[ms,*ok["reload"][1:]])])["passed"])
        for rows in (items[:1],items*2,[items[1]]*2):
            self.assertFalse(audit({"a":ref},[dict(ok,reload=ok["reload"][:6]+[rows])])["passed"])
        with self.assertRaises(ValueError):
            audit({"a":ref},[dict(ok,evidence={"sha256":"wrong"})])


if __name__ == "__main__":
    unittest.main()
