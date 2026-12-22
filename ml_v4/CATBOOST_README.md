# CatBoost basket predictor (ML update)

This update changes only the files under `ml_v4/`. The shop API and UI are unchanged.
The existing `model.json` remains intact as a fallback.

## Activation and rollback
On normal startup `basket.load_engine` will load the new `catboost-model.json`
if it is beside `model.json`. If the file is absent, the old engine is loaded.
To roll back, rename `catboost-model.json` and restart the application.
For the static browser deployment, run the existing `python3 build_pages.py`
from the project root to rebuild only the package of Python sources/models.
The delivered files themselves don't modify the browser bundle or frontend.

## Model
Group CatBoostRanker (66 depth <= 5 symmetric trees, YetiRank, 22 feature values)
predicts group relevance. A separate 36-tree SKU CatBoostRanker with 33 features
was also trained and exported. On validation, 100% frequency within the SKU
component performed better, so the SKU tree contribution is zero by default.
The deployed score uses 75% standardized Group CatBoost and 25% standardized
log-frequency, scaled by 5. The old ranker contributes zero.
The existing quantity, periodicity, price policy and candidate generator remain.
Compatibility weights were evaluated on validation; zero was retained.
No CatBoost, numpy, pandas or other third-party library is needed at inference time.
The training script checks portable inference against native CatBoost predictions.

## Train / evaluate
Run from the root of the original project:

```sh
python3 -m venv .venv-ml
source .venv-ml/bin/activate
python -m pip install -r ml_v4/requirements-training.txt
PYTHONHASHSEED=0 python ml_v4/train_catboost.py
python -m unittest discover -s ml_v4 -q
```

By default training uses the synthetic demo generator, independent calendar-year
sequences for the same three predefined profiles (2019–2024 training, 2025/2026
validation, simulated 2028 test; 2027 was used diagnostically). 2029 is an
additional simulated test. The additional conditional SKU experiment was rejected
based on validation before choosing the delivered model. Results are in
`catboost-evaluation.json`. Running the trainer regenerates the core report
and model, but doesn't repeat the separately recorded rejected experiment or
additional 2029 evaluation.

For real anonymized orders, pass `--orders orders.json`. The file is a list of
objects with `user_id`, `order_id`, timezone-aware ISO `ordered_at`,
`items` (SKU -> positive integer packs) and `total_rub` (integer).
The trainer performs a common chronological split across users. For a genuine
production benchmark, also rebuild the existing global prior from the training
period only, verify all catalog prices/stock at prediction time, and evaluate
on independent clients. The origin of the existing prior is unknown.
Future dates in demo data are synthetic, not actual purchases.

## Limitations
Group F1 improves across the evaluated synthetic years, but SKU F1 does not
improve consistently. The simple purchase-frequency baseline remains strong.
There are only three synthetic user profiles, and the known next order time is
used for evaluation. This does not establish real-world model quality or sales
uplift. The 25% spend uplift and other business policy settings were not changed.
The ranking scores are not calibrated probabilities.
