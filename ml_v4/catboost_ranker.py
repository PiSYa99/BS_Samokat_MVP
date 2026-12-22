"""Portable (stdlib-only) inference for the CatBoost basket ranking experiment."""
from __future__ import annotations

import json
import math
import struct
from collections import defaultdict
from pathlib import Path
from statistics import mean, pstdev

from basket import BasketEngine, FEATURES, EMPTY
from upgrade import EnhancedEngine

EXTRA = ("count_7d", "count_30d", "count_90d", "decayed_count_14d",
         "decayed_count_45d", "same_weekday_share", "clock_similarity",
         "group_count_30d", "group_decayed_count_45d", "group_same_weekday_share",
         "group_clock_similarity", "weekday_sin", "weekday_cos", "hour_sin",
         "hour_cos", "known_sku")
SKU_FEATURES = (*FEATURES, *EXTRA)
GROUP_FEATURES = ("candidate_count", "known_sku_count", "group_count", "group_age",
                  "sku_total_count", "max_frequency", "category_share",
                  "max_count_30d", "max_decayed_count_45d", "group_count_30d",
                  "group_decayed_count_45d", "group_same_weekday_share",
                  "group_clock_similarity", "min_price", "max_popularity",
                  "orders_in_history", "days_since_order", "weekday_sin", "weekday_cos",
                  "hour_sin", "hour_cos", "pair_affinity")


def product_key(p):
    return ("group", p.group) if p.group else ("sku", p.id)


def _events(history, at, catalog):
    sku, group = defaultdict(list), defaultdict(list)
    for order in history.recent_orders:
        local = order.at.astimezone(at.tzinfo)
        days = max(0, (at - order.at).total_seconds() / 86400)
        minute = local.hour * 60 + local.minute
        distance = abs((minute - at.hour * 60 - at.minute + 720) % 1440 - 720)
        row = (days, float(local.weekday() == at.weekday()), max(0, 1 - distance / 120))
        for sid in order.items:
            sku[sid].append(row)
        for key in {product_key(catalog[sid]) for sid in order.items}:
            group[key].append(row)
    def summary(rows):
        n = len(rows)
        return (sum(t[0] <= 7 for t in rows), sum(t[0] <= 30 for t in rows),
                sum(t[0] <= 90 for t in rows),
                sum(2 ** (-t[0] / 14) for t in rows), sum(2 ** (-t[0] / 45) for t in rows),
                sum(t[1] for t in rows) / max(1, n), sum(t[2] for t in rows) / max(1, n))
    return {k: summary(v) for k,v in sku.items()}, {k: summary(v) for k,v in group.items()}


def feature_rows(base, history, at, products):
    sku, groups = _events(history, at, base.catalog)
    zero = (0,) * 7
    day = 2 * math.pi * at.weekday() / 7
    hour = 2 * math.pi * (at.hour + at.minute / 60) / 24
    clock = (math.sin(day), math.cos(day), math.sin(hour), math.cos(hour))
    base_rows = BasketEngine.features(base, history, at, products)
    rows, buckets = [], defaultdict(list)
    for p, original in zip(products, base_rows):
        k = product_key(p)
        ss, gs = sku.get(p.id, zero), groups.get(k, zero)
        rows.append((*original, *ss, gs[1], gs[4], gs[5], gs[6], *clock,
                     float(p.id in history.sku)))
        buckets[k].append((p, original, ss, gs))
    keys, group_rows = [], []
    for k, members in sorted(buckets.items()):
        p, first, _, gs = members[0]
        purchase = history.groups.get(p.group, EMPTY) if p.group else history.sku.get(p.id, EMPTY)
        group_rows.append((len(members), sum(x.id in history.sku for x,_,_,_ in members),
                           purchase.count, purchase.age_days(at) if purchase.count else math.nan,
                           sum(r[0] for _,r,_,_ in members), max(r[1] for _,r,_,_ in members),
                           first[9], max(s[1] for _,_,s,_ in members), max(s[4] for _,_,s,_ in members),
                           gs[1], gs[4], gs[5], gs[6], min(x.price for x,_,_,_ in members),
                           max(r[10] for _,r,_,_ in members), first[14], first[15], *clock,
                           max(r[16] for _,r,_,_ in members)))
        keys.append(k)
    return rows, keys, group_rows


class PortableRanker:
    """Symmetric, numeric CatBoost trees, exported from CatBoost JSON."""
    def __init__(self, data):
        self.features = tuple(data["features"])
        self.trees = [(tuple((int(i), float(b), bool(n)) for i,b,n in t["splits"]),
                       tuple(t["leaves"])) for t in data["trees"]]
        self.scale, self.bias = data["scale"], data["bias"]

    def scores(self, rows):
        result = []
        for raw in rows:
            if len(raw) != len(self.features):
                raise ValueError("CatBoost feature schema mismatch")
            row = tuple(struct.unpack("f", struct.pack("f", float(x)))[0] for x in raw)
            total = 0.0
            for splits, leaves in self.trees:
                leaf = 0
                for bit,(i,b,n) in enumerate(splits):
                    v = row[i]
                    if (n if math.isnan(v) else v > b):
                        leaf |= 1 << bit
                total += leaves[leaf]
            result.append(self.scale * total + self.bias)
        return result


def normalized(values):
    if not values:
        return []
    avg, sd = mean(values), pstdev(values)
    return [max(-3, min(3, (v-avg) / max(sd, 1e-8))) for v in values]


class CatBoostEngine(EnhancedEngine):
    def __init__(self, base, artifact):
        super().__init__(base.catalog, base.prior, base.ranker, base.embedding_neighbors,
                         base.group_ranker, base.target_model, base.settings.copy(), base.legacy_ranker)
        self.sku_model = PortableRanker(artifact["sku"])
        self.group_model = PortableRanker(artifact["group"])
        if self.sku_model.features != SKU_FEATURES or self.group_model.features != GROUP_FEATURES:
            raise ValueError("Incompatible CatBoost feature names")
        self.group_weight = float(artifact["group_weight"])
        self.score_scale = float(artifact["score_scale"])
        self.settings["pair_weight"] = float(artifact.get("pair_weight", 0))
        self.legacy_blend = float(artifact.get("legacy_blend", 0))
        self.frequency_blend = float(artifact.get("frequency_blend", 0))

    def ranked(self, history, at, allowed=None, unavailable=()):
        blocked = set(unavailable)
        if allowed is not None or blocked:
            allowed = set(self.catalog if allowed is None else allowed) - blocked
        products = sorted(self.candidates(history, at, allowed), key=lambda p:p.id)
        if not products:
            return []
        rows, keys, group_rows = feature_rows(self, history, at, products)
        sku_scores = normalized(self.sku_model.scores(rows)) if self.frequency_blend < 1 else [0.] * len(rows)
        group_scores = dict(zip(keys, normalized(self.group_model.scores(group_rows))))
        # Distinct candidate group and SKU regression scores have different scales.
        # Standardize within the query before a validation-selected mixture.
        legacy = normalized(self.legacy_ranker.scores(BasketEngine.features(self, history, at, products))) if self.legacy_blend else [0]*len(products)
        frequencies = normalized([math.log1p(history.sku.get(p.id, EMPTY).count)
                                  for p in products])
        w, blend, f = self.group_weight, self.legacy_blend, self.frequency_blend
        return sorted(((p, self.score_scale * ((1-blend)*((1-w)*((1-f)*s+f*fr) + w*group_scores[product_key(p)])+blend*l))
                       for p,s,l,fr in zip(products, sku_scores, legacy, frequencies)), key=lambda t: (-t[1], t[0].id))


def load_catboost(base, path):
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    if raw.get("schema") != 1:
        raise ValueError("Unknown CatBoost model schema")
    return CatBoostEngine(base, raw)
