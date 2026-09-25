import { createClient } from "./supabase.js";
import { CONFIG } from "../config.js";
import { readTakenAt } from "./exif.js";
import { fileHash, prepareImage, uuid } from "./image.js";

/* ===================================================================
   기본 도구
   =================================================================== */
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const DOW = "일월화수목금토";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDay = (d) => `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`;
const fmtDate = (d) => `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
const monthKey = (d) => `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
const josa = (w, a, b) => { const c = w.charCodeAt(w.length - 1); return w + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? a : b); };
const COLORS = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"];
const cvar = (c) => `var(--${COLORS.includes(c) ? c : "c8"})`;

let toastT;
function toast(msg, ms = 3600) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => ($("toast").hidden = true), ms);
}
function fail(what, error) {
  console.error(what, error);
  const m = error?.message || String(error || "");
  if (/row-level security|permission/i.test(m)) toast(`${what}: 권한이 없어요`);
  else if (/fetch|network/i.test(m)) toast(`${what}: 인터넷 연결을 확인해 주세요`);
  else toast(`${what}에 실패했어요. 잠시 뒤 다시 해 주세요`);
}

/* 이 기기에만 저장하는 보기 설정 */
const LOCAL_KEY = "family-photos:view";
const local = { order: "new", cols: 4, theme: "system" };
try { Object.assign(local, JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}")); } catch (_) {}
const saveLocal = () => { try { localStorage.setItem(LOCAL_KEY, JSON.stringify(local)); } catch (_) {} };

/* ===================================================================
   Supabase 연결
   =================================================================== */
const configured = !/YOUR-PROJECT|YOUR-ANON-KEY/.test(CONFIG.SUPABASE_URL + CONFIG.SUPABASE_ANON_KEY);
const sb = configured ? createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY) : null;
const bucket = () => sb.storage.from("photos");

/* 데이터 (메모리) */
let me = null;
let members = [];
let settings = { family_name: "우리집", del_perm: "owner", trash_days: 30 };
let events = [];
let photos = [];            // 모든 사진 (휴지통 포함)
const peopleOf = new Map(); // photoId -> Set(memberId)
let albums = [];
const albumPhotos = new Map(); // albumId -> Set(photoId)

const live = () => photos.filter((p) => !p.deleted_at);
const trashed = () => photos.filter((p) => p.deleted_at);
const memberById = (id) => members.find((m) => m.id === id);
const activeMembers = () => members.filter((m) => !m.removed);
const nameOf = (id) => memberById(id)?.name || "알 수 없음";
const canManage = (p) => p.uploaded_by === me.id || settings.del_perm === "all";

function eventOf(d) {
  const k = key(d);
  const e = events.find((e) => k >= e.date_from && k <= e.date_to);
  return e ? e.name : null;
}
function toPhoto(r) {
  return { ...r, date: new Date(r.taken_at), deleted_at: r.deleted_at ? new Date(r.deleted_at) : null, event: null };
}
const reclassify = () => photos.forEach((p) => (p.event = eventOf(p.date)));

async function fetchAll(table, orderBy) {
  const out = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    let q = sb.from(table).select("*");
    for (const col of [].concat(orderBy)) q = q.order(col, { ascending: true });
    const { data, error } = await q.range(from, from + size - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < size) break;
  }
  return out;
}

// 가족 목록만 먼저: 등록되지 않은 계정은 권한 규칙 때문에 빈 목록을 받아요.
async function loadMembers() {
  members = await fetchAll("members", ["created_at", "id"]);
}
async function loadAll() {
  const [s, e, p, pp, a, ap] = await Promise.all([
    sb.from("settings").select("*").eq("id", 1).single(),
    fetchAll("events", ["date_from", "id"]),
    fetchAll("photos", ["taken_at", "id"]),
    fetchAll("photo_people", ["photo_id", "member_id"]),
    fetchAll("albums", ["created_at", "id"]),
    fetchAll("album_photos", ["album_id", "photo_id"]),
  ]);
  if (s.error) throw s.error;
  settings = s.data;
  events = e.sort((x, y) => y.date_from.localeCompare(x.date_from));
  photos = p.map(toPhoto);
  peopleOf.clear();
  pp.forEach((r) => { if (!peopleOf.has(r.photo_id)) peopleOf.set(r.photo_id, new Set()); peopleOf.get(r.photo_id).add(r.member_id); });
  albums = a.sort((x, y) => x.created_at.localeCompare(y.created_at));
  albumPhotos.clear();
  ap.forEach((r) => { if (!albumPhotos.has(r.album_id)) albumPhotos.set(r.album_id, new Set()); albumPhotos.get(r.album_id).add(r.photo_id); });
  reclassify();
}

/* ===================================================================
   사진 주소 (비공개 저장소라 1시간짜리 서명 주소를 받아요)
   =================================================================== */
const urlCache = new Map();
const waiting = new Map();
let flushT = null;
function signedUrl(path) {
  const c = urlCache.get(path);
  if (c && c.exp > Date.now()) return Promise.resolve(c.url);
  return new Promise((resolve) => {
    if (!waiting.has(path)) waiting.set(path, []);
    waiting.get(path).push(resolve);
    if (!flushT) flushT = setTimeout(flushUrls, 30);
  });
}
async function flushUrls() {
  flushT = null;
  const paths = [...waiting.keys()].slice(0, 100);
  if (!paths.length) return;
  const resolvers = paths.map((p) => { const r = waiting.get(p); waiting.delete(p); return r; });
  const { data, error } = await bucket().createSignedUrls(paths, 3600);
  paths.forEach((p, i) => {
    const hit = !error && data && data.find((d) => d.path === p);
    const url = hit && hit.signedUrl ? hit.signedUrl : "";
    if (url) urlCache.set(p, { url, exp: Date.now() + 50 * 60 * 1000 });
    resolvers[i].forEach((r) => r(url));
  });
  if (waiting.size) flushT = setTimeout(flushUrls, 0);
}
const io = "IntersectionObserver" in window
  ? new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) { io.unobserve(en.target); loadImg(en.target); } }), { rootMargin: "600px" })
  : null;
async function loadImg(img) {
  const url = await signedUrl(img.dataset.path);
  if (url) img.src = url;
}
function lazyImg(path, alt = "") {
  const img = document.createElement("img");
  img.alt = alt;
  img.decoding = "async";
  img.dataset.path = path;
  if (io) io.observe(img); else loadImg(img);
  return img;
}

/* ===================================================================
   선택 모드
   =================================================================== */
let selecting = false;
const picked = new Set();
function tile(p, list) {
  const b = document.createElement("button");
  b.className = "tile" + (picked.has(p.id) ? " picked" : "");
  b.setAttribute("aria-label", `${fmtDay(p.date)} 사진`);
  b.appendChild(lazyImg(p.thumb_path));
  b.insertAdjacentHTML("beforeend", `<span class="chk"></span>` + (p.fresh ? `<span class="new">NEW</span>` : ""));
  b.onclick = () => {
    if (selecting) { picked.has(p.id) ? picked.delete(p.id) : picked.add(p.id); b.classList.toggle("picked"); updSel(); }
    else openViewer(list, list.indexOf(p));
  };
  return b;
}
function fillGrid(el, list) { el.innerHTML = ""; list.forEach((p) => el.appendChild(tile(p, list))); }
function setSelecting(on) {
  selecting = on; picked.clear();
  document.body.classList.toggle("selecting", on);
  $("selBtn").textContent = on ? "취소" : "선택";
  $("selBtn").classList.toggle("on", on);
  $("selbar").hidden = !on;
  $("tabbar").style.visibility = on ? "hidden" : "visible";
  document.querySelectorAll(".tile.picked").forEach((t) => t.classList.remove("picked"));
  updSel();
}
function updSel() { $("selCount").textContent = `${picked.size}장 선택`; $("toAlbum").disabled = $("delBtn").disabled = !picked.size; }
$("selBtn").onclick = () => setSelecting(!selecting);

/* ===================================================================
   사진 (타임라인)
   =================================================================== */
const sorted = () => live().sort((a, b) => (local.order === "new" ? b.date - a.date : a.date - b.date));
function renderTimeline() {
  const list = sorted();
  const tl = $("timeline");
  tl.innerHTML = "";
  if (!list.length) {
    tl.innerHTML = `<div class="empty">아직 사진이 없어요.<br>아래 '올리기'에서 첫 사진을 올려 보세요.</div>`;
    $("jump").innerHTML = "";
    return;
  }
  const months = [];
  let curM = null, curD = null, grid = null, section = null;
  list.forEach((p) => {
    const mk = monthKey(p.date);
    if (mk !== curM) {
      curM = mk; curD = null;
      section = document.createElement("section");
      section.className = "month";
      section.id = "m" + p.date.getFullYear() + pad(p.date.getMonth() + 1);
      section.innerHTML = `<h2>${mk}</h2>`;
      tl.appendChild(section);
      months.push([mk, section.id]);
    }
    const dk = key(p.date);
    if (dk !== curD) {
      curD = dk;
      const same = list.filter((x) => key(x.date) === dk);
      const places = [...new Set(same.map((x) => x.place).filter(Boolean))].join(", ");
      const h = document.createElement("div");
      h.className = "dayh";
      h.innerHTML = `<b>${fmtDay(p.date)}</b><span>${esc([p.event, places].filter(Boolean).join(" · "))}</span>`;
      section.appendChild(h);
      grid = document.createElement("div");
      grid.className = "grid";
      section.appendChild(grid);
    }
    grid.appendChild(tile(p, list));
  });
  $("jump").innerHTML = months.map(([m, id]) => `<button data-id="${id}">${m.replace("년 ", ".").replace("월", "")}</button>`).join("");
  $("jump").querySelectorAll("button").forEach((b) => (b.onclick = () => $(b.dataset.id).scrollIntoView({ behavior: "smooth" })));
}

/* ===================================================================
   앨범
   =================================================================== */
function coverEl(list) {
  if (!list.length) return `<div class="ph"></div>`;
  return "";
}
function albumCard(name, list, auto, onOpen) {
  const b = document.createElement("button");
  b.className = "album";
  const newest = list.length ? new Date(Math.max(...list.map((p) => p.date))) : null;
  b.innerHTML = `<div class="cover">${coverEl(list)}${auto ? `<span class="auto">자동</span>` : ""}</div><b>${esc(name)}</b><span>${list.length ? `${list.length}장 · ${newest.getFullYear()}.${pad(newest.getMonth() + 1)}` : "비어 있음"}</span>`;
  if (list.length) b.querySelector(".cover").prepend(lazyImg(list[0].thumb_path));
  b.onclick = onOpen;
  return b;
}
function renderAlbums() {
  const all = sorted().sort((a, b) => b.date - a.date);
  $("people").innerHTML = "";
  activeMembers().forEach((m) => {
    const list = all.filter((p) => peopleOf.get(p.id)?.has(m.id));
    const b = document.createElement("button");
    b.className = "face";
    b.style.setProperty("--c", cvar(m.color));
    b.innerHTML = `<div class="ring">${list.length ? "" : `<div class="ph"></div>`}</div><b>${esc(m.name)}</b><span>${list.length}장</span>`;
    if (list.length) b.querySelector(".ring").appendChild(lazyImg(list[0].thumb_path));
    b.onclick = () => openDetail(m.name, list, "사진 보기에서 '함께 나온 사람'으로 표시한 사진");
    $("people").appendChild(b);
  });

  $("eventAlbums").innerHTML = "";
  events.forEach((e) => {
    const list = all.filter((p) => p.event === e.name);
    if (!list.length) return;
    const range = `${e.date_from.replaceAll("-", ".")}${e.date_to !== e.date_from ? " ~ " + e.date_to.slice(5).replace("-", ".") : ""}`;
    $("eventAlbums").appendChild(albumCard(e.name, list, true, () => openDetail(e.name, list, `${range} 촬영분 자동 모음`)));
  });
  if (!$("eventAlbums").children.length) $("eventAlbums").innerHTML = `<p class="hint" style="grid-column:1/-1;margin:0">설정에서 행사 기간을 추가하면, 그 기간에 찍은 사진이 여기 모여요.</p>`;

  $("myAlbums").innerHTML = "";
  albums.forEach((a) => {
    const ids = albumPhotos.get(a.id) || new Set();
    const list = all.filter((p) => ids.has(p.id));
    $("myAlbums").appendChild(albumCard(a.name, list, false, () => openDetail(a.name, list, "직접 고른 사진", a.id)));
  });
  if (!albums.length) $("myAlbums").innerHTML = `<p class="hint" style="grid-column:1/-1;margin:0">사진을 선택한 뒤 '앨범에 추가'로 만들 수 있어요.</p>`;

  const pl = {};
  all.forEach((p) => { if (p.place) (pl[p.place] = pl[p.place] || []).push(p); });
  $("places").innerHTML = "";
  Object.entries(pl).sort((a, b) => b[1].length - a[1].length).forEach(([n, list]) => {
    const b = document.createElement("button");
    b.innerHTML = `<b style="font-weight:500">${esc(n)}</b><span>${list.length}장 ›</span>`;
    b.onclick = () => openDetail(n, list, "장소를 적어 둔 사진");
    $("places").appendChild(b);
  });
  $("placesSec").hidden = !Object.keys(pl).length;
}

let lastTab = "albums";
let detailAlbumId = null;
function openDetail(name, list, meta, albumId = null) {
  detailAlbumId = albumId;
  $("dTitle").textContent = name;
  $("dMeta").textContent = list.length ? `${list.length}장 · ${meta}` : meta;
  $("albumDel").hidden = !albumId;
  $("albumDel").textContent = "앨범 지우기";
  fillGrid($("dGrid"), list);
  show("detail");
}
$("back").onclick = () => go(lastTab);
armDelete($("albumDel"), "정말 지울까요? (사진은 남아요)", async () => {
  const a = albums.find((x) => x.id === detailAlbumId);
  const { error } = await sb.from("albums").delete().eq("id", detailAlbumId);
  if (error) return fail("앨범 지우기", error);
  albums = albums.filter((x) => x.id !== detailAlbumId);
  albumPhotos.delete(detailAlbumId);
  renderAlbums(); go("albums");
  toast(`'${a?.name}' 앨범을 지웠어요. 사진은 그대로 있어요`);
}, "앨범 지우기");

/* ===================================================================
   검색
   =================================================================== */
function renderSugs() {
  const s = [...events.slice(0, 3).map((e) => e.name), ...activeMembers().slice(0, 3).map((m) => m.name)];
  const newest = sorted()[0];
  if (newest) s.push(monthKey(newest.date));
  if (me) s.push(`${josa(me.name, "이", "가")} 올린 사진`);
  $("sugs").innerHTML = s.map((x) => `<button>${esc(x)}</button>`).join("");
  $("sugs").querySelectorAll("button").forEach((b) => (b.onclick = () => { $("q").value = b.textContent; doSearch(); }));
}
function doSearch() {
  const q = $("q").value.trim();
  if (!q) { $("sMeta").textContent = ""; $("sGrid").innerHTML = ""; return; }
  const words = q.split(/\s+/);
  const res = sorted().filter((p) => {
    const hay = [
      p.file_name, p.place, p.event, monthKey(p.date), `${p.date.getMonth() + 1}월 ${p.date.getDate()}일`,
      [...(peopleOf.get(p.id) || [])].map(nameOf).join(" "),
      `${nameOf(p.uploaded_by)}가 올린 사진`, `${nameOf(p.uploaded_by)}이 올린 사진`,
      ...albums.filter((a) => albumPhotos.get(a.id)?.has(p.id)).map((a) => a.name),
    ].filter(Boolean).join(" ");
    return words.every((w) => hay.includes(w));
  });
  $("sMeta").textContent = res.length ? `'${q}' 결과 ${res.length}장` : "";
  if (!res.length) { $("sGrid").innerHTML = `<div class="empty" style="grid-column:1/-1">'${esc(q)}'에 맞는 사진이 없어요</div>`; return; }
  fillGrid($("sGrid"), res);
}
$("q").addEventListener("input", doSearch);

/* ===================================================================
   올리기
   =================================================================== */
function renderBackup() {
  const c = me.name.charCodeAt(me.name.length - 1);
  const jong = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 : 0;
  $("upWho").textContent = `${me.name}${jong && jong !== 8 ? "으로" : "로"} 올려요 · ${me.email}`;
  $("permHint").textContent = settings.del_perm === "owner" ? "사진은 올린 사람만 지울 수 있어요." : "가족 누구나 사진을 지울 수 있어요.";
  $("devices").innerHTML = activeMembers().map((m) => {
    const mine = photos.filter((p) => p.uploaded_by === m.id && !p.deleted_at);
    const last = mine.reduce((a, p) => (!a || new Date(p.created_at) > a ? new Date(p.created_at) : a), null);
    const fresh = mine.some((p) => p.fresh);
    const when = fresh ? "방금" : last ? `${last.getMonth() + 1}월 ${last.getDate()}일` : "아직 없음";
    return `<li><div class="av" style="--c:${cvar(m.color)}">${esc(m.name[0])}</div><div><b>${esc(m.name)}${m.id === me.id ? " (나)" : ""}</b><small>${mine.length}장 올림</small></div><span class="state ${fresh ? "warn" : "ok"}">${when}</span></li>`;
  }).join("");
  const usedGB = photos.reduce((s, p) => s + (p.bytes || 0), 0) / 1024 ** 3;
  const cap = CONFIG.STORAGE_LIMIT_GB;
  const pct = Math.min(100, (usedGB / cap) * 100);
  $("capLbl").textContent = `저장 공간 · ${cap}GB 기준`;
  const shown = usedGB < 1 ? `${(usedGB * 1024).toFixed(0)}MB` : `${usedGB.toFixed(2)}GB`;
  $("used").innerHTML = `${shown} <small>/ ${cap}GB · ${pct.toFixed(0)}% 사용</small>`;
  $("meter").innerHTML = `<i style="width:${pct}%;background:${pct > 85 ? "var(--danger)" : "var(--accent)"}"></i>`;
  $("mleg").innerHTML = `<span>사진 ${live().length}장 · 휴지통 ${trashed().length}장</span>${pct > 85 ? `<span style="color:var(--danger)">공간이 거의 찼어요</span>` : ""}`;
}

let uploading = false;
$("up").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (!files.length || uploading) return;
  uploading = true;
  $("upLabel").setAttribute("aria-disabled", "true");
  $("progress").hidden = false;
  let cleared = false;
  let done = 0, dup = 0, bad = 0, noDate = 0, err = 0;
  const where = {};
  const step = (msg) => {
    $("progBar").style.width = `${(done / files.length) * 100}%`;
    $("progTxt").textContent = msg || `${done} / ${files.length}장 처리`;
  };
  step();
  const hashes = new Set(photos.map((p) => p.hash));
  for (const f of files) {
    step(`${done + 1} / ${files.length}장 올리는 중 · ${f.name}`);
    try {
      const hash = await fileHash(f);
      if (hashes.has(hash)) { dup++; done++; continue; }
      let date = await readTakenAt(f);
      let source = "exif";
      if (!date) { date = new Date(f.lastModified || Date.now()); source = "file"; noDate++; }
      let prepared;
      try {
        prepared = await prepareImage(f, { keepOriginal: CONFIG.KEEP_ORIGINAL, maxEdge: CONFIG.MAX_EDGE, quality: CONFIG.JPEG_QUALITY, thumbEdge: CONFIG.THUMB_EDGE });
      } catch (_) { bad++; done++; continue; }
      const id = uuid();
      const ext = prepared.main.original ? ((f.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg") : "jpg";
      const path = `${me.id}/${id}.${ext}`;
      const thumbPath = `${me.id}/${id}_t.jpg`;
      const up1 = await bucket().upload(path, prepared.main.blob, { contentType: prepared.main.blob.type || "image/jpeg", cacheControl: "31536000", upsert: false });
      if (up1.error) throw up1.error;
      const up2 = await bucket().upload(thumbPath, prepared.thumb.blob, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
      if (up2.error) { await bucket().remove([path]); throw up2.error; }
      const row = {
        id, uploaded_by: me.id, path, thumb_path: thumbPath, file_name: f.name.replace(/\.[^.]+$/, "").slice(0, 80),
        taken_at: date.toISOString(), date_source: source, width: prepared.main.width, height: prepared.main.height,
        bytes: prepared.main.blob.size + prepared.thumb.blob.size, orig_bytes: f.size, hash,
      };
      const ins = await sb.from("photos").insert(row).select().single();
      if (ins.error) {
        await bucket().remove([path, thumbPath]);
        if (ins.error.code === "23505") { dup++; done++; continue; }
        throw ins.error;
      }
      if (!cleared) { photos.forEach((x) => (x.fresh = false)); cleared = true; }
      const p = toPhoto(ins.data);
      p.event = eventOf(p.date);
      p.fresh = true;
      photos.push(p);
      hashes.add(hash);
      const w = p.event || monthKey(p.date);
      where[w] = (where[w] || 0) + 1;
    } catch (ex) {
      console.error("upload", f.name, ex);
      err++;
    }
    done++;
    step();
  }
  uploading = false;
  $("upLabel").removeAttribute("aria-disabled");
  setTimeout(() => ($("progress").hidden = true), 1200);
  renderAll();
  const parts = Object.entries(where).map(([a, n]) => `'${a}' ${n}장`);
  const msg = [
    parts.length ? parts.join(", ") + "에 정리했어요" : "새로 올린 사진이 없어요",
    dup && `이미 있는 사진 ${dup}장 건너뜀`,
    noDate && `${noDate}장은 찍은 날짜가 없어 파일 날짜 사용`,
    bad && `${bad}장은 이 브라우저에서 열 수 없는 형식이에요`,
    err && `${err}장은 올리지 못했어요. 다시 시도해 주세요`,
  ].filter(Boolean).join(" · ");
  toast(msg, 6000);
});

/* ===================================================================
   사진 보기
   =================================================================== */
let vList = [], vIdx = 0;
function openViewer(list, i) { vList = list; vIdx = i; drawViewer(); $("viewer").showModal(); }
async function drawViewer() {
  const p = vList[vIdx];
  if (!p) { $("viewer").close(); return; }
  const box = $("vImg");
  [...box.children].forEach((c) => { if (!c.classList.contains("vnav")) c.remove(); });
  const img = document.createElement("img");
  img.alt = "";
  box.prepend(img);
  signedUrl(p.thumb_path).then((u) => { if (u && !img.src) img.src = u; });
  signedUrl(p.path).then((u) => { if (u) img.src = u; });
  $("vPos").textContent = `${vIdx + 1} / ${vList.length}`;
  $("vTitle").textContent = p.event || monthKey(p.date);
  const alb = albums.filter((a) => albumPhotos.get(a.id)?.has(p.id)).map((a) => a.name);
  const t = `${p.date.getFullYear()}년 ${fmtDay(p.date)} ${pad(p.date.getHours())}:${pad(p.date.getMinutes())}`;
  const mine = canManage(p);
  const ppl = peopleOf.get(p.id) || new Set();
  $("vDl").innerHTML = `
    <dt>찍은 날</dt><dd>${t}${p.date_source === "file" ? " (파일 날짜)" : ""}</dd>
    <dt>장소</dt><dd>${esc(p.place || "적어 둔 장소 없음")}${mine ? `<button class="edit" id="vPlace">${p.place ? "고치기" : "적기"}</button>` : ""}</dd>
    <dt>함께 나온 사람</dt><dd><div class="vchips">${activeMembers().map((m) => `<button data-m="${m.id}" aria-pressed="${ppl.has(m.id)}">${esc(m.name)}</button>`).join("")}</div></dd>
    <dt>앨범</dt><dd>${esc([p.event, ...alb].filter(Boolean).join(", ") || "없음")}</dd>
    <dt>올린 사람</dt><dd>${esc(nameOf(p.uploaded_by))} · ${(Math.max(0.1, (p.bytes || 0) / 1024 / 1024)).toFixed(1)}MB</dd>`;
  $("vTrash").hidden = !mine;
  $("vPrev").style.visibility = vIdx > 0 ? "visible" : "hidden";
  $("vNext").style.visibility = vIdx < vList.length - 1 ? "visible" : "hidden";
  $("vDl").querySelectorAll(".vchips button").forEach((b) => (b.onclick = () => togglePerson(p, b.dataset.m, b)));
  if ($("vPlace")) $("vPlace").onclick = () => editPlace(p);
}
async function togglePerson(p, mid, btn) {
  const set = peopleOf.get(p.id) || new Set();
  const on = set.has(mid);
  btn.disabled = true;
  const r = on
    ? await sb.from("photo_people").delete().eq("photo_id", p.id).eq("member_id", mid)
    : await sb.from("photo_people").insert({ photo_id: p.id, member_id: mid });
  btn.disabled = false;
  if (r.error) return fail("사람 표시", r.error);
  on ? set.delete(mid) : set.add(mid);
  peopleOf.set(p.id, set);
  btn.setAttribute("aria-pressed", String(!on));
  renderAlbums();
}
function editPlace(p) {
  openEdit(`<h3 style="font-size:20px">장소</h3>
    <label class="field">어디서 찍었나요?<input id="plIn" maxlength="30" value="${esc(p.place || "")}" placeholder="예: 전주 한옥마을"></label>
    <p class="hint" style="margin:0">같은 날 사진에 한꺼번에 적으려면 '같은 날 모두'를 눌러요.</p>
    <div class="btnrow"><button type="button" class="act" id="plAll">같은 날 모두</button><button class="act primary" type="submit">저장</button></div>`,
  () => savePlace([p]));
  $("plAll").onclick = () => savePlace(live().filter((x) => key(x.date) === key(p.date) && canManage(x)));
}
async function savePlace(list) {
  const v = $("plIn").value.trim() || null;
  const { error } = await sb.from("photos").update({ place: v }).in("id", list.map((x) => x.id));
  if (error) return fail("장소 저장", error);
  list.forEach((x) => (x.place = v));
  $("editDlg").close();
  renderAll(); drawViewer();
  toast(list.length > 1 ? `같은 날 사진 ${list.length}장에 장소를 적었어요` : "장소를 저장했어요");
}
$("vPrev").onclick = () => { if (vIdx > 0) { vIdx--; drawViewer(); } };
$("vNext").onclick = () => { if (vIdx < vList.length - 1) { vIdx++; drawViewer(); } };
$("vClose").onclick = () => $("viewer").close();
$("vAlbum").onclick = () => openAlbumSheet([vList[vIdx].id]);
armDelete($("vTrash"), "휴지통으로?", async () => {
  const p = vList[vIdx];
  if (await trashPhotos([p.id])) {
    vList = vList.filter((x) => x.id !== p.id);
    if (vIdx >= vList.length) vIdx = vList.length - 1;
    vList.length ? drawViewer() : $("viewer").close();
  }
}, "삭제");
let sx = null;
$("vImg").addEventListener("touchstart", (e) => (sx = e.touches[0].clientX), { passive: true });
$("vImg").addEventListener("touchend", (e) => { if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; if (dx < -50) $("vNext").click(); if (dx > 50) $("vPrev").click(); sx = null; });
document.addEventListener("keydown", (e) => { if (!$("viewer").open) return; if (e.key === "ArrowRight") $("vNext").click(); if (e.key === "ArrowLeft") $("vPrev").click(); });

/* ===================================================================
   앨범에 추가
   =================================================================== */
let addTarget = [];
function openAlbumSheet(ids) {
  addTarget = ids;
  $("albumOpts").innerHTML = albums.map((a) => `<button class="opt" data-id="${a.id}"><b style="font-weight:500">${esc(a.name)}</b><span>${(albumPhotos.get(a.id) || new Set()).size}장</span></button>`).join("") || `<p class="hint" style="margin:0 0 6px">아직 앨범이 없어요. 아래에 이름을 적어 새로 만드세요.</p>`;
  $("albumOpts").querySelectorAll(".opt").forEach((b) => (b.onclick = () => addTo(b.dataset.id)));
  $("newName").value = "";
  $("albumDlg").showModal();
}
async function addTo(albumId) {
  const rows = addTarget.map((pid) => ({ album_id: albumId, photo_id: pid }));
  const { error } = await sb.from("album_photos").upsert(rows, { onConflict: "album_id,photo_id", ignoreDuplicates: true });
  if (error) return fail("앨범에 추가", error);
  const set = albumPhotos.get(albumId) || new Set();
  const before = set.size;
  addTarget.forEach((id) => set.add(id));
  albumPhotos.set(albumId, set);
  $("albumDlg").close();
  if (selecting) setSelecting(false);
  renderAlbums();
  if ($("viewer").open) drawViewer();
  toast(`'${albums.find((a) => a.id === albumId)?.name}'에 ${set.size - before}장 추가했어요`);
}
$("newAlbum").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("newName").value.trim();
  if (!name) return;
  const exist = albums.find((a) => a.name === name);
  if (exist) return addTo(exist.id);
  const { data, error } = await sb.from("albums").insert({ name, created_by: me.id }).select().single();
  if (error) return fail("앨범 만들기", error);
  albums.push(data);
  addTo(data.id);
});
$("albumCancel").onclick = () => $("albumDlg").close();
$("albumDlg").addEventListener("click", (e) => { if (e.target === $("albumDlg")) $("albumDlg").close(); });
$("toAlbum").onclick = () => openAlbumSheet([...picked]);

/* ===================================================================
   삭제 · 휴지통
   =================================================================== */
async function trashPhotos(ids) {
  const now = new Date();
  const { error } = await sb.from("photos").update({ deleted_at: now.toISOString() }).in("id", ids);
  if (error) { fail("삭제", error); return false; }
  photos.forEach((p) => { if (ids.includes(p.id)) p.deleted_at = now; });
  renderAll();
  toast(`${ids.length}장을 휴지통으로 옮겼어요 · ${settings.trash_days}일 뒤 완전히 지워져요`);
  return true;
}
async function purge(list) {
  if (!list.length) return 0;
  const paths = list.flatMap((p) => [p.path, p.thumb_path]);
  const rm = await bucket().remove(paths);
  if (rm.error) { console.error(rm.error); return 0; }
  const { error } = await sb.from("photos").delete().in("id", list.map((p) => p.id));
  if (error) { console.error(error); return 0; }
  const ids = new Set(list.map((p) => p.id));
  photos = photos.filter((p) => !ids.has(p.id));
  return list.length;
}
async function autoPurge() {
  const limit = Date.now() - settings.trash_days * 864e5;
  const old = trashed().filter((p) => p.deleted_at.getTime() < limit && canManage(p));
  if (await purge(old)) renderAll();
}
let delArm = false, delT;
$("delBtn").onclick = async () => {
  const sel = live().filter((p) => picked.has(p.id));
  const blocked = sel.filter((p) => !canManage(p));
  if (blocked.length) { toast(`다른 가족이 올린 사진 ${blocked.length}장은 지울 수 없어요. 올린 사람만 지울 수 있어요`); return; }
  if (!delArm) {
    delArm = true;
    $("delBtn").textContent = `${picked.size}장 삭제할까요?`;
    clearTimeout(delT);
    delT = setTimeout(() => { delArm = false; $("delBtn").textContent = "삭제"; }, 3000);
    return;
  }
  delArm = false; $("delBtn").textContent = "삭제";
  if (await trashPhotos(sel.map((p) => p.id))) setSelecting(false);
};
function renderTrash() {
  const list = trashed().sort((a, b) => b.deleted_at - a.deleted_at);
  $("trashInfo").textContent = list.length ? `${list.length}장 · 눌러서 되살리거나 바로 지울 수 있어요` : "휴지통이 비어 있어요";
  $("trash").innerHTML = "";
  list.forEach((p) => {
    const left = Math.max(0, Math.ceil((p.deleted_at.getTime() + settings.trash_days * 864e5 - Date.now()) / 864e5));
    const b = document.createElement("button");
    b.setAttribute("aria-label", "휴지통 사진");
    b.appendChild(lazyImg(p.thumb_path));
    b.insertAdjacentHTML("beforeend", `<span>${left}일 남음</span>`);
    b.onclick = () => trashSheet(p);
    $("trash").appendChild(b);
  });
}
function trashSheet(p) {
  const ok = canManage(p);
  openEdit(`<h3 style="font-size:20px">휴지통 사진</h3>
    <p class="hint" style="margin:0">${esc(nameOf(p.uploaded_by))}이(가) 올린 ${fmtDate(p.date)} 사진${ok ? "" : " · 올린 사람만 되살리거나 지울 수 있어요"}</p>
    <div class="btnrow">${ok ? `<button type="button" class="act danger" id="tDel">완전히 삭제</button><button type="button" class="act primary" id="tRestore">되살리기</button>` : `<button type="button" class="act" id="tClose">닫기</button>`}</div>`, null);
  if (!ok) { $("tClose").onclick = () => $("editDlg").close(); return; }
  $("tRestore").onclick = async () => {
    const { error } = await sb.from("photos").update({ deleted_at: null }).eq("id", p.id);
    if (error) return fail("되살리기", error);
    p.deleted_at = null;
    $("editDlg").close(); renderAll(); toast("사진을 되살렸어요");
  };
  armDelete($("tDel"), "되돌릴 수 없어요. 삭제?", async () => {
    const n = await purge([p]);
    $("editDlg").close(); renderAll();
    toast(n ? "완전히 지웠어요" : "지우지 못했어요. 잠시 뒤 다시 해 주세요");
  }, "완전히 삭제");
}

/* ===================================================================
   설정
   =================================================================== */
const OPTS = {
  order: [["new", "최신순"], ["old", "오래된순"]],
  cols: [[3, "3장"], [4, "4장"], [5, "5장"]],
  theme: [["system", "시스템"], ["light", "밝게"], ["dark", "어둡게"]],
  del_perm: [["owner", "올린 사람만"], ["all", "가족 누구나"]],
  trash_days: [[7, "7일"], [30, "30일"], [90, "90일"]],
};
const SHARED = ["del_perm", "trash_days"];
function applyLocal() {
  document.documentElement.style.setProperty("--cols", local.cols);
  if (local.theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", local.theme);
}
async function saveShared(patch) {
  const { data, error } = await sb.from("settings").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", 1).select().single();
  if (error) { fail("설정 저장", error); return false; }
  settings = data;
  return true;
}
function renderSettings() {
  if (document.activeElement !== $("famName")) $("famName").value = settings.family_name;
  const admin = me.is_admin;
  $("memberRows").innerHTML = activeMembers().map((m) => {
    const n = live().filter((p) => p.uploaded_by === m.id).length;
    const tag = `${m.is_admin ? `<span class="who-tag">관리자</span>` : ""}${m.id === me.id ? `<span class="who-tag">나</span>` : ""}`;
    const inner = `<div class="av" style="--c:${cvar(m.color)}">${esc(m.name[0])}</div><div class="t"><b>${esc(m.name)}${tag}</b><small>${esc(m.email)} · ${n}장</small></div>`;
    return admin ? `<button class="srow" data-m="${m.id}">${inner}<span class="go">›</span></button>` : `<div class="srow">${inner}</div>`;
  }).join("");
  $("memberRows").querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => editMember(b.dataset.m)));
  $("addMember").hidden = !admin;
  $("memberHint").textContent = admin ? "가족의 구글 이메일을 등록하면 그 계정으로 들어올 수 있어요." : "가족 추가와 수정은 관리자만 할 수 있어요.";

  $("ruleRows").innerHTML = events.map((e) => {
    const n = live().filter((p) => p.event === e.name).length;
    return `<button class="srow" data-r="${e.id}"><div class="t"><b>${esc(e.name)}</b><small>${e.date_from.replaceAll("-", ".")}${e.date_to !== e.date_from ? " ~ " + e.date_to.slice(5).replace("-", ".") : ""} · ${n}장</small></div><span class="go">›</span></button>`;
  }).join("") || `<div class="srow"><div class="t"><small>행사가 없어요. 사진은 달별로만 정리돼요.</small></div></div>`;
  $("ruleRows").querySelectorAll("[data-r]").forEach((b) => (b.onclick = () => editRule(b.dataset.r)));

  document.querySelectorAll(".segc[data-s]").forEach((el) => {
    const k = el.dataset.s;
    const src = SHARED.includes(k) ? settings : local;
    el.innerHTML = OPTS[k].map(([v, l]) => `<button type="button" aria-pressed="${src[k] === v}" data-v="${v}">${l}</button>`).join("");
    el.querySelectorAll("button").forEach((b) => (b.onclick = async () => {
      const v = OPTS[k].find((o) => String(o[0]) === b.dataset.v)[0];
      if (SHARED.includes(k)) {
        if (!(await saveShared({ [k]: v }))) return;
        toast("가족 모두에게 적용했어요");
        renderBackup(); renderTrash();
      } else {
        local[k] = v; saveLocal(); applyLocal();
        if (k === "order") renderTimeline();
      }
      renderSettings();
    }));
  });
  $("acctName").textContent = me.name;
  $("acctEmail").textContent = me.email;
  renderTrash();
}
let famT;
$("famName").addEventListener("input", () => {
  const v = $("famName").value.trim();
  clearTimeout(famT);
  if (!v) return;
  famT = setTimeout(async () => { if (await saveShared({ family_name: v })) updateSub(); }, 700);
});
$("logout").onclick = async () => { await sb.auth.signOut(); location.reload(); };

/* 편집 시트 */
const ed = $("editForm");
let edSubmit = null;
function openEdit(html, onSubmit) {
  ed.innerHTML = `<div class="grab"></div>` + html;
  edSubmit = onSubmit;
  $("editDlg").showModal();
  const f = ed.querySelector("input");
  if (f) setTimeout(() => f.focus(), 50);
}
ed.addEventListener("submit", (e) => { e.preventDefault(); if (edSubmit) edSubmit(); });
$("editDlg").addEventListener("click", (e) => { if (e.target === $("editDlg")) $("editDlg").close(); });
function armDelete(btn, label, fn, rest = "삭제") {
  let armed = false, t;
  btn.onclick = () => {
    if (!armed) { armed = true; btn.textContent = label; clearTimeout(t); t = setTimeout(() => { armed = false; btn.textContent = rest; }, 3000); return; }
    armed = false; btn.textContent = rest; fn();
  };
}
const showErr = (id, m) => { $(id).textContent = m; $(id).hidden = false; };

function editMember(id) {
  const isNew = !id;
  const m = isNew ? { name: "", email: "", color: COLORS.find((c) => !activeMembers().some((x) => x.color === c)) || "c5" } : memberById(id);
  let color = m.color;
  const self = !isNew && id === me.id;
  openEdit(`<h3 style="font-size:20px">${isNew ? "가족 추가" : "가족 정보"}</h3>
    <label class="field">이름 또는 부르는 말<input id="mName" maxlength="8" value="${esc(m.name)}" placeholder="예: 할머니, 막내"></label>
    <label class="field">구글 이메일<input id="mEmail" type="email" inputmode="email" autocomplete="off" value="${esc(m.email)}" placeholder="example@gmail.com"></label>
    <div class="field">색깔<div class="swatches" id="mSw"></div></div>
    <p class="err" id="mErr" hidden></p>
    <div class="btnrow">${!isNew && !self ? `<button type="button" class="act danger" id="mDel">빼기</button>` : ""}<button type="button" class="act" id="mCancel">취소</button><button class="act primary" type="submit">${isNew ? "추가" : "저장"}</button></div>`,
  async () => {
    const name = $("mName").value.trim();
    const email = $("mEmail").value.trim().toLowerCase();
    if (!name) return showErr("mErr", "이름을 적어 주세요");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return showErr("mErr", "이메일 주소를 확인해 주세요");
    if (activeMembers().some((x) => x.id !== id && x.name === name)) return showErr("mErr", "같은 이름의 가족이 이미 있어요");
    const clash = members.find((x) => x.id !== id && x.email.toLowerCase() === email);
    let r;
    if (isNew && clash && clash.removed) r = await sb.from("members").update({ name, color, removed: false }).eq("id", clash.id).select().single();
    else if (clash) return showErr("mErr", "이미 등록된 이메일이에요");
    else if (isNew) r = await sb.from("members").insert({ name, email, color }).select().single();
    else r = await sb.from("members").update({ name, email, color }).eq("id", id).select().single();
    if (r.error) return fail("가족 저장", r.error);
    const i = members.findIndex((x) => x.id === r.data.id);
    if (i >= 0) members[i] = r.data; else members.push(r.data);
    if (r.data.id === me.id) me = r.data;
    $("editDlg").close();
    renderAll();
    toast(isNew ? `${josa(name, "을", "를")} 가족에 추가했어요. 이제 ${email}로 들어올 수 있어요` : "저장했어요");
  });
  const drawSw = () => {
    $("mSw").innerHTML = COLORS.map((c) => `<button type="button" style="--c:${cvar(c)}" aria-pressed="${c === color}" aria-label="색 선택"></button>`).join("");
    $("mSw").querySelectorAll("button").forEach((b, i) => (b.onclick = () => { color = COLORS[i]; drawSw(); }));
  };
  drawSw();
  $("mCancel").onclick = () => $("editDlg").close();
  if ($("mDel")) armDelete($("mDel"), "정말 뺄까요?", async () => {
    const { error } = await sb.from("members").update({ removed: true }).eq("id", id);
    if (error) return fail("가족 빼기", error);
    m.removed = true;
    $("editDlg").close(); renderAll();
    toast(`${josa(m.name, "을", "를")} 가족에서 뺐어요. 올린 사진은 남아 있어요`);
  }, "빼기");
}
$("addMember").onclick = () => editMember(null);

function editRule(id) {
  const isNew = !id;
  const today = key(new Date());
  const r = isNew ? { name: "", date_from: today, date_to: today } : events.find((e) => e.id === id);
  openEdit(`<h3 style="font-size:20px">${isNew ? "행사 추가" : "행사 앨범"}</h3>
    <label class="field">앨범 이름<input id="rName" maxlength="20" value="${esc(r.name)}" placeholder="예: 가평 캠핑"></label>
    <div class="two"><label class="field">시작<input id="rFrom" type="date" value="${r.date_from}"></label><label class="field">끝<input id="rTo" type="date" value="${r.date_to}"></label></div>
    <p class="err" id="rErr" hidden></p>
    <div class="btnrow">${!isNew ? `<button type="button" class="act danger" id="rDel">삭제</button>` : ""}<button type="button" class="act" id="rCancel">취소</button><button class="act primary" type="submit">${isNew ? "추가" : "저장"}</button></div>`,
  async () => {
    const name = $("rName").value.trim(), f = $("rFrom").value, t = $("rTo").value || f;
    if (!name) return showErr("rErr", "앨범 이름을 적어 주세요");
    if (!f) return showErr("rErr", "시작 날짜를 골라 주세요");
    if (t < f) return showErr("rErr", "끝 날짜가 시작 날짜보다 빨라요");
    const clash = events.find((x) => x.id !== id && !(t < x.date_from || f > x.date_to));
    if (clash) return showErr("rErr", `'${clash.name}' 기간과 겹쳐요`);
    const row = { name, date_from: f, date_to: t };
    const res = isNew ? await sb.from("events").insert(row).select().single() : await sb.from("events").update(row).eq("id", id).select().single();
    if (res.error) return fail("행사 저장", res.error);
    events = events.filter((e) => e.id !== res.data.id).concat(res.data).sort((x, y) => y.date_from.localeCompare(x.date_from));
    reclassify();
    $("editDlg").close(); renderAll();
    toast(`'${name}' 앨범에 사진 ${live().filter((p) => p.event === name).length}장이 정리됐어요`);
  });
  $("rCancel").onclick = () => $("editDlg").close();
  if ($("rDel")) armDelete($("rDel"), "정말 삭제?", async () => {
    const { error } = await sb.from("events").delete().eq("id", id);
    if (error) return fail("행사 삭제", error);
    events = events.filter((e) => e.id !== id);
    reclassify();
    $("editDlg").close(); renderAll();
    toast(`'${r.name}' 기준을 지웠어요. 사진은 달별로 정리돼요`);
  });
}
$("addRule").onclick = () => editRule(null);

/* ===================================================================
   화면 전환
   =================================================================== */
const TITLES = { photos: "사진", albums: "앨범", detail: "앨범", search: "검색", backup: "올리기", settings: "설정" };
function updateSub() {
  $("sub").textContent = `${settings.family_name} 사진함 · 사진 ${live().length}장`;
  document.title = `${settings.family_name} 사진함`;
}
function show(t) {
  ["photos", "albums", "detail", "search", "backup", "settings"].forEach((x) => ($("s-" + x).hidden = x !== t));
  $("title").textContent = TITLES[t];
  $("selBtn").style.visibility = t === "backup" || t === "settings" ? "hidden" : "visible";
  if (selecting) setSelecting(false);
  window.scrollTo(0, 0);
}
function go(t) {
  if (t === "albums") lastTab = "albums";
  if (t === "search") renderSugs();
  show(t);
  document.querySelectorAll(".tabbar button").forEach((b) => (b.dataset.tab === t ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
}
document.querySelectorAll(".tabbar button").forEach((b) => (b.onclick = () => go(b.dataset.tab)));

function renderAll() {
  renderTimeline(); renderAlbums(); renderBackup(); renderSettings(); updateSub();
  if (!$("s-search").hidden) doSearch();
}

/* ===================================================================
   시작 · 로그인
   =================================================================== */
function gate(title, msg, { login = false, logout = false } = {}) {
  $("gateTitle").textContent = title;
  $("gateMsg").innerHTML = msg;
  $("loginBtn").hidden = !login;
  $("gateLogout").hidden = !logout;
  $("gate").hidden = false;
  $("app").hidden = true;
  $("tabbar").hidden = true;
}
$("loginBtn").onclick = async () => {
  $("loginBtn").disabled = true;
  const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } });
  if (error) { $("loginBtn").disabled = false; gate("가족 사진함", "구글 로그인을 시작하지 못했어요. Supabase에서 Google 로그인이 켜져 있는지 확인해 주세요.", { login: true }); }
};
$("gateLogout").onclick = async () => { await sb.auth.signOut(); location.reload(); };

let booted = false;
async function boot(session) {
  if (booted) return;
  booted = true;
  gate("가족 사진함", "사진을 불러오는 중…");
  const email = (session.user.email || "").toLowerCase();
  try {
    await loadMembers();
    me = members.find((m) => m.email.toLowerCase() === email && !m.removed);
    if (!me) {
      return gate("등록되지 않은 계정이에요", `<b>${esc(email)}</b> 계정은 가족으로 등록되어 있지 않아요.<br>관리자에게 이 이메일을 '설정 → 가족 추가'에 등록해 달라고 해 주세요.`, { logout: true });
    }
    await loadAll();
  } catch (e) {
    console.error(e);
    booted = false;
    return gate("연결 문제", "사진함을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.", { logout: true });
  }
  $("gate").hidden = true;
  $("app").hidden = false;
  $("tabbar").hidden = false;
  applyLocal();
  renderAll();
  updSel();
  autoPurge();
}

(async function start() {
  applyLocal();
  if (!configured) {
    return gate("설정이 필요해요", "<code>config.js</code>에 Supabase 주소와 anon 키를 넣어 주세요. 자세한 방법은 README.md에 있어요.");
  }
  sb.auth.onAuthStateChange((ev, session) => {
    if (session && (ev === "SIGNED_IN" || ev === "INITIAL_SESSION")) boot(session);
  });
  const { data: { session } } = await sb.auth.getSession();
  if (session) boot(session);
  else gate("가족 사진함", "가족으로 등록된 구글 계정으로 들어와 주세요.", { login: true });
})();
