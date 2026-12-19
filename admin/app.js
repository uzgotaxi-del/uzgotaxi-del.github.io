'use strict';
const cfg = window.TEZOL_CONFIG;
const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sum = (n) => (n == null ? '—' : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm");
const dt = (s) => s ? new Date(s).toLocaleString('uz-UZ', { dateStyle: 'short', timeStyle: 'short' }) : '';
const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Math.round(Number(v)));

const STATUS = {
  new: 'Yangi', confirmed: 'Tasdiqlandi', shipping: "Yo'lda",
  delivered: 'Yetkazildi', returned: 'Qaytdi', cancelled: 'Bekor qilindi',
};
const AJ = { pending: 'Kutilmoqda', sent: 'Yuborildi', failed: 'Xato', manual: "Qo'lda kiritildi" };

let categories = [];

// Supabase javobidan xatoni ajratib oladi.
function ok({ data, error, count }) {
  if (error) {
    if (error.code === 'PGRST301' || /JWT/i.test(error.message)) logout();
    throw new Error(error.message);
  }
  return count !== undefined && count !== null ? { data, count } : data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2500);
}
function openModal(html) { $('#modalBody').innerHTML = html; $('#modal').showModal(); }
function closeModal() { $('#modal').close(); }

async function logout() {
  await sb.auth.signOut().catch(() => {});
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#password').value });
  if (error) { $('#loginErr').textContent = "Email yoki parol noto'g'ri"; return; }
  await start();
});
$('#logout').addEventListener('click', logout);
$('#nav').addEventListener('click', (e) => { if (e.target.dataset.page) location.hash = e.target.dataset.page; });
window.addEventListener('hashchange', route);

async function start() {
  const { data: isAdmin } = await sb.rpc('is_admin');
  if (isAdmin !== true) {
    await sb.auth.signOut();
    $('#login').classList.remove('hidden');
    $('#loginErr').textContent = "Bu akkaunt admin emas. README'dagi 'Admin qo'shish' bo'limini bajaring.";
    return;
  }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  route();
}

const pages = { dashboard, orders, products, categories: categoriesPage, banners, reviews: reviewsPage, settings: settingsPage };
function route() {
  let p = location.hash.slice(1) || 'dashboard';
  if (!pages[p]) p = 'dashboard';
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === p));
  pages[p]().catch((e) => toast(e.message));
}

// ---------- Rasm yuklash (Supabase Storage) ----------
async function uploadImages(files) {
  const urls = [];
  for (const f of files) {
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { toast('Faqat JPG, PNG yoki WEBP'); continue; }
    if (f.size > 5 * 1024 * 1024) { toast('Rasm 5 MB dan katta'); continue; }
    const ext = f.type.split('/')[1].replace('jpeg', 'jpg');
    const path = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
    ok(await sb.storage.from('images').upload(path, f, { contentType: f.type, cacheControl: '2592000' }));
    urls.push(sb.storage.from('images').getPublicUrl(path).data.publicUrl);
  }
  return urls;
}

// ---------- Bosh sahifa ----------
async function dashboard() {
  const s = ok(await sb.rpc('admin_stats'));
  const b = s.byStatus || {};
  const n = (k) => b[k] || 0;
  $('#main').innerHTML = `
    ${s.failed ? `<div class="notice">Alijahon'ga yuborishda xato bo'lgan buyurtmalar: <b>${s.failed}</b>. <a href="#orders" onclick="sessionStorage.setItem('aj','failed')">Ko'rish</a></div>` : ''}
    <div class="grid stats">
      ${stat('Bugungi buyurtmalar', s.today)}
      ${stat('Yangi', n('new'))}
      ${stat("Yo'lda", n('shipping') + n('confirmed'))}
      ${stat('Yetkazildi', n('delivered'))}
      ${stat('Qaytdi / bekor', n('returned') + n('cancelled'))}
      ${stat('Olingan foyda', sum(s.profit))}
      ${stat('Kutilayotgan foyda', sum(s.expected))}
      ${stat('Mahsulotlar', s.products)}
    </div>
    <p class="muted" style="margin-top:16px">"Kutilmoqda" holatidagi buyurtmalar Alijahon'ga hali yuborilmagan. Xato bo'lsa, buyurtmani ochib "Qayta yuborish"ni bosing yoki Alijahon kabinetiga qo'lda kiritib, "Qo'lda kiritildi" deb belgilang.</p>`;
}
const stat = (l, v) => `<div class="card stat"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div></div>`;

// ---------- Buyurtmalar ----------
const ordState = { status: '', q: '', offset: 0, alijahon: '' };
async function orders() {
  const aj = sessionStorage.getItem('aj');
  if (aj) { ordState.alijahon = aj; sessionStorage.removeItem('aj'); }
  let q = sb.from('orders').select('*', { count: 'exact' }).order('id', { ascending: false })
    .range(ordState.offset, ordState.offset + 49);
  if (ordState.status) q = q.eq('status', ordState.status);
  if (ordState.alijahon) q = q.eq('alijahon_status', ordState.alijahon);
  const term = ordState.q.replace(/[,()*%"\\]/g, ' ').trim();
  if (term) q = q.or(`phone.ilike.*${term}*,customer_name.ilike.*${term}*,product_title.ilike.*${term}*`);
  const { data: rows, count: total } = ok(await q);

  $('#main').innerHTML = `
    <div class="toolbar">
      <h2>Buyurtmalar <span class="muted">(${total})</span></h2>
      <input id="oq" placeholder="Telefon, ism yoki mahsulot" value="${esc(ordState.q)}">
      <select id="ost"><option value="">Barcha holatlar</option>
        ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === ordState.status ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      <select id="oaj"><option value="">Alijahon: barchasi</option>
        ${Object.entries(AJ).map(([k, v]) => `<option value="${k}" ${k === ordState.alijahon ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
    </div>
    ${rows.length ? `<table>
      <thead><tr><th>#</th><th>Mijoz</th><th class="hide-sm">Mahsulot</th><th class="num">Summa</th><th>Holat</th><th class="hide-sm">Alijahon</th><th class="hide-sm">Sana</th></tr></thead>
      <tbody>${rows.map((o) => `
        <tr data-id="${o.id}" style="cursor:pointer">
          <td>${o.id}</td>
          <td><b>${esc(o.customer_name)}</b><br><span class="muted">${esc(o.phone)}</span></td>
          <td class="hide-sm">${esc(o.product_title)} × ${o.quantity}</td>
          <td class="num">${sum(o.price * o.quantity)}</td>
          <td><span class="badge b-${o.status}">${STATUS[o.status]}</span></td>
          <td class="hide-sm"><span class="badge b-${o.alijahon_status}">${AJ[o.alijahon_status] || esc(o.alijahon_status)}</span></td>
          <td class="hide-sm muted">${dt(o.created_at)}</td>
        </tr>`).join('')}</tbody></table>
      <div class="pager">
        <button class="btn sm" id="prev" ${ordState.offset ? '' : 'disabled'}>← Oldingi</button>
        <span class="muted">${ordState.offset + 1}–${ordState.offset + rows.length} / ${total}</span>
        <button class="btn sm" id="next" ${ordState.offset + rows.length < total ? '' : 'disabled'}>Keyingi →</button>
      </div>` : '<div class="card empty">Buyurtmalar yo\'q</div>'}`;
  let t;
  $('#oq').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { ordState.q = e.target.value; ordState.offset = 0; orders(); }, 400); });
  $('#ost').addEventListener('change', (e) => { ordState.status = e.target.value; ordState.offset = 0; orders(); });
  $('#oaj').addEventListener('change', (e) => { ordState.alijahon = e.target.value; ordState.offset = 0; orders(); });
  $('#prev')?.addEventListener('click', () => { ordState.offset = Math.max(0, ordState.offset - 50); orders(); });
  $('#next')?.addEventListener('click', () => { ordState.offset += 50; orders(); });
  document.querySelectorAll('tr[data-id]').forEach((tr) =>
    tr.addEventListener('click', () => orderDetail(rows.find((o) => o.id === Number(tr.dataset.id)))));
}

function orderDetail(o) {
  openModal(`
    <h3>Buyurtma #${o.id}</h3>
    <p><b>${esc(o.customer_name)}</b> · <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></p>
    <p>📍 ${esc(o.region)}${o.address ? ', ' + esc(o.address) : ''}</p>
    <p>📦 ${esc(o.product_title)} × ${o.quantity} = <b>${sum(o.price * o.quantity)}</b><br>
       <span class="muted">Sizning foydangiz: ${sum(o.commission)}</span></p>
    ${o.comment ? `<p>💬 ${esc(o.comment)}</p>` : ''}
    <p class="muted">${dt(o.created_at)}</p>
    <div class="field"><label>Holat</label>
      <select id="ostatus">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>Izoh (faqat siz ko'rasiz)</label><textarea id="onote" rows="2">${esc(o.admin_note)}</textarea></div>
    <div class="field"><label>Alijahon: <span class="badge b-${o.alijahon_status}">${AJ[o.alijahon_status] || esc(o.alijahon_status)}</span></label>
      ${o.alijahon_response ? `<pre class="resp">${esc(o.alijahon_response)}</pre>` : ''}
      <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap">
        <button class="btn sm" id="resend">Alijahon'ga qayta yuborish</button>
        <button class="btn sm" id="manual">Qo'lda kiritildi deb belgilash</button>
      </div></div>
    <div class="actions"><button class="btn" id="mclose">Yopish</button><button class="btn primary" id="osave">Saqlash</button></div>`);
  $('#mclose').onclick = closeModal;
  $('#osave').onclick = async () => {
    try {
      ok(await sb.from('orders').update({ status: $('#ostatus').value, admin_note: $('#onote').value, updated_at: new Date().toISOString() }).eq('id', o.id));
      closeModal(); toast('Saqlandi'); orders();
    } catch (e) { toast(e.message); }
  };
  $('#resend').onclick = async () => {
    const { data, error } = await sb.functions.invoke('resend-order', { body: { order_id: o.id } });
    toast(error ? 'Xato: ' + error.message
      : data.ok ? 'Yuborildi ✓'
      : data.error === 'disabled' ? 'Alijahon API hali ulanmagan'
      : data.error === 'no_stream' ? 'Mahsulotga Alijahon oqim raqami kiritilmagan'
      : 'Xato: ' + (data.error || data.status));
    closeModal(); orders();
  };
  $('#manual').onclick = async () => {
    ok(await sb.from('orders').update({ alijahon_status: 'manual', updated_at: new Date().toISOString() }).eq('id', o.id));
    closeModal(); toast('Belgilandi'); orders();
  };
}

// ---------- Mahsulotlar ----------
async function products() {
  const [list, cats] = await Promise.all([
    sb.from('products').select('*').order('sort').order('id', { ascending: false }).then(ok),
    sb.from('categories').select('*').order('sort').order('id').then(ok),
  ]);
  categories = cats;
  const catName = (id) => cats.find((c) => c.id === id)?.name || '—';
  $('#main').innerHTML = `
    <div class="toolbar"><h2>Mahsulotlar <span class="muted">(${list.length})</span></h2>
      <button class="btn primary" id="addp">+ Mahsulot qo'shish</button></div>
    ${list.length ? `<table><thead><tr><th></th><th>Nomi</th><th class="hide-sm">Kategoriya</th><th class="num">Narx</th><th class="num hide-sm">Foyda</th><th>Holat</th><th></th></tr></thead>
    <tbody>${list.map((p) => `<tr>
      <td>${p.images[0] ? `<img class="thumb" src="${esc(p.images[0])}">` : '<div class="thumb"></div>'}</td>
      <td><b>${esc(p.title)}</b></td>
      <td class="hide-sm">${esc(catName(p.category_id))}</td>
      <td class="num">${sum(p.price)}</td>
      <td class="num hide-sm">${sum(p.commission)}</td>
      <td><span class="badge ${p.active ? 'b-delivered' : 'b-pending'}">${p.active ? 'Faol' : "O'chiq"}</span></td>
      <td class="num"><button class="btn sm" data-edit="${p.id}">Tahrirlash</button> <button class="btn sm danger" data-del="${p.id}">O'chirish</button></td>
    </tr>`).join('')}</tbody></table>` : '<div class="card empty">Hali mahsulot yo\'q. "Mahsulot qo\'shish" tugmasini bosing.</div>'}`;
  $('#addp').onclick = () => productForm({ images: [], active: true });
  document.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => productForm(list.find((p) => p.id === Number(b.dataset.edit))));
  document.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm("Mahsulotni o'chirasizmi?")) return;
    try { ok(await sb.from('products').delete().eq('id', b.dataset.del)); toast("O'chirildi"); products(); }
    catch (e) { toast(e.message); }
  });
}

function productForm(p) {
  const images = [...(p.images || [])];
  openModal(`
    <h3>${p.id ? 'Mahsulotni tahrirlash' : 'Yangi mahsulot'}</h3>
    <div class="field"><label>Nomi *</label><input id="pt" value="${esc(p.title)}"></div>
    <div class="field"><label>Kategoriya</label><select id="pc"><option value="">—</option>
      ${categories.map((c) => `<option value="${c.id}" ${c.id === p.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
    <div class="row2">
      <div class="field"><label>Narx (so'm) *</label><input id="pp" type="number" value="${p.price ?? ''}"></div>
      <div class="field"><label>Eski narx (chegirma uchun)</label><input id="po" type="number" value="${p.old_price ?? ''}"></div>
    </div>
    <div class="field"><label>Tavsif</label><textarea id="pd" rows="5">${esc(p.description)}</textarea></div>
    <div class="field"><label>Rasmlar (birinchisi asosiy)</label><div class="imgs" id="pimgs"></div>
      <input type="file" id="pf" accept="image/jpeg,image/png,image/webp" multiple style="margin-top:8px"></div>
    <div class="row2">
      <div class="field"><label>Sizning foydangiz, 1 dona uchun (so'm)</label><input id="pm" type="number" value="${p.commission ?? 0}"></div>
      <div class="field"><label>Tartib (kichigi oldinda)</label><input id="ps" type="number" value="${p.sort ?? 0}"></div>
    </div>
    <div class="row2">
      <input id="pa" type="hidden" value="${esc(p.alijahon_product_id)}">
      <div class="field"><label>Alijahon oqim raqami yoki havolasi *</label><input id="pr" value="${esc(p.alijahon_stream)}"></div>
    </div>
    <label><input type="checkbox" id="pact" style="width:auto" ${p.active ? 'checked' : ''}> Ilovada ko'rsatilsin</label>
    <div class="actions"><button class="btn" id="mclose">Bekor qilish</button><button class="btn primary" id="psave">Saqlash</button></div>`);
  const drawImgs = () => {
    $('#pimgs').innerHTML = images.map((src, i) => `<div class="im"><img src="${esc(src)}"><button class="x" data-i="${i}">×</button></div>`).join('');
    $('#pimgs').querySelectorAll('.x').forEach((b) => b.onclick = () => { images.splice(Number(b.dataset.i), 1); drawImgs(); });
  };
  drawImgs();
  $('#pf').onchange = async (e) => {
    try { images.push(...await uploadImages([...e.target.files])); drawImgs(); }
    catch (err) { toast(err.message); }
    e.target.value = '';
  };
  $('#mclose').onclick = closeModal;
  $('#psave').onclick = async () => {
    const row = {
      title: $('#pt').value.trim(), category_id: num($('#pc').value), price: num($('#pp').value),
      old_price: num($('#po').value), description: $('#pd').value, images,
      commission: num($('#pm').value) ?? 0, sort: num($('#ps').value) ?? 0,
      alijahon_product_id: $('#pa').value.trim() || null, alijahon_stream: $('#pr').value.trim() || null,
      active: $('#pact').checked,
    };
    if (!row.title || row.price == null) return toast('Nomi va narxi kerak');
    try {
      ok(await (p.id ? sb.from('products').update(row).eq('id', p.id) : sb.from('products').insert(row)));
      closeModal(); toast('Saqlandi'); products();
    } catch (err) { toast(err.message); }
  };
}

// ---------- Kategoriyalar ----------
async function categoriesPage() {
  categories = ok(await sb.from('categories').select('*').order('sort').order('id'));
  $('#main').innerHTML = `
    <div class="toolbar"><h2>Kategoriyalar</h2><button class="btn primary" id="addc">+ Kategoriya</button></div>
    ${categories.length ? `<table><thead><tr><th></th><th>Nomi</th><th class="num">Tartib</th><th></th></tr></thead><tbody>
    ${categories.map((c) => `<tr><td>${c.image ? `<img class="thumb" src="${esc(c.image)}">` : ''}</td><td>${esc(c.name)}</td><td class="num">${c.sort}</td>
      <td class="num"><button class="btn sm" data-edit="${c.id}">Tahrirlash</button> <button class="btn sm danger" data-del="${c.id}">O'chirish</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="card empty">Kategoriya yo\'q</div>'}`;
  $('#addc').onclick = () => categoryForm({});
  document.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => categoryForm(categories.find((c) => c.id === Number(b.dataset.edit))));
  document.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm("Kategoriyani o'chirasizmi? Mahsulotlar o'chmaydi.")) return;
    try { ok(await sb.from('categories').delete().eq('id', b.dataset.del)); categoriesPage(); }
    catch (e) { toast(e.message); }
  });
}
function categoryForm(c) {
  let image = c.image || '';
  openModal(`
    <h3>${c.id ? 'Kategoriyani tahrirlash' : 'Yangi kategoriya'}</h3>
    <div class="field"><label>Nomi</label><input id="cn" value="${esc(c.name)}"></div>
    <div class="field"><label>Tartib</label><input id="cs" type="number" value="${c.sort ?? 0}"></div>
    <div class="field"><label>Rasm (ixtiyoriy)</label><div class="imgs" id="cimg"></div>
      <input type="file" id="cf" accept="image/jpeg,image/png,image/webp" style="margin-top:8px"></div>
    <div class="actions"><button class="btn" id="mclose">Bekor qilish</button><button class="btn primary" id="csave">Saqlash</button></div>`);
  const draw = () => $('#cimg').innerHTML = image ? `<div class="im"><img src="${esc(image)}"></div>` : '';
  draw();
  $('#cf').onchange = async (e) => {
    try { image = (await uploadImages([e.target.files[0]]))[0] || image; draw(); } catch (err) { toast(err.message); }
  };
  $('#mclose').onclick = closeModal;
  $('#csave').onclick = async () => {
    const row = { name: $('#cn').value.trim(), sort: num($('#cs').value) ?? 0, image: image || null };
    if (!row.name) return toast('Nomi kerak');
    try {
      ok(await (c.id ? sb.from('categories').update(row).eq('id', c.id) : sb.from('categories').insert(row)));
      closeModal(); categoriesPage();
    } catch (err) { toast(err.message); }
  };
}

// ---------- Bannerlar ----------
async function banners() {
  const [list, prods] = await Promise.all([
    sb.from('banners').select('*').order('sort').order('id').then(ok),
    sb.from('products').select('id,title').order('id', { ascending: false }).then(ok),
  ]);
  $('#main').innerHTML = `
    <div class="toolbar"><h2>Bannerlar</h2></div>
    <div class="card" style="margin-bottom:16px">
      <p class="muted" style="margin-top:0">Bosh sahifaning tepasida aylanib turadigan reklama rasmlari. Tavsiya etilgan o'lcham: 1200×500.</p>
      <div class="row2">
        <div class="field"><label>Bosilganda ochiladigan mahsulot</label><select id="bp"><option value="">—</option>
          ${prods.map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('')}</select></div>
        <div class="field"><label>Rasm</label><input type="file" id="bf" accept="image/jpeg,image/png,image/webp"></div>
      </div>
    </div>
    <div class="grid stats">${list.map((b) => `<div class="card" style="padding:8px">
      <img src="${esc(b.image)}" style="width:100%;border-radius:8px;aspect-ratio:12/5;object-fit:cover">
      <button class="btn sm danger" data-del="${b.id}" style="margin-top:6px">O'chirish</button></div>`).join('')}</div>`;
  $('#bf').onchange = async (e) => {
    try {
      const [image] = await uploadImages([e.target.files[0]]);
      if (!image) return;
      ok(await sb.from('banners').insert({ image, product_id: num($('#bp').value) }));
      toast("Qo'shildi"); banners();
    } catch (err) { toast(err.message); }
  };
  document.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    ok(await sb.from('banners').delete().eq('id', b.dataset.del)); banners();
  });
}

// ---------- Sharhlar (faqat yetkazilgan buyurtma egalari yozadi; tasdiqlanganlari ilovada chiqadi) ----------
const revState = { tab: 'pending' };
async function reviewsPage() {
  let q = sb.from('reviews').select('id,product_id,order_id,name,rating,text,approved,created_at,products(title)')
    .order('id', { ascending: false }).limit(200);
  q = q.eq('approved', revState.tab === 'approved');
  const list = ok(await q);
  const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
  $('#main').innerHTML = `
    <div class="toolbar"><h2>Sharhlar</h2>
      <select id="rtab"><option value="pending">Tasdiqlanmagan</option><option value="approved">Tasdiqlangan</option></select></div>
    <p class="muted">Sharhni faqat mahsuloti yetkazilgan xaridor yozadi. "Tasdiqlash"dan keyin ilovada mahsulot sahifasida chiqadi.
      Haqoratli yoki reklama sharhlarni o'chiring. Salbiy (lekin halol) sharhlarni ham tasdiqlang — bu ishonchni oshiradi.</p>
    ${list.length ? `<table><thead><tr><th>Sana</th><th>Mahsulot</th><th>Ism</th><th>Baho</th><th>Matn</th><th></th></tr></thead><tbody>
    ${list.map((r) => `<tr><td>${esc(dt(r.created_at))}</td><td>${esc(r.products?.title || '#' + r.product_id)}</td>
      <td>${esc(r.name)}<div class="muted">buyurtma #${r.order_id}</div></td><td style="color:#F59E0B;white-space:nowrap">${stars(r.rating)}</td>
      <td>${esc(r.text) || '<span class="muted">—</span>'}</td>
      <td class="num">${r.approved ? `<button class="btn sm" data-hide="${r.id}">Yashirish</button>`
        : `<button class="btn sm primary" data-ok="${r.id}">Tasdiqlash</button>`}
        <button class="btn sm danger" data-del="${r.id}">O'chirish</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="card empty">Sharh yo\'q</div>'}`;
  $('#rtab').value = revState.tab;
  $('#rtab').onchange = (e) => { revState.tab = e.target.value; reviewsPage(); };
  const act = (sel, fn) => document.querySelectorAll(sel).forEach((b) => b.onclick = async () => {
    try { await fn(b); reviewsPage(); } catch (e) { toast(e.message); }
  });
  act('[data-ok]', async (b) => ok(await sb.from('reviews').update({ approved: true }).eq('id', b.dataset.ok)));
  act('[data-hide]', async (b) => ok(await sb.from('reviews').update({ approved: false }).eq('id', b.dataset.hide)));
  act('[data-del]', async (b) => {
    if (!confirm("Sharhni o'chirasizmi?")) throw new Error('Bekor qilindi');
    ok(await sb.from('reviews').delete().eq('id', b.dataset.del));
  });
}

// ---------- Sozlamalar (operator aloqasi) ----------
async function settingsPage() {
  const rows = ok(await sb.from('app_settings').select('key,value'));
  const v = (k) => rows.find((r) => r.key === k)?.value || '';
  $('#main').innerHTML = `
    <div class="toolbar"><h2>Sozlamalar</h2></div>
    <div class="card">
      <p class="muted" style="margin-top:0">Ilovada mijoz operatorga qo'ng'iroq qilishi yoki Telegram'da yozishi uchun tugmalar chiqadi. Bo'sh qoldirsangiz — tugma chiqmaydi.</p>
      <div class="field"><label>Operator telefoni</label><input id="sphone" placeholder="+998 90 123 45 67" value="${esc(v('operator_phone'))}"></div>
      <div class="field"><label>Operator Telegram (username yoki havola)</label><input id="stg" placeholder="@tezol_operator" value="${esc(v('operator_telegram'))}"></div>
      <div class="actions"><button class="btn primary" id="ssave">Saqlash</button></div>
    </div>`;
  $('#ssave').onclick = async () => {
    try {
      ok(await sb.from('app_settings').upsert([
        { key: 'operator_phone', value: $('#sphone').value.trim() },
        { key: 'operator_telegram', value: $('#stg').value.trim() },
      ]));
      toast('Saqlandi');
    } catch (e) { toast(e.message); }
  };
}

sb.auth.getSession().then(({ data }) => (data.session ? start() : logout()));
