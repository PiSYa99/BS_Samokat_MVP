"use strict";
const $ = (s) => document.querySelector(s);
const money = (n) => new Intl.NumberFormat("ru-RU").format(n) + " ₽";
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const norm = (s) => s.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
const paths = {
  sets:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  user:'<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  bag:'<path d="M5 8h14l2 13H3zM9 9V6a3 3 0 0 1 6 0v3"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  pin:'<path d="M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 1 1 14 0Z"/><circle cx="12" cy="9" r="2"/>',
  chevron:'<path d="m10 7.5 4.5 4.5-4.5 4.5"/>', back:'<path d="m12 4-8 8 8 8M4 12h16"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  edit:'<path d="m4 17 12-12 4 4L8 21H4zM14 7l4 4"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>'
};
const svg = (k) => '<svg aria-hidden="true" class="ic" viewBox="0 0 24 24">'+(paths[k] || icon(k))+'</svg>';
const S = {users:[], products:new Map(), bundles:[], orders:[], session:null,
  uid:localStorage.getItem("shop.user") || "katya",
  mode:localStorage.getItem("shop.mode") === "ordinary" ? "ordinary" : "personal",
  route:"home", draft:null, selected:null, customBundle:null, modal:null, detail:null, query:"", filter:"Все", receipt:null};
const current = () => S.users.find(u => u.id === S.uid);
const product = (sku) => S.products.get(sku);
const total = (items) => Object.entries(items).reduce((n,[sku,q])=>n+product(sku).price*q,0);
const vegetableShelf = "Овощи, грибы и зелень";
const batch = 40;
const validPhoto = /^(?:catalog\/)?[\w-]+$/;
const photo = (p, eager=false, label="") => {
  const name=p?.image;
  if (!name || !validPhoto.test(name)) return '<span class="image-unavailable">Нет фото</span>';
  const cls=name.startsWith("catalog/ref-") ? ' class="reference-photo"' : '';
  return '<img'+cls+' src="assets/'+esc(name)+'.jpg?v=local-photo-audit-2" alt="'+esc(label)+'" loading="'+(eager?'eager':'lazy')+'" decoding="async">';
};
document.addEventListener("error", event => {
  const img=event.target;
  if (!(img instanceof HTMLImageElement) || !img.getAttribute("src")?.startsWith("assets/")) return;
  const fallback=document.createElement("span");
  fallback.className="image-unavailable";
  fallback.textContent="Нет фото";
  img.replaceWith(fallback);
}, true);
const here = (part) => "/api/sessions/"+S.session.id+"/"+part;
const date = (s) => new Date(s).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"});
const favKey = () => "shop.favorites."+S.uid;
const favorites = () => JSON.parse(localStorage.getItem(favKey()) || "[]");
const button = (action, label, cl="", id="") => '<button type="button" class="'+cl+'" data-action="'+action+'" data-id="'+esc(id)+'">'+label+'</button>';
const labeled = (action, label, symbol, cl, id="") => '<button type="button" aria-label="'+esc(label)+'" class="'+cl+'" data-action="'+action+'" data-id="'+esc(id)+'">'+symbol+'</button>';
async function api(url, method="GET", body) {
  if (window.pagesRequest) return window.pagesRequest(url, method, body);
  const res = await fetch(url, {method, headers: body ? {"Content-Type":"application/json"} : {},
    body:body ? JSON.stringify(body) : undefined, cache:"no-store"});
  if (!res.ok) {
    const payload = await res.json().catch(()=>({}));
    const error = new Error(typeof payload.detail === "string" ? payload.detail : "Не удалось выполнить действие. Повторите попытку.");
    error.status = res.status;
    throw error;
  }
  return res.json();
}
let toastTimer;
function notify(msg) {
  $("#toast").textContent=msg; $("#toast").classList.add("show");
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>$("#toast").classList.remove("show"),3500);
}
// Each visible shopping interval has its own ID. Retried reports extend the same interval.
let visit=null, pendingVisit=Promise.resolve();
function reportVisit() {
  if(!visit) return pendingVisit;
  const body={visit_id:visit.key,elapsed_ms:Math.round(performance.now()-visit.start)};
  const url="/api/sessions/"+visit.sid+"/visits";
  pendingVisit=(window.pagesRequest ? api(url,"POST",body) : fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(body),keepalive:true})).catch(()=>{});
  return pendingVisit;
}
function stopVisit() {
  const saved=reportVisit(); visit=null; return saved;
}
function syncVisit() {
  const measuring=S.session && !S.receipt && !document.hidden &&
    ["home","catalog","products","cart","recipe","custom-bundle","my-bundles"].includes(S.route);
  if(visit && (!measuring || visit.sid!==S.session.id)) stopVisit();
  if(measuring && !visit) visit={key:crypto.randomUUID(),sid:S.session.id,start:performance.now()};
}
document.addEventListener("visibilitychange",syncVisit);
window.addEventListener("pagehide",stopVisit);
window.addEventListener("pageshow",event=>{
  if (event.persisted) location.reload();
  else syncVisit();
});
setInterval(reportVisit,15000);
async function enter(user, mode) {
  const session=await api("/api/users/"+user+"/sessions","POST",{mode});
  const [page,orders]=await Promise.all([
    mode === "personal" ? api("/api/sessions/"+session.id+"/recommendations/page") : {bundles:[],has_more:false,version:""},
    api("/api/users/"+user+"/orders")
  ]);
  Object.assign(S,{uid:user,mode,session,bundles:page.bundles,bundleVersion:page.version,moreBundles:page.has_more,orders,modal:null,selected:null,draft:null,customBundle:null,
    filter:"Все",query:"",receipt:null});
  localStorage.setItem("shop.user",user); localStorage.setItem("shop.mode",mode);
}
// Navigation motion follows the native app: push/pop screens, lift sheets and retain scroll.
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const motionCurve = "cubic-bezier(.22,.75,.22,1)";
const motionDur = 320;
let motionGhost = null, pageMotion = null;
const routeScroll = new Map();
const routeKey = () => S.route === "products" ? "products/" + S.filter : S.route;
function screenSnapshot(shop) {
  const page = shop.querySelector(".page");
  if (!page || reduceMotion()) return null;
  const r = shop.getBoundingClientRect();
  const wrap = document.createElement("div");
  wrap.className = "motion-old-screen"; wrap.inert = true; wrap.setAttribute("aria-hidden","true");
  Object.assign(wrap.style,{left:r.left+"px",width:r.width+"px"});
  const old = shop.cloneNode(false); old.removeAttribute("aria-busy"); old.classList.add("motion-old-shop");
  old.style.top = r.top+"px"; old.append(page.cloneNode(true));
  old.querySelectorAll("img").forEach(i => {i.loading="eager";});
  wrap.append(old); document.body.append(wrap);
  old.querySelectorAll(".rail").forEach((el,i) => el.scrollLeft = page.querySelectorAll(".rail")[i]?.scrollLeft||0);
  return wrap;
}
function animateRoute(shop, old, mode) {
  if (!old) return;
  motionGhost?.remove(); pageMotion?.cancel(); motionGhost=old;
  const main=shop.querySelector(".page");
  // Keep the viewport mask stationary; animate only its content.
  const outgoing=old.querySelector(".motion-old-shop");
  let a,b;
  if(mode==="sheet-in") {
    old.style.zIndex="5";
    a=outgoing.animate([{filter:"brightness(1)"},{filter:"brightness(.76)"}],{duration:motionDur,easing:motionCurve,fill:"forwards"});
    b=main.animate([{transform:"translateY(100vh)",borderRadius:"24px 24px 0 0"},{transform:"translateY(0)",borderRadius:"0"}],{duration:motionDur,easing:motionCurve});
    main.classList.add("motion-foreground");
  } else if(mode==="sheet-out") {
    old.style.zIndex="8";
    a=outgoing.animate([{transform:"translateY(0)"},{transform:"translateY(100vh)"}],{duration:280,easing:motionCurve});
  } else if(mode==="back") {
    old.style.zIndex="8";
    a=outgoing.animate([{transform:"translateX(0)"},{transform:"translateX(100%)"}],{duration:motionDur,easing:motionCurve});
    b=main.animate([{transform:"translateX(-22%)",filter:"brightness(.95)"},{transform:"translateX(0)",filter:"brightness(1)"}],{duration:motionDur,easing:motionCurve});
  } else {
    old.style.zIndex="5";main.classList.add("motion-foreground");
    a=outgoing.animate([{transform:"translateX(0)"},{transform:"translateX(-22%)"}],{duration:motionDur,easing:motionCurve});
    b=main.animate([{transform:"translateX(100%)"},{transform:"translateX(0)"}],{duration:motionDur,easing:motionCurve});
  }
  pageMotion=b; const done = () => {old.remove();main.classList.remove("motion-foreground");if(motionGhost===old)motionGhost=null;};
  Promise.allSettled([a.finished,b?.finished].filter(Boolean)).then(done);
}
async function dismissMotion() {
  const d=document.querySelector("#product-detail[open],#picker[open]");
  if (!d || reduceMotion()) return;
  d.classList.add("motion-dismiss");
  await Promise.race([d.animate([{transform:"translateY(0)"},{transform:"translateY(105vh)"}],{duration:245,easing:motionCurve,fill:"forwards"}).finished.catch(()=>{}),new Promise(r=>setTimeout(r,270))]);
}
// Navigation entries are distinct even when two screens share a hash.
const navToken=crypto.randomUUID(), navViews=new Map();
let activeNav=null;
history.scrollRestoration="manual";
const viewState=()=>({page:S.route,filter:S.filter,query:S.query,limit:S.limit,detail:S.detail});
function rememberNav() {
  if(!activeNav) return;
  const shop=$("#shop");
  const view={...activeNav,...viewState(),y:window.scrollY,
    rails:[...shop.querySelectorAll(".rail,.chips,.shortcuts")].map(el=>el.scrollLeft),
    expanded:[...shop.querySelectorAll("details[data-bundle-details][open]")].map(el=>el.dataset.bundleDetails)};
  navViews.set(activeNav.id,view);
}
function restoreViewport(view) {
  const shop=$("#shop");
  window.scrollTo(0,view?.y||0);
  shop.querySelectorAll(".rail,.chips,.shortcuts").forEach((el,i)=>el.scrollLeft=view?.rails?.[i]||0);
  if(view?.expanded) shop.querySelectorAll("details[data-bundle-details]").forEach(el=>el.open=view.expanded.includes(el.dataset.bundleDetails));
}
function appBack(fallback="home") {
  rememberNav();
  if(activeNav?.index>0 && history.state?.shopNav?.token===navToken) {history.back();return;}
  if(S.detail) return closeDetailFallback();
  if(fallback==="products"){S.filter="Все";S.query="";S.limit=batch;}
  if(S.route!==fallback) route(fallback,true);
}
async function closeDetailFallback(){
  await dismissMotion();S.detail=null;render();
}
function route(page, replace=false, restored=null) {
  const allowed=["home","catalog","products","cart","profile","roles","recipe","my-bundles","custom-bundle","checkout","thanks"];
  if (!allowed.includes(page) || (page==="recipe" && !S.draft) ||
      (page==="custom-bundle" && !S.customBundle) ||
      (page==="thanks" && !S.receipt) || (page==="checkout" && !Object.keys(S.session.items).length)) page="home";
  const shop=$("#shop"), from=shop.dataset.route, priorKey=shop.dataset.motionKey;
  const previous=activeNav, oldDetail=S.detail;
  if(restored && page===restored.page) {
    Object.assign(S,{filter:restored.filter||"Все",query:restored.query||"",limit:restored.limit||batch});
  }
  S.route=page; S.modal=null;
  S.detail=restored && page===restored.page && (product(restored.detail)||restored.detail==="reference-crab")?restored.detail:null;
  const key=routeKey(), changed=!!from && priorKey!==key;
  const back=restored ? (restored.index < (previous?.index??0)) : replace;
  const mode=page==="cart" && from!=="checkout"?"sheet-in":from==="cart"&&page!=="checkout"?"sheet-out":back?"back":"push";
  motionGhost?.remove(); pageMotion?.cancel();
  const ghost=changed?screenSnapshot(shop):null;
  const hash=page==="products" && S.filter!=="Все" ? "#products?"+new URLSearchParams({category:S.filter}) : "#"+page;
  // Clicking an already-selected tab should not create a duplicate entry.
  const currentView=previous && navViews.get(previous.id);
  if(restored && page===restored.page) {
    activeNav=restored;
  } else {
    const same=previous && previous.page===page && currentView?.filter===S.filter && currentView?.query===S.query && !oldDetail;
    const overwrite=replace||same||!previous||!!oldDetail;
    activeNav={token:navToken,id:overwrite&&previous?previous.id:crypto.randomUUID(),
      index:previous?(overwrite?previous.index:previous.index+1):0,...viewState()};
    history[overwrite?"replaceState":"pushState"]({shopNav:activeNav},"",hash);
  }
  render(); syncVisit();
  if(restored) restoreViewport(restored);
  else if(changed) window.scrollTo(0,0);
  animateRoute(shop,ghost,mode);
  rememberNav();
}
function openDetail(id) {
  rememberNav();
  S.detail=id;
  activeNav={token:navToken,id:crypto.randomUUID(),index:(activeNav?.index??0)+1,...viewState()};
  history.pushState({shopNav:activeNav},"",location.hash);
  render();rememberNav();
}
function navBar() {
  if (!S.session) return "";
  if (S.route === "home" || S.route === "catalog") {
    const cartLabel = S.session.total ? money(S.session.total) : "";
    if(S.route==="home") return '<nav class="home-dock android-dock" aria-label="Основная навигация">'+
      button("search",svg("search")+"Поиск","dock-search")+
      labeled("cart","Корзина · "+money(S.session.total),cartLabel?'<strong>'+cartLabel+'</strong><small>от 67 минут</small>':svg("bag"),
        "dock-cart"+(cartLabel?" filled":""))+'</nav>';
    return '<nav class="home-dock" aria-label="Основная навигация">'+
      button("search",svg("search")+"Поиск","dock-search")+
      labeled("my-bundles","Мои наборы",svg("sets"),"dock-cart")+
      labeled("cart","Корзина · "+money(S.session.total),svg("bag")+cartLabel,"dock-cart"+(cartLabel?" filled":""))+'</nav>';
  }
  return '<nav class="bottom-nav" aria-label="Основная навигация">'+
    [["home","home","Главная"],["catalog","catalog","Каталог"],["my-bundles","sets","Мои наборы"],["cart","bag","Корзина"],["profile","user","Профиль"]].map(([p,i,t])=>
      button(p,svg(i)+'<span>'+t+(p==="cart" && S.session.total ? ' · '+money(S.session.total) : '')+'</span>',"tab "+(S.route===p?"active":""))).join("")+'</nav>';
}
function modes() {
  return '<div class="modes" role="group" aria-label="Режим приложения">'+[["ordinary","Обычный"],["personal","С наборами"]].map(([id,t])=>
    '<button data-action="mode" data-id="'+id+'" aria-pressed="'+(id===S.mode)+'">'+t+'</button>').join("")+'</div>';
}
function card(p, index=0) {
  const q=S.session.loose_items[p.id] || 0;
  const saved=favorites().includes(p.id);
  const deal=p.available && p.old_price>p.price;
  return '<article class="catalog-card"><div class="card-photo">'+
    labeled("product-detail","Открыть товар: "+p.name,photo(p,index<8),"card-photo-open",p.id)+
    (deal?'<span class="sale">−'+Math.round((1-p.price/p.old_price)*100)+'%</span>':'')+
    labeled("favorite",saved?"Убрать из сохранённых":"Сохранить товар",svg("heart"),"fav "+(saved?"on":""),p.id)+'</div>'+
    button("product-detail",esc(p.name),"card-name card-name-open",p.id)+'<small>'+[esc(p.unit),p.illustrative_photo?"Фото для примера":""].filter(Boolean).join(" · ")+'</small>'+
    ( !p.available ? '<small>Цена уточняется</small>' : q?'<div class="card-step">'+labeled("less","Уменьшить количество","−","",p.id)+'<b>'+q+' шт.</b>'+labeled("more","Увеличить количество","+","",p.id)+'</div>':
    labeled("more","Добавить в корзину · "+p.name+" · "+money(p.price),
      (deal?'<del>'+p.old_price+'</del> ':'')+money(p.price)+'<b>＋</b>',"price-add",p.id))+'</article>';
}
const bundleSizes = ["XS","S","M","L","XL"];
const bundleView = () => localStorage.getItem("shop.bundleView") || "showcase";
const listView = () => bundleView()!=="showcase";
const listSize = () => bundleSizes.find(size=>size===localStorage.getItem("shop.bundleSize")) || "M";

const compactLists = () => localStorage.getItem("shop.compactLists")!=="false";
const expandedLists = new WeakSet();

function bundleSettings() {
  const choices=(key,options,current)=>'<div class="bundle-options">'+options.map(([value,text])=>
    '<label><input type="radio" name="'+key+'" value="'+value+'"'+(current===value?' checked':'')+'><span>'+text+'</span></label>'
  ).join("")+'</div>';
  return '<div class="bundle-settings"><fieldset><legend>Вид наборов</legend>'+
    choices("bundleView",[["showcase","Витрина"],["list","Список"],["rows","Две строки"]],bundleView())+
    '</fieldset><fieldset><legend>Размер фото в списке</legend>'+
    choices("bundleSize",bundleSizes.map(size=>[size,size]),listSize())+
    '<small>L — как в витрине</small></fieldset>'+
    '<label class="compact-setting">Сворачивать список после 3 товаров<input type="checkbox" role="switch" name="compactLists"'+(compactLists()?' checked':'')+'></label>'+
    (S.mode==="personal" ? '<div>'+button("reset-recommendations","Сбросить исключения товаров","secondary reset-recommendations")+
      '<small>Просмотренные товары снова появятся в наборах. Корзина не изменится.</small></div>' : '')+'</div>';
}
document.addEventListener("change",e=>{
  if(e.target.matches(".compact-setting input")) {
    localStorage.setItem("shop.compactLists",String(e.target.checked));
    S.bundles.forEach(b=>expandedLists.delete(b));
  }
  if(e.target.matches('.bundle-settings input[type="radio"]')) {
    localStorage.setItem("shop."+e.target.name,e.target.value);
  }
});

function listCard(b,entries) {
  const rows=bundleView()==="rows";
  const collapsible=compactLists() && entries.length>3;
  const expanded=expandedLists.has(b);
  const toggle=collapsible ? '<button type="button" class="list-toggle" data-bundle-id="'+esc(b.id)+'" aria-expanded="'+expanded+'">'+
    (expanded?"Свернуть список":"Раскрыть список")+'</button>' : "";
  const refresh=S.moreBundles ? labeled("refresh-bundles","Обновить набор",svg("repeat"),"refresh-bundles") : "";
  return '<div class="bundle-list'+(rows?' two-lines':'')+'" data-size="'+listSize()+'"><div class="bundle-list-head"><h2>Собрали для вас</h2>'+
    refresh+'<strong>'+money(b.total)+'</strong></div><ul>'+entries.map(([sku,q])=>{
      const p=product(sku), title=esc([p.name,p.unit].filter(Boolean).join(" · "));
      const pic=p.image ? photo(p,true,"") : "";
      const name='<span class="line-name">'+esc(p.name)+'</span>';
      const amount='<strong>'+money(p.price*q)+'</strong>';
      const detail=rows
        ? '<span class="line-copy">'+name+'<span class="line-detail"><small>'+
          (p.unit?'<span class="pack">'+esc(p.unit)+'</span>':'')+
          (q>1?q+' × '+money(p.price):'1 шт.')+'</small>'+amount+'</span></span>'
        : name+(q>1?'<small>×'+q+'</small>':'')+amount;
      return '<li><button type="button" class="view-product" data-action="product-detail" data-id="'+esc(sku)+'" title="'+title+'">'+pic+detail+'</button></li>';
    }).join("")+'</ul>'+toggle+'</div>';
}
function recCard(b,i) {
  const entries=Object.entries(b.items);
  return '<article class="bundle tone-'+i+'">'+(listView()?listCard(b,entries):showcaseCard(b,entries))+
    '<div class="bundle-actions">'+button("bundle-add","Добавить в корзину","primary",b.id)+button("recipe","Изменить состав","secondary",b.id)+'</div></article>';
}
function showcaseCard(b,entries) {
  return '<div class="bundle-body"><div class="bundle-title"><strong>'+money(b.total)+'</strong></div>'+
    '<div class="bundle-card-media"><div class="bundle-pics">'+entries.map(([sku,q])=>{const p=product(sku); const label=[p?.name,p?.unit].filter(Boolean).join(' · ');
      return '<div><button type="button" class="view-product" data-action="product-detail" data-id="'+esc(sku)+'" title="'+esc(label)+'"'+'>'+(!p.image ? '<span class="bundle-item-name">'+esc(p.name)+'</span>' : photo(p,true,label))+'<i>×'+q+'</i></button></div>';}).join("")+'</div></div><div class="bundle-card-info">'+
    '<ul class="bundle-contents" aria-label="Состав набора">'+entries.map(([sku,q])=>{
      const name=esc(product(sku).name);
      return '<li><span title="'+name+'">'+name+'</span><b>×'+q+'</b></li>';
    }).join("")+'</ul></div></div>';
}
const androidArt = (name, cls="") => '<img class="'+cls+'" src="assets/android-home/'+name+'.jpg" alt="" draggable="false" decoding="async">';
function collections() {
  const tiles = [
    ["Готовая еда","ready","Готовая еда"],
    ["Наш бренд","brand","Наш бренд"],
    ["Без лишних трат","saving","Скидки"],
    ["Это топ!","top","Это топ!"],
    ["Пригодится!","useful","Пригодится!"],
    ["Полезное","healthy",vegetableShelf],
  ];
  return '<section class="collection-section"><h2>Подборки</h2>'+
    '<div class="collection-rail rail" aria-label="Подборки продуктов">'+tiles.map(([label,image,filter]) =>
      button("filter",'<span class="collection-photo">'+androidArt(image)+'</span><span>'+label+'</span>',
        "collection-tile",filter)).join("")+'</div></section>';
}
function androidShelfSample() {
  return '<article class="catalog-card reference-deal">'+
    '<div class="card-photo">'+labeled("product-detail","Открыть товар: Крабовый салат Самокат",androidArt("promo-crab"),"card-photo-open","reference-crab")+'<span class="sale">−64%</span></div>'+
    button("product-detail","Крабовый салат Самокат","card-name card-name-open","reference-crab")+
    '<small>200 г · <b>Дарим коины</b></small>'+
    labeled("discount","Открыть скидки",'<del>279</del> 99 ₽ <b>＋</b>',"price-add")+
    '</article>';
}
function home() {
  const products = [...S.products.values()];
  const deals = products.filter(p => p.old_price > p.price);
  const links=[["catalog","catalog","Каталог"],["discount","percent","Скидки"],["new","new","Что нового"],["profile","repeat","Заказывали"],["favorites","heart","Сохранёнки"]];
  const hero = '<section class="storefront home-backdrop"><div class="storefront-top">'+
    '<div><strong>Гашека, 7</strong><small>Доставка от 67 минут</small></div>'+
    labeled("profile","Профиль · "+current().name,svg("user"),"hero-profile")+
    '</div><h1>'+button("filter","Что взять к завтраку? "+svg("chevron"),"story-link","К завтраку")+'</h1></section>';
  const island = '<section class="island-panel" aria-label="Истории, игры и задания">'+
    labeled("filter","Истории: что взять к завтраку",androidArt("stories"),"android-stories","К завтраку")+
    '<div class="island-row">'+labeled("new","Что нового",androidArt("tree"),"island-icon")+
    button("new",'<small>Игры и задания</small><strong>Новый остров! <i>'+svg("chevron")+'</i></strong>',"island-title")+
    labeled("my-bundles","Мои наборы",androidArt("tasks"),"island-icon")+'</div></section>';
  const shortcuts = '<nav class="shortcuts" aria-label="Разделы магазина">'+links.map(([a,i,t]) =>
    button(a,'<span class="nav-circle">'+svg(i)+'</span>'+t,"shortcut")).join("")+'</nav>';
  const offers = S.mode==="personal" && S.bundles.length ? '<section>'+(listView()?'':'<div class="section-head"><h2>Собрали для вас</h2>'+
    (S.moreBundles ? button("refresh-bundles",svg("repeat")+"Обновить","refresh-bundles") : '<span class="rec-context">Все наборы просмотрены</span>')+'</div>')+
    '<div class="bundles rail">'+S.bundles.map(recCard).join("")+'</div></section>' : "";
  const saleShelf = '<section class="android-shelf"><div class="section-head"><h2>Выгодная полка</h2>'+
    button("discount","Больше <i>"+svg("chevron")+"</i>","shelf-more")+'</div><div class="deal-rail rail">'+
    labeled("discount","Все скидки и акции",androidArt("sale"),"sale-ticket")+
    androidShelfSample()+
    deals.slice(0,6).map(card).join("")+'</div></section>';
  const ownBundles = '<div class="own-bundle-links">'+button("new-custom-bundle","Создать свой набор","primary")+
    button("my-bundles","Мои наборы","text-btn")+'</div>';
  return hero+'<div class="store-sheet">'+island+shortcuts+collections()+ownBundles+offers+saleShelf+
    '<section><div class="section-head"><h2>Каталог товаров</h2>'+
    button("filter","Все товары","text-btn","Все")+'</div>'+categories(false)+'<div class="cards">'+
    products.slice(0,8).map(card).join("")+'</div>'+button("catalog","Открыть весь каталог","catalog-all")+
    '</section><div class="home-mode"><span>Режим приложения</span>'+modes()+'</div></div>';
}
function categories(full) {
  const options=["Все",vegetableShelf,...new Set([...S.products.values()].map(p=>p.category))];
  if (full && !options.includes(S.filter)) options.push(S.filter);
  return '<div class="chips" aria-label="Категории">'+options.map(c=>button("filter",esc(c),"chip "+(S.filter===c?"chosen":""),c)).join("")+'</div>';
}
function matches(p,f) {
  if(f===vegetableShelf) return p.vegetable;
  if(f==="Скидки") return p.old_price>p.price;
  if(f==="Новинки") return p.new;
  if(f==="Сохранёнки") return favorites().includes(p.id);
  if(f==="Наш бренд") return /самокат/i.test(p.name);
  if(f==="Это топ!") return p.old_price>p.price || p.new;
  if(f==="Пригодится!") return /дом|уборк|гигиен|уход|бытов|праздник/i.test([p.category,p.department,p.group].join(" "));
  if(f==="К завтраку") return p.category==="Завтраки" || ["ax-07830bc33eee353f","ax-622376dbf71091f5","ax-33bd43ae29341205","ax-06491e8110dffddd"].includes(p.id);
  return f==="Все" || p.category===f || p.department===f;
}
function pageHead(title,back="home") {
  return '<div class="page-head">'+labeled("navigate-back","Назад",svg("back"),"back white-back",back)+'<h1>'+esc(title)+'</h1></div>';
}
function searchBox(value,placeholder,id) {
  return '<label class="find">'+svg("search")+'<input id="'+id+'" autocomplete="off" type="search" aria-label="'+placeholder+'" placeholder="'+placeholder+'" value="'+esc(value)+'"></label>';
}
function searchProducts(query, predicate) {
  const words=norm(query).split(/\s+/).filter(Boolean);
  const list=[...S.products.values()].filter(p=>predicate(p) && words.every(w=>p.searchText.includes(w)));
  if(words.length) {
    const rank=p=>words[0]==="овощи" && p.vegetable?-1:norm(p.name).startsWith(words[0])?0:norm(p.name).includes(words[0])?1:p.vegetable?2:3;
    list.sort((a,b)=>rank(a)-rank(b));
  }
  return list;
}
function moreButton(count,limit,action) {
  return count>limit ? button(action,"Показать ещё","catalog-all") : "";
}
function results() {
  const found=searchProducts(S.query,p=>matches(p,S.filter));
  if(!S.query && S.filter===vegetableShelf) found.sort((a,b)=>Number(!!b.image)-Number(!!a.image));
  return found.length?'<p class="rec-context">Найдено товаров · '+found.length+'</p><div class="cards">'+
    found.slice(0,S.limit).map(card).join("")+'</div>'+moreButton(found.length,S.limit,"more-results"):
    '<p class="noresults">'+(S.filter==="Сохранёнки"?"Здесь появятся товары, которые вы отметите сердечком.":"Ничего не нашлось. Попробуйте другое название или категорию.")+'</p>';
}
function catalogPage() {
  const products = [...S.products.values()];
  const tiles = new Map();
  for (const p of products) {
    if (!tiles.has(p.category) || ((!tiles.get(p.category).image || tiles.get(p.category).illustrative_photo) && p.image && !p.illustrative_photo)) tiles.set(p.category,p);
  }
  const tile = (label,p) => {
    const cover=window.samokatCatalogCovers?.[label];
    const official=cover && /^[a-z0-9-]+[.](?:jpg|png|webp)$/.test(cover);
    const art=official?'<img src="assets/official-categories/'+esc(cover)+'" alt="" loading="lazy" decoding="async">':photo(p);
    return button("filter",'<span>'+esc(label)+'</span>'+art,"category-tile"+(official?" has-official-cover":""),label);
  };
  const featured = [[vegetableShelf,"carrot"],["Скидки","croissant"],["К завтраку","syrniki"],["Новинки","sandwich"]];
  return pageHead("Каталог")+'<div class="category-grid">'+featured.map(([label,image]) =>
    tile(label,products.find(p=>p.image===image))).join("")+'</div>'+
    '<section class="department-list"><div class="section-head"><h2>Продукты</h2>'+
    button("filter","Все товары","shelf-more","Все")+'</div><div class="category-grid">'+
    [...tiles].map(([label,p])=>tile(label,p)).join("")+'</div></section>';
}
function productsPage() {
  return pageHead(S.filter==="Все"?"Все товары":S.filter,"catalog")+searchBox(S.query,"Найти продукты","catalog-search")+categories(true)+'<div id="results">'+results()+'</div>';
}
function row(sku,q) {
  const p=product(sku);
  return '<div class="product-row"><div class="prod-img">'+photo(p)+'</div><div class="prod-content"><div class="prod-name">'+esc(p.name)+'</div><div class="prod-unit">'+esc(p.unit)+' · '+money(p.price)+' за уп.</div>'+
    '<div class="prod-row-bottom">'+button("replace","Заменить","replace-btn",sku)+
    '<div class="quantity">'+labeled("row-less","Уменьшить количество","−","",sku)+'<span>'+q+'</span>'+labeled("row-more","Увеличить количество","+","",sku)+'</div>'+
    labeled("remove","Убрать товар","×","remove-btn",sku)+'</div></div><div class="prod-price">'+money(p.price*q)+'</div></div>';
}
const bundleKey = id => "shop.custom-bundle." + S.uid + "." + id;
const MAX_BUNDLE_NAME = 60;

function savedBundles() {
  const prefix = bundleKey("");
  return Object.keys(localStorage).filter(key => key.startsWith(prefix))
    .map(key => JSON.parse(localStorage.getItem(key)))
    .filter(Boolean)
    .sort((a,b) => b.updatedAt - a.updatedAt);
}

function savedBundle(id) {
  const bundle = JSON.parse(localStorage.getItem(bundleKey(id)));
  if (!bundle) throw new Error("Набор не найден");
  return bundle;
}

function availableBundleItems(bundle) {
  return Object.fromEntries(Object.entries(bundle.items).filter(([sku]) => product(sku)?.available));
}

function myBundlesPage() {
  const bundles = savedBundles();
  const heading = pageHead("Мои наборы") + 
    button("new-custom-bundle","Создать свой набор","primary");
  if (!bundles.length) {
    return '<section class="narrow">'+heading+
      '<div class="empty">'+svg("sets")+'<h3>У вас пока нет наборов</h3></div></section>';
  }
  const cards = bundles.map(bundle => {
    const available = availableBundleItems(bundle);
    const entries = Object.entries(bundle.items);
    const hasMissing = Object.keys(available).length !== entries.length;
    return '<article class="bundle"><div class="bundle-body"><div class="bundle-title"><h3>'+esc(bundle.name)+'</h3><strong>'+
      (hasMissing ? "" : money(total(available)))+'</strong></div>'+
      '<div class="bundle-card-media"><div class="bundle-pics">'+entries.filter(([sku])=>product(sku)).slice(0,4)
        .map(([sku,q])=>'<div>'+photo(product(sku))+'<i>×'+q+'</i></div>').join("")+'</div></div><div class="bundle-card-info">'+
      '<details class="ingredients" data-bundle-details="'+esc(bundle.id)+'"><summary>Состав набора · '+entries.length+' поз.</summary><ul>'+
      entries.map(([sku,q])=>'<li>'+esc(product(sku)?.name || "Товар больше не в каталоге")+
        ' <b>× '+q+'</b></li>').join("")+'</ul></details>'+
      (hasMissing ? '<p class="rec-context own-bundle-note">Некоторые товары недоступны. Измените состав.</p>' : '')+
      '</div></div><div class="bundle-actions"><button type="button" class="primary" data-action="add-custom-bundle" data-id="'+
      esc(bundle.id)+'"'+(hasMissing ? ' disabled' : '')+'>Добавить в корзину</button>'+
      button("edit-custom-bundle","Изменить","secondary",bundle.id)+
      button("delete-custom-bundle","Удалить","own-bundle-delete",bundle.id)+'</div></article>';
  });
  return '<section class="narrow">'+heading+'<div class="own-bundle-list">'+cards.join("")+'</div></section>';
}

function customBundlePage() {
  const bundle = S.customBundle;
  return '<section class="narrow">'+pageHead(bundle.id ? "Изменить набор" : "Создать свой набор","my-bundles")+
    '<form id="custom-bundle-form"><label class="own-bundle-name">Название набора'+
    '<input id="custom-bundle-name" required maxlength="'+MAX_BUNDLE_NAME+'" value="'+esc(bundle.name)+
    '" placeholder="Например, Завтрак на выходных"></label></form>'+
    (bundle.removedUnavailable ? '<p class="rec-context">Недоступные товары убраны из черновика.</p>' : '')+
    (Object.keys(bundle.items).length ? Object.entries(bundle.items).map(([sku,q])=>row(sku,q)).join("") :
      '<div class="empty">'+svg("sets")+'<h3>Добавьте товары из каталога</h3></div>')+
    button("pick","＋ Добавить продукты","add-product")+
    '<div class="summary"><div class="total-line">Итого <b>'+money(total(bundle.items))+'</b></div>'+
    '<button type="submit" form="custom-bundle-form" class="checkout-cta"'+
    (Object.keys(bundle.items).length ? '' : ' disabled')+'>Сохранить набор</button></div></section>';
}

function cartRows() {
  const individual = Object.entries(S.session.loose_items).map(([sku,qty])=>row(sku,qty)).join("");
  return individual + S.session.bundles.map(bundle=>
    '<section class="cart-bundle" data-cart-group="'+esc(bundle.id)+'">'+
    '<header class="cart-bundle-head"><div><h2>'+esc(bundle.name)+'</h2>'+
    '<small>'+money(total(bundle.items))+'</small></div>'+
    button("remove-cart-bundle","Удалить набор","own-bundle-delete",bundle.id)+'</header>'+
    Object.entries(bundle.items).map(([sku,qty])=>row(sku,qty)).join("")+'</section>'
  ).join("");
}
function basketPage(editor) {
  const items=editor?S.draft:S.session.items, filled=Object.keys(items).length>0;
  return '<section class="narrow">'+pageHead(editor?"Изменить состав":"Корзина")+
    '<div class="rec-context">'+(editor?"Измените продукты или количество упаковок":esc(current().name)+" · "+(S.mode==="ordinary"?"Обычный режим":"С наборами"))+'</div>'+
    (filled?(editor?Object.entries(items).map(([k,q])=>row(k,q)).join(""):cartRows()):'<div class="empty">'+svg("bag")+'<h3>'+(editor?"В наборе пока пусто":"Корзина пуста")+'</h3></div>')+
    button(editor?"pick":"catalog","＋ Добавить продукты","add-product")+
    '<div class="summary"><div class="total-line">Итого <b>'+money(total(items))+'</b></div>'+
    '<button '+(filled?'':'disabled')+' data-action="'+(editor?"draft-add":"checkout")+'" class="checkout-cta">'+(editor?"Добавить в корзину":"К оформлению")+'</button></div></section>';
}
function checkoutPage() {
  return '<section class="narrow">'+pageHead("Оформление заказа","cart")+'<div class="pay-card"><b>Демонстрационный заказ</b><span>Сохраним покупки в истории профиля. Оплата и доставка отключены.</span></div>'+
    Object.entries(S.session.items).map(([k,q])=>'<div class="preview-line"><span>'+esc(product(k).name)+' × '+q+'</span><b>'+money(product(k).price*q)+'</b></div>').join("")+
    '<div class="summary"><div class="total-line">Итого <b>'+money(S.session.total)+'</b></div>'+button("place","Оформить демозаказ","checkout-cta")+'</div></section>';
}
function profilePage() {
  return '<section class="narrow">'+pageHead("Профиль")+ '<div class="person"><span class="avatar">'+esc(current().name[0])+'</span><div><h2>'+esc(current().name)+'</h2><p>'+esc(current().occupation)+'</p></div>'+
    button("roles","Сменить","secondary")+'</div><div class="section-head"><h3>Режим приложения</h3>'+modes()+'</div>'+bundleSettings()+(window.pagesRequest ? button('download-metrics','Скачать журнал эксперимента','secondary') : '')+'<h2>История заказов</h2>'+
    S.orders.map(o=>'<details class="order"><summary><span>'+date(o.ordered_at)+'<small>'+Object.keys(o.items).length+' поз. · '+(o.demo_seed?'Из демоистории':'Оформлен')+'</small></span><b>'+money(o.total_rub)+'</b></summary>'+
      Object.entries(o.items).map(([k,q])=>'<div class="preview-line"><span>'+esc(product(k).name)+' × '+q+'</span><strong>'+money(o.prices[k]*q)+'</strong></div>').join("")+'</details>').join("")+'</section>';
}
function roles() {
  const cards = S.users.map(u=>button("switch-user",'<span class="avatar">'+esc(u.name[0])+'</span><span><div class="who">'+esc(u.name)+'</div><div class="position">'+esc(u.occupation)+'</div><div class="habit">'+esc(u.habit)+'</div></span><span class="arrow">›</span>',"role-card",u.id)).join("");
  if (!S.session) {
    return '<dialog id="entry-profile" aria-labelledby="entry-title"><div class="dialog-head"><h2 id="entry-title">Выбор профиля</h2></div>'+cards+'</dialog>';
  }
  return '<section class="narrow">'+pageHead("Выберите профиль","profile")+cards+'</section>';
}
function pickerRows() {
  const list=searchProducts(S.modal.query,p=>p.available && p.id!==S.modal.sku);
  return list.slice(0,S.modal.limit).map(p=>'<div class="select-row"><div class="select-emoji">'+photo(p)+'</div><div class="select-title">'+esc(p.name)+'<small>'+esc(p.unit)+' · '+money(p.price)+'</small></div>'+button("select","Выбрать","select-choose",p.id)+'</div>').join("")+moreButton(list.length,S.modal.limit,"more-picker") || '<p class="noresults">Ничего не нашлось</p>';
}
function picker() {
  return '<dialog id="picker" aria-labelledby="picker-title"><div class="dialog-head"><h2 id="picker-title">'+(S.modal.sku?"Заменить товар":"Добавить товар")+'</h2>'+labeled("close","Закрыть",svg("close"),"back white-back")+'</div>'+
    searchBox(S.modal.query,"Поиск по каталогу","picker-search")+'<div class="picker-list" id="picker-list">'+pickerRows()+'</div></dialog>';
}
function productDetail() {
  const mock=S.detail==="reference-crab";
  const p=mock?{id:S.detail,name:"Крабовый салат Самокат",unit:"200 г",price:99,old_price:279}:product(S.detail);
  if(!p) return "";
  const q=S.session.loose_items[p.id]||0, saved=favorites().includes(p.id);
  const old=p.old_price>p.price?'<del>'+money(p.old_price)+'</del> ':'';
  const actions=mock?button("detail-discount","Посмотреть скидки","primary"):!p.available?'<p class="product-detail-unavailable">Товар недоступен</p>':
    q?'<div class="card-step">'+labeled("less","Уменьшить количество","−","",p.id)+'<b>'+q+' шт.</b>'+
      labeled("more","Увеличить количество","+","",p.id)+'</div>':
    labeled("more","Добавить в корзину",old+money(p.price)+'<b>＋</b>',"price-add",p.id);
  return '<dialog id="product-detail" aria-labelledby="product-detail-title">'+
    '<div class="product-detail-photo">'+(mock?androidArt("promo-crab"):photo(p,true,p.name))+
    labeled("close-detail","Закрыть",svg("close"),"back white-back product-detail-close")+
    (mock?"":labeled("favorite",saved?"Убрать из сохранённых":"Сохранить товар",svg("heart"),"fav "+(saved?"on":""),p.id))+'</div>'+
    '<div class="product-detail-info"><h2 id="product-detail-title">'+esc(p.name)+'</h2>'+
    '<p class="product-detail-unit">'+[p.unit,p.category,p.illustrative_photo?"Фото для примера":""].filter(Boolean).map(esc).join(" · ")+'</p>'+
    (mock?'<p class="rec-context">Пример акции. В текущем каталоге этого товара нет.</p>':'')+
    (mock || q || !p.available?'<p class="product-detail-price">'+old+money(p.price)+'</p>':'')+
    '</div><div class="product-detail-actions">'+actions+'</div></dialog>';
}
function thanks() {
  return '<section class="thanks"><div class="success-icon">✓</div><h1>Заказ оформлен</h1><p>Покупка на '+money(S.receipt.total_rub)+' сохранена в истории.</p>'+button("profile","Посмотреть заказ","primary")+button("home","На главную","secondary")+'</section>';
}
const pages={home,catalog:catalogPage,products:productsPage,cart:()=>basketPage(false),recipe:()=>basketPage(true),
  checkout:checkoutPage,thanks,roles,profile:profilePage,
  "my-bundles":myBundlesPage,"custom-bundle":customBundlePage};
function render() {
  const shop = $("#shop");
  const samePage = shop.dataset.route === S.route && shop.dataset.motionKey === routeKey();
  const previousDialog=shop.querySelector("dialog[open]");
  const dialogId=previousDialog?.id, dialogScroll=previousDialog?.scrollTop||0;
  const pickerScroll=shop.querySelector("#picker-list")?.scrollTop||0;
  const quantityBefore=new Map(samePage?[...shop.querySelectorAll(".catalog-card")].map(c=>[
     c.querySelector("[data-action='product-detail']")?.dataset.id,
     c.querySelector(".card-step b")?.textContent||""
  ]):[]);
  const cartBefore=shop.querySelector(".dock-cart")?.textContent;
  shop.dataset.motionKey=routeKey();
  const expandedBundles = new Set(samePage
    ? [...shop.querySelectorAll("details[data-bundle-details][open]")].map(el => el.dataset.bundleDetails) : []);
  const scroll = samePage
    ? [...shop.querySelectorAll(".rail")].map(el => el.scrollLeft) : [];
  shop.dataset.route = S.route;
  shop.innerHTML='<main class="page">'+pages[S.route]()+'</main>'+navBar()+(S.modal?picker():"")+(S.detail?productDetail():"");
  shop.querySelectorAll(".rail").forEach((el,i) => { el.scrollLeft=scroll[i] || 0; });
  shop.querySelectorAll("details[data-bundle-details]").forEach(el => {
    el.open = expandedBundles.has(el.dataset.bundleDetails);
  });
  if (!S.session) $("#entry-profile").showModal();
  if (S.modal) $("#picker").showModal();
  if (S.detail) $("#product-detail")?.showModal();
  const currentDialog=shop.querySelector("dialog[open]");
  if(currentDialog && currentDialog.id===dialogId) {
    currentDialog.scrollTop=dialogScroll;
    const list=shop.querySelector("#picker-list");if(list)list.scrollTop=pickerScroll;
  } else if(currentDialog && !reduceMotion()) {
    currentDialog.classList.add("motion-sheet-enter");
  }
  if(samePage && !reduceMotion()) {
    shop.querySelectorAll(".catalog-card").forEach(c=>{
      const id=c.querySelector("[data-action='product-detail']")?.dataset.id;
      const after=c.querySelector(".card-step b")?.textContent||"";
      if(quantityBefore.has(id)&&quantityBefore.get(id)!==after) {
        const control=c.querySelector(".card-step,.price-add");
        control?.animate([{transform:"scale(.90)",opacity:.75},{transform:"scale(1.035)",opacity:1},{transform:"scale(1)",opacity:1}],{duration:225,easing:motionCurve});
      }
    });
    const cart=shop.querySelector(".dock-cart");
    if(cart&&cartBefore!=null&&cartBefore!==cart.textContent)cart.animate([{transform:"scale(.88)"},{transform:"scale(1.06)"},{transform:"scale(1)"}],{duration:250,easing:motionCurve});
  }
}
function setQty(items,sku,q) {
  if(q>999) throw new Error("Максимум 999 упаковок одного товара");
  if(q>0) items[sku]=q; else delete items[sku];
}
async function update(items, scope={loose:true}) {
  try {
    S.session = await api(here("cart"),"PATCH",{revision:S.session.revision,items,...scope});
  } catch (error) {
    if (error.status !== 409) throw error;
    try {
      S.session = await api(here("cart"));
    } catch (readError) {
      if (readError.status !== 409) throw readError;
      S.session = await api("/api/users/"+S.uid+"/sessions","POST",{mode:S.mode});
    }
    render();
    throw new Error("Корзина обновилась. Повторите действие.");
  }
}
async function edit(before,after,action) {
  await api(here("edits"),"POST",{offer:S.selected.id,before,after,action});
  S.draft=after;
}
function saveCustomBundle() {
  const draft = S.customBundle;
  const name = draft.name.trim();
  if (!name || !Object.keys(draft.items).length) throw new Error("Укажите название и добавьте товары");
  if (draft.id) savedBundle(draft.id);
  const id = draft.id || crypto.randomUUID();
  localStorage.setItem(bundleKey(id), JSON.stringify({id, name, items:draft.items, updatedAt:Date.now()}));
  S.customBundle = null;
  appBack("my-bundles");
  notify("Набор сохранён");
}

function editableItems(groupId) {
  if (S.route === "custom-bundle") return S.customBundle.items;
  if (S.route === "recipe") return S.draft;
  if (!groupId) return S.session.loose_items;
  const bundle = S.session.bundles.find(bundle => bundle.id === groupId);
  if (!bundle) throw new Error("Набор не найден в корзине");
  return bundle.items;
}

async function run(a,id,groupId) {
  rememberNav();
  if(a==="navigate-back") return appBack(id);
  if(a==="product-detail" && (product(id) || id==="reference-crab")) {
    return openDetail(id);
  }
  if(a==="close-detail") return appBack();
  if(a==="detail-discount") {S.filter="Скидки"; S.query=""; S.limit=batch; return route("products");}
  if (a === "download-metrics") {
    const events = await api("/api/metrics");
    const file = new Blob([JSON.stringify(events, null, 2)], {type:"application/json"});
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = "samokat-experiment.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return;
  }
  if (S.receipt && a!=="place") {
    await enter(S.uid,S.mode);
  }
  if(a==="mode" || a==="switch-user") {
    if(a==="mode" && id===S.mode) return;
    const firstEntry = !S.session;
    const dest=S.route==="profile" && a==="mode"?"profile":"home";
    await enter(a==="switch-user"?id:S.uid,a==="mode"?id:S.mode); return route(firstEntry && location.hash !== "#roles" ? readRoute() : dest, firstEntry);
  }
  if (a === "new-custom-bundle") {
    S.customBundle = {id:null, name:"", items:{}};
    route("custom-bundle");
    $("#custom-bundle-name").focus();
    return;
  }
  if (a === "edit-custom-bundle") {
    const bundle = savedBundle(id);
    const items = availableBundleItems(bundle);
    S.customBundle = {...bundle, items,
      removedUnavailable:Object.keys(items).length !== Object.keys(bundle.items).length};
    return route("custom-bundle");
  }
  if (a === "delete-custom-bundle") {
    const bundle = savedBundle(id);
    if (!window.confirm("Удалить набор «"+bundle.name+"»?")) return;
    localStorage.removeItem(bundleKey(id));
    notify("Набор удалён");
    return render();
  }
  if (a === "add-custom-bundle") {
    const bundle = savedBundle(id);
    const items = availableBundleItems(bundle);
    if (Object.keys(items).length !== Object.keys(bundle.items).length) {
      throw new Error("В наборе есть недоступные товары. Измените состав.");
    }
    await update(items,{bundle_name:bundle.name});
    notify("Набор добавлен в корзину");
    return render();
  }
  if(a==="reset-recommendations") {
    const page=await api(here("recommendations/reset"),"POST",{version:S.bundleVersion});
    Object.assign(S,{bundles:page.bundles,bundleVersion:page.version,moreBundles:page.has_more});
    notify("Исключения сброшены");
    return;
  }
  if(a==="refresh-bundles") {
    const control=$(".refresh-bundles");
    control.disabled=true;
    try {
      const page=await api(here("recommendations/refresh"),"POST",{version:S.bundleVersion});
      Object.assign(S,{bundles:page.bundles,bundleVersion:page.version,moreBundles:page.has_more});
      render();
      $(".refresh-bundles")?.focus({preventScroll:true});
      if(!page.has_more) notify("Все наборы просмотрены");
    } finally { control.disabled=false; }
    return;
  }
  if(a==="more-results") {S.limit+=batch; $("#results").innerHTML=results(); return;}
  if(a==="more-picker") {S.modal.limit+=batch; $("#picker-list").innerHTML=pickerRows(); return;}
  if(a==="recipe" || a==="bundle-add" || a==="draft-add") {
    const b=a==="draft-add"?S.selected:S.bundles.find(x=>x.id===id);
    if(!b) throw new Error("Откройте набор ещё раз");
    if(a==="recipe") {S.selected=b; S.draft={...b.items}; return route("recipe");}
    await update(a==="draft-add"?S.draft:b.items,{offer:b.id});
    notify("Набор добавлен в корзину"); return render();
  }
  if(a==="place") {
    await stopVisit();
    S.receipt=await api(here("checkout"),"POST",{revision:S.session.revision});
    S.session={...S.session,items:{},loose_items:{},bundles:[],total:0}; return route("thanks");
  }
  if (a === "remove-cart-bundle") {
    await update({}, {group_id:id});
    notify("Набор удалён из корзины");
    return render();
  }
  if(["less","more","row-less","row-more","remove"].includes(a)) {
    const custom=S.route==="custom-bundle", editor=S.route==="recipe";
    const before=editableItems(groupId), after={...before};
    const q=(after[id]||0)+(["less","row-less"].includes(a)?-1:1);
    setQty(after,id,a==="remove"?0:q);
    if(custom) S.customBundle.items=after;
    else if(editor) await edit(before,after,after[id]?"quantity":"remove"); else await update(after,groupId ? {group_id:groupId} : undefined);
    if(a==="more" && !before[id]) notify("Товар в корзине");
    return render();
  }
  if(a==="replace" || a==="pick") {S.modal={sku:a==="replace"?id:null,query:"",limit:batch,groupId}; return render();}
  if(a==="close") {await dismissMotion(); S.modal=null; return render();}
  if(a==="select") {
    const custom=S.route==="custom-bundle", editor=S.route==="recipe";
    const group = S.modal.groupId;
    const before=editableItems(group), after={...before};
    const old=S.modal.sku, qty=old?after[old]:1;
    if(old) delete after[old]; setQty(after,id,(after[id]||0)+qty);
    if(custom) S.customBundle.items=after;
    else if(editor) await edit(before,after,old?"replace":"add"); else await update(after,group ? {group_id:group} : undefined);
    await dismissMotion(); S.modal=null; return render();
  }
  if(a==="favorite") {
    const fav=new Set(favorites()); if(fav.has(id)) fav.delete(id); else fav.add(id);
    localStorage.setItem(favKey(),JSON.stringify([...fav])); return render();
  }
  const filters={discount:"Скидки",new:"Новинки",favorites:"Сохранёнки",search:"Все"};
  if(a==="filter" || Object.hasOwn(filters,a)) {
    S.filter=a==="filter"?id:filters[a]; if(a!=="filter" || S.route!=="products") S.query="";
    S.limit=batch; route("products"); if(a==="search") $("#catalog-search").focus(); return;
  }
  if(a==="profile") S.orders=await api("/api/users/"+S.uid+"/orders");
  if(a==="home") S.filter="Все";
  if(pages[a]) route(a);
}
let busy=false;
async function guarded(fn) {
  if(busy) return;
  busy=true; $("#shop").setAttribute("aria-busy","true");
  try { await fn(); } catch(e) {
    if(e.status===409) {
      try {await enter(S.uid,S.mode); route("cart",true);} catch {}
    }
    notify(e.message || "Проверьте соединение");
  } finally {busy=false; $("#shop").removeAttribute("aria-busy");if(pendingPop)queueMicrotask(syncHistory);}
}
document.addEventListener("click",e=>{
  const toggle=e.target.closest(".list-toggle");
  if(toggle){
    const bundle=S.bundles.find(b=>String(b.id)===toggle.dataset.bundleId);
    const expand=!expandedLists.has(bundle);
    if(expand) expandedLists.add(bundle); else expandedLists.delete(bundle);
    toggle.setAttribute("aria-expanded",String(expand));
    toggle.textContent=expand?"Свернуть список":"Раскрыть список";
    return;
  }
  const b=e.target.closest("[data-action]");
  if(b && !b.disabled) guarded(()=>run(b.dataset.action,b.dataset.id,b.closest("[data-cart-group]")?.dataset.cartGroup));
  else if((e.target.id==="picker" || e.target.id==="product-detail") && e.target===e.currentTarget?.activeElement) {
    const r=e.target.getBoundingClientRect();
    if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) guarded(()=>run(e.target.id==="picker"?"close":"close-detail"));
  }
});
document.addEventListener("cancel",e=>{if(e.target.id==="entry-profile"){e.preventDefault(); return;} if(e.target.id==="picker" || e.target.id==="product-detail"){e.preventDefault(); guarded(()=>run(e.target.id==="picker"?"close":"close-detail"));}},true);
document.addEventListener("submit",e=>{
  if (e.target.id !== "custom-bundle-form") return;
  e.preventDefault();
  guarded(saveCustomBundle);
});
document.addEventListener("input",e=>{
  if(e.target.id==="custom-bundle-name") S.customBundle.name=e.target.value;
  if(e.target.id==="catalog-search"){S.limit=batch; S.query=e.target.value; $("#results").innerHTML=results();}
  if(e.target.id==="picker-search"){S.modal.limit=batch; S.modal.query=e.target.value; $("#picker-list").innerHTML=pickerRows();}
});
function readRoute() {
  const [page,query]=location.hash.slice(1).split("?");
  if(page==="products") {
    S.filter=new URLSearchParams(query).get("category") || "Все";
    S.query="";
    S.limit=batch;
  }
  return page || "home";
}
let pendingPop=false;
async function syncHistory() {
  if(!S.session)return;
  if(busy){pendingPop=true;return;}
  pendingPop=false;
  await guarded(async()=>{
    rememberNav();
    const state=history.state?.shopNav;
    const view=state?.token===navToken?(navViews.get(state.id)||state):null;
    const page=view?.page||readRoute();
    const oldDetail=S.detail;
    if(oldDetail && oldDetail!==view?.detail) await dismissMotion();
    if(S.receipt && page!=="thanks") await enter(S.uid,S.mode);
    route(page,true,view);
    if(oldDetail && !S.detail) [...document.querySelectorAll('[data-action="product-detail"]')].find(el=>el.dataset.id===oldDetail)?.focus({preventScroll:true});
  });
}
window.addEventListener("popstate",syncHistory);
async function init() {
  const [users,products]=await Promise.all([api("/api/users"),api("/api/catalog")]);
  S.limit=batch;
  for(const p of products) p.searchText=norm([p.name,p.category,p.department,p.group,...p.sections].join(" "));
  S.users=users; S.products=new Map(products.map(p=>[p.id,p]));
  await enter(users.some(u=>u.id===S.uid) ? S.uid : users[0].id, "personal");
  route(readRoute(),true);
}
init().catch(()=>{$("#shop").innerHTML='<div class="loading"><h2>Магазин временно недоступен</h2><p>Обновите страницу и проверьте, разрешено ли браузеру сохранять данные сайта.</p><button class="primary" onclick="location.reload()">Попробовать снова</button></div>';});
