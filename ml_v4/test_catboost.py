"""These tests run without CatBoost or other third-party runtime dependencies."""
import json
import math
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from basket import History, Order, read_dataset, load_engine
from catboost_ranker import PortableRanker, CatBoostEngine, feature_rows, SKU_FEATURES, GROUP_FEATURES
from adapter_example import build_engine

ROOT = Path(__file__).resolve().parent


class PortableTests(unittest.TestCase):
    def test_numeric_tree_and_missing(self):
        r=PortableRanker({"features":["a","b"],"scale":2,"bias":1,
                          "trees":[{"splits":[[0,2,False],[1,1,True]],"leaves":[0,1,2,3]}]})
        self.assertEqual(r.scores([[1,0],[3,0],[1,2],[3,math.nan],[math.nan,0]]),[1,3,5,7,1])
        with self.assertRaises(ValueError):r.scores([[1]])

    def test_artifact_and_inference_contract(self):
        catalog,_=read_dataset(ROOT/"catalog.zip",include_orders=False)
        engine=build_engine(ROOT,catalog)
        self.assertIsInstance(engine.base,CatBoostEngine)
        history=History()
        at=datetime(2026,12,22,12,tzinfo=timezone.utc)
        skus=list(catalog)[:8]
        for i in range(5):
            items={s:1 for s in skus[i:i+3]}
            history.add(Order(str(i),"test",at-timedelta(days=5-i),items,
                              sum(catalog[s].price for s in items)),catalog)
        candidates=engine.base.candidates(history,at)
        rows,keys,grows=feature_rows(engine.base,history,at,candidates)
        self.assertTrue(all(len(x)==len(SKU_FEATURES) for x in rows))
        self.assertTrue(all(len(x)==len(GROUP_FEATURES) for x in grows))
        ranked=engine.base.ranked(history,at)
        self.assertEqual(len(ranked),len(candidates))
        self.assertTrue(all(math.isfinite(score) for _,score in ranked))
        p=engine.predict(history,at)
        self.assertTrue(p["items"])
        seen={x["product_id"] for x in p["items"]}
        second=engine.predict(history,at,seen=seen)
        self.assertFalse(seen & {x["product_id"] for x in second["items"]})
        self.assertEqual(p["total_rub"],sum(x["line_total_rub"] for x in p["items"]))
        self.assertTrue(all(x["quantity"]>=1 for x in p["items"]))
        self.assertEqual(engine.predict(history,at,allowed=set())["items"],[])
        self.assertLessEqual(engine.predict(history,at,budget=150)["total_rub"],150)

    def test_validation_metadata(self):
        data=json.loads((ROOT/"catboost-model.json").read_text())
        self.assertEqual(data["schema"],1)
        self.assertTrue(data["sku"]["trees"])
        self.assertTrue(data["group"]["trees"])


if __name__=="__main__":unittest.main()
