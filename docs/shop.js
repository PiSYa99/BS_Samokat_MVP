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
  chevron:'<path d="m10 5 7 7-7 7"/>', back:'<path d="m14 5-7 7 7 7"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  edit:'<path d="m4 17 12-12 4 4L8 21H4zM14 7l4 4"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>'
};
const svg = (k) => '<svg aria-hidden="true" class="ic" viewBox="0 0 24 24">'+(paths[k] || icon(k))+'</svg>';
const S = {users:[], products:new Map(), bundles:[], orders:[], session:null,
  uid:localStorage.getItem("shop.user") || "katya",
  mode:localStorage.getItem("shop.mode") === "ordinary" ? "ordinary" : "personal",
  route:"home", draft:null, selected:null, customBundle:null, detail:null, modal:null, query:"", filter:"Все", receipt:null};
const current = () => S.users.find(u => u.id === S.uid);
const product = (sku) => S.products.get(sku);
const total = (items) => Object.entries(items).reduce((n,[sku,q])=>n+product(sku).price*q,0);
const vegetableShelf = "Овощи, грибы и зелень";
const batch = 40;
const photo = p => '<img src="assets/'+esc(p.image)+'.jpg?v=5" alt="" loading="lazy" decoding="async">';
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
  Object.assign(S,{uid:user,mode,session,bundles:page.bundles,bundleVersion:page.version,moreBundles:page.has_more,orders,modal:null,detail:null,selected:null,draft:null,customBundle:null,
    filter:"Все",query:"",receipt:null});
  localStorage.setItem("shop.user",user); localStorage.setItem("shop.mode",mode);
}
function route(page, replace=false) {
  const allowed=["home","catalog","products","cart","profile","roles","recipe","my-bundles","custom-bundle","checkout","thanks"];
  if (!allowed.includes(page) || (page==="recipe" && !S.draft) ||
      (page==="custom-bundle" && !S.customBundle) ||
      (page==="thanks" && !S.receipt) || (page==="checkout" && !Object.keys(S.session.items).length)) page="home";
  S.route=page; S.modal=null; S.detail=null;
  const hash=page==="products" && S.filter!=="Все" ? "#products?"+new URLSearchParams({category:S.filter}) : "#"+page;
  if (location.hash!==hash) history[replace?"replaceState":"pushState"](null,"",hash);
  render(); syncVisit(); window.scrollTo(0,0);
}
function navBar() {
  if (!S.session) return "";
  if (S.route === "home" || S.route === "catalog") {
    const cartLabel = S.session.total ? money(S.session.total) : "";
    return '<nav class="home-dock" aria-label="Основная навигация">'+
      button("search",svg("search")+"Поиск","dock-search")+
      labeled("my-bundles","Мои наборы",svg("sets"),"dock-cart")+
      labeled("cart","Корзина · "+money(S.session.total),svg("bag")+cartLabel,
        "dock-cart"+(cartLabel?" filled":""))+'</nav>';
  }
  return '<nav class="bottom-nav" aria-label="Основная навигация">'+
    [["home","home","Главная"],["catalog","catalog","Каталог"],["my-bundles","sets","Мои наборы"],["cart","bag","Корзина"],["profile","user","Профиль"]].map(([p,i,t])=>
      button(p,svg(i)+'<span>'+t+(p==="cart" && S.session.total ? ' · '+money(S.session.total) : '')+'</span>',"tab "+(S.route===p?"active":""))).join("")+'</nav>';
}
function modes() {
  return '<div class="modes" role="group" aria-label="Режим приложения">'+[["ordinary","Обычный"],["personal","С наборами"]].map(([id,t])=>
    '<button data-action="mode" data-id="'+id+'" aria-pressed="'+(id===S.mode)+'">'+t+'</button>').join("")+'</div>';
}
function card(p) {
  const q=S.session.loose_items[p.id] || 0;
  const saved=favorites().includes(p.id);
  const deal=p.available && p.old_price>p.price;
  return '<article class="catalog-card" data-action="product-detail" data-id="'+esc(p.id)+'"><div class="card-photo">'+
    labeled("product-detail","О товаре · "+p.name,photo(p),"card-open",p.id)+
    (deal?'<span class="sale">−'+Math.round((1-p.price/p.old_price)*100)+'%</span>':'')+
    labeled("favorite",saved?"Убрать из сохранённых":"Сохранить товар",svg("heart"),"fav "+(saved?"on":""),p.id)+'</div>'+
    '<div class="card-name">'+esc(p.name)+'</div><small>'+[esc(p.unit),p.illustrative_photo?"Фото для примера":""].filter(Boolean).join(" · ")+'</small>'+
    ( !p.available ? '<small>Цена уточняется</small>' : q?'<div class="card-step">'+labeled("less","Уменьшить количество","−","",p.id)+'<b>'+q+' шт.</b>'+labeled("more","Увеличить количество","+","",p.id)+'</div>':
    labeled("more","Добавить в корзину · "+p.name+" · "+money(p.price),
      (deal?'<del>'+p.old_price+'</del> ':'')+money(p.price)+'<b>＋</b>',"price-add",p.id))+'</article>';
}
const productInfoPhoto = (p, cls) => labeled("bundle-product-detail","О товаре · "+p.name,photo(p),cls,p.id);
const productInfoName = (p, cls) => button("bundle-product-detail",esc(p.name),cls,p.id);

function bundlePhotos(entries) {
  return entries.filter(([sku])=>product(sku)).slice(0,4).map(([sku,qty])=>
    '<div>'+productInfoPhoto(product(sku),"bundle-product-photo")+'<i>×'+qty+'</i></div>'
  ).join("");
}

function bundleIngredients(entries) {
  return entries.map(([sku,qty]) => {
    const p = product(sku);
    return '<li>'+(p ? productInfoName(p,"bundle-product-name") : "Товар больше не в каталоге")+
      ' <b>× '+qty+'</b></li>';
  }).join("");
}

function recCard(b,i) {
  const entries=Object.entries(b.items);
  return '<article class="bundle tone-'+i+'"><div class="bundle-body"><div class="bundle-title"><h3>'+esc(b.name)+'</h3><strong>'+money(b.total)+'</strong></div>'+
    '<div class="bundle-pics">'+bundlePhotos(entries)+'</div>'+
    '<details class="ingredients" data-bundle-details="'+esc(b.id)+'"><summary>Состав набора · '+entries.length+' поз.</summary><ul>'+bundleIngredients(entries)+'</ul></details></div>'+
    '<div class="bundle-actions">'+button("bundle-add","Добавить в корзину","primary",b.id)+button("recipe","Изменить состав","secondary",b.id)+'</div></article>';
}
function collections(products) {
  const featured = ["sandwich","croissant","juice","snickers","greens","milk"];
  const tiles = featured.map(image => products.find(p => p.image === image)).filter(Boolean);
  return '<section class="collection-section"><h2>Подборки</h2>'+
    '<div class="collection-rail rail" aria-label="Подборки продуктов">'+tiles.map(p =>
      button("filter",'<span class="collection-photo">'+photo(p)+'</span><span>'+esc(p.category)+'</span>',
        "collection-tile",p.category)).join("")+'</div></section>';
}
function home() {
  const products = [...S.products.values()];
  const deals = products.filter(p => p.old_price > p.price);
  const links=[["catalog","catalog","Каталог"],["discount","percent","Скидки"],["new","new","Что нового"],["profile","repeat","Заказывали"],["favorites","heart","Сохранёнки"]];
  const hero = '<section class="storefront"><div class="storefront-top">'+
    '<div><strong>Гашека, 7</strong><small>Доставка от 67 минут</small></div>'+
    labeled("profile","Профиль · "+current().name,svg("user"),"hero-profile")+
    '</div><h1>'+button("filter","Что взять к завтраку? "+svg("chevron"),"story-link","К завтраку")+'</h1></section>';
  const shortcuts = '<nav class="shortcuts" aria-label="Разделы магазина">'+links.map(([a,i,t]) =>
    button(a,'<span class="nav-circle">'+svg(i)+'</span>'+t,"shortcut")).join("")+'</nav>';
  const offers = S.mode==="personal" ? '<section><div class="section-head"><h2>Собрали для вас</h2>'+
    (S.moreBundles ? button("refresh-bundles",svg("repeat")+"Обновить","refresh-bundles") : '<span class="rec-context">Все наборы просмотрены</span>')+'</div>'+
    '<div class="rec-context">По истории покупок · '+esc(current().name)+'</div>'+
    '<div class="bundles rail">'+S.bundles.map(recCard).join("")+'</div></section>' : "";
  const saleShelf = deals.length ? '<section><div class="section-head"><h2>Выгодная полка</h2>'+
    button("discount","Больше "+svg("chevron"),"shelf-more")+'</div><div class="deal-rail rail">'+
    button("discount",'<span>Все скидки<br>и акции</span><strong>до −'+Math.max(...deals.map(p=>Math.round(100*(1-p.price/p.old_price))))+'%</strong>',"sale-ticket")+
    deals.slice(0,6).map(card).join("")+'</div></section>' : "";
  const ownBundles = '<div class="own-bundle-links">'+button("new-custom-bundle","Создать свой набор","primary")+
    button("my-bundles","Мои наборы","text-btn")+'</div>';
  return hero+'<div class="store-sheet">'+shortcuts+collections(products)+ownBundles+offers+saleShelf+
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
  if(f==="К завтраку") return p.category==="Завтраки" || ["coffee","croissant","yogurt","milk"].includes(p.image);
  return f==="Все" || p.category===f || p.department===f;
}
function pageHead(title,back="home") {
  return '<div class="page-head">'+labeled(back,"Назад",svg("back"),"back white-back")+'<h1>'+esc(title)+'</h1></div>';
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
    if (!tiles.has(p.category)) tiles.set(p.category,p);
  }
  const tile = (label,p) => button("filter",'<span>'+esc(label)+'</span>'+photo(p),"category-tile",label);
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
function row(sku,q,inBundle=false) {
  const p=product(sku);
  const image = inBundle ? productInfoPhoto(p,"prod-img bundle-row-photo") : '<div class="prod-img">'+photo(p)+'</div>';
  const name = inBundle ? productInfoName(p,"prod-name bundle-product-name") : '<div class="prod-name">'+esc(p.name)+'</div>';
  return '<div class="product-row">'+image+'<div class="prod-content">'+name+
    '<div class="prod-unit">'+esc(p.unit)+' · '+money(p.price)+' за уп.</div>'+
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
    return '<article class="bundle"><div class="bundle-title"><h3>'+esc(bundle.name)+'</h3><strong>'+
      (hasMissing ? "" : money(total(available)))+'</strong></div>'+
      '<div class="bundle-pics">'+bundlePhotos(entries)+'</div>'+
      '<details class="ingredients" data-bundle-details="'+esc(bundle.id)+'"><summary>Состав набора · '+entries.length+' поз.</summary><ul>'+
      bundleIngredients(entries)+'</ul></details>'+
      (hasMissing ? '<p class="rec-context own-bundle-note">Некоторые товары недоступны. Измените состав.</p>' : '')+
      '<div class="bundle-actions"><button type="button" class="primary" data-action="add-custom-bundle" data-id="'+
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
    (Object.keys(bundle.items).length ? Object.entries(bundle.items).map(([sku,q])=>row(sku,q,true)).join("") :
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
    Object.entries(bundle.items).map(([sku,qty])=>row(sku,qty,true)).join("")+'</section>'
  ).join("");
}
function basketPage(editor) {
  const items=editor?S.draft:S.session.items, filled=Object.keys(items).length>0;
  return '<section class="narrow">'+pageHead(editor?S.selected.name:"Корзина")+
    '<div class="rec-context">'+(editor?"Измените продукты или количество упаковок":esc(current().name)+" · "+(S.mode==="ordinary"?"Обычный режим":"С наборами"))+'</div>'+
    (filled?(editor?Object.entries(items).map(([k,q])=>row(k,q,true)).join(""):cartRows()):'<div class="empty">'+svg("bag")+'<h3>'+(editor?"В наборе пока пусто":"Корзина пуста")+'</h3></div>')+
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
    button("roles","Сменить","secondary")+'</div><div class="section-head"><h3>Режим приложения</h3>'+modes()+'</div>'+(window.pagesRequest ? button('download-metrics','Скачать журнал эксперимента','secondary') : '')+'<h2>История заказов</h2>'+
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
  const p = product(S.detail.sku);
  const qty = S.session.loose_items[p.id] || 0;
  const discounted = p.old_price > p.price;
  const facts = [p.unit, p.department || p.category, p.group].filter(Boolean);
  return '<dialog id="product-detail" aria-labelledby="product-detail-title">'+
    labeled("close-product","Закрыть",svg("close"),"back white-back product-detail-close")+
    '<div class="product-detail-photo">'+photo(p)+'</div>'+
    (p.illustrative_photo ? '<p class="product-detail-note">Фото для примера</p>' : '')+
    '<h2 id="product-detail-title">'+esc(p.name)+'</h2>'+
    '<p class="product-detail-meta">'+[...new Set(facts)].map(esc).join(" · ")+'</p>'+
    (p.available ? '<div class="product-detail-footer"><div class="product-detail-price">'+
      '<strong>'+money(p.price)+'</strong>'+(discounted ? '<del>'+money(p.old_price)+'</del>' : '')+'</div>'+
      (S.detail.preview ? "" : qty ? '<div class="product-detail-qty"><div class="quantity">'+
        labeled("detail-less","Уменьшить количество","−","",p.id)+
        '<span role="status" aria-label="Количество в корзине">'+qty+'</span>'+
        labeled("detail-more","Увеличить количество","+","",p.id)+'</div></div>' :
        button("detail-more","В корзину","primary",p.id))+'</div>' :
      '<p class="product-detail-price">Цена уточняется</p>')+'<p class="product-detail-error" role="alert"></p></dialog>';
}

function thanks() {
  return '<section class="thanks"><div class="success-icon">✓</div><h1>Заказ оформлен</h1><p>Покупка на '+money(S.receipt.total_rub)+' сохранена в истории.</p>'+button("profile","Посмотреть заказ","primary")+button("home","На главную","secondary")+'</section>';
}
const pages={home,catalog:catalogPage,products:productsPage,cart:()=>basketPage(false),recipe:()=>basketPage(true),
  checkout:checkoutPage,thanks,roles,profile:profilePage,
  "my-bundles":myBundlesPage,"custom-bundle":customBundlePage};
function render() {
  const shop = $("#shop");
  const samePage = shop.dataset.route === S.route;
  const detailFocus = document.activeElement?.closest("#product-detail")
    ? document.activeElement.dataset.action : null;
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
  if (S.detail) {
    const details = $("#product-detail");
    details.showModal();
    if (detailFocus) {
      (details.querySelector('[data-action="'+detailFocus+'"]') ||
        details.querySelector('[data-action="detail-more"]'))?.focus({preventScroll:true});
    }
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
  route("my-bundles",true);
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

const detailTriggers = () => [...document.querySelectorAll("button[data-action$=product-detail]")];

async function run(a,id,groupId,source) {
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
  if (a === "product-detail" || a === "bundle-product-detail") {
    if (!product(id)) return;
    const trigger = source.matches("button") ? source : source.querySelector(".card-open");
    S.detail = {sku:id, triggerIndex:detailTriggers().indexOf(trigger), preview:a==="bundle-product-detail"};
    return render();
  }
  if (a === "close-product") {
    const {triggerIndex} = S.detail;
    S.detail = null;
    render();
    detailTriggers()[triggerIndex]?.focus({preventScroll:true});
    return;
  }
  if (a === "detail-more" || a === "detail-less") {
    const items = {...S.session.loose_items};
    setQty(items,id,(items[id] || 0) + (a === "detail-more" ? 1 : -1));
    await update(items);
    return render();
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
  if(a==="refresh-bundles") {
    const control=$('[data-action="refresh-bundles"]');
    control.disabled=true;
    control.textContent="Обновляем…";
    try {
      const page=await api(here("recommendations/refresh"),"POST",{version:S.bundleVersion});
      Object.assign(S,{bundles:page.bundles,bundleVersion:page.version,moreBundles:page.has_more});
      render();
      const shelf=$(".bundles");
      if(shelf) shelf.scrollLeft=0;
      $('[data-action="refresh-bundles"]')?.focus({preventScroll:true});
      notify("Наборы обновлены");
    } finally {
      control.disabled=false;
      control.innerHTML=svg("repeat")+"Обновить";
    }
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
  if(a==="close") {S.modal=null; return render();}
  if(a==="select") {
    const custom=S.route==="custom-bundle", editor=S.route==="recipe";
    const group = S.modal.groupId;
    const before=editableItems(group), after={...before};
    const old=S.modal.sku, qty=old?after[old]:1;
    if(old) delete after[old]; setQty(after,id,(after[id]||0)+qty);
    if(custom) S.customBundle.items=after;
    else if(editor) await edit(before,after,old?"replace":"add"); else await update(after,group ? {group_id:group} : undefined);
    S.modal=null; return render();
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
    const message = e.message || "Проверьте соединение";
    const detailError = $("#product-detail .product-detail-error");
    if (detailError) detailError.textContent = message;
    else notify(message);
  } finally {busy=false; $("#shop").removeAttribute("aria-busy");}
}
document.addEventListener("click",e=>{
  const b=e.target.closest("[data-action]");
  if(b && !b.disabled) guarded(()=>run(b.dataset.action,b.dataset.id,b.closest("[data-cart-group]")?.dataset.cartGroup,b));
  else if(e.target.id==="product-detail" || (e.target.id==="picker" && e.target===e.currentTarget?.activeElement)) {
    const r=e.target.getBoundingClientRect();
    if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) guarded(()=>run(e.target.id==="product-detail"?"close-product":"close"));
  }
});
document.addEventListener("cancel",e=>{if(e.target.id==="entry-profile"){e.preventDefault(); return;} if(e.target.id==="picker" || e.target.id==="product-detail"){e.preventDefault(); guarded(()=>run(e.target.id==="picker"?"close":"close-product"));}},true);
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
window.addEventListener("popstate",()=>guarded(async()=>{
  if (!S.session) return;
  const page=readRoute();
  if(S.receipt && page!=="thanks") await enter(S.uid,S.mode);
  route(page,true);
}));
async function init() {
  const [users,products]=await Promise.all([api("/api/users"),api("/api/catalog")]);
  S.limit=batch;
  for(const p of products) p.searchText=norm([p.name,p.category,p.department,p.group,...p.sections].join(" "));
  S.users=users; S.products=new Map(products.map(p=>[p.id,p]));
  S.route="roles";
  render();
}
init().catch(()=>{$("#shop").innerHTML='<div class="loading"><h2>Магазин временно недоступен</h2><p>Обновите страницу и проверьте, разрешено ли браузеру сохранять данные сайта.</p><button class="primary" onclick="location.reload()">Попробовать снова</button></div>';});
