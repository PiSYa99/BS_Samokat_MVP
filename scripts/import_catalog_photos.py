import argparse,csv,hashlib,io,json,re,time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import Request, build_opener, HTTPRedirectHandler
from zipfile import ZipFile
from PIL import Image,ImageOps

ROOT=Path(__file__).resolve().parents[1]
def tokens(s):
    s=re.sub(r"(\d)(?=[а-яa-z])",r"\1 ",s.lower().replace("ё","е"))
    return sorted(re.findall(r"[a-zа-я0-9]+",s))
def title(row):
    name,pack=row["name"],row["pack_label"]
    return name if re.sub(r"\s+","",name.lower()).endswith(re.sub(r"\s+","",pack.lower())) else name+" "+pack

allowed={"main-cdn.sbermegamarket.ru"}
def okay(uri):
    d=urlparse(uri)
    return d.scheme=="https" and d.netloc in allowed and not d.username and not d.password
class ImageRedirect(HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        if not okay(newurl):raise ValueError("unexpected image host in redirect")
        return super().redirect_request(req,fp,code,msg,headers,newurl)
def fetch(c):
    try:
        if not okay(c["asset"]):raise ValueError("image host not allowed")
        opener=build_opener(ImageRedirect())
        with opener.open(Request(c["asset"],headers={"User-Agent":"LocalCatalogPhoto/1.0"}),timeout=15) as f:
            if not f.headers.get_content_type().startswith("image/"):raise ValueError("image expected")
            raw=f.read(8*1024*1024+1)
        if len(raw)>8*1024*1024:raise ValueError("image too large")
        with Image.open(io.BytesIO(raw)) as im:
            if min(im.size)<180 or max(im.size)>4096:raise ValueError("image dimensions")
            im=ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((640,640),Image.Resampling.LANCZOS)
            out=io.BytesIO();im.save(out,"JPEG",quality=92,optimize=True)
        return c,out.getvalue(),None
    except (OSError,ValueError) as e:
        return c,None,type(e).__name__
def save_json(path,value):
    q=path.with_suffix(path.suffix+".tmp")
    q.write_text(json.dumps(value,ensure_ascii=False,indent=2)+"\n")
    q.replace(path)
def main():
    arg=argparse.ArgumentParser()
    arg.add_argument("manifest",type=Path)
    arg.add_argument("--apply",action="store_true")
    args=arg.parse_args()
    with ZipFile(ROOT/"ml_v4/catalog.zip") as z, io.TextIOWrapper(z.open("catalog.csv"),encoding="utf-8-sig") as f:
        rows={r["product_id"]:r for r in csv.DictReader(f)}
    mapping=ROOT/"data/catalog-photos.json";origin=ROOT/"data/catalog-photo-sources.json"
    old=json.loads(mapping.read_text());src=json.loads(origin.read_text())
    featured={r["id"]:r for r in json.loads((ROOT/"data/assortment.json").read_text())}
    todo=json.loads(args.manifest.read_text())
    claimed=set()
    for c in todo:
        sku=c["sku"];p=rows[sku]
        assert sku not in claimed and tokens(c["title"])==tokens(title(p)),(sku,"catalog name or pack mismatch")
        url=urlparse(c["page"])
        assert url.scheme=="https" and url.netloc=="megamarket.ru",c["page"]
        claimed.add(sku)
    todo=[c for c in todo if old.get(c["sku"],{}).get("illustrative",False)]
    dest=ROOT/"docs/assets/catalog"
    applied=0;bad=0;seen=set()
    with ThreadPoolExecutor(max_workers=3) as pool:
        for c,raw,error in pool.map(fetch,todo):
            if error:print("SKIP:",c["sku"],error);bad+=1;continue
            digest=hashlib.sha256(raw).hexdigest()
            if digest in seen: print("SKIP duplicate image:",c["sku"]);bad+=1;continue
            seen.add(digest)
            key="verified-"+digest[:22]
            if args.apply:
                (dest/(key+".jpg")).write_bytes(raw)
                old[c["sku"]]={"file":key,"illustrative":False}
                src[key]={"sku":c["sku"],"name":c["title"],"source":"Витрина на Мегамаркете","page":c["page"],"image_url":c["asset"]}
            applied+=1
    if args.apply:
        save_json(mapping,old);save_json(origin,src)
    out=ROOT/"runtime/catalog-photo-coverage.csv";out.parent.mkdir(exist_ok=True)
    stats=Counter()
    with out.open("w",encoding="utf-8-sig",newline="") as f:
        writer=csv.writer(f);writer.writerow(["sku","name","pack","photo_status","samokat_page","found_source"])
        for sku,r in rows.items():
            entry=old.get(sku)
            if entry:
                pic=entry["file"];record=src.get(pic,{});approx=entry["illustrative"]
                exists=(dest/(pic+".jpg")).is_file()
            else:
                fe=featured.get(sku,{})
                pic=fe.get("image","");record={};approx=fe.get("illustrative_photo",False)
                exists=bool(pic) and (dest.parent/(pic+".jpg")).is_file()
            status="missing" if not exists else "illustrative" if approx else "exact_or_existing"
            stats[status]+=1
            writer.writerow([sku,r["name"],r["pack_label"],status,r["product_url"],record.get("page","")])
    print("New verified:",applied,"failed:",bad,"apply:",args.apply)
    print("Coverage:",dict(stats))
if __name__=="__main__":main()

