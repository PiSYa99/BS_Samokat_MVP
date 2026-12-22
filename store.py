"""Local shop data and the adapter to the supplied v4 predictor."""
from demo_history import annual_orders

import csv
import hashlib
import io
import json
import os
import sqlite3
import sys
from zoneinfo import ZoneInfo
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
MODEL = ROOT / "ml_v4"
sys.path.insert(0, str(MODEL))
from adapter_example import build_engine, read_dataset
from basket import History, Order

CATALOG, _ = read_dataset(MODEL / "catalog.zip", include_orders=False)
ENGINE = build_engine(MODEL, CATALOG)


def load_products():
    featured = {p["id"]: p for p in json.loads((ROOT / "data/assortment.json").read_text())}
    photos = json.loads((ROOT / "data/catalog-photos.json").read_text())
    labels = {"Хлеб и выпечка": "Выпечка", "Молоко, яйца и сыр": "Молочное",
              "Вода и напитки": "Напитки", "Снеки": "Перекусы"}
    products = {}
    with ZipFile(MODEL / "catalog.zip") as archive, io.TextIOWrapper(
        archive.open("catalog.csv"), encoding="utf-8-sig"
    ) as stream:
        for row in csv.DictReader(stream):
            sku = row["product_id"]
            department = row["product_category"]
            sections = row["site_sections"].split(" | ")
            available = bool(row["price_rub"]) and row["listed_as_orderable"] == "True"
            products[sku] = {
                "id": sku, "name": row["name"], "unit": row["pack_label"],
                "price": int(row["price_rub"] or row["observed_price_rub"]),
                "available": available, "old_price": int(row["old_price_rub"] or 0) or None,
                "category": labels.get(department, department), "department": department,
                "group": row["product_group"], "sections": sections,
                "vegetable": department == "Овощи и фрукты" and (
                    "Овощи, грибы и зелень" in sections or row["product_group"] == "Помидоры"),
                "new": "Новинки и хиты" in sections, **featured.get(sku, {}),
            }
            if sku in photos:
                products[sku]["image"] = "catalog/" + photos[sku]["file"]
                products[sku]["illustrative_photo"] = photos[sku]["illustrative"]
    return {**{sku: products[sku] for sku in featured}, **products}


PRODUCTS = load_products()
PROFILES = json.loads((ROOT / "data/profiles.json").read_text())
DB = Path(os.environ.get("SAMOKAT_DB", ROOT / "runtime/shop.sqlite3"))


def now():
    return datetime.now(timezone.utc)


def pack(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True)


@contextmanager
def database(write=False):
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    try:
        con.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield con
        con.commit()
    finally:
        con.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT, occupation TEXT, habit TEXT);
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT, price INTEGER);
CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), mode TEXT, started_at TEXT,
 cart TEXT DEFAULT '{}', revision INTEGER DEFAULT 0, closed INTEGER DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS active_session ON sessions(user_id,mode) WHERE closed=0;
CREATE TABLE IF NOT EXISTS visits (
 session_id TEXT REFERENCES sessions(id), visit_id TEXT, start_ms INTEGER, end_ms INTEGER,
 PRIMARY KEY(session_id,visit_id));
CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), ordered_at TEXT, total_rub INTEGER,
 items TEXT, prices TEXT, session_id TEXT UNIQUE REFERENCES sessions(id));
CREATE INDEX IF NOT EXISTS user_history ON orders(user_id,ordered_at);
CREATE TABLE IF NOT EXISTS offers (
 id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), name TEXT, items TEXT);
CREATE TABLE IF NOT EXISTS recommendation_pages (
 session_id TEXT PRIMARY KEY REFERENCES sessions(id), latest_order TEXT,
 position INTEGER NOT NULL, pages TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY, session_id TEXT REFERENCES sessions(id), at TEXT,
 action TEXT, payload TEXT);
"""


def initialize():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with database(write=True) as db:
        for statement in SCHEMA.split(";"):
            if statement.strip():
                db.execute(statement)
        db.executemany("INSERT OR REPLACE INTO products VALUES (?,?,?)",
                       [(p["id"], p["name"], p["price"]) for p in PRODUCTS.values()])
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version < 1:
            end = now()
            for user in PROFILES:
                uid = user["id"]
                db.execute("INSERT OR IGNORE INTO users VALUES (?,?,?,?)",
                           tuple(user[k] for k in ("id", "name", "occupation", "habit")))
                db.executemany("DELETE FROM orders WHERE id=? AND user_id=? AND session_id IS NULL",
                               [(f"{uid}-{i:02d}", uid) for i in range(1, 11)])
                for at, items in annual_orders(uid, end, PRODUCTS, CATALOG):
                    save_order(db, f"{uid}-year-{at.date()}", uid, at, items, None)
            db.execute("DELETE FROM recommendation_pages")
        if version < 2:
            db.execute("ALTER TABLE sessions ADD COLUMN cart_bundles TEXT NOT NULL DEFAULT '[]'")
            db.execute("PRAGMA user_version=2")


def needs_migration():
    with database() as db:
        return db.execute("PRAGMA user_version").fetchone()[0] < 2


def total(items):
    return sum(PRODUCTS[sku]["price"] * qty for sku, qty in items.items())


def save_order(db, oid, uid, at, items, session):
    prices = {sku: PRODUCTS[sku]["price"] for sku in items}
    db.execute("INSERT INTO orders VALUES (?,?,?,?,?,?,?)",
               (oid, uid, at.isoformat(), total(items), pack(items), pack(prices), session))


def history(db, uid):
    rows = db.execute("SELECT * FROM orders WHERE user_id=? ORDER BY ordered_at DESC,id", (uid,))
    return [dict(order_id=r["id"], user_id=uid, ordered_at=r["ordered_at"],
                 total_rub=r["total_rub"], items=json.loads(r["items"]),
                 prices=json.loads(r["prices"]), demo_seed=r["session_id"] is None) for r in rows]


def model_orders(rows):
    result = []
    for row in rows:
        items = {sku: qty for sku, qty in row["items"].items() if sku in CATALOG}
        if items:
            amount = sum(row["prices"][sku] * qty for sku, qty in items.items())
            result.append({**row, "items": items, "total_rub": amount})
    return result


def build_pages(uid, rows, excluded=()):
    rows = model_orders(rows)
    if not rows:
        return [[]]
    zone = ZoneInfo("Europe/Moscow")
    at = now().astimezone(zone)
    history = History()
    for row in sorted(rows, key=lambda r: (r["ordered_at"], r["order_id"])):
        ordered = datetime.fromisoformat(row["ordered_at"]).astimezone(zone)
        if ordered >= at:
            continue
        history.add(Order(row["order_id"], uid, ordered, row["items"], row["total_rub"]), CATALOG)
    if not history.orders:
        return [[]]

    # One model basket is one offer. Preserve both the SKU list and pack counts.
    prediction = ENGINE.predict(history, at, seen=excluded) if excluded else ENGINE.predict(history, at)
    items = {}
    for line in prediction["items"]:
        sku = line["product_id"]
        items[sku] = items.get(sku, 0) + line["quantity"]
    if not items:
        return [[]]
    ident = hashlib.sha256(pack(["prediction-v1", uid, items]).encode()).hexdigest()[:24]
    return [[dict(id=ident, name="Набор", items=items, total=total(items),
                  history_orders=history.orders, model_mode=prediction.get("mode", "history"))]]


def generate(uid, rows, excluded=()):
    return build_pages(uid, rows, excluded)[0]
