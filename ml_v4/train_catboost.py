"""Reproducible offline training. Run from repository root: python ml_v4/train_catboost.py.

Default data is synthetic demo_history; production evaluation requires real chronological
orders. An optional --orders file is a JSON list of user_id, order_id, ordered_at,
items and total_rub (all SKUs must be in the model catalog).
"""
from __future__ import annotations
import argparse
import json
import math
import sys
import tempfile
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from statistics import mean
from zoneinfo import ZoneInfo
import numpy as np
from catboost import CatBoostRanker, Pool, __version__ as catboost_version

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import store
from demo_history import annual_orders
from basket import History, Order
from upgrade import load_upgrade
from catboost_ranker import (CatBoostEngine, PortableRanker, SKU_FEATURES, GROUP_FEATURES,
                             feature_rows, product_key, normalized)
from personalization import load_personalized

ZONE = ZoneInfo("Europe/Moscow")


def original_base():
    return load_upgrade(store.CATALOG, json.loads((store.MODEL/"model.json").read_text()))


def demo(year):
    at = datetime(year,12,22,15,tzinfo=ZONE)
    return [[Order(f"{year}-{uid}-{i}",uid,t.astimezone(ZONE),items,store.total(items))
             for i,(t,items) in enumerate(annual_orders(uid,at,store.PRODUCTS,store.CATALOG))]
            for uid in ("katya","ev","dima")]


def external(path):
    users = defaultdict(list)
    for r in json.loads(path.read_text()):
        items = r["items"]
        if not items or set(items)-store.CATALOG.keys() or any(type(q) is not int or q<1 for q in items.values()):
            raise ValueError(f"Invalid order {r['order_id']}")
        t=datetime.fromisoformat(r["ordered_at"])
        if t.utcoffset() is None: raise ValueError("Timezone required")
        users[r["user_id"]].append(Order(r["order_id"],r["user_id"],t.astimezone(ZONE),items,r["total_rub"]))
    return [sorted(xs,key=lambda o:(o.at,o.id)) for xs in users.values()]


def examples(base, sequences, part, external_mode=False):
    for orders in sequences:
        n=len(orders)
        if external_mode:
            cut1,cut2=external_mode
            start=3
            # One global chronological cutoff for all users, not per-user
            # cutoffs that could leak future population behaviour into training.
            stop=n
        else:
            start,stop=(max(3,int(n*.3)),n) if part=="train" else (int(n*.7),n)
        h=History()
        for i,o in enumerate(orders[:stop]):
            eligible=(not external_mode or
                      (part=="train" and o.at<cut1) or
                      (part=="val" and cut1<=o.at<cut2) or
                      (part=="test" and o.at>=cut2))
            if eligible and i>=start and h.orders and o.at>h.last.at:
                products=sorted(base.candidates(h,o.at),key=lambda p:p.id)
                if products:
                    rows,keys,grows=feature_rows(base,h,o.at,products)
                    truth=set(o.items); gt={product_key(base.catalog[x]) for x in truth}
                    yield dict(rows=rows,keys=keys,grows=grows,ids=[p.id for p in products],
                               labels=[int(p.id in truth) for p in products],
                               glabels=[int(k in gt) for k in keys],truth=truth,gt=gt,
                               k=max(1,int(h.total_positions/h.orders+.5)),history=h,at=o.at,
                               legacy=base.ranked(h,o.at))
            if h.last is None or o.at>h.last.at: h.add(o,base.catalog)


def collect(base, sequences, part, ext):
    # Store immutable features, not mutable History objects.
    result=[]
    for d in examples(base,sequences,part,ext):
        d.pop("history");d.pop("at")
        result.append(d)
    return result


def make_pool(data, group):
    rows, labels, gids=[],[],[]
    for i,d in enumerate(data):
        x,y=(d["grows"],d["glabels"]) if group else (d["rows"],d["labels"])
        if len(set(y))<2: continue
        rows.extend(x);labels.extend(y);gids.extend([i]*len(y))
    if not rows: raise ValueError("No mixed-label training queries")
    return Pool(np.asarray(rows,dtype=np.float32),label=labels,group_id=gids,
                feature_names=list(GROUP_FEATURES if group else SKU_FEATURES))


def fit(train,val,group,args):
    model=CatBoostRanker(iterations=args.iterations,depth=args.depth,learning_rate=.07,
                        loss_function="YetiRank",eval_metric="NDCG:top=5",
                        random_seed=42,thread_count=args.threads,allow_writing_files=False,
                        nan_mode="Min",verbose=False)
    model.fit(make_pool(train,group),eval_set=make_pool(val,group),
              use_best_model=True,early_stopping_rounds=30)
    return model


def export(model,features):
    with tempfile.TemporaryDirectory() as d:
        path=Path(d)/"native.json"
        model.save_model(str(path),format="json")
        raw=json.loads(path.read_text())
    floats={f["feature_index"]: f for f in raw["features_info"]["float_features"]}
    trees=[]
    for tree in raw["oblivious_trees"]:
        splits=[]
        for split in tree.get("splits") or []:
            if split["split_type"]!="FloatFeature": raise ValueError("Only numeric trees supported")
            idx=split["float_feature_index"]
            f=floats[idx]
            splits.append([f["flat_feature_index"],split["border"],f.get("nan_value_treatment")=="AsTrue"])
        trees.append(dict(splits=splits,leaves=tree["leaf_values"]))
    scale,bias=raw["scale_and_bias"]
    return dict(features=list(features),trees=trees,scale=scale,bias=bias[0])


def f1(pred,truth):
    p,t=set(pred),set(truth)
    return 2*len(p&t)/max(1,len(p)+len(t))


def predict_native(model, data, field):
    lengths=[len(x[field]) for x in data]
    vals=model.predict(np.asarray([r for x in data for r in x[field]],dtype=np.float32))
    result=[];i=0
    for n in lengths:
        result.append(list(vals[i:i+n]));i+=n
    return result


def tune(base,val,smodel,gmodel):
    s=[normalized(x) for x in predict_native(smodel,val,"rows")]
    g=[normalized(x) for x in predict_native(gmodel,val,"grows")]
    possibilities=[]
    for w in (0,.25,.5,.75):
        for freq in (0,.25,.5,.75,1):
            sku,group=[],[]
            for d,ss,gg in zip(val,s,g):
                gs=dict(zip(d["keys"],gg))
                fs=normalized([math.log1p(r[0]) for r in d["rows"]])
                ordered=sorted(zip(d["ids"],ss,fs),key=lambda p:(-((1-w)*((1-freq)*p[1]+freq*p[2])+w*gs[product_key(base.catalog[p[0]])]),p[0]))
                pred=[]; used=set()
                for sid,_,_ in ordered:
                    key=product_key(base.catalog[sid])
                    if key not in used: pred.append(sid);used.add(key)
                    if len(pred)>=d["k"]:break
                sku.append(f1(pred,d["truth"]));group.append(f1(used,d["gt"]))
            possibilities.append(dict(group_weight=w,legacy_blend=0,frequency_blend=freq,sku_f1=mean(sku),group_f1=mean(group)))
    # Shortlist using validation only, then tune the actual assembled basket.
    best=max(possibilities,key=lambda x:(.6*x["sku_f1"]+.4*x["group_f1"],-x["frequency_blend"]))

    return best,possibilities


def personalized_for(base):
    engine=load_personalized(store.CATALOG,store.MODEL/"model.json",store.MODEL/"discovery-model.json",store.MODEL/"personal-policy.json",store.MODEL/"product-semantic-embedding.json")
    engine.base=engine.discovery.base=base
    return engine


def tune_assembly(base,artifact,sequences,ext,ranking_grid):
    """Tune the actual assembly on validation data, not the test years."""
    shortlist=sorted(ranking_grid,key=lambda x:.6*x["sku_f1"]+.4*x["group_f1"],reverse=True)[:4]
    configs=[dict(group_weight=r["group_weight"],frequency_blend=r["frequency_blend"],
                  score_scale=scale,pair_weight=pair)
             for r in shortlist for scale in (2.,5.) for pair in (0,.6)]
    engines=[personalized_for(CatBoostEngine(base,{**artifact,**config})) for config in configs]
    scores=[[] for _ in configs]
    for d in examples(base,sequences,"val",ext):
        for i,engine in enumerate(engines):
            pred={x["product_id"] for x in engine.predict(d["history"],d["at"])["items"]}
            scores[i].append((f1(pred,d["truth"]),f1({product_key(base.catalog[x]) for x in pred},d["gt"])))
    grid=[dict(**config,sku_f1=mean(s[0] for s in rows),group_f1=mean(s[1] for s in rows))
          for config,rows in zip(configs,scores)]
    best=max(grid,key=lambda x:(.6*x["sku_f1"]+.4*x["group_f1"],-x["pair_weight"]))
    return best,grid


def evaluate(base,artifact,sequences,ext):
    # Same policy and same candidate generator for a fair comparison.
    old=personalized_for(base)
    new=personalized_for(CatBoostEngine(base,artifact))
    scores=defaultdict(list)
    for d in examples(base,sequences,"test",ext):
        h,t=d["history"],d["at"]
        freq=sorted(h.sku,key=lambda x:(-h.sku[x].count,h.sku[x].age_days(t),x))[:d["k"]]
        for label,items in (("frequency",freq),
                            ("v4_ranker",[p.id for p,_ in d["legacy"][:d["k"]]]),
                            ("catboost_ranker",[p.id for p,_ in new.base.ranked(h,t)[:d["k"]]]),
                            ("v4_basket",[x["product_id"] for x in old.predict(h,t)["items"]]),
                            ("catboost_basket",[x["product_id"] for x in new.predict(h,t)["items"]])):
            pred=set(items);truth=d["truth"];inter=len(pred&truth)
            scores[label].append((inter/max(1,len(pred)),inter/len(truth),f1(pred,truth),
                                  f1({product_key(base.catalog[x]) for x in pred},d["gt"])))
    return {k:dict(n=len(v),precision=mean(r[0] for r in v),recall=mean(r[1] for r in v),
                   sku_f1=mean(r[2] for r in v),group_f1=mean(r[3] for r in v)) for k,v in scores.items()}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--orders",type=Path)
    parser.add_argument("--iterations",type=int,default=150)
    parser.add_argument("--depth",type=int,default=5)
    parser.add_argument("--threads",type=int,default=4)
    parser.add_argument("--output",type=Path,default=store.MODEL/"catboost-model.json")
    args=parser.parse_args()
    base=original_base()
    ext=False
    if args.orders:
        trainseq=valseq=testseq=external(args.orders)
        times=sorted(o.at for seq in trainseq for o in seq)
        if len(times)<10: raise ValueError("Too few orders for a chronological split")
        ext=(times[int(len(times)*.6)],times[int(len(times)*.8)])
        if ext[0]>=ext[1]: raise ValueError("Chronological cutoffs must be different")
    else:
        trainseq=[seq for year in range(2019,2025) for seq in demo(year)]
        valseq=demo(2025)+demo(2026)
        testseq=demo(2028)
    train=collect(base,trainseq,"train",ext);val=collect(base,valseq,"val",ext)
    print("queries train/validation",len(train),len(val),flush=True)
    sm=fit(train,val,False,args);gm=fit(train,val,True,args)
    sku,group=export(sm,SKU_FEATURES),export(gm,GROUP_FEATURES)
    print("trees",len(sku["trees"]),len(group["trees"]),flush=True)
    # Verify portable inference agrees with native CatBoost before deployment.
    for model,raw,field in [(sm,sku,"rows"),(gm,group,"grows")]:
        rows=[r for d in val[:15] for r in d[field]]
        expected=model.predict(np.asarray(rows,dtype=np.float32))
        actual=PortableRanker(raw).scores(rows)
        np.testing.assert_allclose(actual,expected,rtol=1e-8,atol=1e-8)
    best,grid=tune(base,val,sm,gm);print("validation choice",best,flush=True)
    artifact=dict(schema=1,sku=sku,group=group,group_weight=best["group_weight"],
                  legacy_blend=best["legacy_blend"],frequency_blend=best["frequency_blend"],score_scale=2.0,pair_weight=0,
                  provenance=dict(catboost_version=catboost_version,algorithm="YetiRank",
                                  source="external global chronological split" if ext else "synthetic demo years 2019–2024 train, 2025/2026 validation, 2028 test; 2027 diagnostic",
                                  train_queries=len(train),val_queries=len(val),depth=args.depth,iterations=args.iterations))
    assembly,assembly_grid=tune_assembly(base,artifact,valseq,ext,grid)
    artifact.update({key:assembly[key] for key in ("score_scale","pair_weight","group_weight","frequency_blend")})
    print("assembly validation choice",assembly,flush=True)
    report=dict(provenance=artifact["provenance"],validation=best,validation_grid=grid,
                assembly_validation=assembly,assembly_grid=assembly_grid,
                trees=dict(sku=len(sku["trees"]),group=len(group["trees"])))
    report["test"]=evaluate(base,artifact,testseq,ext)
    if not ext:
        report["diagnostic_2027"]=evaluate(base,artifact,demo(2027),False)
        report["validation_2026"]=evaluate(base,artifact,demo(2026),False)
    print(json.dumps(report["test"],indent=2),flush=True)
    args.output.write_text(json.dumps(artifact,ensure_ascii=False,separators=(",",":"))+"\n")
    args.output.with_name("catboost-evaluation.json").write_text(json.dumps(report,indent=2)+"\n")
    print("Saved",args.output,flush=True)

if __name__=="__main__":main()
