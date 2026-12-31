import { useState, useEffect, useMemo, useRef, useCallback, Fragment } from "react";

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(typeof window !== "undefined" && window.innerWidth < 768);
  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);
  return isMobile;
}

// ═══════════════════════════════════════════════════════════
// SNAPPY GOLD CRM v5
// Six tabs: Fulfill / Process / Received / Follow Up / Purchased / Customers
// PIN: 5437
// ═══════════════════════════════════════════════════════════

const API_BASE   = "/api/crm-proxy";
const AUTH_URL   = "/api/crm-auth";
const CACHE_KEY  = "sg_crm_v5b_cache";
const JUNK_KEY   = "sg_crm_junk_emails";

function getJunkList() { try { return JSON.parse(localStorage.getItem(JUNK_KEY)||"[]"); } catch { return []; } }
function addToJunkList(email) { try { const j=getJunkList(); if(!j.includes(email)) { j.push(email); localStorage.setItem(JUNK_KEY,JSON.stringify(j)); } } catch {} }

// ── Search matching ───────────────────────────────────────
// SEP 3: search was a raw substring test, so it only matched if the query was
// character-for-character inside the field. "David Wright" failed to find
// "David  Wright" (two spaces in the record) — you had to type the double space
// yourself. Same class of miss hid Jahnaleigh Aykes behind a name search.
//
// Now: both sides are normalised (lowercased, punctuation stripped, runs of
// whitespace collapsed) and the query is matched TOKEN-WISE — every word in the
// query must appear somewhere across the fields. So "wright david" works,
// "jahnaleigh" alone works, and stray spacing stops mattering.
function _norm(v) {
  return String(v == null ? "" : v)
    .toLowerCase()
    .replace(/[.,'"`\-_/\\()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function matchesQuery(query, ...fields) {
  const q = _norm(query);
  if (!q) return true;
  const hay = fields.map(_norm).join(" ");
  const digits = String(query || "").replace(/\D/g, "");
  // a mostly-numeric query (phone, tracking, zip) matches on digits alone
  if (digits.length >= 4) {
    const hayDigits = fields.map(f => String(f == null ? "" : f).replace(/\D/g, "")).join(" ");
    if (hayDigits.includes(digits)) return true;
  }
  return q.split(" ").every(tok => hay.includes(tok));
}

// ── Brand ─────────────────────────────────────────────────
const G = {
  gold:   "#C8953C", goldLt: "#E8B86D",
  dark:   "#1A1816", darker: "#120F0D",
  cream:  "#FAF6F0", bg:     "#F5EFE6",
  card:   "#FFFFFF", border: "#E2D9CC",
  text:   "#2C2420", muted:  "#8B7D70",
  green:  "#2E7D32", red:    "#B71C1C",
  blue:   "#1565C0", purple: "#6A1B9A",
  orange: "#E65100", teal:   "#00695C",
};

// ── Stages ────────────────────────────────────────────────
const STAGES = [
  "estimate_only", "ready_to_fulfill", "outbound_complete",
  "received", "inspected", "pending_response",
  "pending_payment", "pending_leadsonline", "complete",
  "returned", "dead"
];

const SL = {
  estimate_only:     "Estimate Only",
  ready_to_fulfill:  "Ready to Fulfill",
  outbound_complete: "Outbound Complete",
  received:          "Received",
  inspected:         "Inspected",
  pending_response:  "Pending Response",
  pending_payment:   "Pending Payment",
  pending_leadsonline: "Pending LeadsOnline",
  complete:          "Complete ✓",
  purchased:         "Purchased ✓",   // legacy — kept so any stray old value still renders
  offer_made:        "Offer Made",     // legacy
  returned:          "Returned",
  return_complete:   "Returned",
  dead:              "Dead",
};

const SC = {
  estimate_only:     "#9E9E9E",
  ready_to_fulfill:  "#6A1B9A",
  outbound_complete: "#2E7D32",
  received:          "#00695C",
  inspected:         "#00838F",
  pending_response:  "#F57F17",   // amber — awaiting customer
  pending_payment:   "#C62828",   // red — money owed, hard to miss
  pending_leadsonline: "#AD1457", // magenta — compliance owed, hard to miss
  complete:          "#1B5E20",   // deep green — done
  purchased:         "#1B5E20",   // legacy
  offer_made:        "#F57F17",   // legacy
  returned:          "#546E7A",
  return_complete:   "#546E7A",
  dead:              "#9E9E9E",
};

const FULFILL_STAGES   = ["ready_to_fulfill"];
const OUTBOUND_STAGES  = ["outbound_complete"];
// "In Progress" collapses all post-receipt work stages into one queue,
// with stage badges + per-stage counts doing the visual sorting.
const RECEIVED_STAGES  = ["received","inspected","pending_response","pending_payment","pending_leadsonline"];
const COMPLETE_STAGES  = ["complete","returned","purchased"];  // purchased kept for legacy safety

// ── Helpers ───────────────────────────────────────────────
function fmt$(n) { return n ? "$" + Number(n).toLocaleString() : "—"; }
function fmtPhone(p) {
  if (!p) return "";
  const d = String(p).replace(/\D/g,"");
  if (d.length===10) return `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`;
  if (d.length===11&&d[0]==="1") return `(${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}`;
  return String(p);
}
function daysSince(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (isNaN(d.getTime())) return null;
  return Math.floor((Date.now()-d.getTime())/86400000);
}
// Compact relative time: "5m", "3h", "2d", "3w", "5mo"
function timeAgo(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (isNaN(d.getTime())) return null;
  const mins = Math.floor((Date.now()-d.getTime())/60000);
  if (mins < 1) return "now";
  if (mins < 60) return mins + "m";
  const hrs = Math.floor(mins/60);
  if (hrs < 24) return hrs + "h";
  const days = Math.floor(hrs/24);
  if (days < 14) return days + "d";
  const weeks = Math.floor(days/7);
  if (weeks < 9) return weeks + "w";
  const months = Math.floor(days/30);
  return months + "mo";
}
// Pretty absolute date: "Apr 22 · 3:14 PM"
function fmtDateTime(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (isNaN(d.getTime())) return null;
  const mo = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth()];
  const day = d.getDate();
  let hrs = d.getHours();
  const mins = String(d.getMinutes()).padStart(2,"0");
  const ampm = hrs >= 12 ? "PM" : "AM";
  hrs = hrs % 12 || 12;
  const yearSuffix = d.getFullYear() !== new Date().getFullYear() ? ", " + d.getFullYear() : "";
  return `${mo} ${day}${yearSuffix} · ${hrs}:${mins} ${ampm}`;
}
// Display the shipment's item, with customer_message as a fallback when item is empty.
// For direct-quote / limit-gate leads where AI never produced an item name,
// the customer's typed description lives in customer_message — show that instead
// of "(no item)". Returns truncated string.
function displayItem(shipment, max) {
  if (!shipment) return "(no item)";
  // 1. If we have a structured item_manifest with names, list them
  const manifest = Array.isArray(shipment.item_manifest) ? shipment.item_manifest : null;
  if (manifest && manifest.length > 0) {
    const names = manifest.map(it => String(it.name || "").trim()).filter(Boolean);
    if (names.length === 1) return names[0];
    if (names.length > 1) {
      const label = `${names.length} items: ${names.join(", ")}`;
      const limit = max || 80;
      return label.length > limit ? label.substring(0, limit - 1) + "…" : label;
    }
  }
  // 2. Fall back to top-level item field
  const item = String(shipment.item || "").trim();
  if (item) return item;
  // 3. Fall back to customer_message (first sentence/line, trimmed)
  const msg = String(shipment.customer_message || shipment.customer_edits_text || "").trim();
  if (!msg) return "(no item)";
  let s = msg;
  const brk = s.search(/[.\n]/);
  if (brk > 0 && brk < 100) s = s.substring(0, brk);
  const limit = max || 60;
  if (s.length > limit) s = s.substring(0, limit - 1) + "…";
  return s;
}
// Pick the most relevant date for a shipment based on its stage.
// Returns { label, ts, age } or null.
function stageRelevantDate(shipment) {
  if (!shipment) return null;
  const s = shipment.stage || "";
  // In Outbound: show when sent
  if (s === "outbound_complete" || s === "outbound_sent" || s === "in_transit") {
    if (shipment.sent_at) return { label: "sent", ts: shipment.sent_at };
  }
  // In Received or later: show when received
  if (s === "received" || s === "inspected" || s === "pending_response" ||
      s === "pending_payment" || s === "pending_leadsonline" || s === "complete" ||
      s === "returned" || s === "offer_made" || s === "purchased") {
    if (shipment.received_at) return { label: "received", ts: shipment.received_at };
  }
  // Default: lead intake / ready_to_fulfill — show when created
  if (shipment.created_at) return { label: "created", ts: shipment.created_at };
  return null;
}
// Determine if a shipment is "stuck" based on days in current stage (returns color or null)
function stuckColor(shipment, G) {
  const srd = stageRelevantDate(shipment);
  if (!srd) return null;
  const days = daysSince(srd.ts);
  if (days === null) return null;
  const s = shipment.stage || "";
  // Thresholds per stage
  const thresholds = {
    ready_to_fulfill:   { yellow: 3,  red: 7 },
    outbound_complete:  { yellow: 5,  red: 10 },
    outbound_sent:      { yellow: 5,  red: 10 },
    in_transit:         { yellow: 7,  red: 14 },
    received:           { yellow: 2,  red: 5 },
    inspected:          { yellow: 1,  red: 3 },   // priced item should get an offer fast
    pending_response:   { yellow: 2,  red: 3 },   // follow-up nudge at 2–3 days
    pending_payment:    { yellow: 1,  red: 2 },   // owe them money — pay fast
    pending_leadsonline:{ yellow: 1,  red: 2 },   // compliance owed — report fast
  };
  const t = thresholds[s];
  if (!t) return null;
  if (days >= t.red) return G.red || "#c03030";
  if (days >= t.yellow) return "#b8860b"; // amber
  return null;
}
function parseEstHigh(est) {
  if (!est) return 0;
  const nums = String(est).replace(/[$,]/g,"").split(/[–\-]/).map(p=>parseFloat(p.trim())).filter(n=>!isNaN(n));
  return nums.length ? Math.max(...nums) : 0;
}
function initials(name) {
  if (!name) return "?";
  return name.trim().split(/\s+/).map(w=>w[0]).join("").toUpperCase().slice(0,2);
}
function avatarColor(str) {
  const colors=["#C8953C","#1565C0","#2E7D32","#6A1B9A","#00695C","#E65100","#B71C1C"];
  let h=0; for(let i=0;i<str.length;i++) h=str.charCodeAt(i)+((h<<5)-h);
  return colors[Math.abs(h)%colors.length];
}

// ── API ───────────────────────────────────────────────────
async function apiFetch(params) {
  const res = await fetch(API_BASE+"?"+new URLSearchParams(params).toString(), {credentials:"same-origin"});
  if (res.status === 401) { window.location.reload(); return null; }
  return res.json();
}
async function apiPost(body) {
  const res = await fetch(API_BASE,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify(body)});
  if (res.status === 401) { window.location.reload(); return null; }
  return res.json();
}

// ── Cache ─────────────────────────────────────────────────
function getCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY)||"null"); } catch { return null; } }
function setCache(data) { try { localStorage.setItem(CACHE_KEY,JSON.stringify({...data,_ts:Date.now()})); } catch {} }

// ── Inspection notes (Oct 14) ── Contact Log type 'inspection'. Older ones are
// type 'note' with an "Inspection: " prefix and still count. Mirrors
// isInspectionLog() / getLatestInspectionNote() in Code.gs.
function isInspectionLog(l){ const t=String(l?.type||"").toLowerCase(); return t==="inspection"||(t==="note"&&/^Inspection:/i.test(String(l?.notes||""))); }
function inspectionNoteText(l){ return String(l?.notes||"").replace(/^Inspection:\s*/i,""); }
function latestInspectionNote(logs, shipmentId){
  let best=null;
  (logs||[]).forEach(l=>{
    if(!shipmentId||l.shipment_id!==shipmentId||!isInspectionLog(l)) return;
    const t=new Date(l.timestamp).getTime()||0;
    if(!best||t>=best.t) best={t,l};
  });
  return best?best.l:null;
}

// ── Drafts (Oct 14) ── In-progress text on the shipment detail survives a
// background refresh or a remount: it lives in local state that the server
// only overwrites while clean, and is mirrored to localStorage per
// shipment + field until a successful save clears it.
const DRAFT_PREFIX="snappy_draft:";
function draftKey(shipmentId, field){ return DRAFT_PREFIX+(shipmentId||"")+":"+field; }
function readDraft(k){ try{ const v=localStorage.getItem(k); return v==null?null:JSON.parse(v); }catch{ return null; } }
function writeDraft(k,v){ try{ localStorage.setItem(k,JSON.stringify(v)); }catch{} }
function clearDraft(k){ try{ localStorage.removeItem(k); }catch{} }
// value/setValue like useState, plus:
//   restored — the value came from a saved draft (show the hint)
//   saved(v) — after a successful save: drop the draft, go clean at v
//   discard() — drop the draft, go back to the server value
// isEmpty(v) true → nothing worth keeping, so no draft is stored.
function useDraft(shipmentId, field, serverValue, isEmpty){
  const k=draftKey(shipmentId, field);
  const serverSig=JSON.stringify(serverValue??null);
  const init=()=>{ const d=readDraft(k); return d!=null ? {k,value:d,dirty:true,restored:true} : {k,value:serverValue,dirty:false,restored:false}; };
  let [st,setSt]=useState(init);
  // Different shipment in the same mounted component: start from its own draft/server value.
  if(st.k!==k){ st=init(); setSt(st); }
  // Re-sync from the server only while clean.
  useEffect(()=>{ setSt(s=>(s.dirty||s.k!==k)?s:{...s,value:serverValue}); /* eslint-disable-next-line react-hooks/exhaustive-deps */ },[serverSig,k]);
  const setValue=useCallback(v=>{
    setSt(s=>{
      const next=typeof v==="function"?v(s.value):v;
      if(isEmpty&&isEmpty(next)) clearDraft(s.k); else writeDraft(s.k,next);
      return {...s,value:next,dirty:true,restored:false};
    });
  /* eslint-disable-next-line react-hooks/exhaustive-deps */ },[]);
  const saved=useCallback(v=>{ setSt(s=>{ clearDraft(s.k); return {...s,value:v===undefined?s.value:v,dirty:false,restored:false}; }); },[]);
  const discard=useCallback(()=>{ clearDraft(k); setSt({k,value:serverValue,dirty:false,restored:false}); /* eslint-disable-next-line react-hooks/exhaustive-deps */ },[k,serverSig]);
  return {value:st.value,setValue,dirty:st.dirty,restored:st.restored,saved,discard};
}
function DraftHint({draft}){
  if(!draft.restored) return null;
  return <div style={{fontSize:11,color:G.muted,margin:"4px 0"}}>Draft restored · <span onClick={draft.discard} style={{cursor:"pointer",textDecoration:"underline"}}>discard</span></div>;
}

// ══════════════════════════════════════════════════════════
// ATOMS
// ══════════════════════════════════════════════════════════

function Badge({stage,sm}) {
  const c=SC[stage]||"#9E9E9E";
  return <span style={{background:c+"18",color:c,border:`1px solid ${c}33`,borderRadius:4,padding:sm?"1px 6px":"3px 9px",fontSize:sm?10:11,fontWeight:700,whiteSpace:"nowrap",letterSpacing:"0.02em"}}>{SL[stage]||stage}</span>;
}

function Avatar({name,size=36}) {
  const bg=avatarColor(name||"?");
  return <div style={{width:size,height:size,borderRadius:"50%",background:bg,color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:size*0.36,fontWeight:700,flexShrink:0,fontFamily:"'Georgia',serif"}}>{initials(name)}</div>;
}

// MAY 22 PATCH: communication URL helpers
//   - smsHref: Quo deep link (openphone:// scheme works on Mac with Quo desktop app
//     installed, iOS with Quo app installed, and Android with Quo app installed).
//     Strips phone to digits. Falls back gracefully if no app installed (browser
//     will simply not handle the protocol).
//   - emailHref: Zoho web compose URL with To address pre-filled. Works in any
//     browser on any platform without touching OS defaults.
// JUN 1 PATCH: format DOB for display. Many records have full ISO timestamps
// like "1971-07-03T04:00:00.000Z" from the ID-photo OCR Vision call. We
// extract just the date part. Critical: parse the ISO date manually rather
// than via new Date() to avoid timezone shifts (Z time at 04:00 reads as the
// prior day in Eastern, e.g. 1971-07-03T04:00:00Z → "1971-07-02" in EDT).
function fmtDob(s) {
  if (!s) return '';
  // JUN 1 PATCH v2: handle Date instances (server may serialize Date cells
  // to JSON differently — covered defensively).
  if (s instanceof Date) {
    if (isNaN(s.getTime())) return '';
    const mm = String(s.getMonth() + 1).padStart(2, '0');
    const dd = String(s.getDate()).padStart(2, '0');
    return `${mm}/${dd}/${s.getFullYear()}`;
  }
  const str = String(s).trim();
  // ISO with optional time: extract YYYY-MM-DD literally
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[2]}/${iso[3]}/${iso[1]}`;  // → MM/DD/YYYY
  // Already MM/DD/YYYY
  const us = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[1].padStart(2,'0')}/${us[2].padStart(2,'0')}/${us[3]}`;
  // JS Date.toString format: "Sat Jul 03 1971 00:00:00 GMT-0400 (...)"
  const monthMap = { Jan:'01', Feb:'02', Mar:'03', Apr:'04', May:'05', Jun:'06',
                     Jul:'07', Aug:'08', Sep:'09', Oct:'10', Nov:'11', Dec:'12' };
  const jsDate = str.match(/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})/);
  if (jsDate && monthMap[jsDate[1]]) {
    return `${monthMap[jsDate[1]]}/${jsDate[2].padStart(2,'0')}/${jsDate[3]}`;
  }
  return str;
}

function smsHref(phone) {
  if (!phone) return '#';
  const digits = String(phone).replace(/\D/g, '');
  return `openphone://message?number=${digits}`;
}
function emailHref(email) {
  if (!email) return '#';
  return `https://mail.zoho.com/zm/#mail/compose?to=${encodeURIComponent(email)}`;
}

function Btn({children,onClick,v="ghost",disabled,small,style:st={}}) {
  const base={border:"none",borderRadius:6,cursor:disabled?"not-allowed":"pointer",fontWeight:600,fontSize:small?11:12,padding:small?"4px 10px":"6px 14px",opacity:disabled?0.45:1,transition:"all 0.12s",display:"inline-flex",alignItems:"center",gap:5,whiteSpace:"nowrap"};
  const vars={gold:{background:G.gold,color:"#fff"},danger:{background:"#FFF0F0",color:G.red,border:`1px solid ${G.red}30`},ghost:{background:"#F0EAE0",color:G.text,border:`1px solid ${G.border}`},green:{background:"#F0FFF4",color:G.green,border:`1px solid ${G.green}30`},blue:{background:"#EEF4FF",color:G.blue,border:`1px solid ${G.blue}30`},purple:{background:"#F5F0FF",color:G.purple,border:`1px solid ${G.purple}30`},dark:{background:G.dark,color:G.cream},orange:{background:"#FFF3E0",color:G.orange,border:`1px solid ${G.orange}30`}};
  return <button onClick={disabled?undefined:onClick} style={{...base,...(vars[v]||vars.ghost),...st}} onMouseEnter={e=>{if(!disabled)e.currentTarget.style.filter="brightness(0.92)"}} onMouseLeave={e=>{e.currentTarget.style.filter=""}}>{children}</button>;
}

function Inp({label,value,onChange,type="text",placeholder="",rows,mono}) {
  const common={width:"100%",boxSizing:"border-box",background:"#FDFAF6",color:G.text,border:`1px solid ${G.border}`,borderRadius:6,padding:"7px 10px",fontSize:13,outline:"none",fontFamily:mono?"monospace":"inherit",transition:"border-color 0.15s"};
  return <div style={{display:"flex",flexDirection:"column",gap:4}}>
    {label&&<label style={{color:G.muted,fontSize:11,fontWeight:600,letterSpacing:"0.04em",textTransform:"uppercase"}}>{label}</label>}
    {rows?<textarea value={value||""} onChange={onChange} rows={rows} placeholder={placeholder} style={{...common,resize:"vertical"}} onFocus={e=>e.currentTarget.style.borderColor=G.gold} onBlur={e=>e.currentTarget.style.borderColor=G.border}/>:<input type={type} value={value||""} onChange={onChange} placeholder={placeholder} style={common} onFocus={e=>e.currentTarget.style.borderColor=G.gold} onBlur={e=>e.currentTarget.style.borderColor=G.border}/>}
  </div>;
}

function Sel({label,value,onChange,options}) {
  return <div style={{display:"flex",flexDirection:"column",gap:4}}>
    {label&&<label style={{color:G.muted,fontSize:11,fontWeight:600,letterSpacing:"0.04em",textTransform:"uppercase"}}>{label}</label>}
    <select value={value||""} onChange={onChange} style={{background:"#FDFAF6",color:G.text,border:`1px solid ${G.border}`,borderRadius:6,padding:"7px 10px",fontSize:13,outline:"none"}}>
      {options.map(o=><option key={o.value||o} value={o.value||o}>{o.label||o}</option>)}
    </select>
  </div>;
}

// ══════════════════════════════════════════════════════════
// PIN GATE
// ══════════════════════════════════════════════════════════

function PinGate({onUnlock}) {
  const [pw,setPw]=useState(""); const [err,setErr]=useState(false); const [busy,setBusy]=useState(false);
  async function submit(){
    if(!pw||busy) return;
    setBusy(true);
    try{
      const res=await fetch(AUTH_URL,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify({password:pw})});
      const data=await res.json();
      if(res.ok&&data.ok){ onUnlock(); }
      else { setErr(true); setTimeout(()=>setErr(false),1200); setPw(""); }
    }catch{ setErr(true); setTimeout(()=>setErr(false),1200); }
    setBusy(false);
  }
  return <div style={{minHeight:"100vh",background:G.dark,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:24}}>
    <div style={{color:G.gold,fontSize:28,fontFamily:"'Georgia',serif",letterSpacing:"0.1em"}}>SNAPPY<span style={{color:G.cream}}>.GOLD</span></div>
    <div style={{color:G.muted,fontSize:13}}>CRM v5</div>
    <div style={{display:"flex",flexDirection:"column",gap:12,alignItems:"center"}}>
      <input type="password" value={pw} onChange={e=>setPw(e.target.value)} onKeyDown={e=>e.key==="Enter"&&submit()} placeholder="Password" autoFocus style={{background:err?"#3a1a1a":"#2a2420",color:G.cream,border:`1px solid ${err?G.red:G.gold}55`,borderRadius:8,padding:"12px 20px",fontSize:16,outline:"none",textAlign:"center",width:260,transition:"all 0.15s"}}/>
      <Btn v="gold" onClick={submit} disabled={busy} style={{width:260,justifyContent:"center"}}>{busy?"Checking…":"Unlock"}</Btn>
      {err&&<div style={{color:G.red,fontSize:12}}>Incorrect password</div>}
    </div>
  </div>;
}

// ══════════════════════════════════════════════════════════
// MODALS
// ══════════════════════════════════════════════════════════

function EditModal({shipment,customer,onSave,onClose}) {
  const [s,setS]=useState({...shipment}); const [c,setC]=useState({...customer}); const [saving,setSaving]=useState(false);
  function updS(f,v){setS(p=>({...p,[f]:v}));} function updC(f,v){setC(p=>({...p,[f]:v}));}
  async function save(){
    setSaving(true);
    try {
      await apiPost({action:"upsertCustomer",data:{email:c.email,name:c.name,phone:c.phone,address:c.address,source:c.source,notes:c.notes}});
      await apiPost({action:"updateShipment",shipment_id:s.shipment_id,updates:{stage:s.stage,shipping_type:s.shipping_type,item:s.item,estimate:s.estimate,outbound_tracking:s.outbound_tracking,kit_tracking:s.kit_tracking,return_tracking:s.return_tracking,purchase_price:s.purchase_price,appraised_value:s.appraised_value,payment_method:s.payment_method,payment_info:s.payment_info,notes:s.notes,bin_number:s.bin_number}});
      onSave({shipment:s,customer:c});
    } catch(e){alert("Save failed: "+e.message);}
    setSaving(false);
  }
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(680px,95vw)",maxHeight:"90vh",overflow:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{padding:"20px 24px",borderBottom:`1px solid ${G.border}`,display:"flex",justifyContent:"space-between",alignItems:"center",position:"sticky",top:0,background:"#fff",zIndex:1}}>
        <div style={{fontWeight:700,fontSize:16,color:G.text}}>Edit Record</div>
        <Btn v="ghost" onClick={onClose} small>✕ Close</Btn>
      </div>
      <div style={{padding:"20px 24px",display:"flex",flexDirection:"column",gap:20}}>
        <div>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Customer</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
            <Inp label="Name" value={c.name} onChange={e=>updC("name",e.target.value)}/>
            <Inp label="Email" value={c.email} onChange={e=>updC("email",e.target.value)}/>
            <Inp label="Phone" value={c.phone} onChange={e=>updC("phone",e.target.value)}/>
            <Inp label="Source" value={c.source} onChange={e=>updC("source",e.target.value)}/>
          </div>
          <div style={{marginTop:12}}><Inp label="Address" value={c.address} onChange={e=>updC("address",e.target.value)}/></div>
          <div style={{marginTop:12}}><Inp label="Notes" value={c.notes} onChange={e=>updC("notes",e.target.value)} rows={2}/></div>
        </div>
        <div>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Shipment · {s.shipment_id}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
            <Sel label="Stage" value={s.stage} onChange={e=>updS("stage",e.target.value)} options={STAGES.map(v=>({value:v,label:SL[v]||v}))}/>
            <Sel label="Shipping Type" value={normalizeShipType(s.shipping_type)} onChange={e=>updS("shipping_type",e.target.value)} options={[{value:"",label:"—"},{value:"kit",label:"Kit"},{value:"fedex",label:"FedEx Label"},{value:"usps",label:"USPS Label"}]}/>
          </div>
          <div style={{marginTop:12}}><Inp label="Item Description" value={s.item} onChange={e=>updS("item",e.target.value)}/></div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginTop:12}}>
            <Inp label="Estimate" value={s.estimate} onChange={e=>updS("estimate",e.target.value)}/>
            <Inp label="Inbound Tracking (customer → us)" value={s.outbound_tracking} onChange={e=>updS("outbound_tracking",e.target.value)} mono/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginTop:12}}>
            <Inp label="Outbound / Kit Tracking (us → customer)" value={s.kit_tracking} onChange={e=>updS("kit_tracking",e.target.value)} mono/>
            <Inp label="Product Return Tracking" value={s.return_tracking} onChange={e=>updS("return_tracking",e.target.value)} mono/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginTop:12}}>
            <Inp label="Purchase Price" value={s.purchase_price} type="number" onChange={e=>updS("purchase_price",e.target.value)}/>
            <Inp label="Appraised Value" value={s.appraised_value} type="number" onChange={e=>updS("appraised_value",e.target.value)}/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginTop:12}}>
            <Inp label="Payment Method" value={s.payment_method} onChange={e=>updS("payment_method",e.target.value)}/>
          </div>
          <div style={{marginTop:12}}><Inp label="Payment Info" value={s.payment_info} onChange={e=>updS("payment_info",e.target.value)}/></div>
          <div style={{marginTop:12}}><Inp label="Notes" value={s.notes} onChange={e=>updS("notes",e.target.value)} rows={3}/></div>
          <div style={{marginTop:12}}><Inp label="Bin Number" value={s.bin_number} onChange={e=>updS("bin_number",e.target.value)} placeholder="e.g. 7"/></div>
        </div>
        <div style={{display:"flex",gap:10,justifyContent:"flex-end"}}>
          <Btn v="ghost" onClick={onClose}>Cancel</Btn>
          <Btn v="gold" onClick={save} disabled={saving}>{saving?"Saving…":"Save Changes"}</Btn>
        </div>
      </div>
    </div>
  </div>;
}

function LogModal({shipment,customer,onSave,onClose}) {
  const draft=useDraft(shipment.shipment_id,"log",{type:"call",notes:""},v=>!String(v?.notes||"").trim());
  const {type,notes}=draft.value;
  const setType=t=>draft.setValue(v=>({...v,type:t}));
  const setNotes=n=>draft.setValue(v=>({...v,notes:n}));
  const [saving,setSaving]=useState(false);
  async function save(){
    if(!notes.trim())return; setSaving(true);
    try { await apiPost({action:"addContactLog",data:{customer_id:shipment.customer_id,type,notes,shipment_id:shipment.shipment_id}}); draft.saved({type:"call",notes:""}); onSave({type,notes,timestamp:new Date().toISOString(),shipment_id:shipment.shipment_id}); }
    catch(e){alert("Failed: "+e.message);} setSaving(false);
  }
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(460px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontWeight:700,fontSize:16,marginBottom:16,color:G.text}}>Log Contact · {customer?.name||"Customer"}</div>
      <div style={{display:"flex",gap:8,marginBottom:14}}>
        {["call","text","email","note","inspection"].map(t=><button key={t} onClick={()=>setType(t)} style={{flex:1,padding:"6px 0",borderRadius:6,fontSize:12,fontWeight:600,background:type===t?G.gold:G.bg,color:type===t?"#fff":G.muted,border:`1px solid ${type===t?G.gold:G.border}`,cursor:"pointer",textTransform:"capitalize"}}>{t}</button>)}
      </div>
      <DraftHint draft={draft}/>
      <Inp label="Notes" value={notes} onChange={e=>setNotes(e.target.value)} rows={4} placeholder={type==="inspection"?"Weights, karat tests, stones, condition…":"What happened?"}/>
      <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:16}}>
        <Btn v="ghost" onClick={onClose}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={saving||!notes.trim()}>{saving?"Saving…":"Save Log"}</Btn>
      </div>
    </div>
  </div>;
}

function StageModal({shipment,onSave,onClose}) {
  const [stage,setStage]=useState(shipment.stage); const [saving,setSaving]=useState(false);
  async function save(){
    setSaving(true);
    try { await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates:{stage}}); onSave(stage); }
    catch(e){alert("Failed: "+e.message);} setSaving(false);
  }
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(380px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontWeight:700,fontSize:15,marginBottom:16,color:G.text}}>Change Stage</div>
      <div style={{display:"flex",flexDirection:"column",gap:6}}>
        {STAGES.filter(s=>s!=="estimate_only").map(s=><button key={s} onClick={()=>setStage(s)} style={{padding:"8px 14px",borderRadius:7,textAlign:"left",background:stage===s?SC[s]+"18":"#fff",color:stage===s?SC[s]:G.text,border:`1px solid ${stage===s?SC[s]+"55":G.border}`,cursor:"pointer",fontSize:13,fontWeight:stage===s?700:400}}>{SL[s]}</button>)}
      </div>
      <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:16}}>
        <Btn v="ghost" onClick={onClose}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={saving||stage===shipment.stage}>{saving?"Saving…":"Update Stage"}</Btn>
      </div>
    </div>
  </div>;
}

function AddShipmentModal({customer,onSave,onClose}) {
  const [item,setItem]=useState(""); const [estimate,setEstimate]=useState(""); const [shippingType,setShippingType]=useState("kit"); const [notes,setNotes]=useState(""); const [saving,setSaving]=useState(false);
  async function save(){
    setSaving(true);
    try {
      const res=await apiPost({action:"createShipment",data:{customer_id:customer.customer_id,stage:"ready_to_fulfill",shipping_type:shippingType,item,estimate,notes,outbound_tracking:"",return_tracking:"",received_at:"",purchase_price:"",appraised_value:"",payment_method:"",payment_info:"",sent_at:""}});
      onSave({shipment_id:res,customer_id:customer.customer_id,stage:"ready_to_fulfill",shipping_type:shippingType,item,estimate,notes,created_at:new Date().toISOString()});
    } catch(e){alert("Failed: "+e.message);}
    setSaving(false);
  }
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(480px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontWeight:700,fontSize:16,marginBottom:4,color:G.text}}>New Shipment</div>
      <div style={{fontSize:12,color:G.muted,marginBottom:20}}>{customer?.name||customer?.email}</div>
      <div style={{display:"flex",flexDirection:"column",gap:14}}>
        <Sel label="Shipping Type" value={shippingType} onChange={e=>setShippingType(e.target.value)} options={[{value:"kit",label:"Kit (mail kit to customer)"},{value:"fedex",label:"FedEx Label (email label)"},{value:"usps",label:"USPS Label (email via Shippo)"}]}/>
        <Inp label="Item Description" value={item} onChange={e=>setItem(e.target.value)} placeholder="e.g. 14K Yellow Gold Chain"/>
        <Inp label="Estimate" value={estimate} onChange={e=>setEstimate(e.target.value)} placeholder="e.g. $1,200 – $1,800"/>
        <Inp label="Notes" value={notes} onChange={e=>setNotes(e.target.value)} rows={2} placeholder="Optional"/>
      </div>
      <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:20}}>
        <Btn v="ghost" onClick={onClose}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={saving}>{saving?"Creating...":"Create Shipment"}</Btn>
      </div>
    </div>
  </div>;
}


// Manual entry: create a NEW customer + shipment in one go, for off-platform
// deals (high-value mail-ins, phone deals, FB leads handled by hand). Lets you
// set the stage + outbound tracking directly (e.g. when you already made the
// label outside the normal fulfill flow).
function ManualEntryModal({onSaved,onClose}) {
  const [name,setName]=useState(""); const [email,setEmail]=useState(""); const [phone,setPhone]=useState(""); const [address,setAddress]=useState("");
  const [item,setItem]=useState(""); const [estimate,setEstimate]=useState("");
  const [stage,setStage]=useState("outbound_complete");
  const [shippingType,setShippingType]=useState("usps");
  const [tracking,setTracking]=useState(""); const [notes,setNotes]=useState("");
  const [saving,setSaving]=useState(false);
  const canSave = (name.trim()||email.trim()) && !saving;

  async function save(){
    setSaving(true);
    try {
      const res=await apiPost({action:"manualCustomerShipment",
        customer:{name:name.trim(),email:email.trim(),phone:phone.trim(),address:address.trim()},
        shipment:{stage,shipping_type:shippingType,item:item.trim(),estimate:estimate.trim(),outbound_tracking:tracking.trim(),notes:notes.trim()}});
      if(res&&res.success){ onSaved(); }
      else { alert("Failed: "+((res&&res.error)||"unknown")); setSaving(false); }
    } catch(e){ alert("Failed: "+(e&&e.message||e)); setSaving(false); }
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(520px,95vw)",maxHeight:"90vh",overflowY:"auto",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontWeight:700,fontSize:17,marginBottom:4,color:G.text}}>+ New Customer &amp; Shipment</div>
      <div style={{fontSize:12,color:G.muted,marginBottom:18}}>For off-platform entries — high-value mail-ins, phone deals, manually-handled leads. Dedupes by email if the customer already exists.</div>

      <div style={{fontSize:11,fontWeight:700,color:G.gold,textTransform:"uppercase",letterSpacing:"0.06em",marginBottom:8}}>Customer</div>
      <div style={{display:"flex",flexDirection:"column",gap:12,marginBottom:18}}>
        <Inp label="Name" value={name} onChange={e=>setName(e.target.value)} placeholder="Full name"/>
        <Inp label="Email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="email@example.com"/>
        <Inp label="Phone" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="(561) 555-1234"/>
        <Inp label="Address" value={address} onChange={e=>setAddress(e.target.value)} placeholder="123 Main St, City, ST, 12345"/>
      </div>

      <div style={{fontSize:11,fontWeight:700,color:G.gold,textTransform:"uppercase",letterSpacing:"0.06em",marginBottom:8}}>Shipment</div>
      <div style={{display:"flex",flexDirection:"column",gap:12}}>
        <Inp label="Item Description" value={item} onChange={e=>setItem(e.target.value)} placeholder="e.g. 14K Yellow Gold Chain"/>
        <Inp label="Estimate" value={estimate} onChange={e=>setEstimate(e.target.value)} placeholder="e.g. $1,200 – $1,800"/>
        <Sel label="Stage" value={stage} onChange={e=>setStage(e.target.value)} options={[
          {value:"outbound_complete",label:"Outbound (label already sent)"},
          {value:"ready_to_fulfill",label:"Fulfill queue (needs a label)"},
          {value:"received",label:"Received (already have items)"},
        ]}/>
        <Sel label="Shipping Type" value={shippingType} onChange={e=>setShippingType(e.target.value)} options={[{value:"usps",label:"USPS"},{value:"fedex",label:"FedEx"},{value:"kit",label:"Kit"}]}/>
        <Inp label="Outbound Tracking" value={tracking} onChange={e=>setTracking(e.target.value)} placeholder="Tracking # (if label already created)" mono/>
        <Inp label="Notes" value={notes} onChange={e=>setNotes(e.target.value)} placeholder="e.g. Insured $7,500 via Secursus"/>
      </div>

      <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:20}}>
        <Btn v="ghost" onClick={onClose}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={!canSave}>{saving?"Creating...":"Create"}</Btn>
      </div>
    </div>
  </div>;
}


// ══════════════════════════════════════════════════════════
// PAYMENT & ID CAPTURE MODAL
// ══════════════════════════════════════════════════════════

const US_STATES = ["AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","DC"];

const ID_TYPES = [
  {value:"",label:"—"},
  {value:"driver_license",label:"Driver's License"},
  {value:"state_id",label:"State ID"},
  {value:"passport",label:"Passport"},
  {value:"military_id",label:"Military ID"},
  {value:"other",label:"Other"},
];

const PAYMENT_METHODS = [
  {value:"",label:"—"},
  {value:"ach",label:"ACH (bank transfer)"},
  {value:"paypal",label:"PayPal"},
  {value:"venmo",label:"Venmo"},
  {value:"zelle",label:"Zelle"},
  {value:"check",label:"Check"},
  {value:"cashapp",label:"CashApp"},
  {value:"other",label:"Other"},
];

// ─── LeadsOnline submission button ──────────────────────────────
// Validates readiness, posts to handlePushToLeadsOnline action, surfaces result inline.
function LeadsOnlineSubmitBtn({shipment, ready, missing, onSuccess}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { ok, message, ticket }
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function submit() {
    setBusy(true);
    setResult(null);
    try {
      const res = await apiPost({
        action: "pushToLeadsOnline",
        shipment_id: shipment.shipment_id
      });
      if (res && res.success) {
        // Ticket submitted + stamped server-side in ~1s. Show success NOW.
        setResult({ok:true, message:res.message || `Submitted as ${res.ticket_number}`, ticket:res.ticket_number, sandbox:res.sandbox});
        if (onSuccess) onSuccess(res);
        // Fire photo upload separately (non-blocking) — a slow upload no longer
        // holds up (or times out) the confirmation. Best-effort; ticket is done.
        if (res.photos_pending) {
          apiPost({action:"uploadLeadsOnlinePhotos", shipment_id:shipment.shipment_id})
            .then(p=>{ if(p&&p.message) setResult(r=>r&&r.ok?{...r, message:`Submitted as ${res.ticket_number} · ${p.message}`}:r); })
            .catch(()=>{ setResult(r=>r&&r.ok?{...r, message:`Submitted as ${res.ticket_number} · photos pending (retry photos if needed)`}:r); });
        }
      } else if (res && (res.message || res.error)) {
        setResult({ok:false, message:(res.message || res.error)});
      } else {
        // Empty/unparseable response — verify whether it actually landed.
        await verifyThenReport();
      }
    } catch (err) {
      // Network/timeout — the submit usually completed server-side. Verify.
      await verifyThenReport();
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  }

  // After an unconfirmed response, re-fetch the shipment and check whether
  // leadsonline_submitted_at got stamped. Turns "maybe" into a definitive answer.
  async function verifyThenReport() {
    try {
      const check = await apiPost({action:"getShipment", shipment_id:shipment.shipment_id});
      const s = (check && (check.shipment || check.data || check)) || {};
      if (s && s.leadsonline_submitted_at) {
        setResult({ok:true, message:`Submitted (confirmed on re-check) — SG-${String(shipment.shipment_id).replace(/^SHP-/,"")}`, ticket:`SG-${String(shipment.shipment_id).replace(/^SHP-/,"")}`});
        if (onSuccess) onSuccess({success:true, ticket_number:`SG-${String(shipment.shipment_id).replace(/^SHP-/,"")}`, submitted_at:s.leadsonline_submitted_at});
        return;
      }
    } catch(e) {}
    // Genuinely couldn't confirm it landed.
    setResult({ok:false, unconfirmed:true,
      message:"Couldn't confirm the submit landed. Check the LeadsOnline monitor before retrying (a true resubmit is rejected as a duplicate)."});
  }

  if (!ready) {
    return <div style={{display:"flex",flexDirection:"column",gap:6}}>
      <div style={{display:"flex",alignItems:"center",gap:8}}>
        <button disabled style={{
          flex:1,padding:"10px 14px",fontSize:13,fontWeight:700,borderRadius:6,
          border:`1px solid ${G.border}`,background:"#F5F2EC",color:G.muted,cursor:"not-allowed",
          letterSpacing:"0.04em",textTransform:"uppercase"
        }}>📤 Push to LeadsOnline</button>
      </div>
      <div style={{fontSize:11,color:G.muted,lineHeight:1.5}}>
        <strong style={{color:G.orange}}>Cannot submit yet — missing:</strong> {missing.join(", ")}
      </div>
    </div>;
  }

  return <div style={{display:"flex",flexDirection:"column",gap:6}}>
    {!confirmOpen && !result && (
      <button
        onClick={()=>setConfirmOpen(true)}
        disabled={busy}
        style={{
          padding:"10px 14px",fontSize:13,fontWeight:700,borderRadius:6,
          border:`1px solid ${G.gold}`,background:G.gold,color:"#fff",cursor:"pointer",
          letterSpacing:"0.04em",textTransform:"uppercase"
        }}>📤 Push to LeadsOnline</button>
    )}

    {confirmOpen && !busy && !result && (
      <div style={{background:"#FFF9EE",border:`1px solid ${G.gold}`,borderRadius:8,padding:12,display:"flex",flexDirection:"column",gap:8}}>
        <div style={{fontSize:12,color:G.text,lineHeight:1.5}}>
          Submit ticket <strong>SG-{String(shipment.shipment_id).replace(/^SHP-/,"")}</strong> to LeadsOnline?
          <br/>
          <span style={{color:G.muted,fontSize:11}}>This will push the transaction record + inventory photos. Cannot be undone (LeadsOnline rejects duplicate tickets).</span>
        </div>
        <div style={{display:"flex",gap:8}}>
          <Btn v="gold" small onClick={submit}>Yes, submit</Btn>
          <Btn v="ghost" small onClick={()=>setConfirmOpen(false)}>Cancel</Btn>
        </div>
      </div>
    )}

    {busy && (
      <div style={{fontSize:12,color:G.muted,fontStyle:"italic",padding:"8px 0"}}>
        Submitting to LeadsOnline…
      </div>
    )}

    {result && (() => {
      // Three states: ok (green), unconfirmed (amber — may have submitted), failed (red)
      const tone = result.ok ? G.green : (result.unconfirmed ? G.orange : G.red);
      const bg = result.ok ? "#F0FFF4" : (result.unconfirmed ? "#FFF8EC" : "#FFF0F0");
      const icon = result.ok ? "✓ " : (result.unconfirmed ? "❓ " : "⚠ ");
      return (
      <div style={{
        background:bg,
        border:`1px solid ${tone}40`,
        borderRadius:8,padding:10,display:"flex",flexDirection:"column",gap:4
      }}>
        <div style={{fontSize:12,fontWeight:700,color:tone}}>
          {icon}{result.message}
        </div>
        {result.ok && result.sandbox === true && (
          <div style={{fontSize:10,color:G.orange,fontStyle:"italic"}}>⚠ Submitted to SANDBOX, not production. Flip LO_USE_SANDBOX in leadsonline.gs when ready.</div>
        )}
        {result.ok && result.photoError && (
          <div style={{fontSize:10,color:G.orange}}>Photo upload failed — retry separately. Error: {result.photoError}</div>
        )}
      </div>
      );
    })()}
  </div>;
}


// ConfirmRow — small "✓ Confirm" UI shown under each ID field after Vision parse.
// Operator must click confirm on each parsed field before Save will succeed.
// Catches typos like Becky's DOB by forcing visual review.
function ConfirmRow({field, parsed, current, confirmed, onConfirm}) {
  const matches = String(parsed).trim() === String(current).trim();
  const showConfirmButton = !confirmed;
  return <div style={{
    marginTop:4,padding:"4px 8px",fontSize:10,
    background: confirmed ? "#F0F7F0" : (matches ? "#FFFBEC" : "#FFF0F0"),
    border:`1px solid ${confirmed ? "#B5D5B5" : (matches ? G.gold : G.red)}40`,
    borderRadius:4,
    display:"flex",alignItems:"center",justifyContent:"space-between",gap:6
  }}>
    <span style={{color:confirmed?G.green:G.text,flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
      {confirmed ? "✓ Confirmed: " : "Parsed: "}<strong>{parsed}</strong>
      {!matches && !confirmed && <span style={{color:G.red,marginLeft:6}}>(edited)</span>}
    </span>
    {showConfirmButton && (
      <button
        onClick={onConfirm}
        style={{
          padding:"2px 8px",fontSize:10,fontWeight:700,borderRadius:3,
          border:`1px solid ${G.green}`,background:G.green,color:"#fff",cursor:"pointer",flexShrink:0
        }}>✓ Confirm</button>
    )}
  </div>;
}


function PaymentIdModal({shipment, customer, onSave, onClose}) {
  // Pre-fill from customer (these fields reusable across transactions)
  const [idType, setIdType] = useState(customer?.id_type || shipment?.id_type || "");
  const [idNumber, setIdNumber] = useState(customer?.id_number || shipment?.id_number || "");
  const [idState, setIdState] = useState(customer?.id_state || shipment?.id_state || "");
  // JUN 3 PATCH: init via fmtDob. Stored date_birth can be a full ISO
  // timestamp ("1981-03-30T05:00:00.000Z") from OCR/Sheets date coercion;
  // feeding that raw into the field showed the ugly ISO string and broke
  // LeadsOnline submit. fmtDob → "MM/DD/YYYY" (matches the field placeholder);
  // backend _normalizeDob accepts MM/DD/YYYY and stores YYYY-MM-DD.
  const [dateBirth, setDateBirth] = useState(fmtDob(customer?.date_birth || shipment?.date_birth || ""));
  const [photoData, setPhotoData] = useState(null);
  const [photoName, setPhotoName] = useState("");
  const [paymentMethod, setPaymentMethod] = useState(shipment?.payment_method || "");
  const [paymentInfo, setPaymentInfo] = useState(shipment?.payment_info || "");
  // Sworn statement — required by FL Statute 538.32(2)(c) before payment can be remitted.
  // Pre-existing state: if either customer or shipment already has it, show as locked.
  const existingSworn = customer?.sworn_statement_at || shipment?.sworn_statement_at || "";
  const [swornAge, setSwornAge] = useState(!!existingSworn);
  const [swornPerjury, setSwornPerjury] = useState(!!existingSworn);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef();

  // ── OCR / ID parse state ──
  // parseResult holds the Vision-extracted values + per-field confirmation flags.
  // Operator must click each field to "confirm" before save — protects against
  // silent wrong-fills (the bug that caused Becky's DOB typo).
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [parseResult, setParseResult] = useState(null);  // { id_type, id_number, id_state, date_birth, name, confidence }
  const [confirmed, setConfirmed] = useState({});         // { id_type: true, id_number: true, ... }
  const [nameWarning, setNameWarning] = useState("");

  function handlePhoto(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { alert("Photo must be under 5MB"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      setPhotoData(reader.result);
      setPhotoName(file.name);
      // Clear any prior parse — a new photo means re-parse from scratch
      setParseResult(null);
      setConfirmed({});
      setParseError("");
      setNameWarning("");
    };
    reader.readAsDataURL(file);
  }

  // ── Parse ID photo via Claude Vision (proxied through /api/analyze.js) ──
  async function parseIdPhoto() {
    if (!photoData) {
      alert("Upload a photo first.");
      return;
    }
    setParsing(true);
    setParseError("");
    setParseResult(null);

    try {
      const base64 = photoData.split(",")[1];
      const mediaTypeMatch = photoData.match(/^data:(image\/\w+);base64/);
      const mediaType = mediaTypeMatch ? mediaTypeMatch[1] : "image/jpeg";

      const prompt = `You are looking at a photo of a US-issued identification document (driver's license, state ID, passport, or military ID). Extract the following fields and respond with a JSON object only — no markdown, no preamble, no backticks.

Fields:
- "id_type": one of "driver_license", "state_id", "passport", "military_id", or "other"
- "id_number": the ID number/license number exactly as printed (preserve format including dashes/spaces)
- "id_state": 2-letter US state code (e.g. "FL", "TX") of the issuing authority, or "" if not applicable
- "date_birth": date of birth in MM/DD/YYYY format
- "name": the full name exactly as printed
- "confidence": integer 0-100 representing your confidence that all fields are correctly extracted

If the image is not a valid ID, blurry, or you cannot extract a field reliably, leave that field as empty string "" and lower the confidence accordingly. Never guess.`;

      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 500,
          messages: [{
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mediaType, data: base64 }},
              { type: "text", text: prompt }
            ]
          }]
        })
      });

      if (!response.ok) {
        const t = await response.text();
        throw new Error(`Vision API error ${response.status}: ${t.substring(0,200)}`);
      }
      const data = await response.json();
      const text = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("\n");
      const clean = text.replace(/```json|```/g, "").trim();
      const parsed = JSON.parse(clean);

      setParseResult(parsed);

      // Auto-fill any field that's currently empty; never overwrite existing typed values silently
      // (operator may already have started filling — don't blow away their work)
      const newConfirmed = {};
      if (parsed.id_type && !idType)       { setIdType(parsed.id_type); newConfirmed.id_type = false; }
      if (parsed.id_number && !idNumber)   { setIdNumber(parsed.id_number); newConfirmed.id_number = false; }
      if (parsed.id_state && !idState)     { setIdState(parsed.id_state); newConfirmed.id_state = false; }
      if (parsed.date_birth && !dateBirth) { setDateBirth(parsed.date_birth); newConfirmed.date_birth = false; }
      setConfirmed(newConfirmed);

      // Name cross-check — warn if extracted name doesn't reasonably match customer record
      if (parsed.name && customer?.name) {
        const norm = s => String(s).toLowerCase().replace(/[^a-z\s]/g, "").replace(/\s+/g," ").trim();
        const idName = norm(parsed.name);
        const custName = norm(customer.name);
        // Loose match: at least one shared token of length ≥ 3
        const idTokens = new Set(idName.split(" ").filter(t => t.length >= 3));
        const custTokens = custName.split(" ").filter(t => t.length >= 3);
        const sharedToken = custTokens.some(t => idTokens.has(t));
        if (!sharedToken) {
          setNameWarning(`Name on ID ("${parsed.name}") doesn't match customer record ("${customer.name}"). Verify this is the right person.`);
        }
      }
    } catch (err) {
      setParseError(err.message || String(err));
    } finally {
      setParsing(false);
    }
  }

  // Helper: is every parsed field confirmed? Used to gate the Save button
  // (Only counts fields the parse actually returned)
  function allParsedFieldsConfirmed() {
    if (!parseResult) return true;
    const need = ["id_type", "id_number", "id_state", "date_birth"]
      .filter(f => parseResult[f]);
    return need.every(f => confirmed[f]);
  }

  function toggleConfirm(field) {
    setConfirmed(c => ({...c, [field]: !c[field]}));
  }

  // ── Send self-serve link (operator sends customer a link to fill out themselves) ──
  // Lifesaver when:
  //   - Quo blocks SMS-based ID collection
  //   - Customer prefers to enter info themselves
  //   - Operator doesn't have all the info on hand right now
  const [sendingLink, setSendingLink] = useState(false)
  const [sendLinkResult, setSendLinkResult] = useState(null)  // { ok, message, url }

  async function sendSelfServeLink() {
    const promptAmount = window.prompt(
      "What's the offer amount for this customer?\n\n" +
      "Examples: 250.00 or $250.00 or 250\n\n" +
      "Leave blank to send a generic verification email without an offer figure.",
      shipment?.purchase_price ? String(shipment.purchase_price) : ""
    )
    if (promptAmount === null) return  // user hit Cancel

    // Normalize the offer amount to a clean string like "$250.00"
    let offerAmount = ""
    if (promptAmount.trim()) {
      const numeric = parseFloat(String(promptAmount).replace(/[^0-9.]/g, ""))
      if (!isNaN(numeric) && numeric > 0) {
        offerAmount = "$" + numeric.toFixed(2)
      } else {
        alert("Couldn't parse that as a dollar amount. Try '250' or '250.00'.")
        return
      }
    }

    // MAY 22 PATCH: collect a short description that appears under the offer
    // amount on the verify page. Lets DW contextualize a low offer ("mostly
    // nickel") or confirm a high one ("for your 14K gold necklace").
    // Skipped if no offer amount was entered.
    let offerDescription = ""
    if (offerAmount) {
      const promptDesc = window.prompt(
        "Add a short description that appears under the offer.\n\n" +
        "Examples: 'ring, made mostly of nickel' / 'for your 14K gold necklace' / '2 items as inspected'\n\n" +
        "Leave blank for no description.",
        shipment?.item ? "for " + shipment.item : ""
      )
      if (promptDesc === null) return  // user hit Cancel on description
      offerDescription = promptDesc.trim()
    }

    if (!confirm(
      "Send self-serve link to:\n\n" +
      customer?.name + " <" + customer?.email + ">\n\n" +
      (offerAmount ? "Offer: " + offerAmount + "\n" : "(no offer amount in email)\n") +
      (offerDescription ? "Description: " + offerDescription + "\n\n" : "\n") +
      "They'll get an email with a link to enter their ID, payment info, and personal statement."
    )) return

    setSendingLink(true)
    setSendLinkResult(null)
    try {
      const result = await apiPost({
        action: "generateSelfServeToken",
        shipment_id: shipment.shipment_id,
        customer_id: shipment.customer_id,
        offer_amount: offerAmount,
        offer_description: offerDescription,
        send_email: true,
      })
      if (result && result.success) {
        setSendLinkResult({
          ok: true,
          message: "Email sent to " + customer?.email,
          url: result.url,
        })
      } else {
        setSendLinkResult({ ok: false, message: result?.error || "Unknown error" })
      }
    } catch (e) {
      setSendLinkResult({ ok: false, message: e.message })
    }
    setSendingLink(false)
  }

  async function save() {
    if (!idType && !idNumber && !dateBirth && !paymentMethod) {
      alert("Fill at least one field before saving.");
      return;
    }
    // Block save if a parse happened and operator hasn't confirmed each filled field
    if (parseResult && !allParsedFieldsConfirmed()) {
      alert("Please review and confirm each ID field that was auto-filled by the photo parser.");
      return;
    }
    // Sworn statement is required by FL Statute 538.32(2)(c) before payment can be remitted.
    // Allow saving without it (operator may capture later) but warn if attempting payment with no attestation.
    const swornComplete = swornAge && swornPerjury;
    if (paymentMethod && !swornComplete && !existingSworn) {
      const ok = confirm("⚠️ Sworn statement not checked. FL Statute 538.32(2)(c) requires the seller's perjury attestation before payment is remitted. Save anyway? (You can capture the attestation later.)");
      if (!ok) return;
    }
    setSaving(true);
    try {
      const result = await apiPost({
        action: "capturePaymentId",
        shipment_id: shipment.shipment_id,
        customer_id: shipment.customer_id,
        data: {
          id_type: idType,
          id_number: idNumber,
          id_state: idState,
          date_birth: dateBirth,
          id_photo: photoData || "",
          payment_method: paymentMethod,
          payment_info: paymentInfo,
          // Only send sworn=true if both checkboxes ticked AND not already captured
          // (server is idempotent — won't overwrite existing sworn_statement_at)
          sworn_statement: swornComplete && !existingSworn ? true : undefined,
        }
      });
      if (result && result.success !== false) {
        const updates = {
          id_type: idType, id_number: idNumber, id_state: idState,
          date_birth: dateBirth,
          id_photo_url: result.photo_url || shipment.id_photo_url || "",
          payment_method: paymentMethod, payment_info: paymentInfo,
        };
        if (result.sworn_statement_at) {
          updates.sworn_statement_at = result.sworn_statement_at;
        }
        onSave(updates);
      } else {
        alert("Save failed: " + (result?.error || "unknown"));
      }
    } catch(e) {
      alert("Save failed: " + e.message);
    }
    setSaving(false);
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(640px,95vw)",maxHeight:"90vh",overflow:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{padding:"20px 24px",borderBottom:`1px solid ${G.border}`,display:"flex",justifyContent:"space-between",alignItems:"center",position:"sticky",top:0,background:"#fff",zIndex:1}}>
        <div>
          <div style={{fontWeight:700,fontSize:16,color:G.text}}>Capture Payment & ID</div>
          <div style={{fontSize:12,color:G.muted,marginTop:2}}>{customer?.name} · {shipment?.shipment_id}</div>
        </div>
        <Btn v="ghost" onClick={onClose} small>✕ Close</Btn>
      </div>

      <div style={{padding:"20px 24px",display:"flex",flexDirection:"column",gap:20}}>

        {/* ID Section */}
        <div>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Identification</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
            <div>
              <Sel label="ID Type" value={idType} onChange={e=>{setIdType(e.target.value); if(confirmed.id_type===false) toggleConfirm("id_type");}} options={ID_TYPES}/>
              {parseResult?.id_type && <ConfirmRow field="id_type" parsed={parseResult.id_type} current={idType} confirmed={confirmed.id_type} onConfirm={()=>toggleConfirm("id_type")}/>}
            </div>
            <div>
              <Inp label="ID Number" value={idNumber} onChange={e=>{setIdNumber(e.target.value); if(confirmed.id_number===false) toggleConfirm("id_number");}} placeholder="e.g. D123-456-78-901-0"/>
              {parseResult?.id_number && <ConfirmRow field="id_number" parsed={parseResult.id_number} current={idNumber} confirmed={confirmed.id_number} onConfirm={()=>toggleConfirm("id_number")}/>}
            </div>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginTop:12}}>
            <div>
              <Sel label="Issuing State" value={idState} onChange={e=>{setIdState(e.target.value); if(confirmed.id_state===false) toggleConfirm("id_state");}} options={[{value:"",label:"—"}, ...US_STATES.map(s=>({value:s,label:s}))]}/>
              {parseResult?.id_state && <ConfirmRow field="id_state" parsed={parseResult.id_state} current={idState} confirmed={confirmed.id_state} onConfirm={()=>toggleConfirm("id_state")}/>}
            </div>
            <div>
              <Inp label="Date of Birth" value={dateBirth} onChange={e=>{setDateBirth(e.target.value); if(confirmed.date_birth===false) toggleConfirm("date_birth");}} placeholder="MM/DD/YYYY"/>
              {parseResult?.date_birth && <ConfirmRow field="date_birth" parsed={parseResult.date_birth} current={dateBirth} confirmed={confirmed.date_birth} onConfirm={()=>toggleConfirm("date_birth")}/>}
            </div>
          </div>
          <div style={{marginTop:12}}>
            <label style={{color:G.muted,fontSize:11,fontWeight:600,letterSpacing:"0.04em",textTransform:"uppercase"}}>ID Photo (optional)</label>
            <input ref={fileRef} type="file" accept="image/*" onChange={handlePhoto} style={{display:"none"}}/>
            <div style={{display:"flex",gap:8,alignItems:"center",marginTop:4,flexWrap:"wrap"}}>
              <Btn v="ghost" small onClick={()=>fileRef.current.click()}>{photoName ? "Change photo" : "Upload photo"}</Btn>
              {photoData && (
                <Btn v="gold" small onClick={parseIdPhoto} disabled={parsing}>
                  {parsing ? "Parsing…" : "🔍 Parse ID Photo"}
                </Btn>
              )}
              {photoName && <span style={{fontSize:12,color:G.green}}>✓ {photoName}</span>}
              {!photoName && shipment?.id_photo_url && <a href={shipment.id_photo_url} target="_blank" rel="noopener noreferrer" style={{fontSize:12,color:G.blue}}>Existing photo on file</a>}
            </div>
            {parseError && (
              <div style={{marginTop:8,padding:"8px 10px",background:"#FFF0F0",border:`1px solid ${G.red}40`,borderRadius:6,fontSize:11,color:G.red}}>
                Parse failed: {parseError}
              </div>
            )}
            {parseResult && !parseError && (
              <div style={{marginTop:8,padding:"8px 10px",background:"#F8F4EC",border:`1px solid ${G.gold}40`,borderRadius:6,fontSize:11,color:G.text,lineHeight:1.5}}>
                ✨ Auto-filled from photo · confidence {parseResult.confidence || "?"}%
                {parseResult.name && <> · Name on ID: <strong>{parseResult.name}</strong></>}
                <div style={{fontSize:10,color:G.muted,marginTop:4}}>Review each field below, then click ✓ to confirm before saving.</div>
              </div>
            )}
            {nameWarning && (
              <div style={{marginTop:8,padding:"8px 10px",background:"#FFF8E7",border:`1px solid ${G.orange}`,borderRadius:6,fontSize:11,color:G.orange,lineHeight:1.5}}>
                ⚠ {nameWarning}
              </div>
            )}
          </div>
        </div>

        {/* Payment Section */}
        <div>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Payment</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 2fr",gap:12}}>
            <Sel label="Method" value={paymentMethod} onChange={e=>setPaymentMethod(e.target.value)} options={PAYMENT_METHODS}/>
            <Inp label="Payment Info" value={paymentInfo} onChange={e=>setPaymentInfo(e.target.value)}
              placeholder={
                paymentMethod==="ach" ? "Routing: 123456789, Account: 987654321" :
                paymentMethod==="paypal" ? "email@example.com" :
                paymentMethod==="venmo" ? "@username" :
                paymentMethod==="zelle" ? "email or phone" :
                paymentMethod==="check" ? "Mailing address" :
                paymentMethod==="cashapp" ? "$cashtag" :
                "Payment details"
              }/>
          </div>
        </div>

        <div style={{background:G.bg,borderRadius:6,padding:"10px 12px",fontSize:11,color:G.muted,lineHeight:1.5}}>
          <strong style={{color:G.text}}>Note:</strong> ID info is stored on both the customer profile (reusable for future transactions) and a snapshot on this shipment (for the 2-year regulatory record per FL Statute 538).
        </div>

        {/* Sworn Statement — FL Statute 538.32(2)(c) */}
        <div>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:8}}>Sworn Statement</div>
          {existingSworn ? (
            <div style={{background:"#F0F7F0",border:`1px solid #B5D5B5`,borderRadius:6,padding:"10px 12px",fontSize:12,color:"#2F5F2F"}}>
              ✓ Sworn statement on file (captured {fmtDateTime(existingSworn) || existingSworn})
            </div>
          ) : (
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              <label style={{display:"flex",gap:8,alignItems:"flex-start",cursor:"pointer",fontSize:12,color:G.text,lineHeight:1.5}}>
                <input type="checkbox" checked={swornAge} onChange={e=>setSwornAge(e.target.checked)} style={{marginTop:2,flexShrink:0}}/>
                <span>Seller confirms they are <strong>of lawful age</strong> and the <strong>lawful owner</strong> of the goods with absolute authority to sell.</span>
              </label>
              <label style={{display:"flex",gap:8,alignItems:"flex-start",cursor:"pointer",fontSize:12,color:G.text,lineHeight:1.5}}>
                <input type="checkbox" checked={swornPerjury} onChange={e=>setSwornPerjury(e.target.checked)} style={{marginTop:2,flexShrink:0}}/>
                <span>Seller declares <strong>under penalty of perjury</strong> that the foregoing is true and correct.</span>
              </label>
              <div style={{fontSize:10,color:G.muted,marginTop:2,lineHeight:1.4}}>
                Required by FL Statute 538.32(2)(c) before payment can be remitted. Capture verbally over phone/email/text from the seller, then check both boxes.
              </div>
            </div>
          )}
        </div>

        <div style={{display:"flex",gap:10,justifyContent:"space-between",alignItems:"center",flexWrap:"wrap"}}>
          <Btn v="ghost" small onClick={sendSelfServeLink} disabled={sendingLink||!customer?.email}>
            {sendingLink ? "Sending…" : "✉️ Send link instead"}
          </Btn>
          <div style={{display:"flex",gap:10}}>
            <Btn v="ghost" onClick={onClose}>Cancel</Btn>
            <Btn v="gold" onClick={save} disabled={saving}>{saving?"Saving…":"Save"}</Btn>
          </div>
        </div>

        {sendLinkResult && (
          <div style={{
            padding:"10px 12px",
            background: sendLinkResult.ok ? "#F0FFF4" : "#FFF0F0",
            border:`1px solid ${sendLinkResult.ok ? G.green : G.red}40`,
            borderRadius:6,
            fontSize:12,
            color: sendLinkResult.ok ? G.green : G.red,
            display:"flex",flexDirection:"column",gap:6,
          }}>
            <div style={{fontWeight:600}}>
              {sendLinkResult.ok ? "✓ " : "⚠ "}{sendLinkResult.message}
            </div>
            {sendLinkResult.url && (
              <div style={{display:"flex",gap:6,alignItems:"center"}}>
                <code style={{fontSize:10,background:"#fff",padding:"2px 6px",borderRadius:3,border:`1px solid ${G.border}`,wordBreak:"break-all",flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis"}}>{sendLinkResult.url}</code>
                <button onClick={()=>{navigator.clipboard.writeText(sendLinkResult.url); alert("Copied!");}} style={{padding:"4px 8px",fontSize:10,fontWeight:700,border:`1px solid ${G.green}`,background:"#fff",color:G.green,borderRadius:4,cursor:"pointer",flexShrink:0}}>Copy</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  </div>;
}


// ══════════════════════════════════════════════════════════
// INVENTORY PHOTOS PANEL
// Mobile-camera-first capture of received-item photos.
// These are the photos that get sent to LeadsOnline as the
// official "transaction photos" per FL Statute 538.32(4) —
// NOT the lead-intake customer phone photos.
// ══════════════════════════════════════════════════════════

function InventoryPhotosPanel({shipment, photos, onPhotoAdded}) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const fileRef = useRef();

  // Filter photos to only inventory ones
  const inventoryPhotos = (photos || []).filter(p =>
    String(p.source || "").toLowerCase() === "inventory"
  );

  async function setPhotoStatus(photoId, newStatus) {
    try {
      await apiPost({action:"setPhotoStatus", photo_id:photoId, purchase_status:newStatus});
      if (onPhotoAdded) onPhotoAdded();  // refresh photos from server
    } catch(e) {
      alert("Couldn't update photo status: " + (e && e.message || e));
    }
  }

  async function handleFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setUploadError("");
    setUploading(true);
    try {
      // Compress image client-side before upload — phone photos are often 3-8MB raw
      // which blows past Apps Script base64 limits. Resize to max 1600px and JPEG q=0.85.
      const base64 = await compressImage(file, 1600, 0.85);
      const sizeKB = Math.round(base64.length / 1024);
      console.log("[InventoryPhoto] uploading", file.name, "compressed to", sizeKB + "KB");
      // Apps Script soft limit is around 10MB total POST body; warn if approaching
      if (base64.length > 8 * 1024 * 1024) {
        setUploadError(`Photo too large after compression (${sizeKB}KB). Try a different photo.`);
        setUploading(false);
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      const result = await apiPost({
        action: "addInventoryPhoto",
        shipment_id: shipment.shipment_id,
        image: base64,
      });
      console.log("[InventoryPhoto] result:", result);
      if (result && result.success) {
        if (onPhotoAdded) onPhotoAdded(result);
      } else {
        setUploadError("Upload failed: " + (result?.error || "no response from server"));
      }
    } catch(err) {
      console.error("[InventoryPhoto] error:", err);
      setUploadError("Upload failed: " + (err.message || String(err)));
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  // Compress image to a max dimension and JPEG quality. Returns base64 data URL.
  function compressImage(file, maxDim, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          // Scale down if either dimension exceeds maxDim
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round(height * (maxDim / width));
              width = maxDim;
            } else {
              width = Math.round(width * (maxDim / height));
              height = maxDim;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          resolve(dataUrl);
        };
        img.onerror = () => reject(new Error("Image load failed"));
        img.src = reader.result;
      };
      reader.onerror = () => reject(new Error("File read failed"));
      reader.readAsDataURL(file);
    });
  }

  function getDriveThumb(url) {
    if (!url) return "";
    const m = String(url).match(/\/d\/([a-zA-Z0-9_-]+)/);
    return m ? `https://drive.google.com/thumbnail?id=${m[1]}&sz=w200` : url;
  }

  return <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:10}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>
        📸 Inventory Photos {inventoryPhotos.length>0 && `(${inventoryPhotos.length})`}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFile}
        style={{display:"none"}}
      />
      <Btn v="gold" small onClick={()=>fileRef.current?.click()} disabled={uploading}>
        {uploading ? "Uploading…" : "+ Add Photo"}
      </Btn>
    </div>
    {uploadError && <div style={{fontSize:11,color:G.red,background:"#FFF0F0",padding:"6px 8px",borderRadius:4}}>{uploadError}</div>}
    {inventoryPhotos.length === 0 && !uploading && (
      <div style={{fontSize:12,color:G.muted,fontStyle:"italic",lineHeight:1.5}}>
        No inventory photos yet. Take photos of the item(s) as received — these are the official transaction photos for FL Statute 538 compliance and LeadsOnline.
      </div>
    )}
    {inventoryPhotos.length > 0 && (
      <div style={{display:"flex",flexWrap:"wrap",gap:10}}>
        {inventoryPhotos.map(p => {
          const status = String(p.purchase_status||"").toLowerCase();
          const isReturned = status === "returned";
          return (
          <div key={p.photo_id} style={{width:84}}>
            <a href={p.drive_url} target="_blank" rel="noopener noreferrer"
               style={{display:"block",width:84,height:84,borderRadius:6,overflow:"hidden",border:`2px solid ${isReturned?"#C0392B":G.border}`,background:G.bg,position:"relative",opacity:isReturned?0.5:1}}
               title={`Uploaded ${p.uploaded_at ? fmtDateTime(p.uploaded_at) : ""}`}>
              <img src={getDriveThumb(p.drive_url)} alt="inventory"
                   style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}}
                   onError={e=>{e.target.style.display="none";}}/>
              {isReturned && <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center",background:"rgba(192,57,43,0.15)"}}>
                <span style={{background:"#C0392B",color:"#fff",fontSize:9,fontWeight:700,padding:"2px 5px",borderRadius:3,letterSpacing:"0.04em"}}>RETURNED</span>
              </div>}
            </a>
            <div style={{display:"flex",gap:3,marginTop:3}}>
              <button onClick={()=>setPhotoStatus(p.photo_id, isReturned?"":"returned")}
                title={isReturned?"Mark as purchased (will report to LeadsOnline)":"Mark as returned (excluded from LeadsOnline)"}
                style={{flex:1,fontSize:9,fontWeight:700,padding:"2px 0",borderRadius:3,cursor:"pointer",border:`1px solid ${isReturned?"#C0392B":G.border}`,background:isReturned?"#C0392B":"#fff",color:isReturned?"#fff":G.muted}}>
                {isReturned?"↩ returned":"buying"}
              </button>
            </div>
          </div>
          );
        })}
      </div>
    )}
    <div style={{fontSize:10,color:G.muted,marginTop:8,lineHeight:1.4}}>
      Tap a photo's button to mark items you're <strong>returning</strong> (not buying). Returned items are excluded from the LeadsOnline report. Default is "buying."
    </div>
  </div>;
}


// ══════════════════════════════════════════════════════════
// CUSTOMER HISTORY (inline in detail pane)
// ══════════════════════════════════════════════════════════

function CustomerHistory({shipment,allShipments,allCustomers}) {
  const [peekShip,setPeekShip]=useState(null);
  if(!shipment||!allShipments) return null;
  const others=allShipments.filter(s=>s.customer_id===shipment.customer_id&&s.shipment_id!==shipment.shipment_id);
  if(others.length===0) return null;
  const sorted=[...others].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  return <div style={{marginTop:16,background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`}}>
    <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Customer History ({others.length} other shipment{others.length!==1?"s":""})</div>
    <div style={{display:"flex",flexDirection:"column",gap:8}}>
      {sorted.map(s=>{
        const high=parseEstHigh(s.estimate);
        return <div key={s.shipment_id}
          onClick={()=>setPeekShip(s)}
          title="Click for details"
          style={{display:"flex",gap:10,alignItems:"center",fontSize:12,padding:"6px 8px",borderRadius:6,background:G.bg,cursor:"pointer",transition:"background 0.1s"}}
          onMouseEnter={e=>{e.currentTarget.style.background="#F5EFE3";}}
          onMouseLeave={e=>{e.currentTarget.style.background=G.bg;}}>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontWeight:600,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{displayItem(s)}</div>
            <div style={{fontSize:10,color:G.muted,marginTop:2}}>{s.shipment_id} · {s.created_at?new Date(s.created_at).toLocaleDateString():""}</div>
          </div>
          {high>0&&<div style={{color:G.gold,fontWeight:700,flexShrink:0}}>{fmt$(high)}</div>}
          <Badge stage={s.stage} sm/>
          {s.purchase_price&&<div style={{color:G.green,fontWeight:700,fontSize:11,flexShrink:0}}>paid {fmt$(s.purchase_price)}</div>}
        </div>;
      })}
    </div>
    {peekShip&&<PastShipmentPeek shipment={peekShip} onClose={()=>setPeekShip(null)}/>}
  </div>;
}

// ══════════════════════════════════════════════════════════
// PAST SHIPMENT PEEK MODAL (read-only view from customer history)
// ══════════════════════════════════════════════════════════

function PastShipmentPeek({shipment,onClose}) {
  const [photos,setPhotos]=useState([]);
  const [photosLoading,setPhotosLoading]=useState(false);

  useEffect(()=>{
    if(!shipment?.shipment_id) return;
    setPhotos([]);
    setPhotosLoading(true);
    apiFetch({action:"getPhotos",shipment_id:shipment.shipment_id})
      .then(res=>{
        let photoList=Array.isArray(res)?res:[];
        // Also check notes field for photo URLs (newer shipments before Photos tab backfill)
        const notesPhotoMatch=String(shipment.notes||'').match(/photo:\s*(https:\/\/drive\.google\.com\/[^\s|]+)/);
        if(notesPhotoMatch&&!photoList.find(p=>p.drive_url===notesPhotoMatch[1])) {
          photoList=[...photoList,{drive_url:notesPhotoMatch[1],source:'notes'}];
        }
        setPhotos(photoList);
        setPhotosLoading(false);
      })
      .catch(()=>setPhotosLoading(false));
  },[shipment?.shipment_id,shipment?.notes]);

  if(!shipment) return null;
  const stop=e=>e.stopPropagation();
  const driveThumb=(url)=>{
    if(!url) return "";
    const m=String(url).match(/\/d\/([a-zA-Z0-9_-]+)/);
    return m?`https://drive.google.com/thumbnail?id=${m[1]}&sz=w300`:url;
  };

  return <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
    <div onClick={stop} style={{background:"#fff",borderRadius:12,maxWidth:600,width:"100%",maxHeight:"85vh",overflowY:"auto",boxShadow:"0 20px 50px rgba(0,0,0,0.3)"}}>
      <div style={{padding:"16px 20px",borderBottom:`1px solid ${G.border}`,display:"flex",justifyContent:"space-between",alignItems:"center",position:"sticky",top:0,background:"#fff",zIndex:1,borderRadius:"12px 12px 0 0"}}>
        <div>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase"}}>Past Shipment · view only</div>
          <div style={{fontSize:16,fontWeight:700,color:G.text,marginTop:2}}>{shipment.shipment_id}</div>
        </div>
        <button onClick={onClose} style={{background:"none",border:"none",fontSize:24,color:G.muted,cursor:"pointer",lineHeight:1,padding:"0 8px"}} title="Close">×</button>
      </div>
      <div style={{padding:20}}>
        <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:16,flexWrap:"wrap"}}>
          <Badge stage={shipment.stage}/>
          {shipment.created_at&&<div style={{fontSize:11,color:G.muted}}>Created {fmtDateTime(shipment.created_at)}</div>}
        </div>

        <div style={{marginBottom:14}}>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Item</div>
          <div style={{fontSize:14,color:G.text}}>{displayItem(shipment)||"—"}</div>
        </div>

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:14}}>
          <div>
            <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Estimate</div>
            <div style={{fontSize:14,color:G.gold,fontWeight:700}}>{shipment.estimate||"—"}</div>
          </div>
          {shipment.purchase_price&&<div>
            <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Paid</div>
            <div style={{fontSize:14,color:G.green,fontWeight:700}}>{fmt$(shipment.purchase_price)}</div>
          </div>}
          {shipment.shipping_type&&<div>
            <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Shipping</div>
            <div style={{fontSize:13,color:G.text}}>{shipment.shipping_type}</div>
          </div>}
          {shipment.payment_method&&<div>
            <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Payment</div>
            <div style={{fontSize:13,color:G.text}}>{shipment.payment_method}</div>
          </div>}
        </div>

        {(shipment.outbound_tracking||shipment.return_tracking)&&<div style={{marginBottom:14,padding:10,background:G.bg,borderRadius:6}}>
          {shipment.outbound_tracking&&<div style={{fontSize:11,color:G.text,marginBottom:shipment.return_tracking?4:0}}>
            <span style={{color:G.muted}}>Outbound: </span>{shipment.outbound_tracking}
          </div>}
          {shipment.return_tracking&&<div style={{fontSize:11,color:G.text}}>
            <span style={{color:G.muted}}>Return: </span>{shipment.return_tracking}
          </div>}
        </div>}

        {(() => {
          // MAY 29 PATCH: bottom Photos panel shows ONLY non-inventory photos.
          // Inventory photos render in InventoryPhotosPanel above. Without this
          // filter, an inventory upload appeared in both places.
          const customerPhotos = (photos || []).filter(p =>
            String(p.source || "").toLowerCase() !== "inventory"
          );
          return (
        <div style={{marginBottom:14}}>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:8}}>Customer Photos {customerPhotos.length>0&&`(${customerPhotos.length})`}</div>
          {photosLoading
            ? <div style={{fontSize:12,color:G.muted,fontStyle:"italic"}}>Loading photos…</div>
            : customerPhotos.length===0
              ? <div style={{fontSize:12,color:G.muted,fontStyle:"italic"}}>No customer photos on file</div>
              : <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
                  {customerPhotos.map((p,i)=>{
                    const thumb=driveThumb(p.drive_url);
                    return <a key={i} href={p.drive_url} target="_blank" rel="noopener noreferrer"
                      title={p.source ? `Source: ${p.source}` : "Open in Drive"}
                      style={{display:"block",width:90,height:90,borderRadius:6,overflow:"hidden",border:`1px solid ${G.border}`,background:G.bg,flexShrink:0}}>
                      <img src={thumb} alt="" style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}} onError={e=>{e.target.style.display="none";}}/>
                    </a>;
                  })}
                </div>}
        </div>
          );
        })()}

        {shipment.customer_message&&<div style={{marginBottom:14}}>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Customer Message</div>
          <div style={{fontSize:12,color:G.text,whiteSpace:"pre-wrap",background:G.bg,padding:10,borderRadius:6}}>{shipment.customer_message}</div>
        </div>}

        {shipment.notes&&<div style={{marginBottom:14}}>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Notes</div>
          <div style={{fontSize:12,color:G.text,whiteSpace:"pre-wrap",background:G.bg,padding:10,borderRadius:6}}>{shipment.notes}</div>
        </div>}

        {shipment.agent_notes&&<div style={{marginBottom:14}}>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Agent Notes</div>
          <div style={{fontSize:12,color:G.text,whiteSpace:"pre-wrap",background:G.bg,padding:10,borderRadius:6}}>{shipment.agent_notes}</div>
        </div>}

        <div style={{marginTop:16,padding:10,background:"#FFF8EE",borderRadius:6,fontSize:11,color:G.muted,textAlign:"center"}}>
          View only — to edit this shipment, search for {shipment.shipment_id} in the customer list
        </div>
      </div>
    </div>
  </div>;
}

// ══════════════════════════════════════════════════════════
// SHIPMENT ROW (left pane list item)
// ══════════════════════════════════════════════════════════

// Nov 19: estimator risk block (ai_risk / ai_risk_flags / ai_risk_notes).
// Internal only — the customer never sees these.
const AMBER = "#B26A00";
function aiRiskLevel(s){ const r=String((s&&s.ai_risk)||"").trim().toLowerCase(); return r==="high"||r==="low"?r:""; }
function aiRiskTitle(s){
  const flags=String(s.ai_risk_flags||"").trim(), notes=String(s.ai_risk_notes||"").trim();
  return `Estimator risk: ${aiRiskLevel(s)}${flags?"\nFlags: "+flags:""}${notes?"\n"+notes:""}`;
}
function RiskChip({shipment,size=10}){
  const lvl=aiRiskLevel(shipment);
  if(!lvl) return null;
  const col=lvl==="high"?G.red:AMBER;
  return <span title={aiRiskTitle(shipment)} style={{fontSize:size,fontWeight:800,color:col,background:col+"14",border:`1px solid ${col}55`,borderRadius:3,padding:"1px 5px",whiteSpace:"nowrap",cursor:"help"}}>{lvl==="high"?"SUS":"?"}</span>;
}

function ShipmentRow({shipment,customer,selected,onClick,onCheck,checked}) {
  const high=parseEstHigh(shipment.estimate);
  const srd=stageRelevantDate(shipment);
  const absStr=srd ? fmtDateTime(srd.ts) : null;
  const ageStr=srd ? timeAgo(srd.ts) : null;
  const ageLabel=srd ? srd.label : "";
  const stuckCol=stuckColor(shipment, G);
  return <div style={{position:"relative"}}>
    <input type="checkbox" checked={checked||false} onChange={e=>{e.stopPropagation();onCheck&&onCheck(e.target.checked);}} style={{position:"absolute",top:14,left:6,zIndex:1,cursor:"pointer"}} onClick={e=>e.stopPropagation()}/>
    <div onClick={onClick} style={{paddingLeft:26,paddingRight:16,paddingTop:12,paddingBottom:12,cursor:"pointer",borderBottom:`1px solid ${G.border}`,background:selected?"#FFF8EE":"#fff",borderLeft:selected?`3px solid ${G.gold}`:"3px solid transparent",transition:"background 0.1s"}} onMouseEnter={e=>{if(!selected)e.currentTarget.style.background="#FDFAF6";}} onMouseLeave={e=>{if(!selected)e.currentTarget.style.background="#fff";}}>
      <div style={{display:"flex",alignItems:"flex-start",gap:10}}>
        <Avatar name={customer?.name||shipment.customer_id} size={32}/>
        <div style={{flex:1,minWidth:0}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
            <div style={{fontWeight:600,fontSize:13,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{customer?.name||customer?.email||shipment.customer_id}</div>
            {high>0&&<div style={{color:G.gold,fontWeight:700,fontSize:12,flexShrink:0}}>{fmt$(high)}</div>}
          </div>
          <div style={{fontSize:11,color:G.muted,marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{displayItem(shipment)}</div>
          <div style={{display:"flex",gap:6,marginTop:5,alignItems:"center",flexWrap:"wrap"}}>
            {shipment.stage==="ready_to_fulfill"
              ? <span style={{
                  background: normalizeShipType(shipment.shipping_type)==="usps" ? G.green+"18" : normalizeShipType(shipment.shipping_type)==="fedex" ? G.blue+"18" : G.purple+"18",
                  color:      normalizeShipType(shipment.shipping_type)==="usps" ? G.green      : normalizeShipType(shipment.shipping_type)==="fedex" ? G.blue      : G.purple,
                  border:     `1px solid ${normalizeShipType(shipment.shipping_type)==="usps" ? G.green+"33" : normalizeShipType(shipment.shipping_type)==="fedex" ? G.blue+"33" : G.purple+"33"}`,
                  borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,whiteSpace:"nowrap"
                }}>
                  {normalizeShipType(shipment.shipping_type)==="usps" ? "USPS Label" : normalizeShipType(shipment.shipping_type)==="fedex" ? "FedEx Label" : normalizeShipType(shipment.shipping_type)==="kit" ? "Kit" : "Ready to Fulfill"}
                </span>
              : <Badge stage={shipment.stage} sm/>}
            {absStr&&<span title={ageStr?`${ageStr} ago`:""} style={{fontSize:10,color:stuckCol||G.muted,fontWeight:stuckCol?700:400}}>{ageLabel} {absStr}</span>}
            {shipment.shipping_type&&<span style={{fontSize:10,color:G.muted,background:G.bg,borderRadius:3,padding:"1px 5px"}}>{shipment.shipping_type}</span>}
            <RiskChip shipment={shipment}/>
            {/* SEP 14: triage hold — "CODE: reason" written by triage.gs; chip shows the code, hover shows the reason */}
            {wasUpdated(shipment)&&<span title={`Customer added to this registration${timeAgo(shipment.last_activity_at)?" "+timeAgo(shipment.last_activity_at)+" ago":""} — originally ${fmtDateTime(shipment.created_at)||"?"}`} style={{fontSize:10,fontWeight:700,color:G.gold,background:"#FFF8EE",border:`1px solid ${G.gold}55`,borderRadius:3,padding:"1px 5px",whiteSpace:"nowrap"}}>✏️ updated +{appendedCount(shipment)}</span>}
            {shipment.stage==="ready_to_fulfill"&&String(shipment.triage_flag||"").trim()&&<span title={"Triage hold — "+shipment.triage_flag} style={{fontSize:10,fontWeight:700,color:G.orange,background:G.orange+"14",border:`1px solid ${G.orange}33`,borderRadius:3,padding:"1px 5px",whiteSpace:"nowrap"}}>⚑ {String(shipment.triage_flag).split(":")[0].trim()}</span>}
          </div>
        </div>
      </div>
    </div>
  </div>;
}

// ══════════════════════════════════════════════════════════
// DETAIL PANE
// ══════════════════════════════════════════════════════════

// CONTACT LOG LIST with inline edit
function ContactLogList({logs, onUpdate, onDelete, currentShipmentId, allShipments}) {
  // Edit target is held by log_id, not position: a background refresh can
  // reorder/extend the list mid-edit, and an index would then point at (and
  // save over) a different entry.
  const [editingKey, setEditingKey] = useState(null);
  const rowKey = (log, i) => log.log_id ? "id:"+log.log_id : "idx:"+i;
  const [editNotes, setEditNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const reversed = [...logs].reverse();

  // Short label for a shipment id (e.g. "SHP-664" → "664") for compact tags.
  const shipShort = (sid) => {
    if (!sid) return null;
    const m = String(sid).match(/(\d+)\s*$/);
    return m ? m[1] : String(sid);
  };

  async function saveEdit(log, idx) {
    if (!editNotes.trim()) return;
    setSaving(true);
    try {
      // Update in sheet via log_id if available
      if (log.log_id) {
        await apiPost({action:'updateContactLog', log_id:log.log_id, updates:{notes:editNotes.trim()}});
      }
      onUpdate({...log, notes:editNotes.trim()}, idx);
      setEditingKey(null);
    } catch(e) {
      alert('Save failed: ' + e.message);
    }
    setSaving(false);
  }

  async function deleteLog(log, idx) {
    if (!window.confirm('Delete this log entry?')) return;
    try {
      if (log.log_id) {
        await apiPost({action:'deleteContactLog', log_id:log.log_id});
      }
      onDelete(idx);
    } catch(e) {
      alert('Delete failed: ' + e.message);
    }
  }

  return <div style={{marginTop:16,background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`}}>
    <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Contact Log</div>
    <div style={{display:"flex",flexDirection:"column",gap:8}}>
      {reversed.map((log,i)=>{
        const logShip = log.shipment_id || "";
        const isOther = logShip && currentShipmentId && logShip !== currentShipmentId;
        const isThis = logShip && currentShipmentId && logShip === currentShipmentId;
        const editing = editingKey === rowKey(log, i);
        const insp = isInspectionLog(log);
        return <div key={rowKey(log, i)} style={{display:"flex",gap:10,alignItems:"flex-start",fontSize:12,opacity:isOther?0.55:1}}>
        <span style={{background:insp?"#FFF8EE":G.bg,borderRadius:4,padding:"2px 7px",fontSize:10,fontWeight:700,color:insp?G.gold:G.muted,border:insp?`1px solid ${G.gold}44`:"none",flexShrink:0,textTransform:"capitalize"}}>{insp?"🔍 Inspection":(log.type||"note")}</span>
        {log.source==="auto"&&<span title={log.kind?"Automated send: "+log.kind:"Automated send"} style={{background:"#EEF4FF",color:G.blue,border:`1px solid ${G.blue}30`,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,flexShrink:0}}>auto</span>}
        <div style={{flex:1}}>
          {editing
            ? <div style={{display:"flex",gap:6,alignItems:"center"}}>
                <input
                  value={editNotes}
                  onChange={e=>setEditNotes(e.target.value)}
                  onKeyDown={e=>{if(e.key==='Enter')saveEdit(log,i);if(e.key==='Escape')setEditingKey(null);}}
                  style={{flex:1,fontSize:12,padding:"3px 6px",border:`1px solid ${G.gold}`,borderRadius:4,outline:"none"}}
                  autoFocus
                />
                <button onClick={()=>saveEdit(log,i)} disabled={saving} style={{fontSize:11,padding:"2px 8px",background:G.gold,color:"#fff",border:"none",borderRadius:4,cursor:"pointer"}}>{saving?"…":"Save"}</button>
                <button onClick={()=>setEditingKey(null)} style={{fontSize:11,padding:"2px 6px",background:"none",border:`1px solid ${G.border}`,borderRadius:4,cursor:"pointer",color:G.muted}}>Cancel</button>
              </div>
            : <span style={{color:G.text}}>
                {log.source==="auto"&&log.kind&&<span style={{color:G.muted,marginRight:6}}>{log.kind}</span>}
                {log.notes}
                {logShip&&<span title={isOther?("From a different shipment: "+logShip):logShip} style={{marginLeft:6,background:isOther?"#FBEFEF":"#FFF8EE",color:isOther?"#A05A5A":G.gold,border:`1px solid ${isOther?"#A05A5A44":G.gold+"44"}`,borderRadius:4,padding:"0px 6px",fontSize:9,fontWeight:700,whiteSpace:"nowrap"}}>{isOther?"⤺ SHP-"+shipShort(logShip):"SHP-"+shipShort(logShip)}</span>}
              </span>
          }
        </div>
        <div style={{color:G.muted,flexShrink:0,fontSize:10}}>{log.timestamp?new Date(log.timestamp).toLocaleDateString():""}</div>
        {!editing&&<div style={{display:"flex",gap:4,flexShrink:0}}>
          <button onClick={()=>{setEditingKey(rowKey(log, i));setEditNotes(log.notes||'');}} title="Edit" style={{fontSize:10,padding:"1px 5px",background:"none",border:`1px solid ${G.border}`,borderRadius:3,cursor:"pointer",color:G.muted}}>✏️</button>
          <button onClick={()=>deleteLog(log,i)} title="Delete" style={{fontSize:10,padding:"1px 5px",background:"none",border:`1px solid ${G.border}`,borderRadius:3,cursor:"pointer",color:G.muted}}>🗑️</button>
        </div>}
      </div>;
      })}
    </div>
  </div>;
}

// MAY 27: Workflow nudge modals — fired by DetailPane on stage transitions.
// Modeled after LogModal for consistency.

function ReceivedPhotoPromptModal({shipment, onPhotoAdded, onSkip}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef();

  // Reuse the same compress + upload pattern as InventoryPhotosPanel.
  function compressImage(file, maxDim, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) { height = Math.round(height * (maxDim / width)); width = maxDim; }
            else { width = Math.round(width * (maxDim / height)); height = maxDim; }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width; canvas.height = height;
          canvas.getContext("2d").drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function handleFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setError(""); setUploading(true);
    try {
      const base64 = await compressImage(file, 1600, 0.85);
      const result = await apiPost({
        action: "addInventoryPhoto",
        shipment_id: shipment.shipment_id,
        image: base64,
      });
      if (result && result.success) {
        onPhotoAdded(result);
      } else {
        setError("Upload failed: " + (result?.error || "no response"));
      }
    } catch (err) {
      setError("Upload failed: " + (err.message || String(err)));
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onSkip()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(460px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontSize:22,marginBottom:6}}>📸</div>
      <div style={{fontWeight:700,fontSize:17,marginBottom:6,color:G.text}}>Add an inventory photo?</div>
      <div style={{fontSize:13,color:G.muted,lineHeight:1.5,marginBottom:18}}>
        Take a photo of {shipment.item ? <strong>{shipment.item}</strong> : "the item"} as received. Required for FL 538 compliance and LeadsOnline.
      </div>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={handleFile} disabled={uploading} style={{display:"none"}} id="received-photo-input" />
      <label htmlFor="received-photo-input" style={{display:"block",background:G.gold,color:"#fff",borderRadius:8,padding:"12px 16px",textAlign:"center",fontWeight:700,fontSize:14,cursor:uploading?"wait":"pointer",letterSpacing:"0.04em"}}>
        {uploading ? "Uploading…" : "📷 Take or upload photo"}
      </label>
      {error && <div style={{color:G.red,fontSize:12,marginTop:10}}>{error}</div>}
      <div style={{textAlign:"center",marginTop:14}}>
        <button onClick={onSkip} disabled={uploading} style={{background:"none",border:"none",color:G.muted,fontSize:13,cursor:uploading?"wait":"pointer",textDecoration:"underline"}}>Skip for now</button>
      </div>
    </div>
  </div>;
}

// Per-item values as InspectionPanel writes them: finalValue (the override, or
// the suggestion when it wasn't overridden), with suggested as the fallback for
// rows written before that field existed. null = nothing to pre-fill from.
function inspectionItemSum(raw){
  try{
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    if(!Array.isArray(v) || !v.length) return null;
    let sum = 0, found = false;
    v.forEach(it=>{
      const pick = (it && it.finalValue!==undefined && it.finalValue!=="") ? it.finalValue : (it && it.suggested);
      const n = parseFloat(pick);
      if(!isNaN(n)){ sum += n; found = true; }
    });
    return found ? Math.round(sum*100)/100 : null;
  }catch(e){ return null; }
}
// Appraise fallback when the shipment has no inspection note: one line per
// structured Inspection item that has a weight, written the way notes are.
function inspectionItemsAsNotes(raw){
  try{
    const p=typeof raw==="string"?(raw?JSON.parse(raw):[]):raw;
    if(!Array.isArray(p)) return [];
    return p.map(it=>{
      const w=parseFloat(it&&it.weight);
      if(!(w>0)) return null;
      const metal=it.metal||"Gold", d=parseFloat(it.purityDecimal);
      const purity=metal==="Gold" ? String(it.purity||it.purityLabel||"").toUpperCase() : (d>0?String(Math.round(d*1000)):"");
      return `${w}g ${purity} ${metal.toLowerCase()}`.replace(/\s+/g," ")+(it.hasStones?`, stones${it.stoneNote?": "+it.stoneNote:""}`:"");
    }).filter(Boolean);
  }catch(e){ return []; }
}
// Blank means never set. A real 0 is a value, not a gap.
function appraisedBlank(s){ return !String((s && s.appraised_value) ?? "").trim(); }

// Margin and Net across the ROI and Marketing tabs are appraised_value − paid,
// so a purchase with no appraisal drags every number that reads it. This catches
// it at the one moment the information is in front of you.
function AppraisedValuePromptModal({shipment, photos, logs, onSaved, onSkip, onSuggested}) {
  const suggested = inspectionItemSum(shipment.inspection_json);
  const existing = appraisedBlank(shipment) ? null : String(shipment.appraised_value).replace(/[^0-9.]/g,"");
  const draft = useDraft(shipment.shipment_id, "appraised", existing!==null ? existing : suggested!==null ? String(suggested) : "", v=>String(v??"").trim()==="");
  const value = draft.value, setValue = draft.setValue;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [ai, setAi] = useState(null);          // {value, lines, total_line, confidence, basis, hint?, spot?}
  const [aiState, setAiState] = useState("loading"); // loading | ok | error
  const [aiSource, setAiSource] = useState(""); // what the suggestion read, for the card
  const canSave = value!=="" && !isNaN(parseFloat(value));

  async function fetchSuggestion() {
    setAiState("loading");
    try {
      const {d, source} = await fetchAppraisal(shipment, photos, logs);
      setAiSource(source); setAi(d); setAiState("ok");
      onSuggested&&onSuggested(d);
    } catch(e) { setAi(null); setAiState("error"); }
  }
  useEffect(()=>{ fetchSuggestion(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ },[shipment.shipment_id]);

  async function save() {
    if (!canSave) return;
    setError(""); setSaving(true);
    try {
      const v = Math.round(parseFloat(value)*100)/100;
      const updates = {appraised_value:String(v)};
      if (ai) { updates.appraised_ai = ai.value; updates.appraised_ai_note = [`${ai.confidence} · ${ai.basis}`, ...(ai.lines||[]), ai.total_line].filter(Boolean).join(" | "); }
      const res = await apiPost({action:"updateShipment", shipment_id:shipment.shipment_id, updates});
      const ok = res === true || (res && typeof res === "object" && !res.error) || res === "true";
      if (!ok) { setError("Save failed: " + ((res && res.error) || "no response")); setSaving(false); return; }
      draft.saved(String(v));
      onSaved(v);
    } catch (err) {
      setError("Save failed: " + (err.message || String(err)));
    }
    setSaving(false);
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onSkip()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(460px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontSize:22,marginBottom:6}}>💎</div>
      <div style={{fontWeight:700,fontSize:17,marginBottom:6,color:G.text}}>Appraised value for this purchase</div>
      <div style={{fontSize:13,color:G.muted,lineHeight:1.5,marginBottom:14}}>
        What {shipment.item||"this lot"} is worth to us — margin is this minus what we pay.
        {existing===null && suggested!==null && <span> Pre-filled with the inspection item total.</span>}
      </div>
      <div style={{background:"#FBF7F0",border:`1px solid ${G.border}`,borderRadius:8,padding:"10px 12px",marginBottom:12,fontSize:13,color:G.text,lineHeight:1.5}}>
        {aiState==="loading" && <div style={{color:G.muted}}>Getting AI suggestion…</div>}
        {aiState==="error" && <div style={{color:G.muted}}>Suggestion unavailable · <span onClick={fetchSuggestion} style={{cursor:"pointer",textDecoration:"underline"}}>Re-suggest</span></div>}
        {aiState==="ok" && ai && <>
          <div style={{display:"flex",alignItems:"center",gap:8}}>
            <strong>{ai.value>0 ? `Suggested: ${fmt$(ai.value)}` : "No valued items"}</strong>
            <button onClick={()=>setValue(String(ai.value))} disabled={!(ai.value>0)} style={{marginLeft:"auto",background:G.gold,color:"#fff",border:"none",borderRadius:6,padding:"4px 10px",fontSize:12,fontWeight:600,cursor:ai.value>0?"pointer":"not-allowed",opacity:ai.value>0?1:0.4}}>Use this</button>
          </div>
          <div style={{fontFamily:"ui-monospace,SFMono-Regular,Menlo,monospace",fontSize:11,lineHeight:1.5,marginTop:6,color:G.text,whiteSpace:"pre-wrap"}}>
            {(ai.lines||[]).map((l,i)=><div key={i}>{l}</div>)}
            {ai.hint && <div style={{color:G.muted}}>{ai.hint}</div>}
            {ai.total_line && <div style={{borderTop:`1px solid ${G.border}`,marginTop:3,paddingTop:3,fontWeight:700}}>{ai.total_line}</div>}
            <div style={{color:G.muted}}>{ai.confidence} confidence · {ai.basis}{ai.spot&&ai.spot.gold?` · spot Au $${ai.spot.gold}`:""}</div>
            <div style={{color:G.muted}}>source: {aiSource || "none — no inspection note or items"}</div>
          </div>
          <div style={{marginTop:4}}><span onClick={fetchSuggestion} style={{fontSize:12,color:G.muted,cursor:"pointer",textDecoration:"underline"}}>Re-suggest</span></div>
        </>}
      </div>
      <DraftHint draft={draft}/>
      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:12}}>
        <span style={{fontSize:18,fontWeight:700,color:G.gold}}>$</span>
        <input
          value={value}
          onChange={e=>setValue(e.target.value)}
          type="number"
          placeholder="0.00"
          autoFocus
          style={{flex:1,padding:10,fontSize:16,fontWeight:700,border:`1px solid ${G.border}`,borderRadius:8,boxSizing:"border-box"}}
        />
      </div>
      {error && <div style={{color:G.red,fontSize:12,marginBottom:8}}>{error}</div>}
      <div style={{display:"flex",gap:10,marginTop:4,alignItems:"center"}}>
        <Btn v="gold" onClick={save} disabled={saving || !canSave}>{saving ? "Saving…" : "Save appraised value"}</Btn>
        <button onClick={onSkip} disabled={saving} style={{background:"none",border:"none",color:G.muted,fontSize:13,cursor:saving?"wait":"pointer",textDecoration:"underline",marginLeft:"auto"}}>Not now</button>
      </div>
    </div>
  </div>;
}

function InspectedNotesPromptModal({shipment, onSaved, onSkip}) {
  const draft = useDraft(shipment.shipment_id, "inspection_note", "", v=>!String(v||"").trim());
  const notes = draft.value, setNotes = draft.setValue;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!notes.trim()) { onSkip(); return; }
    setError(""); setSaving(true);
    try {
      // addContactLog returns the new logId string on success, or a wrapped
      // error object on failure. Treat any truthy non-error response as success.
      const result = await apiPost({
        action: "addContactLog",
        data: { customer_id: shipment.customer_id, type: "inspection", notes: notes.trim(), shipment_id: shipment.shipment_id }
      });
      const isError = result && typeof result === "object" && result.error;
      if (!isError && result) {
        draft.saved("");
        onSaved({ log_id: typeof result === "string" ? result : undefined, type:"inspection", notes:notes.trim(), timestamp:new Date().toISOString(), shipment_id: shipment.shipment_id });
      } else {
        setError("Save failed: " + (result?.error || "no response"));
      }
    } catch (err) {
      setError("Save failed: " + (err.message || String(err)));
    }
    setSaving(false);
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onSkip()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(500px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontSize:22,marginBottom:6}}>🔍</div>
      <div style={{fontWeight:700,fontSize:17,marginBottom:6,color:G.text}}>Log inspection notes</div>
      <div style={{fontSize:13,color:G.muted,lineHeight:1.5,marginBottom:14}}>
        What did you find? Weight, purity test results, condition, anything unexpected.
      </div>
      <DraftHint draft={draft}/>
      <textarea
        value={notes}
        onChange={e=>setNotes(e.target.value)}
        placeholder="e.g. 14K confirmed via acid + XRF. 8.2g. Light wear, one missing stone. Clean otherwise."
        rows={5}
        autoFocus
        style={{width:"100%",padding:10,fontSize:14,fontFamily:"inherit",border:`1px solid ${G.border}`,borderRadius:8,resize:"vertical",boxSizing:"border-box"}}
      />
      {error && <div style={{color:G.red,fontSize:12,marginTop:8}}>{error}</div>}
      <div style={{display:"flex",gap:10,marginTop:16,alignItems:"center"}}>
        <Btn v="green" onClick={save} disabled={saving || !notes.trim()}>{saving ? "Saving…" : "Save note"}</Btn>
        <button onClick={onSkip} disabled={saving} style={{background:"none",border:"none",color:G.muted,fontSize:13,cursor:saving?"wait":"pointer",textDecoration:"underline",marginLeft:"auto"}}>Skip for now</button>
      </div>
    </div>
  </div>;
}

function OfferPromptModal({shipment, customer, onSaved, onCancel}) {
  // Cleared by the parent once the offer is saved to the shipment.
  const draft = useDraft(shipment.shipment_id, "offer", {price:"", desc:""}, v=>!String(v?.price||"").trim() && !String(v?.desc||"").trim());
  const {price, desc} = draft.value;
  const setPrice = p => draft.setValue(v=>({...v, price:p}));
  const setDesc = d => draft.setValue(v=>({...v, desc:d}));
  // No offer goes out before the lot is appraised — otherwise the purchase
  // lands in the funnel with margin it can never report.
  const needsAppraised = appraisedBlank(shipment);
  const canSave = price !== "" && !isNaN(parseFloat(price)) && !needsAppraised;

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onCancel()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(500px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontSize:22,marginBottom:6}}>💸</div>
      <div style={{fontWeight:700,fontSize:17,marginBottom:6,color:G.text}}>Generate offer</div>
      <div style={{fontSize:13,color:G.muted,lineHeight:1.5,marginBottom:14}}>
        Set the offer for <strong>{shipment.item||"this item"}</strong>. This is the amount the customer sees on the self-serve acceptance page.
        {shipment.estimate && <span> AI estimate was <strong>{shipment.estimate}</strong> for reference.</span>}
      </div>
      <DraftHint draft={draft}/>
      <div style={{marginBottom:12}}>
        <div style={{fontSize:11,fontWeight:700,color:G.muted,textTransform:"uppercase",letterSpacing:"0.06em",marginBottom:4}}>Offer price</div>
        <div style={{display:"flex",alignItems:"center",gap:6}}>
          <span style={{fontSize:18,fontWeight:700,color:G.gold}}>$</span>
          <input
            value={price}
            onChange={e=>setPrice(e.target.value)}
            type="number"
            placeholder="0.00"
            autoFocus
            style={{flex:1,padding:10,fontSize:16,fontWeight:700,border:`1px solid ${G.border}`,borderRadius:8,boxSizing:"border-box"}}
          />
        </div>
      </div>
      <div style={{marginBottom:14}}>
        <div style={{fontSize:11,fontWeight:700,color:G.muted,textTransform:"uppercase",letterSpacing:"0.06em",marginBottom:4}}>Description <span style={{textTransform:"none",fontWeight:400}}>(shown to customer with the offer)</span></div>
        <textarea
          value={desc}
          onChange={e=>setDesc(e.target.value)}
          placeholder="e.g. 14K yellow gold, 8.2g confirmed. Offer reflects current gold spot price."
          rows={3}
          style={{width:"100%",padding:10,fontSize:14,fontFamily:"inherit",border:`1px solid ${G.border}`,borderRadius:8,resize:"vertical",boxSizing:"border-box"}}
        />
      </div>
      {needsAppraised && <div style={{background:"#FFF8E6",border:`1px solid ${G.gold}66`,borderRadius:8,padding:"10px 12px",fontSize:12,color:G.text,lineHeight:1.5,marginBottom:12}}>
        <strong>Appraised value is blank.</strong> Set it before sending an offer — margin and net are computed from it.
        Add it in the <strong>🔍 Inspection</strong> panel below (Save writes it), or save inspection notes and use the prompt that follows.
      </div>}
      <div style={{display:"flex",gap:10,alignItems:"center"}}>
        <Btn v="gold" onClick={()=>onSaved(parseFloat(price), desc.trim())} disabled={!canSave}>Generate offer</Btn>
        <button onClick={onCancel} style={{background:"none",border:"none",color:G.muted,fontSize:13,cursor:"pointer",textDecoration:"underline",marginLeft:"auto"}}>Cancel</button>
      </div>
    </div>
  </div>;
}

// ═══════════════════════════════════════════════════════════════════════
//  Multi-item inspection. Per-item metal/purity/weight/stones/disposition
//  with a live suggested offer (weight × purity × spot/g × payout%), rolled
//  up to a total offer. Spot + payout persist to Script Properties via the
//  backend; inspection data persists on the shipment as inspection_json.
//  Storage is via the existing updateShipment path → migrates cleanly to PG.
// ═══════════════════════════════════════════════════════════════════════
const INSP_PURITY = {
  Gold:     [["10k",0.417],["14k",0.585],["18k",0.75],["22k",0.917],["24k",0.999]],
  Silver:   [[".925 Sterling",0.925],[".999 Fine",0.999]],
  Platinum: [[".950",0.95],[".999",0.999]],
};
const INSP_METALS = ["Gold","Silver","Platinum"];
const GRAMS_PER_OZT = 31.1035;
function inspSuggest(item, spot, payoutPct){
  const perOz=parseFloat(spot?.[item.metal])||0, purity=parseFloat(item.purityDecimal)||0;
  const grams=parseFloat(item.weight)||0, pct=(parseFloat(payoutPct)||0)/100;
  return Math.max(0, grams*purity*(perOz/GRAMS_PER_OZT)*pct);
}
function inspMoney(n){ return "$"+(Math.round((n+Number.EPSILON)*100)/100).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}); }

// Saved inspection_json rows carry purity/finalValue but not the editor's
// id/purityLabel/overridden — rebuild those so the rows stay editable.
function inspParseItems(v){
  try{
    if(!v) return [];
    const p=typeof v==="string"?JSON.parse(v):v;
    if(!Array.isArray(p)) return [];
    return p.map((it,i)=>{
      const fv=it.finalValue, sg=it.suggested;
      const overridden=it.overridden!==undefined ? !!it.overridden : (fv!==undefined&&fv!==""&&sg!==undefined&&Math.abs(parseFloat(fv)-parseFloat(sg))>0.005);
      return {hasStones:false,stoneNote:"",disposition:"TBD",...it,
        id:it.id||"it_saved_"+i,
        purityLabel:it.purityLabel||it.purity||"",
        weight:it.weight===undefined||it.weight===null||it.weight===0?"":String(it.weight),
        finalValue:overridden&&fv!==undefined?String(fv):"",
        overridden};
    });
  }catch(e){ return []; }
}

function InspectionPanel({shipment, onUpdate}){
  const serverItems=useMemo(()=>inspParseItems(shipment.inspection_json),[shipment.inspection_json]);
  const draft=useDraft(shipment.shipment_id,"inspection_items",serverItems);
  const items=draft.value||[], setItems=draft.setValue;
  const [spot,setSpot]=useState(()=>{ try{ return JSON.parse(localStorage.getItem("snappy_spot")||'{"Gold":"","Silver":"","Platinum":""}'); }catch(e){ return {Gold:"",Silver:"",Platinum:""}; } });
  const [spotDate,setSpotDate]=useState(()=>localStorage.getItem("snappy_spot_date")||"");
  const [payout,setPayout]=useState(()=>localStorage.getItem("snappy_payout")||"80");
  const [saving,setSaving]=useState(false);
  const [open,setOpen]=useState(draft.restored);
  useEffect(()=>{ if(draft.restored) setOpen(true); },[draft.restored,shipment.shipment_id]);
  const todayStr=new Date().toISOString().slice(0,10);
  const [spotOpen,setSpotOpen]=useState(!spot.Gold||spotDate!==todayStr);
  const spotStale=spotDate&&spotDate!==todayStr;

  function newItem(){ return {id:"it_"+Math.random().toString(36).slice(2,8),metal:"Gold",purityLabel:"14k",purityDecimal:0.585,weight:"",hasStones:false,stoneNote:"",disposition:"TBD",finalValue:"",overridden:false}; }
  function addItem(){ setItems(p=>[...p,newItem()]); }
  function removeItem(id){ setItems(p=>p.filter(i=>i.id!==id)); }
  function update(id,patch){ setItems(p=>p.map(i=>i.id===id?{...i,...patch}:i)); }
  function changeMetal(id,metal){ const first=INSP_PURITY[metal][0]; update(id,{metal,purityLabel:first[0],purityDecimal:first[1]}); }
  function changePurity(id,label){ const it=items.find(i=>i.id===id); const row=INSP_PURITY[it.metal].find(r=>r[0]===label); update(id,{purityLabel:label,purityDecimal:row?row[1]:0}); }

  const rows=items.map(it=>{ const suggested=inspSuggest(it,spot,payout); const final=it.overridden&&it.finalValue!==""?parseFloat(it.finalValue):suggested; return {...it,suggested,final:isNaN(final)?0:final}; });
  const totalSuggested=rows.reduce((s,r)=>s+r.suggested,0);
  const totalOffer=rows.reduce((s,r)=>s+r.final,0);

  function saveSpot(){ localStorage.setItem("snappy_spot",JSON.stringify(spot)); localStorage.setItem("snappy_spot_date",todayStr); localStorage.setItem("snappy_payout",String(payout)); setSpotDate(todayStr); setSpotOpen(false); }

  async function handleSave(){
    setSaving(true);
    try{
      const payload=rows.map(r=>({metal:r.metal,purity:r.purityLabel,purityDecimal:r.purityDecimal,weight:parseFloat(r.weight)||0,hasStones:r.hasStones,stoneNote:r.stoneNote,disposition:r.disposition,suggested:Math.round(r.suggested*100)/100,finalValue:Math.round(r.final*100)/100}));
      const total=Math.round(totalOffer*100)/100;
      const res=await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates:{inspection_json:JSON.stringify(payload),appraised_value:String(total)}});
      if(res&&typeof res==="object"&&res.error){ alert("Save failed: "+res.error+" — your rows are kept as a draft."); return; }
      draft.saved();
      onUpdate&&onUpdate({...shipment,inspection_json:JSON.stringify(payload),appraised_value:String(total)});
    } finally { setSaving(false); }
  }

  const card={background:G.card,border:`1px solid ${G.border}`,borderRadius:10,padding:14,marginBottom:12};
  const lbl={display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:"0.4px"};
  const field={width:"100%",boxSizing:"border-box",background:"#FDFAF6",color:G.text,border:`1px solid ${G.border}`,borderRadius:6,padding:"9px 10px",fontSize:15,outline:"none"};
  const chip=(active,color)=>({flex:1,textAlign:"center",padding:"9px 6px",borderRadius:6,fontSize:13,fontWeight:600,cursor:"pointer",border:`1px solid ${active?color:G.border}`,background:active?color+"18":"#fff",color:active?color:G.muted});

  return (
    <div style={{marginTop:12}}>
      <div onClick={()=>setOpen(o=>!o)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",cursor:"pointer",padding:"10px 12px",background:"#FBF7F0",borderRadius:8,border:`1px solid ${G.border}`}}>
        <span style={{fontWeight:700,color:G.dark}}>🔍 Inspection {rows.length>0?`· ${rows.length} item${rows.length!==1?"s":""} · ${inspMoney(totalOffer)}`:""}</span>
        <span style={{color:G.muted}}>{open?"▲":"▼"}</span>
      </div>
      {open&&<div style={{marginTop:12}}>
        <DraftHint draft={draft}/>
        <div style={{...card,background:spotStale?"#FFF6E9":"#FBF7F0",borderColor:spotStale?G.gold:G.border}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",cursor:"pointer"}} onClick={()=>setSpotOpen(o=>!o)}>
            <div style={{fontWeight:700,color:G.dark,fontSize:13}}>Spot & payout{spotStale?" — update for today":""}</div>
            <div style={{fontSize:13,color:G.muted}}>Au {spot.Gold?"$"+spot.Gold:"—"} · {payout}% {spotOpen?"▲":"▼"}</div>
          </div>
          {spotOpen&&<div style={{marginTop:12}}>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
              {INSP_METALS.map(m=><div key={m}><label style={lbl}>{m} $/ozt</label><input style={field} inputMode="decimal" value={spot[m]||""} placeholder="0" onChange={e=>setSpot(s=>({...s,[m]:e.target.value}))}/></div>)}
            </div>
            <div style={{marginTop:10}}><label style={lbl}>Payout % of melt</label><input style={field} inputMode="decimal" value={payout} onChange={e=>setPayout(e.target.value)}/></div>
            <button onClick={saveSpot} style={{marginTop:10,width:"100%",background:G.dark,color:G.cream,border:"none",borderRadius:6,padding:"10px",fontWeight:600,fontSize:14,cursor:"pointer"}}>Save spot & payout</button>
          </div>}
        </div>
        {rows.map((r,idx)=><div key={r.id} style={card}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
            <div style={{fontWeight:700,color:G.gold}}>Item {idx+1}</div>
            <button onClick={()=>removeItem(r.id)} style={{background:"none",border:"none",color:G.muted,fontSize:20,cursor:"pointer",lineHeight:1}}>×</button>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:10}}>
            <div><label style={lbl}>Metal</label><select style={field} value={r.metal} onChange={e=>changeMetal(r.id,e.target.value)}>{INSP_METALS.map(m=><option key={m} value={m}>{m}</option>)}</select></div>
            <div><label style={lbl}>Purity</label><select style={field} value={r.purityLabel} onChange={e=>changePurity(r.id,e.target.value)}>{INSP_PURITY[r.metal].map(([label])=><option key={label} value={label}>{label}</option>)}</select></div>
          </div>
          <div style={{marginBottom:10}}><label style={lbl}>Weight (grams)</label><input style={field} inputMode="decimal" value={r.weight} placeholder="0.0" onChange={e=>update(r.id,{weight:e.target.value})}/></div>
          <div style={{marginBottom:10}}>
            <label style={lbl}>Stones</label>
            <div style={{display:"flex",gap:8,marginBottom:r.hasStones?8:0}}>
              <div style={chip(!r.hasStones,G.muted)} onClick={()=>update(r.id,{hasStones:false})}>None</div>
              <div style={chip(r.hasStones,G.gold)} onClick={()=>update(r.id,{hasStones:true})}>Has stones</div>
            </div>
            {r.hasStones&&<input style={field} value={r.stoneNote} placeholder="e.g. ~1ct round diamond center" onChange={e=>update(r.id,{stoneNote:e.target.value})}/>}
          </div>
          <div style={{marginBottom:10}}>
            <label style={lbl}>Disposition</label>
            <div style={{display:"flex",gap:8}}>{["Melt","Retail","TBD"].map(d=><div key={d} style={chip(r.disposition===d,d==="Melt"?G.orange:d==="Retail"?G.green:G.muted)} onClick={()=>update(r.id,{disposition:d})}>{d}</div>)}</div>
          </div>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",background:"#FBF7F0",borderRadius:8,padding:"10px 12px"}}>
            <div style={{fontSize:13,color:G.muted}}>Suggested<br/><span style={{fontSize:17,fontWeight:700,color:G.text}}>{inspMoney(r.suggested)}</span></div>
            <div style={{textAlign:"right"}}><label style={{...lbl,textAlign:"right"}}>Final value</label><input style={{...field,width:110,textAlign:"right",fontSize:16,fontWeight:600}} inputMode="decimal" value={r.overridden?r.finalValue:""} placeholder={inspMoney(r.suggested).replace("$","")} onChange={e=>update(r.id,{finalValue:e.target.value,overridden:true})}/></div>
          </div>
        </div>)}
        <button onClick={addItem} style={{width:"100%",background:"#fff",color:G.gold,border:`1px dashed ${G.gold}`,borderRadius:8,padding:"12px",fontWeight:600,fontSize:14,cursor:"pointer",marginBottom:14}}>+ Add item</button>
        {rows.length>0&&<div style={{...card,background:G.dark,color:G.cream,borderColor:G.dark}}>
          <div style={{display:"flex",justifyContent:"space-between",fontSize:13,opacity:0.8,marginBottom:4}}><span>{rows.length} item{rows.length!==1?"s":""} · suggested</span><span>{inspMoney(totalSuggested)}</span></div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline"}}><span style={{fontWeight:700,fontSize:16}}>Offer to customer</span><span style={{fontWeight:700,fontSize:24,color:G.goldLt}}>{inspMoney(totalOffer)}</span></div>
          <button onClick={handleSave} disabled={saving} style={{marginTop:12,width:"100%",background:G.gold,color:"#fff",border:"none",borderRadius:8,padding:"13px",fontWeight:700,fontSize:15,cursor:saving?"wait":"pointer",opacity:saving?0.6:1}}>{saving?"Saving…":"Save inspection · sets appraised "+inspMoney(totalOffer)}</button>
        </div>}
      </div>}
    </div>
  );
}

// Always-visible, inline-editable bin field for the detail panel (mobile-friendly).
// Shows current bin (or "—") and lets you tap to edit + save without opening the full edit form.
function InlineBinEditor({shipment, onUpdate}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(String(shipment.bin_number || ""));
  const [saving, setSaving] = useState(false);
  // Re-sync from the server only while not editing (a refresh mid-edit would wipe the input).
  useEffect(()=>{ if(!editing) setVal(String(shipment.bin_number || "")); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [shipment.shipment_id, shipment.bin_number]);
  useEffect(()=>{ setEditing(false); setVal(String(shipment.bin_number || "")); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [shipment.shipment_id]);

  async function save(){
    const v = String(val).trim();
    setSaving(true);
    try{
      await apiPost({action:"updateShipment", shipment_id:shipment.shipment_id, updates:{bin_number:v}});
      onUpdate({...shipment, bin_number:v});
      setEditing(false);
    }catch(e){ alert("Couldn't save bin: "+(e.message||e)); }
    setSaving(false);
  }

  const wrap = {background:"#FFF8EE", borderRadius:8, padding:"10px 12px", border:`1px solid ${G.gold}44`};
  const lbl  = {fontSize:10, fontWeight:700, color:G.gold, textTransform:"uppercase", letterSpacing:"0.08em", marginBottom:4};

  if(!editing){
    return <div style={wrap}>
      <div style={lbl}>Bin Number</div>
      <div style={{display:"flex", alignItems:"center", justifyContent:"space-between", gap:10}}>
        <div style={{fontSize:24, fontWeight:700, color: shipment.bin_number ? G.gold : G.muted}}>
          {shipment.bin_number ? shipment.bin_number : "—"}
        </div>
        <Btn v="gold" small onClick={()=>setEditing(true)}>{shipment.bin_number ? "Edit" : "Set bin"}</Btn>
      </div>
    </div>;
  }

  return <div style={wrap}>
    <div style={lbl}>Bin Number</div>
    <div style={{display:"flex", alignItems:"center", gap:8}}>
      <input
        autoFocus
        value={val}
        onChange={e=>setVal(e.target.value)}
        onKeyDown={e=>{ if(e.key==="Enter") save(); if(e.key==="Escape") setEditing(false); }}
        placeholder="e.g. 7"
        inputMode="numeric"
        style={{flex:1, minWidth:0, fontSize:20, fontWeight:700, color:G.gold, padding:"8px 10px",
          border:`1px solid ${G.gold}`, borderRadius:6, background:"#fff", outline:"none"}}
      />
      <Btn v="green" small onClick={save} disabled={saving}>{saving?"…":"Save"}</Btn>
      <Btn v="ghost" small onClick={()=>{ setVal(String(shipment.bin_number||"")); setEditing(false); }}>Cancel</Btn>
    </div>
  </div>;
}

function BinNumberPromptModal({shipment, onSaved, onSkip}) {
  const [binNumber, setBinNumber] = useState(shipment.bin_number || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    const value = String(binNumber).trim();
    if (!value) { onSkip(); return; }
    setError(""); setSaving(true);
    try {
      const result = await apiPost({
        action: "updateShipment",
        shipment_id: shipment.shipment_id,
        updates: { bin_number: value }
      });
      const isError = result && typeof result === "object" && result.error;
      if (!isError) {
        onSaved(value);
      } else {
        setError("Save failed: " + (result?.error || "no response"));
      }
    } catch (err) {
      setError("Save failed: " + (err.message || String(err)));
    }
    setSaving(false);
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onSkip()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(420px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontSize:22,marginBottom:6}}>📦</div>
      <div style={{fontWeight:700,fontSize:17,marginBottom:6,color:G.text}}>What bin?</div>
      <div style={{fontSize:13,color:G.muted,lineHeight:1.5,marginBottom:14}}>
        Assign this shipment to a physical storage bin for inspection.
      </div>
      <input
        type="text"
        inputMode="numeric"
        value={binNumber}
        onChange={e=>setBinNumber(e.target.value)}
        placeholder="e.g. 66"
        autoFocus
        onKeyDown={e=>{ if(e.key==="Enter") save(); }}
        style={{width:"100%",padding:"12px",fontSize:18,fontFamily:"inherit",border:`1px solid ${G.border}`,borderRadius:8,boxSizing:"border-box",textAlign:"center"}}
      />
      {error && <div style={{color:G.red,fontSize:12,marginTop:8}}>{error}</div>}
      <div style={{display:"flex",gap:10,marginTop:16,alignItems:"center"}}>
        <Btn v="green" onClick={save} disabled={saving || !String(binNumber).trim()}>{saving ? "Saving…" : "Save bin"}</Btn>
        <button onClick={onSkip} disabled={saving} style={{background:"none",border:"none",color:G.muted,fontSize:13,cursor:saving?"wait":"pointer",textDecoration:"underline",marginLeft:"auto"}}>Skip for now</button>
      </div>
    </div>
  </div>;
}

// "Open label PDF" — asks the backend (getLabelUrl) for the existing Shippo/EasyPost
// label URL on click; the URL isn't stored on the shipment.
// ═══════════════════════════════════════════════════════════════
//  ADDRESS LABEL (Sep 25) — 4x6 for the DYMO 4XL: FROM on the top half,
//  a cut line, the customer's address in large type on the bottom half. For
//  envelopes and hand-packed returns, where there's no carrier label to print.
//  The only copy of our return address in the frontend; anything else that
//  needs it should read this, not retype it.
// ═══════════════════════════════════════════════════════════════
const RETURN_ADDRESS = {
  name:    "Snappy Gold",
  company: "DW5 LLC",
  street:  "1686 S Federal Hwy #318",
  city:    "Delray Beach",
  state:   "FL",
  zip:     "33483",
};

const ADDR_STATE_NAMES = {alabama:"AL",alaska:"AK",arizona:"AZ",arkansas:"AR",california:"CA",colorado:"CO",connecticut:"CT",delaware:"DE","district of columbia":"DC",florida:"FL",georgia:"GA",hawaii:"HI",idaho:"ID",illinois:"IL",indiana:"IN",iowa:"IA",kansas:"KS",kentucky:"KY",louisiana:"LA",maine:"ME",maryland:"MD",massachusetts:"MA",michigan:"MI",minnesota:"MN",mississippi:"MS",missouri:"MO",montana:"MT",nebraska:"NE",nevada:"NV","new hampshire":"NH","new jersey":"NJ","new mexico":"NM","new york":"NY","north carolina":"NC","north dakota":"ND",ohio:"OH",oklahoma:"OK",oregon:"OR",pennsylvania:"PA","puerto rico":"PR","rhode island":"RI","south carolina":"SC","south dakota":"SD",tennessee:"TN",texas:"TX",utah:"UT",vermont:"VT",virginia:"VA",washington:"WA","west virginia":"WV",wisconsin:"WI",wyoming:"WY"};
const ADDR_STATE_CODES = new Set(Object.values(ADDR_STATE_NAMES));
function addrStateCode(tok){
  const t = String(tok||"").replace(/\./g,"").trim();
  if(t.length===2 && ADDR_STATE_CODES.has(t.toUpperCase())) return t.toUpperCase();
  return ADDR_STATE_NAMES[t.toLowerCase()] || "";
}
// Customers store one freeform address string, so the label has to take it apart
// to print USPS-style. Anything it can't find is reported by name rather than
// guessed — a label with the city missing is worse than no label.
function parseUsAddress(raw){
  // Newlines are separators, not spaces — a pasted three-line address would
  // otherwise collapse into one run with no comma to split city from street.
  const txt = String(raw||"").replace(/\r/g,"").replace(/\s*\n+\s*/g,", ")
    .replace(/\s+/g," ").replace(/\s*,\s*/g,", ").trim();
  const out = {street:"",city:"",state:"",zip:""};
  if(txt){
    const zipM = txt.match(/\b(\d{5})(?:-(\d{4}))?\b\s*(?:,?\s*(?:U\.?S\.?A?\.?|United States))?\s*$/i);
    let rest = txt;
    if(zipM){ out.zip = zipM[2] ? `${zipM[1]}-${zipM[2]}` : zipM[1]; rest = txt.slice(0, zipM.index); }
    rest = rest.replace(/[,\s]+$/,"").trim();
    // State: the last token, or the last two for "New York" / "North Carolina".
    // Two words are tried first so "York" can't win over "New York".
    const toks = rest.split(/[,\s]+/).filter(Boolean);
    for(let n=2; n>=1; n--){
      if(toks.length <= n) continue;                     // never eat the whole address
      const cand = toks.slice(toks.length-n).join(" ");
      const code = addrStateCode(cand);
      if(code){
        out.state = code;
        const cut = rest.toLowerCase().lastIndexOf(cand.toLowerCase());
        rest = (cut > 0 ? rest.slice(0, cut) : "").replace(/[,\s]+$/,"").trim();
        break;
      }
    }
    const parts = rest.split(",").map(x=>x.trim()).filter(Boolean);
    if(parts.length >= 2){ out.city = parts[parts.length-1]; out.street = parts.slice(0,-1).join(", "); }
    // One part left and no comma to go on: a leading digit reads as a street,
    // anything else as a city. Whichever it isn't gets reported as missing.
    else if(parts.length === 1){ if(/^\d/.test(parts[0])) out.street = parts[0]; else out.city = parts[0]; }
  }
  const missing = [];
  if(!out.street) missing.push("street");
  if(!out.city)   missing.push("city");
  if(!out.state)  missing.push("state");
  if(!out.zip)    missing.push("ZIP");
  return {...out, missing};
}

function addrEsc(v){ return String(v==null?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

function openAddressLabel(customer){
  const name = String(customer?.name||"").trim();
  const a = parseUsAddress(customer?.address);
  const missing = (name ? [] : ["name"]).concat(a.missing);
  if(missing.length){
    alert("Can't print the address label — missing "+missing.join(", ")+".\n\n"+
      "On file:\n  name: "+(name||"—")+
      "\n  address: "+(String(customer?.address||"").trim()||"—")+
      "\n\nFix the customer record (Edit customer) and try again.");
    return;
  }
  const from = RETURN_ADDRESS;
  // @page sizes it for the 4XL. On a sheet printer the label block keeps its
  // exact 4x6 and prints in the top-left corner instead of scaling.
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Address label — ${addrEsc(name)}</title>
<style>
  @page { size: 4in 6in; margin: 0; }
  html, body { margin:0; padding:0; background:#f4f1ec; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .bar { position:fixed; top:0; left:0; right:0; padding:8px 10px; background:#1A1816; color:#C8953C;
         font:600 13px/1.3 -apple-system,Segoe UI,Roboto,sans-serif; display:flex; gap:10px; align-items:center; z-index:9; }
  .bar button { font:700 13px/1 inherit; padding:7px 14px; border:none; border-radius:6px; background:#C8953C; color:#fff; cursor:pointer; }
  .bar span { color:#8B7D70; font-weight:400; font-size:11px; }
  .sheet { margin:52px auto 24px; }
  .label { width:4in; height:6in; box-sizing:border-box; background:#fff; margin:0 auto;
           font-family:Helvetica,Arial,sans-serif; color:#000; overflow:hidden; }
  .from { height:3in; box-sizing:border-box; padding:0.28in 0.3in; font-size:9.5pt; line-height:1.45; }
  .from .lead { font-weight:700; font-size:11pt; }
  .to { height:3in; box-sizing:border-box; padding:0.3in; border-top:2px dashed #000; position:relative; }
  .to .who { font-size:20pt; font-weight:700; line-height:1.25; text-transform:uppercase; letter-spacing:0.2pt; }
  .to .who .st { font-size:0.9em; }
  .note { position:absolute; left:0.3in; right:0.3in; bottom:0.26in; font-size:11pt; min-height:1.3em;
          border-bottom:1px dotted #999; outline:none; }
  @media screen { .label { box-shadow:0 2px 14px rgba(0,0,0,0.18); } }
  @media print {
    html, body { background:#fff; }
    .bar { display:none !important; }
    .sheet { margin:0; }
    .label { box-shadow:none; }
    .note { border-bottom:none; }
  }
</style></head><body>
  <div class="bar">
    <button onclick="window.print()">Print</button>
    <span>4&times;6 &middot; DYMO 4XL &middot; the note line is editable before you print</span>
  </div>
  <div class="sheet"><div class="label">
    <div class="from">
      <div class="lead">${addrEsc(from.name)}</div>
      <div>${addrEsc(from.company)}</div>
      <div>${addrEsc(from.street)}</div>
      <div>${addrEsc(from.city)}, ${addrEsc(from.state)} ${addrEsc(from.zip)}</div>
    </div>
    <div class="to">
      <div class="who">
        <div>${addrEsc(name)}</div>
        <div class="st">${addrEsc(a.street)}</div>
        <div class="st">${addrEsc(a.city)}, ${addrEsc(a.state)} ${addrEsc(a.zip)}</div>
      </div>
      <div class="note" contenteditable="true" spellcheck="false">Check enclosed</div>
    </div>
  </div></div>
  <script>
  // A long name plus an apartment line can push the address past the cut at
  // 6in and over the note. Step the TO type down until it fits — still large,
  // but on the label. 20pt covers virtually everything; this is the tail.
  (function(){
    var who=document.querySelector('.who'), note=document.querySelector('.note');
    var size=20;
    while(size>11 && who.getBoundingClientRect().bottom > note.getBoundingClientRect().top - 4){
      size -= 0.5;
      who.style.fontSize = size + 'pt';
    }
  })();
  </script>
</body></html>`;
  const w = window.open("", "_blank", "width=470,height=800");
  if(!w){ alert("Popup blocked — allow popups for this site to print address labels."); return; }
  w.document.open(); w.document.write(html); w.document.close(); w.focus();
}

function LabelPdfLink({shipmentId}) {
  const [busy,setBusy]=useState(false);
  const [msg,setMsg]=useState("");
  async function openLabel(){
    setBusy(true); setMsg("");
    // Open the tab synchronously, inside the click — a window.open after the
    // await gets popup-blocked (Safari). Pointed at the label once it resolves.
    const w=window.open("","_blank");
    if(w) w.opener=null;
    try{
      const r=await apiPost({action:"getLabelUrl",shipment_id:shipmentId});
      if(r&&r.success&&r.label_url){
        if(w) w.location.href=r.label_url; else window.open(r.label_url,"_blank","noopener");
      } else {
        if(w) w.close();
        setMsg(r&&r.success===false ? "Couldn't fetch label: "+(r.error||"unknown error") : "No label found");
      }
    }catch(e){ if(w) w.close(); setMsg("Couldn't fetch label: "+(e.message||e)); }
    setBusy(false);
  }
  return <div>
    <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <Btn v="blue" small onClick={openLabel} disabled={busy}>{busy?"Fetching label…":"📄 Open label PDF"}</Btn>
      {msg&&<span style={{fontSize:11,color:G.red}}>{msg}</span>}
    </div>
    <div style={{fontSize:11,color:G.muted,marginTop:4}}>No printer? Forward the PDF to printandgo@fedex.com from hello@, then text the customer the retrieval code FedEx sends back (any FedEx Office, self-serve, ~20¢/page).</div>
  </div>;
}

// Dec 14: every Sales row naming this shipment (partial sales). Read-only.
let _salesCache = { at: 0, rows: null, p: null };
function loadSalesCached() {
  if (_salesCache.rows && Date.now() - _salesCache.at < 60000) return Promise.resolve(_salesCache.rows);
  if (_salesCache.p) return _salesCache.p;
  _salesCache.p = apiPost({action:"getSales"}).then(r=>{
    _salesCache.p = null;
    if (r && r.success) { _salesCache = { at: Date.now(), rows: r.sales||[], p: null }; return _salesCache.rows; }
    throw new Error((r && r.error) || "no response");
  }, e=>{ _salesCache.p = null; throw e; });
  return _salesCache.p;
}
function ShipmentSales({shipment, allShipments}) {
  const [sales,setSales] = useState(null);
  const [err,setErr] = useState("");
  useEffect(()=>{ let live=true; loadSalesCached().then(r=>{if(live)setSales(r);}).catch(e=>{if(live)setErr(String(e.message||e));}); return ()=>{live=false;}; },[shipment.shipment_id]);
  if (err) return <div style={{fontSize:11,color:G.red}}>Sales: {err}</div>;
  if (!sales) return null;
  const mine = sales.filter(x=>saleIdsOf(x).includes(shipment.shipment_id));
  if (!mine.length) return null;
  const shipById = {}; (allShipments||[]).forEach(s=>shipById[s.shipment_id]=s); shipById[shipment.shipment_id]=shipment;
  const st = salesStateIndex(sales, shipById)[shipment.shipment_id];
  // Melt proceeds for the shipment = the sum of its melted items' rows.
  const melts = mine.filter(x=>x.sale_type==="melt");
  const meltTotal = melts.reduce((t,x)=>t+(parseFloat(x.amount)||0),0);
  return <div style={{background:"#FFF8EE",borderRadius:6,padding:"8px 12px",border:`1px solid ${G.gold}40`}}>
    <div style={{fontSize:10,fontWeight:700,color:G.gold,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:6}}>
      Sales ({mine.length}){st ? (st.closed ? " · closed out" : ` · open — ${fmt$(st.remaining_cost)} cost / ${fmt$(Math.round(st.remaining_appraised))} appraised left`) : ""}
      {melts.length ? ` · melt proceeds ${fmt$(Math.round(meltTotal*100)/100)}` : ""}
    </div>
    {mine.sort((a,b)=>new Date(a.sale_date||a.created_at)-new Date(b.sale_date||b.created_at)).map(x=>{
      const cb = saleNum(x.cost_basis);
      return <div key={x.sale_id} style={{display:"flex",gap:10,fontSize:12,padding:"3px 0",borderTop:`1px solid ${G.border}`,alignItems:"baseline",flexWrap:"wrap"}}>
        <span style={{fontWeight:700,textTransform:"uppercase",fontSize:10,color:G.muted,minWidth:58}}>{String(x.sale_type||"sale")}</span>
        <span style={{fontWeight:700,color:G.text}}>{fmt$(x.amount)}</span>
        <span style={{color:G.muted}}>cost basis {cb===null ? "— (whole shipment)" : fmt$(cb)}{saleIdsOf(x).length>1?` · bundle of ${saleIdsOf(x).length}`:""}</span>
        <span style={{color:G.text,flex:1,minWidth:100}}>{x.item_note||<span style={{color:G.muted}}>no item note</span>}</span>
        {(cb===null || saleTrue(x.closes_shipment)) && <span style={{fontSize:10,fontWeight:700,color:G.green}}>CLOSES</span>}
      </div>;
    })}
  </div>;
}

// ══════════════════════════════════════════════════════════
// ITEMS (Dec 26) — item-level inventory on the shipment card
//  Backend: apps-script/items.js. Nothing here has to be typed beyond the
//  payment itself: weights, values and costs are pre-filled from the inspection
//  note and the paid amount, and can be typed over. A shipment with no items
//  counts as one item.
// ══════════════════════════════════════════════════════════
const ITEM_CHANNELS = [["gold_scrap","Gold scrap"],["scrap","Scrap"],["retail","Retail"],["keep","Keep"],["unsorted","Unsorted"]];
const itemChannelLabel = c => (ITEM_CHANNELS.find(([v])=>v===c)||[])[1] || "Unsorted";
const ITEM_METALS = ["","gold","silver","platinum","plated","other"];
const ITEM_KARATS = ["","10","14","18","22","24","925","950"];
const ITEM_LIVE = ["inspected","on_hold","ready"];
const ITEM_STAGES = ["received","inspected","pending_response","pending_payment","pending_leadsonline","complete","returned"];
const ITEM_STATUS_COLOR = {inspected:G.muted, on_hold:G.orange, ready:G.green, returned:G.red, written_off:G.muted};
const itemNum = v => { const n=parseFloat(String(v??"").replace(/[^0-9.-]/g,"")); return isNaN(n)?0:n; };
const itemMoney = n => (n<0?"-$":"$")+Math.abs(n).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const itemCents = v => Math.round(itemNum(v)*100);
const liveItems = items => (items||[]).filter(x=>ITEM_LIVE.includes(x.status));

// Same split as itmAllocate in items.js, in cents: by weight, always summing to
// total; a zero weight gets 0; all-zero weights split evenly.
function allocateCents(total, weights){
  let w=weights.map(x=>Math.max(0,itemNum(x))), sum=w.reduce((a,b)=>a+b,0);
  if(!(sum>0)){ w=w.map(()=>1); sum=w.length; }
  const parts=w.map((x,i)=>{ const raw=total*x/sum; return {i,c:Math.floor(raw),f:raw-Math.floor(raw),w:x}; });
  const left=total-parts.reduce((a,p)=>a+p.c,0);
  parts.filter(p=>p.w>0).sort((a,b)=>b.f-a.f||b.w-a.w).slice(0,left).forEach(p=>{ p.c++; });
  return parts.map(p=>p.c);
}
// A channel already set (by hand or from the plan) wins; otherwise by metal.
function defaultChannel(x){
  if(x.channel && x.channel!=="unsorted") return x.channel;
  if(x.metal==="gold") return "gold_scrap";
  return x.metal ? "scrap" : "unsorted";
}
// Paid, less anything that already left with items in a lot or sold.
function paidCentsFor(shipment, items, amountCents=itemCents(shipment.purchase_price)){
  const gone=(items||[]).filter(x=>!ITEM_LIVE.includes(x.status)&&x.status!=="returned");
  return Math.max(0, amountCents-gone.reduce((t,x)=>t+itemCents(x.cost),0));
}

// Plain number box. The value is the typed string; typedCents reads it. No
// spinner arrows, and scrolling over it never changes the number.
const typedCents = v => Math.round((Number(v)||0)*100);
const centsText = c => (c/100).toFixed(2);
const PLAIN_NUM_CSS = ".plain-num{-moz-appearance:textfield;appearance:textfield}.plain-num::-webkit-inner-spin-button,.plain-num::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}";
function NumInput({value, onChange, label, prefix, suffix, width=90, autoFocus}){
  return <span style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:13,color:G.muted}}>
    {prefix}
    <input className="plain-num" type="number" inputMode="decimal" min="0" step="0.01" aria-label={label} value={value} autoFocus={autoFocus}
      onChange={e=>onChange(e.target.value)} onWheel={e=>e.currentTarget.blur()}
      onKeyDown={e=>{ if(e.key==="ArrowUp"||e.key==="ArrowDown") e.preventDefault(); }}
      style={{width,boxSizing:"border-box",padding:"5px 8px",fontSize:13,color:G.text,border:`1px solid ${G.border}`,borderRadius:6,background:"#fff"}}/>
    {suffix}
  </span>;
}
const itemSelectStyle = {padding:"5px 8px",fontSize:12,border:`1px solid ${G.border}`,borderRadius:6,background:"#fff"};
function ChannelSelect({value,onChange,disabled,title,label}){
  return <select value={value} disabled={disabled} title={title} aria-label={label||"Channel"} onChange={e=>onChange(e.target.value)} style={itemSelectStyle}>
    {ITEM_CHANNELS.map(([v,l])=><option key={v} value={v}>{l}</option>)}
  </select>;
}

// Mark Paid (mode "paid"): step 1 amount + method, step 2 the split of THAT
// amount. Already paid (mode "adjust"): the stored amount is shown read-only and
// it opens on step 2, unless no amount was ever stored, which step 1 then asks for.
function ItemCostsModal({shipment, items, mode, warning, onConfirm, onClose}){
  const live=liveItems(items);
  const stored=itemCents(shipment.purchase_price);
  const [locked]=useState(mode==="adjust"&&stored>0);
  const [step,setStep]=useState(locked?2:1);
  const [amount,setAmount]=useState(stored>0?centsText(stored):"");
  const [method,setMethod]=useState(String(shipment.payment_method||""));
  const amountCents=typedCents(amount);
  const paid=paidCentsFor(shipment, items, amountCents);
  const suggested=()=>allocateCents(paid, live.map(x=>x.est_value)).map(centsText);
  const [costs,setCosts]=useState(()=>locked&&live.some(x=>itemCents(x.cost)>0)?live.map(x=>centsText(itemCents(x.cost))):suggested());
  const [splitFor,setSplitFor]=useState(paid);   // the amount `costs` was split from
  const [channels,setChannels]=useState(()=>live.map(x=>mode==="paid"?defaultChannel(x):(x.channel||"unsorted")));
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const cents=costs.map(typedCents);
  const remainder=paid-cents.reduce((a,b)=>a+b,0);
  const ready=amountCents>0&&(!live.length||(remainder===0&&cents.every(c=>c>=0)));
  const methods=PAYMENT_METHODS.some(m=>m.value===method)?PAYMENT_METHODS:[{value:method,label:method},...PAYMENT_METHODS];
  const methodLabel=method?methods.find(m=>m.value===method).label:"no method set";
  const setAt=(set,i,v)=>set(p=>p.map((x,j)=>j===i?v:x));
  const mini={background:"none",border:"none",padding:"0 4px",fontSize:11,color:G.blue,cursor:"pointer",textDecoration:"underline"};
  function toSplit(){
    if(!(amountCents>0)) return;
    if(paid!==splitFor){ setCosts(suggested()); setSplitFor(paid); }
    setError(""); setStep(2);
  }
  async function confirmCosts(){
    if(!ready||saving) return;
    setSaving(true); setError("");
    const err=await onConfirm(live.map((x,i)=>({item_id:x.item_id, cost:cents[i]/100, channel:channels[i]})),
      locked?null:{purchase_price:String(amountCents/100), payment_method:method});
    if(err){ setError(err); setSaving(false); }
  }
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&!saving&&onClose()}>
    <style>{PLAIN_NUM_CSS}</style>
    <div style={{background:"#fff",borderRadius:12,width:"min(640px,95vw)",maxHeight:"90vh",overflow:"auto",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{display:"flex",alignItems:"flex-start",gap:10}}>
        <div style={{flex:1}}>
          <div style={{fontWeight:700,fontSize:17,color:G.text}}>{mode==="paid"?"Mark paid":"Adjust item costs"}</div>
          {live.length>0&&<div style={{fontSize:12,color:G.muted,marginTop:3}}>{step===1?"Step 1 of 2 · Payment":`Step 2 of 2 · Split across ${live.length} item${live.length!==1?"s":""}`}</div>}
        </div>
        <Btn v="ghost" small disabled={saving} onClick={onClose}>✕</Btn>
      </div>
      {warning&&<div style={{marginTop:12,background:"#FFF4E0",border:`1px solid ${G.orange}44`,borderRadius:8,padding:"8px 12px",fontSize:12,color:G.text}}>⚠ {warning}</div>}
      {step===1?<>
        <div style={{display:"flex",gap:16,marginTop:16,flexWrap:"wrap",alignItems:"flex-end"}}>
          <div style={{display:"flex",flexDirection:"column",gap:4}}>
            <span style={{color:G.muted,fontSize:11,fontWeight:600,letterSpacing:"0.04em",textTransform:"uppercase"}}>Purchase Price</span>
            <NumInput label="Purchase Price" prefix="$" width={130} autoFocus value={amount} onChange={setAmount}/>
          </div>
          <Sel label="Payment Method" value={method} onChange={e=>setMethod(e.target.value)} options={methods}/>
        </div>
        {error&&<div style={{color:G.red,fontSize:12,marginTop:8}}>{error}</div>}
        <div style={{marginTop:18}}>{live.length
          ?<Btn v="green" disabled={!(amountCents>0)} onClick={toSplit}>Next: split</Btn>
          :<Btn v="green" disabled={saving||!ready} onClick={confirmCosts}>{saving?"Saving…":"Confirm"}</Btn>}</div>
      </>:<>
        <div style={{marginTop:14,background:"#F0FFF4",border:`1px solid ${G.green}30`,borderRadius:8,padding:"8px 12px",fontSize:13,color:G.text}}>
          Paid <strong>{itemMoney(amountCents/100)}</strong> · {methodLabel}
          {!locked&&<button style={mini} disabled={saving} onClick={()=>setStep(1)}>change</button>}
          {paid!==amountCents&&<div style={{fontSize:11,color:G.muted,marginTop:2}}>{itemMoney(paid/100)} left to split; the rest went with items already in a lot, sold or written off.</div>}
        </div>
        <div style={{marginTop:14,display:"flex",flexDirection:"column",gap:10}}>
          {live.map((x,i)=><div key={x.item_id} style={{border:`1px solid ${G.border}`,borderRadius:8,padding:"10px 12px"}}>
            <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
              <span style={{flex:1,minWidth:140,fontSize:13,fontWeight:600,color:G.text}}>{x.description}</span>
              <span style={{fontSize:11,color:G.muted}}>{itemSpec(x)}{itemNum(x.est_value)>0?` · est. ${itemMoney(itemNum(x.est_value))}`:" · no est. value"}</span>
            </div>
            <div style={{display:"flex",alignItems:"center",gap:10,marginTop:8,flexWrap:"wrap"}}>
              <NumInput label={`Cost of ${x.description}`} prefix="$" width={110} value={costs[i]} onChange={v=>setAt(setCosts,i,v)}/>
              <div style={{marginLeft:"auto"}}><ChannelSelect value={channels[i]} onChange={v=>setAt(setChannels,i,v)}/></div>
            </div>
          </div>)}
        </div>
        <div style={{display:"flex",alignItems:"center",gap:10,marginTop:14,fontSize:13}}>
          <span style={{fontWeight:700,color:remainder===0?G.green:G.red}}>Remainder {itemMoney(remainder/100)}</span>
          <button style={mini} onClick={()=>setCosts(suggested())}>Reset to split by value</button>
        </div>
        {error&&<div style={{color:G.red,fontSize:12,marginTop:8}}>{error}</div>}
        <div style={{marginTop:14}}><Btn v="green" disabled={saving||!ready} onClick={confirmCosts}>{saving?"Saving…":"Confirm"}</Btn></div>
      </>}
    </div>
  </div>;
}
function itemSpec(x){
  const k=String(x.karat||""), karat=k&&(parseFloat(k)<=24?k+"K":k);
  return [itemNum(x.weight_g)>0?itemNum(x.weight_g)+"g":"", karat, x.metal].filter(Boolean).join(" ") || "no weight";
}

// ── Gift / write off ── one dialog for the shipment card and the Inventory tab.
const WRITE_OFF_REASONS = [["gift","Gift"],["loss","Loss"],["returned to customer","Returned to customer"],["other","Other"]];
// Sales rows the action writes: buyer Gift / Write-off, notes starting with the
// item id. Same test as _saleIsItemWriteOff in Code.gs.
const isItemWriteOff = sale => ["loss","discretionary"].includes(String(sale.sale_type||"")) && /^(Gift|Write-off)$/.test(String(sale.buyer_name||"")) && /^(ITM|INV)-\d+ /.test(String(sale.notes||""));
const isImputedGift = sale => sale.sale_type==="discretionary" && isItemWriteOff(sale) && /imputed/.test(String(sale.item_note||""));
// What to tell the user when the saved credit isn't what they typed ("" = fine):
// an Apps Script version from before gift values saves every gift at $0.
const giftValueProblem = (sent, r) => sent.reason==="gift" && Math.abs(itemNum(r.proceeds)-itemNum(sent.value))>0.005
  ? `Gift saved, but credited ${itemMoney(itemNum(r.proceeds))} instead of ${itemMoney(itemNum(sent.value))}. If the Apps Script version is out of date, publish a new one, then run fixGiftProceeds.` : "";
// FL 538: 30 days from the purchase date, as itmHold in items.gs. null = cleared.
function holdUntil(clearsIso){
  const t=clearsIso?new Date(clearsIso):null;
  if(!t||isNaN(t.getTime())) return "unknown (no purchase date on file)";
  return t>new Date() ? t.toLocaleDateString(undefined,{year:"numeric",month:"short",day:"numeric"}) : null;
}
function shipmentHoldUntil(s){
  const d=new Date(s.purchased_at||s.paid_at||"");
  return holdUntil(isNaN(d.getTime())?"":new Date(d.getTime()+30*86400000).toISOString());
}
// onConfirm({reason, note, value}) returns an error message, or "" when saved.
function WriteOffModal({name, cost, est, hold, linked, onConfirm, onClose}){
  const [reason,setReason]=useState("gift");
  const [note,setNote]=useState("");
  const [value,setValue]=useState(()=>centsText(Math.max(0,itemCents(est))));
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const gift=reason==="gift", credit=typedCents(value);
  async function save(){
    if(saving) return;
    if(gift&&credit<0){ setError("Value to credit can't be negative."); return; }
    setSaving(true); setError("");
    const err=await onConfirm({reason, note:note.trim(), ...(gift?{value:credit/100}:{})});
    if(err){ setError(err); setSaving(false); }
  }
  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>{ e.stopPropagation(); if(e.target===e.currentTarget&&!saving) onClose(); }}>
    <div style={{background:"#fff",borderRadius:12,width:"min(440px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)",display:"flex",flexDirection:"column",gap:14}}>
      <div>
        <div style={{fontWeight:700,fontSize:17,color:G.text}}>Gift / write off</div>
        <div style={{fontSize:12,color:G.muted,marginTop:3}}>{name} · cost {itemMoney(itemNum(cost))}</div>
      </div>
      {hold&&<div style={{background:"#FFF4E0",border:`1px solid ${G.orange}44`,borderRadius:8,padding:"8px 12px",fontSize:12,color:G.text}}>⚠ Chapter 538 hold until {hold}</div>}
      <Sel label="Reason" value={reason} onChange={e=>setReason(e.target.value)} options={WRITE_OFF_REASONS.map(([value,label])=>({value,label}))}/>
      {gift&&<div style={{display:"flex",flexDirection:"column",gap:4}}>
        <style>{PLAIN_NUM_CSS}</style>
        <span style={{color:G.muted,fontSize:11,fontWeight:600,letterSpacing:"0.04em",textTransform:"uppercase"}}>Value to credit</span>
        <NumInput label="Value to credit" prefix="$" width={130} value={value} onChange={setValue}/>
      </div>}
      <Inp label="Recipient / note (optional)" value={note} onChange={e=>setNote(e.target.value)}/>
      <div style={{fontSize:12,color:G.muted}}>{gift?`Leaves inventory and adds a ${itemMoney(Math.max(0,credit)/100)} discretionary row to Sales.`:linked?"Leaves inventory and adds a $0 loss row to Sales.":"Leaves inventory. Manual item, so no Sales row."} There is no undo.</div>
      {error&&<div style={{color:G.red,fontSize:12}}>{error}</div>}
      <div style={{display:"flex",gap:8}}>
        <Btn v="danger" disabled={saving} onClick={save}>{saving?"Saving…":"Confirm"}</Btn>
        <Btn v="ghost" disabled={saving} onClick={onClose}>Cancel</Btn>
      </div>
    </div>
  </div>;
}

// Descriptions to pick from: what the customer listed and what the note says.
function itemNameChoices(shipment, logs){
  const note=latestInspectionNote(logs, shipment.shipment_id);
  const names=[
    ...String(shipment.item||"").split(/\s\+\s|\n|;/),
    ...(Array.isArray(shipment.item_manifest)?shipment.item_manifest.map(m=>m&&m.name):[]),
    ...(note?inspectionNoteText(note).split(/\n|;/):[]),
  ].map(t=>String(t||"").replace(/\s+/g," ").trim().slice(0,80)).filter(Boolean);
  return [...new Set(names)];
}

function ItemEditor({item, choices, onSave, onCancel, busy}){
  const [f,setF]=useState({description:item.description, metal:item.metal||"", karat:String(item.karat||""),
    weight:itemNum(item.weight_g)>0?String(itemNum(item.weight_g)):"", est:centsText(itemCents(item.est_value)), channel:item.channel||"unsorted"});
  const set=(k,v)=>setF(p=>({...p,[k]:v}));
  const withCurrent=(list,v)=>list.includes(v)?list:[v,...list];
  const row=(label,el)=><div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
    <span style={{width:62,fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase"}}>{label}</span>{el}</div>;
  const pick=(k,list,label)=><select value={f[k]} onChange={e=>set(k,e.target.value)} style={{...itemSelectStyle,maxWidth:"100%"}}>
    {withCurrent(list,f[k]).map(v=><option key={v} value={v}>{label(v)}</option>)}</select>;
  const weight=Math.max(0,typedCents(f.weight)), est=Math.max(0,typedCents(f.est));
  return <div style={{display:"flex",flexDirection:"column",gap:8,background:"#FBF8F3",borderRadius:8,padding:10,marginTop:6}}>
    <style>{PLAIN_NUM_CSS}</style>
    {row("Item",pick("description",choices,v=>v))}
    {row("Metal",<>{pick("metal",ITEM_METALS,v=>v||"—")}{pick("karat",ITEM_KARATS,v=>!v?"—":parseFloat(v)<=24?v+"K":v)}</>)}
    {row("Weight",<NumInput label="Weight in grams" suffix="g" value={f.weight} onChange={v=>set("weight",v)}/>)}
    {row("Est. value",<NumInput label="Estimated value" prefix="$" value={f.est} onChange={v=>set("est",v)}/>)}
    {row("Channel",<ChannelSelect value={f.channel} onChange={v=>set("channel",v)}/>)}
    <div style={{display:"flex",gap:8}}>
      <Btn v="gold" small disabled={busy} onClick={()=>onSave({description:f.description,metal:f.metal,karat:f.karat,weight_g:weight?weight/100:"",est_value:est/100,channel:f.channel})}>{busy?"Saving…":"Save"}</Btn>
      <Btn v="ghost" small onClick={onCancel}>Cancel</Btn>
    </div>
  </div>;
}

function ItemsPanel({shipment, items, logs, onAction, onAdjust, onWriteOff}){
  const [editId,setEditId]=useState(null);
  const [busy,setBusy]=useState(false);
  const live=liveItems(items);
  const paid=["pending_leadsonline","complete"].includes(shipment.stage);
  const off=paid&&live.length>0&&live.reduce((t,x)=>t+itemCents(x.cost),0)!==paidCentsFor(shipment,items);
  const choices=itemNameChoices(shipment,logs);
  async function run(body){ setBusy(true); const r=await onAction(body); setBusy(false); return r; }
  async function add(){
    const used=items.map(x=>x.description);
    const next=choices.find(c=>!used.includes(c));
    // The first item is the shipment itself; the server fills it in.
    const r=await run({action:"addItem", shipment_id:shipment.shipment_id, data:items.length?{description:next||choices[0]||"Item"}:{}});
    if(r) setEditId(r.item_id);
  }
  async function sendBack(x){
    if(!confirm(`Return "${x.description}" to the sender?\n\nIts cost becomes $0 and it leaves inventory.`)) return;
    const r=await run({action:"returnItem", item_id:x.item_id});
    if(r&&r.paid&&liveItems(r.items).length) onAdjust("Paid amount still allocated across remaining items; adjust costs.");
  }
  const small={fontSize:11,padding:"2px 7px",background:"none",border:`1px solid ${G.border}`,borderRadius:5,cursor:busy?"wait":"pointer",color:G.muted};
  return <div style={{borderTop:`1px solid ${G.border}`,paddingTop:12}}>
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
      <span style={{flex:1,fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Items{items.length?` (${items.length})`:""}</span>
      {paid&&live.length>0&&<Btn v="ghost" small disabled={busy} onClick={()=>onAdjust("")}>Adjust costs</Btn>}
      <Btn v="ghost" small disabled={busy} onClick={add}>+ item</Btn>
    </div>
    {!items.length&&<div style={{fontSize:12,color:G.muted}}>No split. The whole shipment counts as one item.</div>}
    <div style={{display:"flex",flexDirection:"column",gap:8}}>
      {items.map(x=>{
        const col=ITEM_STATUS_COLOR[x.status]||G.blue, isLive=ITEM_LIVE.includes(x.status);
        return <div key={x.item_id} style={{fontSize:12,opacity:isLive?1:0.6}}>
          <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
            <span title={x.item_id} style={{flex:1,minWidth:120,fontWeight:600,color:G.text}}>{x.description}</span>
            <span style={{fontSize:10,fontWeight:700,color:col,background:col+"14",borderRadius:4,padding:"1px 6px",textTransform:"uppercase"}}>{String(x.status).replace(/_/g," ")}</span>
            {isLive&&<button disabled={busy} title="Edit item" style={small} onClick={()=>setEditId(editId===x.item_id?null:x.item_id)}>✎</button>}
            {(x.status==="inspected"||x.status==="on_hold")&&<button disabled={busy} style={small} onClick={()=>sendBack(x)}>Return to sender</button>}
            {onWriteOff&&paid&&isLive&&<button disabled={busy} style={small} onClick={()=>onWriteOff(x)}>Gift / write off</button>}
            {x.status==="inspected"&&<button disabled={busy} title="Delete item" style={small} onClick={()=>{ if(confirm(`Delete "${x.description}"?`)) run({action:"deleteItem",item_id:x.item_id}); }}>🗑️</button>}
          </div>
          <div style={{color:G.muted,marginTop:2}}>
            {itemSpec(x)} · est. {itemMoney(itemNum(x.est_value))}{String(x.cost)!==""?` · cost ${itemMoney(itemNum(x.cost))}`:""} · {itemChannelLabel(x.channel)}
            {x.lot_id?` · ${x.lot_id}`:""}{x.status==="melted"?` · proceeds ${itemMoney(itemNum(x.proceeds))}`:""}{x.status==="written_off"&&itemNum(x.proceeds)>0?` · credited ${itemMoney(itemNum(x.proceeds))}`:""}{x.status==="written_off"&&x.note?` · ${x.note}`:""}
          </div>
          {editId===x.item_id&&isLive&&<ItemEditor item={x} choices={choices} busy={busy} onCancel={()=>setEditId(null)}
            onSave={async updates=>{ if(await run({action:"updateItem",item_id:x.item_id,updates})) setEditId(null); }}/>}
        </div>;
      })}
    </div>
    {off&&<div style={{marginTop:8,fontSize:12,color:G.orange}}>⚠ Item costs don't add up to the paid amount. Totals still use the paid amount.</div>}
    {live.length>0&&live.every(x=>x.status==="inspected")&&<div style={{marginTop:8,fontSize:11,color:G.muted}}>A new inspection note or appraisal suggestion replaces items still marked inspected.</div>}
  </div>;
}

// The appraise call behind Suggest, also run after an inspection note is saved.
// The most recent inspection note is the input; the structured Inspection items
// stand in only when there is no note at all.
async function fetchAppraisal(shipment, photos, logs){
  const manifest = Array.isArray(shipment.item_manifest) && shipment.item_manifest.length
    ? shipment.item_manifest.map(it=>({name:it.name||"", price:it.price||""}))
    : (shipment.item ? [{name:shipment.item, price:shipment.estimate||""}] : []);
  const note = latestInspectionNote(logs, shipment.shipment_id);
  const noteText = note ? inspectionNoteText(note).trim() : "";
  const inspectionNotes = noteText ? [noteText] : inspectionItemsAsNotes(shipment.inspection_json);
  const source = noteText
    ? "inspection note"+(note.timestamp?" "+new Date(note.timestamp).toLocaleDateString():"")
    : inspectionNotes.length ? "inspection items" : "";
  const r = await fetch("/api/analyze", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({
      mode:"appraise",
      photos:(photos||[]).map(p=>p.drive_url).filter(Boolean),
      inspection_notes:inspectionNotes,
      manifest,
    })
  });
  if (!r.ok) throw new Error("HTTP "+r.status);
  const d = await r.json();
  if (!d || typeof d.value!=="number") throw new Error("bad response");
  return {d, source};
}

function DetailPane({shipment,customer,contactLogs,allShipments,allCustomers,onUpdate,onNewShipment,onClose}) {
  const [modal,setModal]=useState(null);
  const [localLogs,setLocalLogs]=useState(contactLogs||[]);
  const [photos,setPhotos]=useState([]);
  const [photosLoading,setPhotosLoading]=useState(false);
  // MAY 27 PATCH: workflow nudge prompts triggered by stage transitions.
  // These set on stage→received (photo) and stage→inspected (notes), and
  // can be dismissed with one click. Compliance-critical (FL 538.32 inventory
  // photos must be captured post-receipt).
  const [showReceivedPhotoPrompt, setShowReceivedPhotoPrompt] = useState(false);
  const [showBinNumberPrompt, setShowBinNumberPrompt] = useState(false);
  const [showInspectedNotesPrompt, setShowInspectedNotesPrompt] = useState(false);
  const [showAppraisedPrompt, setShowAppraisedPrompt] = useState(false);
  const [showOfferPrompt, setShowOfferPrompt] = useState(false);
  // Dec 26: this shipment's items. {id, items}; items null = the backend has no
  // Items yet (or the read failed), and every item step is skipped. No item
  // action is ever POSTed until a read has succeeded: an Apps Script version
  // without these actions would file them as website leads.
  const [itemState, setItemState] = useState({id:"", items:null});
  const [canWriteOff, setCanWriteOff] = useState(false);   // the backend has writeOffItem
  const [writeOff, setWriteOff] = useState(null);          // the item its dialog is open for
  const [costsModal, setCostsModal] = useState(null);   // {mode:"paid"|"adjust", warning}
  const shownShipment = useRef("");
  shownShipment.current = shipment?.shipment_id || "";
  const items = itemState.id===shipment?.shipment_id ? itemState.items : null;
  const putItems = (id, list) => { if(shownShipment.current===id) setItemState({id, items:list}); };
  async function loadItems(id){
    let list=null;
    try{ const r=await apiFetch({action:"getItems",shipment_id:id}); if(r&&r.success===true&&Array.isArray(r.items)){ list=r.items; setCanWriteOff(!!r.write_off); } }catch(e){}
    putItems(id, list);
    return list;
  }
  const inHand = ITEM_STAGES.includes(shipment?.stage);
  useEffect(()=>{ setCostsModal(null); setWriteOff(null); },[shipment?.shipment_id]);
  useEffect(()=>{
    if(shipment&&inHand) loadItems(shipment.shipment_id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[shipment?.shipment_id, inHand]);
  // Returns the response, or null after telling the user what failed.
  async function itemAction(body){
    const id=shipment.shipment_id;
    try{
      const r=await apiPost(body);
      if(r&&r.success){ if(Array.isArray(r.items)) putItems(id, r.items); return r; }
      alert("Item change not saved: "+((r&&r.error)||"no response"));
    }catch(e){ alert("Item change not saved: "+(e.message||e)); }
    return null;
  }
  async function confirmWriteOff(sent){
    const id=shipment.shipment_id;
    let r=null;
    try{ r=await apiPost({action:"writeOffItem", item_id:writeOff.item_id, shipment_id:id, ...sent}); }
    catch(e){ return "Not saved: "+(e.message||e); }
    if(!r||!r.success) return "Not saved: "+((r&&r.error)||"no response");
    _salesCache.rows=null;   // the Sales block below reads the new row
    putItems(id, r.items);
    if((r.clear_bins||[]).includes(id)) onUpdate({...shipment, bin_number:""});
    setWriteOff(null);
    const problem=giftValueProblem(sent, r); if(problem) alert(problem);
    return "";
  }
  // Appraise lines → items. Quiet on failure: without a split the shipment
  // simply counts as one item.
  async function itemsFromAppraisal(id, d){
    if(!d||!Array.isArray(d.items)) return;
    if((await loadItems(id))===null) return;
    try{ const r=await apiPost({action:"upsertItems",shipment_id:id,items:d.items}); if(r&&r.success&&Array.isArray(r.items)) putItems(id, r.items); }
    catch(e){ console.warn("items from appraisal:", e); }
  }
  async function itemsFromNote(logs){
    const s=shipment;
    try{ const {d}=await fetchAppraisal(s, photos, logs); await itemsFromAppraisal(s.shipment_id, d); }
    catch(e){ console.warn("appraise after note:", e); }
  }
  // payment = {purchase_price, payment_method} from step 1. Throws unless the
  // server says it saved, so the item step never runs on an unsaved payment.
  async function savePayment(payment, marking){
    const updates = marking ? {...payment, stage:"pending_leadsonline", paid_at:new Date().toISOString()} : payment;
    const r = await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates});
    if(!r || r.error || r.success===false) throw new Error((r&&r.error)||"the shipment wasn't updated");
    onUpdate({...shipment, ...updates});
  }
  // Payment is saved first and on its own; an item problem never undoes it.
  // items null = backend without Items: the payment is all there is to save.
  async function confirmCosts(rows, payment){
    const mode=costsModal.mode, id=shipment.shipment_id;
    if(payment){
      try{ await savePayment(payment, mode==="paid"); }
      catch(e){ return (mode==="paid"?"Not marked paid: ":"Payment not saved: ")+(e.message||e); }
    }
    let err="";
    if(items){
      try{
        const r=await apiPost({action:"confirmItems",shipment_id:id,items:rows});
        if(r&&r.success) putItems(id, r.items); else err=(r&&r.error)||"no response";
      }catch(e){ err=e.message||String(e); }
    }
    if(err&&mode==="adjust") return "Not saved: "+err;
    setCostsModal(null);
    if(err) alert("Marked paid. The item costs weren't saved ("+err+"). Use Adjust costs on the Items section to set them.");
    return "";
  }

  // PERF PATCH (May 19): attribution is lazy-loaded.
  // Initial load uses getShipmentsLite (no attribution). When this detail pane opens,
  // if the shipment came from the lite endpoint (attribution === null), fetch it now.
  // The fetched attribution gets attached to the shipment object via onUpdate so the
  // list-level state cache it (no refetch on re-open).
  useEffect(()=>{
    if (!shipment) return;
    if (shipment.attribution !== null) return;  // already loaded (object or undefined)
    apiFetch({action:"getShipmentAttribution",shipment_id:shipment.shipment_id})
      .then(attr=>{
        // attr is the attribution object or null. Either way, mark as loaded by setting
        // a non-null value (use the object, or set to a marker if null) so we don't refetch.
        const updated = {...shipment, attribution: attr || {_empty: true}};
        onUpdate(updated, customer);
      })
      .catch(()=>{
        // On error, mark as loaded-with-nothing so we don't loop retrying
        const updated = {...shipment, attribution: {_empty: true}};
        onUpdate(updated, customer);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[shipment?.shipment_id]);

  // Sync localLogs when contactLogs prop changes (different customer selected)
  useEffect(()=>{ setLocalLogs(contactLogs||[]); },[contactLogs]);

  // Fetch photos. Extracted as a callback so InventoryPhotosPanel can trigger a refresh after upload.
  const refetchPhotos = useCallback(()=>{
    if(!shipment) return;
    setPhotosLoading(true);
    apiFetch({action:"getPhotos",shipment_id:shipment.shipment_id})
      .then(res=>{
        let photoList = Array.isArray(res) ? res : [];
        // Also check notes field for photo URLs (newer shipments before Photos tab backfill)
        const notesPhotoMatch = String(shipment.notes||'').match(/photo:\s*(https:\/\/drive\.google\.com\/[^\s|]+)/);
        if (notesPhotoMatch && !photoList.find(p=>p.drive_url===notesPhotoMatch[1])) {
          photoList = [...photoList, {drive_url: notesPhotoMatch[1], source: 'notes'}];
        }
        setPhotos(photoList);
        setPhotosLoading(false);
      })
      .catch(()=>setPhotosLoading(false));
  },[shipment?.shipment_id, shipment?.notes]);

  useEffect(()=>{
    setPhotos([]);
    refetchPhotos();
  },[shipment?.shipment_id, refetchPhotos]);

  if(!shipment){
    return <div style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
      <div style={{fontSize:40,opacity:0.3}}>◈</div>
      <div style={{fontSize:14}}>Select a shipment to view details</div>
    </div>;
  }

  function getActions(){
    switch(shipment.stage){
      case "ready_to_fulfill": return [{label:"→ Outbound Complete",v:"green",stage:"outbound_complete"},{label:"Log Contact",v:"blue",action:"log"}];
      case "outbound_complete": return [{label:"→ Received",v:"green",stage:"received"},{label:"Log Contact",v:"blue",action:"log"}];
      case "received": return [{label:"→ Inspected",v:"green",stage:"inspected"}];
      case "inspected": return [{label:"📤 Generate Offer",v:"orange",stage:"pending_response"}];
      case "pending_response": return [{label:"Log Contact / Follow Up",v:"blue",action:"log"},{label:"✓ Accepted → Pending Payment",v:"green",stage:"pending_payment"},{label:"✗ Declined → Returned",v:"outline",stage:"returned"}];
      case "pending_payment": return [{label:"💵 Mark Paid → Pending LeadsOnline",v:"green",stage:"pending_leadsonline"}];
      case "pending_leadsonline": return [{label:"📋 Push handled in panel below",v:"blue",action:"log"}];
      default: return [];
    }
  }

  async function copyInfoFromPreviousShipment(){
    // Repeat-customer convenience: pull ID + payment info from this customer's
    // most recent OTHER shipment that has it, onto this shipment, so a warm
    // repeat seller (e.g. handled over SMS) doesn't re-enter known details.
    // Stamps a FRESH sworn_statement_at for THIS transaction (per-sale legal
    // attestation — valid because the customer attests on this sale's acceptance).
    const mine=(allShipments||[]).filter(s=>s.customer_id===shipment.customer_id && s.shipment_id!==shipment.shipment_id);
    if(!mine.length){ alert("No other shipments found for this customer to copy from."); return; }
    // Prefer the most recent one that actually has ID data.
    const withId=mine.filter(s=>String(s.id_number||"").trim()||String(s.date_birth||"").trim());
    const pool=withId.length?withId:mine;
    pool.sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0));
    const src=pool[0];
    const fields=["id_type","id_number","id_state","date_birth","payment_method","payment_info"];
    const copied={};
    fields.forEach(f=>{ if(String(src[f]||"").trim()) copied[f]=src[f]; });
    if(!Object.keys(copied).length){ alert("Previous shipment ("+src.shipment_id+") has no ID/payment info to copy."); return; }
    const summary=Object.keys(copied).map(f=>f+": "+copied[f]).join("\n");
    if(!confirm("Copy from "+src.shipment_id+" onto "+shipment.shipment_id+"?\n\n"+summary+"\n\nA fresh sworn-statement timestamp will be stamped for THIS sale. You can still edit any field after.")) return;
    const updates={...copied, sworn_statement_at:new Date().toISOString()};
    try{
      await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates});
      onUpdate({...shipment,...updates});
      alert("✅ Copied ID + payment from "+src.shipment_id+" and stamped a fresh sworn statement. Edit any field if "+(customer?.name||"the customer")+" wants something different this time.");
    }catch(e){ alert("Copy failed: "+e.message); }
  }

  async function generateReturnLabel(){
    if(!customer?.address){ alert("This customer has no address on file — can't create a return label."); return; }
    // Returns vary in size/weight (whatever the customer originally sent), so
    // collect the box dimensions + weight per label. USPS bills on weight + size.
    const dimStr = window.prompt(
      "Box / mailer dimensions in inches (L x W x H)?\n\n"+
      "• Small padded mailer (ring, pendant): try 9x7x1\n"+
      "• Box: e.g. 13x11x6",
      "9x7x1"
    );
    if(dimStr===null) return;
    const m = dimStr.replace(/\s/g,"").match(/^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/i);
    if(!m){ alert("Couldn't read dimensions. Use format L x W x H, e.g. 13x11x6"); return; }
    const length=parseFloat(m[1]), width=parseFloat(m[2]), height=parseFloat(m[3]);

    const wStr = window.prompt(
      "Package weight — include the unit (oz or lb):\n\n"+
      "• Small item in a padded mailer (ring, pendant): enter OUNCES, e.g. 4oz, 6oz, 8oz\n"+
      "• Bigger box: enter POUNDS, e.g. 2lb, 3lb\n\n"+
      "⚠ Round UP a little. Tiny items in ounces ship MUCH cheaper than rounding to 1 lb.",
      "4oz"
    );
    if(wStr===null) return;
    const raw = String(wStr).toLowerCase().trim();
    const num = parseFloat(raw.replace(/[^0-9.]/g,""));
    if(isNaN(num)||num<=0){ alert("Couldn't read weight. Include a number + unit, e.g. 4oz or 2lb"); return; }
    // Detect unit: 'oz' anywhere = ounces; otherwise default to pounds.
    const isOz = /oz/.test(raw) || (!/lb/.test(raw) && num >= 16);  // bare number ≥16 likely meant oz
    let weight_lbs = 0, weight_oz = 0;
    if(isOz){ weight_oz = num; } else { weight_lbs = num; }
    const weightLabel = isOz ? (weight_oz+" oz") : (weight_lbs+" lb");

    if(!confirm("Generate USPS Ground Advantage return label for "+(customer?.name||"the customer")+"?\n\n"+
      "To: "+customer.address+"\n"+
      "Box: "+length+"×"+width+"×"+height+" in · ~"+weightLabel+"\n\n"+
      "Bills postage to us (outbound). Label emailed to you to print; tracking emailed to the customer.")) return;
    try {
      const res = await apiPost({action:"generateReturnLabel", shipment_id:shipment.shipment_id,
        length, width, height, weight_lbs, weight_oz});
      if(res && res.success){
        if(res.tracking_number) onUpdate({...shipment, return_tracking:res.tracking_number});
        // Pop the label open in a new tab so it can be printed immediately —
        // no need to go fetch it from email. (Email still goes out as a backup.)
        if(res.label_url){
          const w = window.open(res.label_url, "_blank");
          if(!w){
            // popup blocked — give a clickable fallback
            alert("✅ "+(res.message||"Return label created")+"\n\nPopup was blocked. The label is also emailed to you. Tracking: "+(res.tracking_number||"—"));
          }
        } else {
          alert("✅ "+(res.message||"Return label created")+"\n\nLabel PDF emailed to you to print.");
        }
      } else {
        alert("⚠ "+((res&&res.message)||(res&&res.error)||"Return label failed"));
      }
    } catch(e){ alert("Return label failed: "+(e&&e.message||e)); }
  }

  async function resendOfferEmail(){
    // Re-send (or send) the self-serve offer email for a shipment that's already
    // at Pending Response. Pre-fills the amount from the stored offer_price.
    if(!customer?.email){ alert("This customer has no email on file."); return; }
    const stored = shipment?.offer_price ? String(shipment.offer_price).replace(/[^0-9.]/g,"") : "";
    const promptAmount = window.prompt(
      "Offer amount to send "+(customer?.name||"customer")+"?\n\nExamples: 300 or $300.00",
      stored
    );
    if(promptAmount===null) return;
    let offerAmount="";
    if(promptAmount.trim()){
      const n=parseFloat(String(promptAmount).replace(/[^0-9.]/g,""));
      if(isNaN(n)||n<=0){ alert("Couldn't parse that as a dollar amount. Try '300' or '300.00'."); return; }
      offerAmount="$"+n.toFixed(2);
    }
    const promptDesc=window.prompt(
      "Short description shown under the offer (optional).",
      shipment?.offer_description || (shipment?.item?("for "+shipment.item):"")
    );
    if(promptDesc===null) return;
    const offerDescription=promptDesc.trim();
    if(!confirm("Send offer email to:\n\n"+customer?.name+" <"+customer?.email+">\n\n"+(offerAmount?("Offer: "+offerAmount+"\n"):"(no amount)\n")+(offerDescription?("Description: "+offerDescription):"")+"\n\nThey'll get the acceptance link.")) return;
    try{
      const res=await apiPost({
        action:"generateSelfServeToken",
        shipment_id:shipment.shipment_id,
        customer_id:shipment.customer_id,
        offer_amount:offerAmount,
        offer_description:offerDescription,
        send_email:true
      });
      if(res&&res.success){
        // keep offer_price/description on the shipment in sync with what was sent
        if(offerAmount){
          apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates:{offer_price:offerAmount,offer_description:offerDescription}}).then(()=>onUpdate({...shipment,offer_price:offerAmount,offer_description:offerDescription})).catch(()=>{});
        }
        alert(res.email_sent?("✅ Offer email sent to "+customer.email+" (BCC to you)."):("⚠ Saved but email not sent. Link: "+(res.url||"(none)")));
      } else {
        alert("⚠ Send failed: "+((res&&res.error)||"unknown"));
      }
    }catch(e){ alert("Send failed: "+e.message); }
  }

  async function quickStage(stage){
    try {
      // Fulfill: moving ready_to_fulfill → outbound_complete generates the label first.
      // SEP 14: routed by carrier — usps → Shippo USPS; fedex (incl. legacy 'label')
      // → Shippo FedEx Ground pay-on-use (_buyShippoLabel, no EasyPost fallback); kit →
      // the plain stage change below. A blank or unrecognized type is refused
      // rather than guessed as USPS (AUG 17 had defaulted blank to USPS; before
      // that it silently advanced with no label — both are wrong).
      const _st = normalizeShipType(shipment.shipping_type);
      if(stage==="outbound_complete" && shipment.stage==="ready_to_fulfill" && _st!=="usps" && _st!=="fedex" && _st!=="kit") {
        alert("Can't fulfill: shipping type is " + (shipment.shipping_type ? "\"" + shipment.shipping_type + "\" (not recognized)" : "not set") + ".\n\nEdit the shipment and choose USPS, FedEx or Kit first.");
        return;
      }
      if(stage==="outbound_complete" && shipment.stage==="ready_to_fulfill" && (_st==="usps" || _st==="fedex")) {
        if(!customer?.address || !customer?.email) {
          alert("Cannot generate label: customer is missing address or email.");
          return;
        }
        const carrier = _st==="fedex" ? "FedEx" : "USPS";
        const confirmed = window.confirm("Generate and email " + carrier + " label to " + (customer?.name||"customer") + " at " + customer?.email + "?");
        if(!confirmed) return;
        try {
          const labelResult = await apiPost({
            action: "generateUSPSLabel",
            shipment_id: shipment.shipment_id,
            customer_id: shipment.customer_id,
            shipping_type: _st,
            address: customer.address,
            name: customer.name||"",
            email: customer.email,
            phone: customer.phone||"",
            item: shipment.item||""
          });
          if(!labelResult.success) {
            alert("Label generation failed: " + (labelResult.error||"unknown error"));
            return;
          }
          // outbound_tracking is the customer→us leg (legacy field name);
          // return_tracking is us→customer. Writing the wrong one here meant the
          // resend-label button — which keys off outbound_tracking — didn't
          // appear until a refresh pulled the correct field from the server.
          onUpdate({...shipment, stage:"outbound_complete", outbound_tracking: labelResult.tracking});
          return;
        } catch(e) {
          alert("Label generation error: " + e.message);
          return;
        }
      }
      // GATE: Inspected → Pending Response requires an offer price.
      // Instead of blocking, open a prompt to capture offer price + description
      // right here (set the price AS you make the offer). The modal completes
      // the transition once saved.
      if (stage === "pending_response" && shipment.stage === "inspected") {
        if (!shipment.offer_price && shipment.offer_price !== 0) {
          setShowOfferPrompt(true);
          return;
        }
      }
      // STAMP: Pending Payment → Pending LeadsOnline records when payment was sent.
      if (stage === "pending_leadsonline" && shipment.stage === "pending_payment") {
        // Dec 29: amount + method first, then (with items on file) the split.
        if (!items) await loadItems(shipment.shipment_id);
        setCostsModal({mode:"paid", warning:""});
        return;
      }
      // AUG 17: last line of defence. If anything ever reaches here with
      // outbound_complete on a shipment that should have had a label, stop —
      // don't repeat the silent-advance failure in a new form.
      if (stage === "outbound_complete" && normalizeShipType(shipment.shipping_type) !== "kit"
          && !shipment.outbound_tracking) {
        alert("Not moving to Outbound: no tracking number on this shipment.\n\n"
            + "A label was never generated, so the customer has nothing to ship with. "
            + "Generate the label from Fulfill, or set shipping type to \"kit\" if you're mailing a kit by hand.");
        return;
      }
      await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates:{stage}}); onUpdate({...shipment,stage});
      // MAY 27 PATCH: post-transition nudges. Fire AFTER the update succeeds
      // so the prompt only shows for real transitions, not error states.
      if (stage === "received") setShowReceivedPhotoPrompt(true);
      if (stage === "inspected") setShowInspectedNotesPrompt(true);
    }
    catch(e){
      console.error("Stage change failed:", stage, e);
      alert("Stage change to '"+(SL[stage]||stage)+"' failed:\n\n"+(e&&e.message||String(e))+"\n\nThe shipment was NOT moved. You can try again.");
    }
  }

  function Field({label,value,mono,copy}){
    if(!value) return null;
    return <div>
      <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:2}}>{label}</div>
      <div
        style={{fontSize:13,color:G.text,fontFamily:mono?"monospace":"inherit",wordBreak:"break-all",cursor:copy?"pointer":"inherit",userSelect:copy?"all":"inherit"}}
        title={copy?"Click to copy":undefined}
        onClick={copy?(()=>{navigator.clipboard?.writeText(String(value));}):undefined}
      >{value}</div>
    </div>;
  }

  // ── Parse legacy `notes` field into categorized chunks ──────────
  // Patterns observed:
  //   New format (multi-item): each item on its own line as:
  //     "Item Name ($X – $Y) — rationale text..."
  //   Legacy (single-item): "Based on X... | photo: https://..."
  //   Legacy (multi-item):  "Additional items: [2] Item - $X | [3] Item - $Y"
  //   Prefixed:             "Customer note: xyz"
  //   Bare:                 "made offer $15 via email"
  function parseLegacyNotes(raw){
    if(!raw) return {items:[], aiRationale:'', photos:[], agent:[], customerMsg:''};
    const out = {items:[], aiRationale:'', photos:[], agent:[], customerMsg:''};

    // Pull out photo URLs first (match either " | photo: URL" or bare "photo: URL")
    const photoRegex = /(?:\|\s*)?photo:\s*(https?:\/\/[^\s|]+)/gi;
    let cleaned = raw;
    let m;
    while((m = photoRegex.exec(raw)) !== null){ out.photos.push(m[1]); }
    cleaned = cleaned.replace(photoRegex, '').trim();

    // Pattern A: multi-line with "Item Name ($X – $Y) — rationale"
    // Each line is a self-contained item. Split on newlines first.
    const lines = cleaned.split(/\n+/).map(l => l.trim()).filter(Boolean);
    let matchedNewStyle = 0;
    // MAY 21 PATCH: helper to clean leading "+ " from item names. Appended items
    // in notes are stored as "+ Name ($X)..." and the regex's greedy .+? captures
    // the "+ " prefix. Strip it so names compare cleanly against the top-level item.
    const cleanItemName = n => String(n || '').replace(/^\s*\+\s*/, '').trim();
    for(const line of lines){
      // "Name ($low – $high) — rationale"
      const mm = line.match(/^(.+?)\s*\(\s*(\$[\d,]+(?:\s*[–\-]\s*\$[\d,]+)?)\s*\)\s*[—\-–]\s*(.+)$/);
      if(mm){
        out.items.push({name: cleanItemName(mm[1]), price: mm[2].trim(), rationale: mm[3].trim()});
        matchedNewStyle++;
        continue;
      }
      // Fallback: "Name ($X)" with no rationale
      const mm2 = line.match(/^(.+?)\s*\(\s*(\$[\d,]+(?:\s*[–\-]\s*\$[\d,]+)?)\s*\)\s*$/);
      if(mm2){
        out.items.push({name: cleanItemName(mm2[1]), price: mm2[2].trim(), rationale: ''});
        matchedNewStyle++;
        continue;
      }
    }

    // If we didn't match any new-style, try legacy patterns by splitting on " | "
    if(matchedNewStyle === 0){
      const segments = cleaned.split(/\s\|\s/).map(s=>s.trim()).filter(Boolean);
      for(const seg of segments){
        // "+ Item Name ($X)"
        if(seg.startsWith('+')){
          const plusMatch = seg.replace(/^\+\s*/,'').match(/^(.+?)\s*\(\$?([\d,\s–\-$]+)\)\s*(\[.*?\])?$/);
          if(plusMatch){
            out.items.push({name:plusMatch[1].trim(), price:'$'+plusMatch[2].trim(), rationale:'', meta:plusMatch[3]||''});
          } else {
            out.items.push({name:seg.replace(/^\+\s*/,''), price:'', rationale:''});
          }
          continue;
        }
        // "Additional items: [N] Name - $X" or just "[N] Name - $X"
        const addItemMatch = seg.match(/^(?:Additional items:\s*)?\[(\d+)\]\s*(.+?)\s*-\s*(\$[\d,\s–\-$]+)\s*$/);
        if(addItemMatch){
          out.items.push({name:addItemMatch[2].trim(), price:addItemMatch[3].trim(), rationale:'', meta:'#'+addItemMatch[1]});
          continue;
        }
        // "Customer note: xyz"
        if(/^customer note:/i.test(seg)){
          out.customerMsg = (out.customerMsg?out.customerMsg+' ':'') + seg.replace(/^customer note:\s*/i,'');
          continue;
        }
        // AI rationale heuristic: starts with "Based on" or has telltale phrases
        if(/^based on\b|final offer|secondary market|in-person (verification|authentication)/i.test(seg)){
          out.aiRationale = (out.aiRationale?out.aiRationale+' ':'') + seg;
          continue;
        }
        // Unknown → treat as agent note
        out.agent.push(seg);
      }
    }
    return out;
  }

  function NotesBox({title, color, bg, children, collapsible=false, defaultOpen=true}){
    const [open, setOpen] = useState(defaultOpen);
    return <div style={{background:bg||"#fff",border:`1px solid ${color}33`,borderRadius:8,padding:"10px 12px",marginTop:8}}>
      <div onClick={collapsible ? () => setOpen(v=>!v) : undefined}
           style={{fontSize:10,fontWeight:700,color:color,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:open?6:0,
                   cursor:collapsible?"pointer":"default",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
        <span>{title}</span>
        {collapsible && <span style={{fontSize:10,color:color,opacity:0.6}}>{open?"▾":"▸"}</span>}
      </div>
      {open && <div style={{fontSize:13,color:G.text,lineHeight:1.5}}>{children}</div>}
    </div>;
  }

  function NotesPanel({shipment}){
    const legacy = parseLegacyNotes(shipment.notes);

    // Structured sources with legacy fallback
    const agentNotes = shipment.agent_notes || (legacy.agent.length ? legacy.agent.join(' · ') : '');
    const customerMsg = shipment.customer_message || shipment.customer_edits_text || legacy.customerMsg;
    let customerEdits = shipment.customer_edits;
    if(!customerEdits && shipment.user_edits){ customerEdits = shipment.user_edits; }
    // MAY 20 PATCH: When manifest comes from legacy notes parsing, the top-level
    // `item` field (first item from the original lead) is missing — only appended
    // items in `notes` get parsed. Prepend the top-level item so all items show.
    //
    // Tina Merrick (SHP-680) example:
    //   item column: "14K Yellow Gold Openwork Band Ring" ($180-$360)   ← was missing from manifest
    //   notes:       "+ 14K Yellow Gold Ring with Decorative Design ($480-$770)"  ← only this showed
    let items = shipment.item_manifest || legacy.items;
    if (!shipment.item_manifest && shipment.item && items && items.length > 0) {
      // Only prepend if the top-level item isn't already in the parsed list (dedup by name)
      const itemName = String(shipment.item).trim();
      const itemTokens = itemName.split(/\s*\+\s*/).map(t => t.trim().toLowerCase()).filter(Boolean);
      const parsedNames = new Set(items.map(it => String(it.name || '').toLowerCase().trim()));
      // Build the top-level item entry from the shipment row
      const topItems = itemTokens
        .filter(t => !parsedNames.has(t))
        .map(t => ({
          name: t.replace(/\b\w/g, c => c.toUpperCase()),  // re-capitalize first letters
          price: shipment.estimate || '',
          rationale: shipment.ai_rationale || ''
        }));
      if (topItems.length) items = [...topItems, ...items];
    } else if (!shipment.item_manifest && shipment.item && (!items || items.length === 0)) {
      // No appended items at all — just show the single top-level item
      items = [{
        name: shipment.item,
        price: shipment.estimate || '',
        rationale: shipment.ai_rationale || ''
      }];
    }
    // Use legacy aiRationale only if there's a single item (or no items) — otherwise per-item rationales live in the manifest
    const standaloneAiRationale = (!items || items.length <= 1) ? (shipment.ai_rationale || legacy.aiRationale) : '';
    const aiEstimate = shipment.ai_estimate_raw;

    const hasAttribution = !!(shipment.attribution && !shipment.attribution._empty && (
      shipment.attribution.utm_source || shipment.attribution.utm_campaign ||
      shipment.attribution.variant || shipment.attribution.fbclid ||
      shipment.attribution.gclid || shipment.attribution.lead_source));
    const hasAnything = agentNotes || customerMsg || customerEdits || (items && items.length) || standaloneAiRationale || aiEstimate || legacy.photos.length || hasAttribution;
    if(!hasAnything) return null;

    return <div style={{marginTop:4}}>
      <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:2}}>Notes & Details</div>

      {/* 0. Attribution — where this lead came from. Essentials visible, full collapsed. */}
      {shipment.attribution && (() => {
        const a = shipment.attribution;
        const hasAny = a.utm_source || a.utm_campaign || a.variant || a.fbclid || a.gclid || a.lead_source;
        if (!hasAny) return null;

        // Channel: synthesize a friendly label
        const channel = a.fbclid ? "Facebook" :
                        a.gclid ? "Google" :
                        a.utm_source ? a.utm_source :
                        "Direct";

        return <NotesBox title="🎯 Attribution" color={G.green} bg="#EFF8F0" collapsible defaultOpen={true}>
          {/* Essentials */}
          <div style={{display:"flex",flexDirection:"column",gap:3,fontSize:12}}>
            <div><span style={{color:G.muted,marginRight:6}}>CHANNEL:</span><b>{channel}</b></div>
            {a.utm_campaign && <div><span style={{color:G.muted,marginRight:6}}>CAMPAIGN:</span><span style={{fontFamily:"monospace"}}>{a.utm_campaign}</span></div>}
            {a.variant && <div><span style={{color:G.muted,marginRight:6}}>VARIANT:</span><b>{a.variant}</b></div>}
          </div>

          {/* Full details — collapsed by default */}
          <details style={{marginTop:8}}>
            <summary style={{fontSize:11,color:G.muted,cursor:"pointer",userSelect:"none"}}>
              Full attribution details
            </summary>
            <div style={{display:"grid",gridTemplateColumns:"auto 1fr",gap:"3px 10px",fontSize:11,marginTop:6,paddingLeft:8,borderLeft:`2px solid ${G.green}33`}}>
              {a.utm_source   && <><span style={{color:G.muted}}>utm_source:</span><span style={{fontFamily:"monospace"}}>{a.utm_source}</span></>}
              {a.utm_medium   && <><span style={{color:G.muted}}>utm_medium:</span><span style={{fontFamily:"monospace"}}>{a.utm_medium}</span></>}
              {a.utm_campaign && <><span style={{color:G.muted}}>utm_campaign:</span><span style={{fontFamily:"monospace"}}>{a.utm_campaign}</span></>}
              {a.utm_content  && <><span style={{color:G.muted}}>utm_content:</span><span style={{fontFamily:"monospace"}}>{a.utm_content}</span></>}
              {a.fbclid       && <><span style={{color:G.muted}}>fbclid:</span><span style={{fontFamily:"monospace",wordBreak:"break-all"}}>{a.fbclid.length>20?a.fbclid.slice(0,20)+"…":a.fbclid}</span></>}
              {a.gclid        && <><span style={{color:G.muted}}>gclid:</span><span style={{fontFamily:"monospace",wordBreak:"break-all"}}>{a.gclid.length>20?a.gclid.slice(0,20)+"…":a.gclid}</span></>}
              {a.variant      && <><span style={{color:G.muted}}>variant:</span><span style={{fontFamily:"monospace"}}>{a.variant}</span></>}
              {a.lead_source  && <><span style={{color:G.muted}}>lead_source:</span><span style={{fontFamily:"monospace"}}>{a.lead_source}</span></>}
              {a.first_visit  && <><span style={{color:G.muted}}>first_visit:</span><span style={{fontFamily:"monospace"}}>{new Date(a.first_visit).toLocaleString()}</span></>}
              {a.session_id   && <><span style={{color:G.muted}}>session_id:</span><span style={{fontFamily:"monospace",wordBreak:"break-all"}}>{a.session_id.length>20?a.session_id.slice(0,20)+"…":a.session_id}</span></>}
            </div>
          </details>
        </NotesBox>;
      })()}

      {/* 1. Agent Notes — most important, human-written */}
      {agentNotes && <NotesBox title="👤 Agent Notes" color={G.purple} bg="#F8F5FF">
        <div style={{whiteSpace:"pre-wrap"}}>{agentNotes}</div>
      </NotesBox>}

      {/* 2. Customer Message — what they said */}
      {customerMsg && <NotesBox title="💬 Customer Message" color="#A07020" bg="#FFF8EC">
        <div style={{whiteSpace:"pre-wrap"}}>{customerMsg}</div>
      </NotesBox>}

      {/* 3. Customer Edits — what they corrected */}
      {customerEdits && <NotesBox title="✏️ Customer Edits" color={G.blue} bg="#EEF4FF">
        {(() => {
          const edits = String(customerEdits).split(/[;|]/).map(s=>s.trim()).filter(Boolean);
          return <div style={{display:"flex",flexDirection:"column",gap:4}}>
            {edits.map((e,i)=>{
              const mm = e.match(/^(.+?):\s*(.+?)\s*->\s*(.+)$/);
              if(mm) return <div key={i} style={{fontSize:12}}>
                <span style={{fontWeight:600,color:G.muted}}>{mm[1]}:</span>
                <span style={{textDecoration:"line-through",color:G.muted,marginLeft:6}}>{mm[2]}</span>
                <span style={{color:G.blue,fontWeight:600,marginLeft:6}}>→ {mm[3]}</span>
              </div>;
              if(/^free-text:/i.test(e)) return <div key={i} style={{fontSize:12,fontStyle:"italic"}}>"{e.replace(/^free-text:\s*/i,'')}"</div>;
              return <div key={i} style={{fontSize:12}}>{e}</div>;
            })}
          </div>;
        })()}
      </NotesBox>}

      {/* 4. Item Manifest with per-item rationales (numbered) */}
      {items && items.length > 0 && <NotesBox title={`📦 Item Manifest (${items.length})`} color={G.teal} bg="#EDF7F6">
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          {/* JUN 3: mismatch flag. Customers often send more items than were
              captured at intake; extras exist only as photos with no manifest
              line — and the un-manifested item is frequently the valuable one
              (e.g. a gold chain alongside a worthless lab diamond). Since all
              customer comms read from the manifest, an unlisted item is never
              referenced. Flag when non-ID photo count exceeds manifest count so
              you inspect before fulfilling. Over-prompting (multiple angles of
              one item) is harmless; missing an item is not. */}
          {(() => {
            // Sep 14: dedupe identical uploads (same file twice) and treat up to
            // 2 photos per item as "angles" (grey note), more than that as a real
            // mismatch (orange). Two shots of one watch was tripping the alarm.
            const seen = new Set();
            const itemPhotoCount = (photos || []).filter(p => {
              const src = String(p.source || "").toLowerCase();
              if (src === "id" || src === "customerid" || src === "id_photo") return false;
              const key = String(p.url || p.file_id || p.drive_url || "").replace(/[?#].*$/, "").split("/").pop() || String(p.url || "");
              if (key && seen.has(key)) return false;
              if (key) seen.add(key);
              return true;
            }).length;
            const nItems = Math.max(items.length, 1);
            const strong = itemPhotoCount > nItems * 2;
            if (itemPhotoCount > items.length) {
              return (
                <div style={{
                  background: strong ? "#FFF8EC" : "#F7F5F0", border:`1px solid ${strong ? G.orange+"55" : G.border}`, borderRadius:6,
                  padding:"8px 10px", fontSize:11.5, color: strong ? G.text : G.muted, lineHeight:1.45
                }}>
                  <strong style={{color: strong ? G.orange : G.muted}}>{strong ? "⚠ " : ""}{itemPhotoCount} photos · {items.length} manifest item{items.length===1?"":"s"}.</strong>{" "}
                  {strong
                    ? "Customer may have sent items not on the manifest. Check the photos — any unlisted item won't be referenced in their offer/payment messages."
                    : "Likely multiple angles of the same piece — skim the photos to confirm nothing's unlisted."}
                </div>
              );
            }
            return null;
          })()}
          {items.map((it,i)=>(
            <div key={i} style={{paddingBottom:i<items.length-1?10:0,borderBottom:i<items.length-1?`1px solid ${G.teal}22`:"none"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8}}>
                <div style={{flex:1,minWidth:0}}>
                  <span style={{display:"inline-block",background:G.teal,color:"#fff",borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,marginRight:6,verticalAlign:"middle"}}>#{i+1}</span>
                  <span style={{fontSize:13,color:G.text,fontWeight:600}}>{it.name}</span>
                </div>
                {it.price && <span style={{fontSize:13,fontWeight:700,color:G.gold,whiteSpace:"nowrap"}}>{it.price}</span>}
              </div>
              {it.rationale && <div style={{fontSize:11,color:G.muted,marginTop:4,marginLeft:24,fontStyle:"italic",lineHeight:1.5}}>{it.rationale}</div>}
            </div>
          ))}
        </div>
      </NotesBox>}

      {/* 5. Standalone AI Rationale (only if single-item shipment) — collapsed by default */}
      {standaloneAiRationale && <NotesBox title="🤖 AI Rationale" color={G.muted} bg={G.bg} collapsible defaultOpen={false}>
        <div style={{fontStyle:"italic",fontSize:12}}>{standaloneAiRationale}</div>
      </NotesBox>}

      {/* 6. AI Original Estimate — collapsed by default */}
      {aiEstimate && aiEstimate !== shipment.estimate && <NotesBox title="🤖 AI Original Estimate" color={G.muted} bg={G.bg} collapsible defaultOpen={false}>
        <div style={{fontSize:12,fontFamily:"monospace",whiteSpace:"pre-wrap"}}>{aiEstimate}</div>
      </NotesBox>}

      {/* 7. Legacy Photo URLs — collapsed since main Photos panel below already shows them */}
      {legacy.photos.length > 0 && <NotesBox title={`📷 Legacy Photo Link${legacy.photos.length>1?'s':''}`} color={G.muted} bg={G.bg} collapsible defaultOpen={false}>
        <div style={{display:"flex",flexDirection:"column",gap:4}}>
          {legacy.photos.map((url,i)=>(
            <a key={i} href={url} target="_blank" rel="noopener noreferrer" style={{fontSize:11,color:G.blue,wordBreak:"break-all",textDecoration:"none"}}>{url}</a>
          ))}
        </div>
      </NotesBox>}
    </div>;
  }

  const actions=getActions();

  return <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden"}}>
    {/* MAY 27: post-stage-transition workflow nudges */}
    {showReceivedPhotoPrompt && (
      <ReceivedPhotoPromptModal
        shipment={shipment}
        onPhotoAdded={()=>{ setShowReceivedPhotoPrompt(false); refetchPhotos(); setShowBinNumberPrompt(true); }}
        onSkip={()=>{ setShowReceivedPhotoPrompt(false); setShowBinNumberPrompt(true); }}
      />
    )}
    {showBinNumberPrompt && (
      <BinNumberPromptModal
        shipment={shipment}
        onSaved={(binNumber)=>{
          setShowBinNumberPrompt(false);
          onUpdate({...shipment, bin_number: binNumber});
        }}
        onSkip={()=>setShowBinNumberPrompt(false)}
      />
    )}
    {showInspectedNotesPrompt && (
      <InspectedNotesPromptModal
        shipment={shipment}
        onSaved={(newLog)=>{
          setShowInspectedNotesPrompt(false);
          if (newLog) setLocalLogs(prev=>[newLog,...prev]);
          // The appraisal prompt runs Suggest, which fills the items itself.
          if (appraisedBlank(shipment)) setShowAppraisedPrompt(true);
          else if (newLog) itemsFromNote([...localLogs,newLog]);
        }}
        onSkip={()=>setShowInspectedNotesPrompt(false)}
      />
    )}
    {showAppraisedPrompt && (
      <AppraisedValuePromptModal
        shipment={shipment}
        photos={photos}
        logs={localLogs}
        onSuggested={d=>itemsFromAppraisal(shipment.shipment_id, d)}
        onSaved={(value)=>{
          setShowAppraisedPrompt(false);
          onUpdate({...shipment, appraised_value: String(value)});
        }}
        onSkip={()=>setShowAppraisedPrompt(false)}
      />
    )}
    {costsModal && (
      <ItemCostsModal key={costsModal.mode+liveItems(items).map(x=>x.item_id).join()} shipment={shipment} items={items||[]} mode={costsModal.mode} warning={costsModal.warning}
        onConfirm={confirmCosts} onClose={()=>setCostsModal(null)}/>
    )}
    {writeOff && <WriteOffModal name={writeOff.description} cost={writeOff.cost} est={writeOff.est_value} linked hold={shipmentHoldUntil(shipment)}
      onConfirm={confirmWriteOff} onClose={()=>setWriteOff(null)}/>}
    {showOfferPrompt && (
      <OfferPromptModal
        shipment={shipment}
        customer={customer}
        onSaved={async (offerPrice, offerDesc)=>{
          setShowOfferPrompt(false);
          try {
            // 1) Persist the offer on the shipment + advance the stage.
            const updates={ stage:"pending_response", offer_price: offerPrice, offer_description: offerDesc };
            await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates});
            clearDraft(draftKey(shipment.shipment_id,"offer"));
            // 2) ACTUALLY SEND THE OFFER: create a self-serve token + email the
            //    customer the acceptance link. Without this, the stage moves to
            //    "pending response" but the customer never hears about the offer.
            const res=await apiPost({
              action:"generateSelfServeToken",
              shipment_id:shipment.shipment_id,
              customer_id:shipment.customer_id,
              offer_amount:offerPrice,
              offer_description:offerDesc
            });
            onUpdate({...shipment, ...updates});
            if (res && res.success) {
              alert(res.email_sent
                ? "✅ Offer sent — acceptance email delivered to "+(customer?.email||"customer")+"."
                : "⚠ Offer saved, but no email was sent (customer has no email on file). Acceptance link: "+(res.url||"(none)"));
            } else {
              alert("⚠ Offer saved + stage advanced, but sending the acceptance email FAILED: "+((res&&res.error)||"unknown")+"\n\nThe customer was NOT notified.");
            }
          } catch(e) {
            alert("Failed to send offer: "+e.message+"\n\nThe customer may not have been notified — check the shipment.");
          }
        }}
        onCancel={()=>setShowOfferPrompt(false)}
      />
    )}
    {/* MAY 31: Self-serve form submission banner. Visible after customer
        completes the verification form, until shipment is marked purchased. */}
    {shipment?.self_serve_submitted_at && !["pending_payment","pending_leadsonline","complete","returned","purchased"].includes(shipment?.stage) && (
      <div style={{padding:"12px 20px",background:"#E8F5E9",borderBottom:`2px solid #2E7D32`,display:"flex",alignItems:"center",gap:10,fontSize:13}}>
        <span style={{fontSize:18}}>✅</span>
        <span style={{color:G.text,flex:1}}>
          <strong>Self-serve form submitted</strong>
          {shipment.self_serve_submitted_at ? ` · ${new Date(shipment.self_serve_submitted_at).toLocaleString()}` : ""}
          {" · "}Payment + ID + statement on file. Ready to push to LeadsOnline and send payment.
        </span>
      </div>
    )}
    {/* MAY 27: Push-to-LeadsOnline nudge banner. Visible only when shipment is
        purchased and not yet submitted. Quick path to the existing button below. */}
    {shipment?.stage === "pending_leadsonline" && !shipment?.leadsonline_submitted_at && (
      <div style={{padding:"10px 20px",background:"#FFF4E0",borderBottom:`1px solid ${G.gold}33`,display:"flex",alignItems:"center",gap:10,fontSize:13}}>
        <span style={{fontSize:18}}>📤</span>
        <span style={{color:G.text,flex:1}}><strong>Reminder:</strong> push this transaction to LeadsOnline for FL 538 compliance.</span>
        <span style={{color:G.muted,fontSize:11}}>(button in right panel)</span>
      </div>
    )}
    {/* Header */}
    <div style={{padding:"16px 20px",borderBottom:`1px solid ${G.border}`,background:"#fff"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
        <div style={{display:"flex",gap:12,alignItems:"center"}}>
          <Avatar name={customer?.name} size={44}/>
          <div>
            <div style={{fontWeight:700,fontSize:17,color:G.text}}>{customer?.name||"(no name)"}</div>
            <div style={{fontSize:12,color:G.muted,marginTop:1}}>{customer?.email}</div>
            {customer?.customer_id&&<span
              onClick={()=>{navigator.clipboard&&navigator.clipboard.writeText(customer.customer_id);}}
              title="Click to copy customer ID"
              style={{display:"inline-block",marginTop:5,fontFamily:"monospace",fontSize:11,fontWeight:700,color:G.gold,background:"#FFF8EE",border:`1px solid ${G.gold}55`,borderRadius:5,padding:"2px 8px",cursor:"pointer",letterSpacing:"0.02em"}}
            >{customer.customer_id} ⧉</span>}
          </div>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",justifyContent:"flex-end"}}>
          {customer?.phone&&<><a href={`tel:${customer.phone}`} style={{textDecoration:"none"}}><Btn v="green" small>📞 Call</Btn></a><a href={smsHref(customer.phone)} style={{textDecoration:"none"}}><Btn v="blue" small>💬 Text</Btn></a></>}
          {customer?.email&&<a href={emailHref(customer.email)} target="_blank" rel="noopener noreferrer" style={{textDecoration:"none"}}><Btn v="ghost" small>✉ Email</Btn></a>}
          <Btn v={shipment?.is_urgent==="true"||shipment?.is_urgent===true?"red":"outline"} small onClick={async()=>{const nv=shipment?.is_urgent==="true"||shipment?.is_urgent===true?"false":"true";await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates:{is_urgent:nv}});onUpdate({...shipment,is_urgent:nv});}}>{shipment?.is_urgent==="true"||shipment?.is_urgent===true?"🚨 Urgent":"⚐ Mark Urgent"}</Btn>
          {shipment?.stage==="ready_to_fulfill"&&(()=>{const deferred=!!String(shipment?.deferred_at||"").trim();return <Btn v={deferred?"gold":"ghost"} small onClick={async()=>{const nv=deferred?"":new Date().toISOString();await apiPost({action:"updateShipment",shipment_id:shipment.shipment_id,updates:{deferred_at:nv}});onUpdate({...shipment,deferred_at:nv});}}>{deferred?"↩ Un-defer":"💤 Defer"}</Btn>;})()}
          <Btn v="ghost" small onClick={onClose}>✕</Btn>
        </div>
      </div>
      <div style={{display:"flex",gap:8,marginTop:12,flexWrap:"wrap",alignItems:"center"}}>
        <Badge stage={shipment.stage}/>
        <Btn v="ghost" small onClick={()=>setModal("stage")}>Change Stage ↓</Btn>
        {actions.map((a,i)=><Btn key={i} v={a.v} small onClick={()=>a.stage?quickStage(a.stage):setModal(a.action)}>{a.label}</Btn>)}
        {shipment.stage==="pending_response"&&<Btn v="orange" small onClick={resendOfferEmail}>📧 Resend offer email</Btn>}
        <Btn v="ghost" small onClick={generateReturnLabel}>📦 Return label</Btn>
        <Btn v="ghost" small onClick={()=>openAddressLabel(customer)}>🏷 Address label</Btn>
        <div style={{marginLeft:"auto",display:"flex",gap:8}}>
          {/* SEP 14: thumbs-down on a triage fulfillment → auto:triage-override Contact Log row (weekly review) */}
          {(()=>{
            const sid=shipment?.shipment_id;
            if(!(localLogs||[]).some(l=>l.kind==="auto:triage"&&l.shipment_id===sid)) return null;
            const overridden=(localLogs||[]).some(l=>l.kind==="auto:triage-override"&&l.shipment_id===sid);
            return <Btn v={overridden?"ghost":"danger"} small disabled={overridden} onClick={async()=>{
              if(!confirm("Mark this triage fulfillment as \"shouldn't have fulfilled\"?\n\nThis only adds a Contact Log row for the weekly triage review — nothing is sent or changed.")) return;
              const row={customer_id:shipment.customer_id,shipment_id:sid,type:"note",direction:"",source:"crm",kind:"auto:triage-override",notes:"Shouldn't have fulfilled (triage override)"};
              try{
                const r=await apiPost({action:"addContactLog",data:row});
                if(r&&r.success===false){ alert("Save failed: "+(r.error||"unknown")); return; }
                setLocalLogs(p=>[...p,{...row,log_id:typeof r==="string"?r:"",timestamp:new Date().toISOString()}]);
              }catch(e){ alert("Save failed: "+(e.message||e)); }
            }}>{overridden?"👎 Override logged":"👎 Shouldn't have fulfilled"}</Btn>;
          })()}
          <Btn v="ghost" small onClick={()=>setModal("log")}>+ Log</Btn>
          <Btn v="purple" small onClick={()=>setModal("addShipment")}>+ Shipment</Btn>
          <Btn v="gold" small onClick={()=>setModal("edit")}>Edit</Btn>
        </div>
      </div>
    </div>

    {/* Body */}
    <div style={{flex:1,overflow:"auto",padding:20}}>
      {(()=>{
        const autos=(localLogs||[]).filter(l=>l.source==="auto"&&l.timestamp);
        if(!autos.length) return null;
        const last=autos.reduce((a,b)=>new Date(b.timestamp)>new Date(a.timestamp)?b:a);
        return <div style={{fontSize:12,color:G.muted,marginBottom:12}}>Last automated touch: <span style={{color:G.text,fontWeight:600}}>{last.kind||last.type}</span> · {fmtDateTime(last.timestamp)}</div>;
      })()}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:20}}>
        <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:12}}>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",display:"flex",alignItems:"center",gap:8}}><span>Shipment · <span style={{cursor:"pointer",userSelect:"all"}} title="Click to copy" onClick={()=>{navigator.clipboard?.writeText(shipment.shipment_id);}}>{shipment.shipment_id}</span></span><RiskChip shipment={shipment} size={11}/></div>
          {aiRiskLevel(shipment)&&<div style={{fontSize:12,lineHeight:1.45,color:G.text,background:(aiRiskLevel(shipment)==="high"?G.red:AMBER)+"0D",border:`1px solid ${(aiRiskLevel(shipment)==="high"?G.red:AMBER)}33`,borderRadius:6,padding:"6px 10px"}}>
            <div style={{fontWeight:700,color:aiRiskLevel(shipment)==="high"?G.red:AMBER}}>Estimator risk: {aiRiskLevel(shipment)}</div>
            {String(shipment.ai_risk_flags||"").trim()&&<div style={{color:G.muted}}>Flags: {shipment.ai_risk_flags}</div>}
            {String(shipment.ai_risk_notes||"").trim()&&<div>{shipment.ai_risk_notes}</div>}
          </div>}
          <Field label="Item" value={shipment.item}/>
          <Field label="Estimate" value={shipment.estimate}/>
          {["inspected","pending_response","pending_payment","pending_leadsonline","complete","returned","purchased","offer_made"].includes(shipment.stage)&&<div style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:G.text}}>
            <span>Appraised value: {appraisedBlank(shipment) ? <span style={{color:G.muted}}>— not set</span> : <strong>{fmt$(shipment.appraised_value)}</strong>}</span>
            <button onClick={()=>setShowAppraisedPrompt(true)} title="Edit appraised value" style={{background:"none",border:`1px solid ${G.border}`,borderRadius:6,padding:"2px 8px",fontSize:13,color:G.gold,cursor:"pointer"}}>✎</button>
            {(()=>{
              const n=latestInspectionNote(localLogs, shipment.shipment_id);
              if(!n) return <span style={{fontSize:12,color:G.muted}}>— no inspection note</span>;
              const t=inspectionNoteText(n).replace(/\s+/g," ").trim();
              return <span title={inspectionNoteText(n)} style={{fontSize:12,color:G.muted,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                Inspection: {t.length>60?t.slice(0,60)+"…":t}{n.timestamp?" · "+new Date(n.timestamp).toLocaleDateString():""}
              </span>;
            })()}
          </div>}
          {shipment.purchase_price&&<div style={{background:"#F0FFF4",borderRadius:6,padding:"8px 12px",border:`1px solid ${G.green}30`}}>
            <div style={{fontSize:10,fontWeight:700,color:G.green,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4}}>Purchase</div>
            <div style={{fontSize:18,fontWeight:700,color:G.green}}>{fmt$(shipment.purchase_price)}</div>
            {shipment.appraised_value&&<div style={{fontSize:11,color:G.muted}}>Appraised: {fmt$(shipment.appraised_value)}</div>}
            {shipment.payment_method&&<div style={{fontSize:11,color:G.muted}}>via {shipment.payment_method} {shipment.payment_info}</div>}
          </div>}
          {shipment.purchase_price&&<ShipmentSales key={shipment.shipment_id+(items||[]).filter(x=>x.status==="written_off").length} shipment={shipment} allShipments={allShipments}/>}
          <Field label="Shipping Type" value={shipment.shipping_type}/>
          <InlineBinEditor shipment={shipment} onUpdate={onUpdate}/>
          <InspectionPanel shipment={shipment} onUpdate={onUpdate}/>
          {items && <ItemsPanel key={shipment.shipment_id} shipment={shipment} items={items} logs={localLogs} onAction={itemAction}
            onAdjust={warning=>setCostsModal({mode:"adjust", warning})} onWriteOff={canWriteOff?setWriteOff:null}/>}
          <NotesPanel shipment={shipment}/>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:12}}>
          <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:10}}>
            <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Tracking</div>
            {/* Outbound = a kit/mailer WE send TO the customer (not currently used; ready for when kits return). */}
            {shipment.kit_tracking
              ? <Field label="Outbound (kit to customer)" value={shipment.kit_tracking} mono/>
              : <div style={{fontSize:12,color:G.muted}}>Outbound (kit): none</div>}
            {/* Inbound = the label the customer uses to ship their items TO US. Stored in outbound_tracking (legacy field name). The common one. */}
            {shipment.outbound_tracking
              ? <Field label="Inbound (customer → us)" value={shipment.outbound_tracking} mono/>
              : <div style={{fontSize:12,color:G.muted}}>Inbound (customer → us): none</div>}
            {/* Product Return = we ship the customer's items BACK to them. */}
            {shipment.return_tracking
              ? <Field label="Product Return (us → customer)" value={shipment.return_tracking} mono/>
              : <div style={{fontSize:12,color:G.muted}}>Product Return: none</div>}
            {shipment.outbound_tracking && (shipment.easypost_shipment_id || shipment.shippo_transaction_id) && (
              <Btn v="ghost" small onClick={async()=>{
                if(!confirm("Resend the label email to " + (customer?.name||"customer") + " at " + customer?.email + ", plus a text letting them know to check their inbox?\n\nThis fetches the existing label — no new postage charge.")) return;
                try {
                  const res = await apiPost({action:"resendLabelEmail",shipment_id:shipment.shipment_id});
                  alert(res.success ? "✅ Resent: " + res.message : "❌ Failed: " + (res.error||"unknown error"));
                } catch(e) {
                  alert("❌ Error: " + e.message);
                }
              }}>📧 Resend label email + text</Btn>
            )}
            {(shipment.shippo_transaction_id || shipment.easypost_shipment_id) && <LabelPdfLink shipmentId={shipment.shipment_id}/>}
          </div>
          {/* Inventory Photos — shown for received and later stages */}
          {["received","inspected","pending_response","pending_payment","pending_leadsonline","complete","returned"].includes(shipment.stage) && (
            <InventoryPhotosPanel
              shipment={shipment}
              photos={photos}
              onPhotoAdded={refetchPhotos}
            />
          )}
          {/* Payment & ID — only shown for offer_made and later stages */}
          {["pending_response","pending_payment","pending_leadsonline","complete","returned"].includes(shipment.stage) && (()=>{
            const hasAnyId = shipment.id_type || shipment.id_number || shipment.date_birth || shipment.id_photo_url;
            const hasAnyPay = shipment.payment_method || shipment.payment_info;
            const mask = v => v ? "****" + String(v).slice(-4) : "";
            const idTypeLabel = {
              driver_license:"Driver's License", state_id:"State ID", passport:"Passport",
              military_id:"Military ID", other:"Other"
            }[shipment.id_type] || shipment.id_type || "";
            const payLabel = {
              ach:"ACH", paypal:"PayPal", venmo:"Venmo", zelle:"Zelle",
              check:"Check", cashapp:"CashApp", other:"Other"
            }[shipment.payment_method] || shipment.payment_method || "";

            // ── LeadsOnline submit readiness check ──
            // After the Jun 3 redesign, the LO-report step is the pending_leadsonline
            // stage (paid, awaiting report) — and complete (already reported).
            const loSubmitted = !!shipment.leadsonline_submitted_at;
            const loMissing = [];
            if (shipment.stage !== "pending_leadsonline" && shipment.stage !== "complete") loMissing.push("stage must be Pending LeadsOnline");
            if (!shipment.purchase_price) loMissing.push("purchase price");
            if (!shipment.id_type)        loMissing.push("ID type");
            if (!shipment.id_number)      loMissing.push("ID number");
            if (!shipment.date_birth)     loMissing.push("DOB");
            if (!shipment.sworn_statement_at) loMissing.push("sworn statement");
            const loReady = loMissing.length === 0;

            return <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:10}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>💳 Payment & ID</div>
                <Btn v="gold" small onClick={()=>setModal("paymentId")}>{hasAnyId||hasAnyPay?"Edit":"+ Capture"}</Btn>
              </div>
              {!hasAnyId && !hasAnyPay && <div style={{fontSize:12,color:G.muted,fontStyle:"italic"}}>Not yet captured. Click "+ Capture" after offer accepted.</div>}
              {!hasAnyId && !hasAnyPay && (allShipments||[]).some(s=>s.customer_id===shipment.customer_id&&s.shipment_id!==shipment.shipment_id&&(String(s.id_number||"").trim()||String(s.date_birth||"").trim())) && (
                <div style={{marginTop:8}}>
                  <Btn v="ghost" small onClick={copyInfoFromPreviousShipment}>♻️ Copy ID + payment from previous shipment</Btn>
                  <div style={{fontSize:11,color:G.muted,marginTop:4}}>Repeat customer — pull their known ID & payment info, stamp a fresh sworn statement.</div>
                </div>
              )}
              {hasAnyId && <div style={{display:"flex",flexDirection:"column",gap:4}}>
                {idTypeLabel && <Field label="ID Type" value={idTypeLabel + (shipment.id_state?` (${shipment.id_state})`:"")}/>}
                {shipment.id_number && <Field label="ID Number" value={mask(shipment.id_number)} mono/>}
                {shipment.date_birth && <Field label="DOB" value={fmtDob(shipment.date_birth)}/>}
                {shipment.id_photo_url && <a href={shipment.id_photo_url} target="_blank" rel="noopener noreferrer" style={{fontSize:11,color:G.blue,textDecoration:"none"}}>📷 ID photo on file</a>}
              </div>}
              {hasAnyPay && <div style={{borderTop:hasAnyId?`1px solid ${G.border}`:"none",paddingTop:hasAnyId?10:0,marginTop:hasAnyId?4:0,display:"flex",flexDirection:"column",gap:4}}>
                {payLabel && <Field label="Payment Method" value={payLabel}/>}
                {shipment.payment_info && <Field label="Payment Info" value={shipment.payment_info}/>}
              </div>}

              {/* ── LeadsOnline submission block ── */}
              <div style={{borderTop:`1px solid ${G.border}`,paddingTop:10,marginTop:4,display:"flex",flexDirection:"column",gap:8}}>
                {loSubmitted ? (
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
                    <div style={{fontSize:12,color:G.green,fontWeight:600}}>
                      ✓ Submitted to LeadsOnline · {fmtDateTime(shipment.leadsonline_submitted_at) || shipment.leadsonline_submitted_at}
                    </div>
                  </div>
                ) : (
                  <LeadsOnlineSubmitBtn
                    shipment={shipment}
                    ready={loReady}
                    missing={loMissing}
                    onSuccess={(result)=>{
                      // AUG 3 FIX: this called `onSave`, which is not a prop of
                      // DetailPane (its props are onUpdate/onNewShipment/onClose).
                      // An undeclared identifier throws a ReferenceError — and
                      // `onSave &&` does NOT guard that, it only guards undefined.
                      // The throw was caught by submit()'s catch, which meant the
                      // `if (res.photos_pending)` branch right after this call was
                      // never reached: inventory photos were never uploaded to
                      // LeadsOnline (FL 538.32(4) transaction photos), and the
                      // local row was never stamped so the reminder banner stayed up.
                      onUpdate({...shipment, leadsonline_submitted_at: result.submitted_at});
                    }}
                  />
                )}
              </div>
            </div>;
          })()}
          {/* Timeline — shipment + contact history */}
          {(()=>{
            const events = [];
            if (shipment.created_at) events.push({label:"Lead intake", ts:shipment.created_at, icon:"📥"});
            if (shipment.sent_at)    events.push({label:"Outbound fulfilled", ts:shipment.sent_at, icon:"📤"});
            if (shipment.received_at)events.push({label:"Received", ts:shipment.received_at, icon:"📦"});
            if (shipment.id_captured_at) events.push({label:"ID captured", ts:shipment.id_captured_at, icon:"🪪"});
            // Find most recent contact log
            const lastLog = (localLogs||[]).length > 0
              ? [...(localLogs||[])].sort((a,b)=>new Date(b.timestamp||0)-new Date(a.timestamp||0))[0]
              : null;
            if (lastLog && lastLog.timestamp) {
              events.push({label:"Last contact" + (lastLog.type?` · ${lastLog.type}`:""), ts:lastLog.timestamp, icon:"💬"});
            }
            if (customer?.created_at) events.push({label:"Customer since", ts:customer.created_at, icon:"👤", muted:true});
            // Sort chronologically (oldest first) for a natural timeline read
            events.sort((a,b)=>new Date(a.ts)-new Date(b.ts));
            if (!events.length) return null;
            return <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:6}}>
              <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:4}}>Timeline</div>
              {events.map((e,i)=>{
                const age = timeAgo(e.ts);
                const abs = fmtDateTime(e.ts);
                return <div key={i} style={{display:"flex",alignItems:"baseline",gap:8,fontSize:12,color:e.muted?G.muted:G.text}}>
                  <span style={{fontSize:11,opacity:0.8}}>{e.icon}</span>
                  <span style={{fontWeight:500,flexShrink:0}}>{e.label}</span>
                  <span style={{color:G.muted,fontSize:11,marginLeft:"auto",textAlign:"right",whiteSpace:"nowrap"}} title={abs}>{abs} · {age} ago</span>
                </div>;
              })}
            </div>;
          })()}
          <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:10}}>
            <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Customer</div>
            <Field label="ID" value={customer?.customer_id} mono copy/>
            <Field label="Email" value={customer?.email||<span style={{color:G.muted,fontStyle:"italic"}}>Not available</span>}/>
            <Field label="Phone" value={customer?.phone?fmtPhone(customer.phone):<span style={{color:G.muted,fontStyle:"italic"}}>Not available</span>}/>
            <Field label="Address" value={customer?.address}/>
            <Field label="Source" value={customer?.source}/>
            {customer?.notes&&<Field label="Notes" value={customer.notes}/>}
          </div>
        </div>
      </div>
      {localLogs.length>0&&<ContactLogList logs={localLogs} currentShipmentId={shipment?.shipment_id} allShipments={allShipments} onUpdate={(updatedLog,idx)=>{
        const updated=[...localLogs];
        updated[updated.length-1-idx]=updatedLog;
        setLocalLogs(updated);
        const latest=latestInspectionNote(updated, shipment.shipment_id);
        if(latest===updatedLog) itemsFromNote(updated);
      }} onDelete={(idx)=>{
        const updated=[...localLogs];
        updated.splice(updated.length-1-idx,1);
        setLocalLogs(updated);
      }}/>}
    <CustomerHistory shipment={shipment} allShipments={allShipments} customers={allCustomers}/>
    {/* Photos */}
    <div style={{marginTop:16,background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`}}>
      <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>
        Photos {photos.length>0&&`(${photos.length})`}
      </div>
      {photosLoading&&<div style={{fontSize:12,color:G.muted}}>Loading...</div>}
      {!photosLoading&&photos.length===0&&<div style={{fontSize:12,color:G.muted}}>No photos on file</div>}
      {photos.length>0&&<div style={{display:"flex",flexWrap:"wrap",gap:10}}>
        {photos.map((p,i)=>{
          const url = String(p.drive_url||"");
          // Convert Drive view URL to thumbnail URL
          const fileIdMatch = url.match(/\/d\/([^\/]+)\//);
          const fileId = fileIdMatch ? fileIdMatch[1] : null;
          const thumbUrl = fileId ? `https://drive.google.com/thumbnail?id=${fileId}&sz=w200` : null;
          return <a key={i} href={url} target="_blank" rel="noopener noreferrer" style={{display:"block",border:`1px solid ${G.border}`,borderRadius:8,overflow:"hidden",width:100,height:100,flexShrink:0,background:G.bg}}>
            {thumbUrl
              ? <img src={thumbUrl} alt={`Photo ${i+1}`} style={{width:"100%",height:"100%",objectFit:"cover"}}/>
              : <div style={{width:"100%",height:"100%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,color:G.muted}}>View</div>
            }
          </a>;
        })}
      </div>}
    </div>
    </div>

    {/* Modals */}
    {modal==="edit"&&<EditModal shipment={shipment} customer={customer} onSave={({shipment:s,customer:c})=>{onUpdate(s,c);setModal(null);}} onClose={()=>setModal(null)}/>}
    {modal==="log"&&<LogModal shipment={shipment} customer={customer} onSave={log=>{setLocalLogs(p=>[...p,log]);setModal(null);if(isInspectionLog(log))itemsFromNote([...localLogs,log]);}} onClose={()=>setModal(null)}/>}
    {modal==="stage"&&<StageModal shipment={shipment} onSave={stage=>{onUpdate({...shipment,stage});setModal(null);}} onClose={()=>setModal(null)}/>}
    {modal==="addShipment"&&customer&&<AddShipmentModal customer={customer} onSave={s=>{onNewShipment(s);setModal(null);}} onClose={()=>setModal(null)}/>}
    {modal==="paymentId"&&<PaymentIdModal shipment={shipment} customer={customer} onSave={updates=>{onUpdate({...shipment,...updates}, {...customer, id_type:updates.id_type, id_number:updates.id_number, id_state:updates.id_state, date_birth:updates.date_birth, id_photo_url:updates.id_photo_url, sworn_statement_at:updates.sworn_statement_at||customer?.sworn_statement_at});setModal(null);}} onClose={()=>setModal(null)}/>}
  </div>;
}


// ══════════════════════════════════════════════════════════
// RECEIVED TAB
// ══════════════════════════════════════════════════════════

function ReceivedTab({shipments,customers,contactLogs,onUpdate,onNewShipment,initialSelected}) {
  const [selected,setSelected]=useState(initialSelected||null);
  useEffect(()=>{ if(initialSelected) setSelected(initialSelected); },[initialSelected]);
  const isMobile=useIsMobile();
  const [search,setSearch]=useState("");
  const [binInput,setBinInput]=useState("");
  const [savingBin,setSavingBin]=useState(false);
  const [binLookup,setBinLookup]=useState("");
  const [sortMode,setSortMode]=useListSort("received", SORT_MODES, "newest");

  const custById=useMemo(()=>{const m={};customers.forEach(c=>m[c.customer_id]=c);return m;},[customers]);

  // Reverse bin lookup: which shipment is physically in a given bin?
  // (One shipment per bin.) Searches ALL shipments, not just received,
  // so you can locate whatever is occupying a bin during intake.
  const binMatch=useMemo(()=>{
    const q=String(binLookup).trim();
    if(!q) return null;
    const hits=shipments.filter(s=>String(s.bin_number||"").trim()===q);
    return {q,hits};
  },[binLookup,shipments]);
  const logsByCustomer=useMemo(()=>{const m={};contactLogs.forEach(l=>{if(!m[l.customer_id])m[l.customer_id]=[];m[l.customer_id].push(l);});return m;},[contactLogs]);

  const filtered=useMemo(()=>{
    let list=shipments.filter(s=>RECEIVED_STAGES.includes(s.stage));
    if(search){list=list.filter(s=>{const c=custById[s.customer_id]||{};return matchesQuery(search,s.item,c.name,c.email,c.phone,c.address,s.shipment_id,s.return_tracking,s.outbound_tracking);});}
    return sortShipments(list, sortMode, s=>new Date(s.created_at||0));
  },[shipments,search,custById,sortMode]);

  const selectedShipment=useMemo(()=>shipments.find(s=>s.shipment_id===selected),[shipments,selected]);
  const selectedCustomer=useMemo(()=>selectedShipment?custById[selectedShipment.customer_id]:null,[selectedShipment,custById]);
  const selectedLogs=useMemo(()=>selectedShipment?(logsByCustomer[selectedShipment.customer_id]||[]):[],[selectedShipment,logsByCustomer]);

  useEffect(()=>{
    if(selectedShipment) setBinInput(String(selectedShipment.bin_number||""));
  },[selected]);

  async function saveBin(){
    if(!selectedShipment) return;
    setSavingBin(true);
    try {
      await apiPost({action:"updateShipment",shipment_id:selectedShipment.shipment_id,updates:{bin_number:binInput}});
      onUpdate({...selectedShipment,bin_number:binInput});
    } catch(e){alert("Failed: "+e.message);}
    setSavingBin(false);
  }

  return <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
    <div style={{width:isMobile?"100%":340,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selected?"none":"flex",flexDirection:"column",background:"#fff",flexShrink:0}}>
      <div style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`}}>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search received..." style={{flex:1,minWidth:0,boxSizing:"border-box",background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 10px",fontSize:12,outline:"none",color:G.text}}/>
          <SortSelect value={sortMode} onChange={setSortMode} modes={SORT_MODES}/>
          <ScanButton onScan={(code)=>{
            const hit = shipments.some(s=>String(s.outbound_tracking||"").toUpperCase().includes(code)
                                       || String(s.return_tracking||"").toUpperCase().includes(code));
            setSearch(hit ? code : code.slice(-12));
          }}/>
        </div>
        <div style={{marginTop:8,display:"flex",alignItems:"center",gap:8}}>
          <span style={{fontSize:11,fontWeight:700,color:G.gold,whiteSpace:"nowrap"}}>Bin lookup</span>
          <input value={binLookup} onChange={e=>setBinLookup(e.target.value)} placeholder="What's in bin #?" style={{width:120,boxSizing:"border-box",background:"#FFF8EE",border:`1px solid ${G.gold}66`,borderRadius:7,padding:"5px 10px",fontSize:12,fontWeight:700,color:G.gold,outline:"none"}}/>
          {binLookup&&<button onClick={()=>setBinLookup("")} style={{background:"none",border:"none",color:G.muted,fontSize:12,cursor:"pointer",padding:0}}>clear</button>}
        </div>
        {binMatch&&(binMatch.hits.length===0
          ? <div style={{marginTop:6,fontSize:12,color:G.muted}}>Bin {binMatch.q} is <strong>empty</strong> — nothing assigned to it.</div>
          : binMatch.hits.map(s=>{
              const c=custById[s.customer_id]||{};
              return <div key={s.shipment_id} onClick={()=>setSelected(s.shipment_id)} style={{marginTop:6,padding:"7px 10px",background:"#FFF8EE",border:`1px solid ${G.gold}66`,borderRadius:7,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
                <div style={{minWidth:0}}>
                  <div style={{fontSize:12,fontWeight:700,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>Bin {binMatch.q}: {c.name||s.customer_id}</div>
                  <div style={{fontSize:11,color:G.muted,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{s.shipment_id} · {displayItem(s)}</div>
                </div>
                <span style={{fontSize:11,fontWeight:700,color:G.gold,whiteSpace:"nowrap"}}>Open →</span>
              </div>;
            })
        )}
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        {filtered.length===0?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>No received shipments</div>:
          filtered.map(s=>{
            const c=custById[s.customer_id]||{};
            const high=parseEstHigh(s.estimate);
            return <div key={s.shipment_id} onClick={()=>setSelected(s.shipment_id)} style={{paddingLeft:16,paddingRight:16,paddingTop:12,paddingBottom:12,cursor:"pointer",borderBottom:`1px solid ${G.border}`,background:selected===s.shipment_id?"#FFF8EE":"#fff",borderLeft:selected===s.shipment_id?`3px solid ${G.gold}`:"3px solid transparent"}} onMouseEnter={e=>{if(selected!==s.shipment_id)e.currentTarget.style.background="#FDFAF6";}} onMouseLeave={e=>{if(selected!==s.shipment_id)e.currentTarget.style.background="#fff";}}>
              <div style={{display:"flex",alignItems:"flex-start",gap:10}}>
                <Avatar name={c.name||s.customer_id} size={32}/>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                    <div style={{fontWeight:600,fontSize:13,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{c.name||c.email||s.customer_id}</div>
                    {high>0&&<div style={{color:G.gold,fontWeight:700,fontSize:12,flexShrink:0}}>{fmt$(high)}</div>}
                  </div>
                  <div style={{fontSize:11,color:G.muted,marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{displayItem(s)}</div>
                  <div style={{display:"flex",gap:6,marginTop:5,alignItems:"center"}}>
                    <Badge stage={s.stage} sm/>
                    {s.bin_number&&<span style={{background:"#FFF8EE",color:G.gold,border:`1px solid ${G.gold}44`,borderRadius:4,padding:"1px 7px",fontSize:11,fontWeight:700}}>Bin {s.bin_number}</span>}
                  </div>
                </div>
              </div>
            </div>;
          })
        }
      </div>
      <div style={{padding:"6px 12px",borderTop:`1px solid ${G.border}`,fontSize:11,color:G.muted}}>{filtered.length} received</div>
    </div>

    {/* Right pane */}
    {selectedShipment?<div style={{flex:1,display:isMobile&&!selected?"none":"flex",flexDirection:"column",overflow:"hidden",position:isMobile?"fixed":"relative",inset:isMobile?"0":undefined,zIndex:isMobile?100:undefined,background:isMobile?"#fff":undefined}}>
      {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
        <button onClick={()=>setSelected(null)} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← Back</button>
      </div>}
      {/* Bin number bar */}
      <div style={{padding:"12px 20px",borderBottom:`1px solid ${G.border}`,background:"#FFF8EE",display:"flex",alignItems:"center",gap:12}}>
        <div style={{fontSize:13,fontWeight:700,color:G.gold}}>Bin Number</div>
        <input value={binInput} onChange={e=>setBinInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&saveBin()} placeholder="Enter bin #" style={{width:100,background:"#fff",border:`2px solid ${G.gold}`,borderRadius:7,padding:"6px 12px",fontSize:18,fontWeight:700,color:G.gold,outline:"none",textAlign:"center"}}/>
        <Btn v="gold" small onClick={saveBin} disabled={savingBin||binInput===String(selectedShipment.bin_number||"")}>{savingBin?"Saving...":"Save Bin"}</Btn>
        {selectedShipment.bin_number&&<div style={{fontSize:12,color:G.muted}}>Currently: Bin {selectedShipment.bin_number}</div>}
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        <DetailPane shipment={selectedShipment} customer={selectedCustomer} contactLogs={selectedLogs} allShipments={shipments} allCustomers={customers} onUpdate={(s,c)=>{onUpdate(s,c);if(s.shipment_id===selected)setBinInput(String(s.bin_number||""));}} onNewShipment={onNewShipment} onClose={()=>setSelected(null)}/>
      </div>
    </div>:<div style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
      <div style={{fontSize:40,opacity:0.3}}>◈</div>
      <div style={{fontSize:14}}>Select a received shipment</div>
    </div>}
  </div>;
}


// ══════════════════════════════════════════════════════════
// PURCHASED TAB
// ══════════════════════════════════════════════════════════

function CompleteTab({shipments,customers,contactLogs,onUpdate,onNewShipment,initialSelected}) {
  const [selected,setSelected]=useState(initialSelected||null);
  useEffect(()=>{ if(initialSelected) setSelected(initialSelected); },[initialSelected]);
  const isMobile=useIsMobile();
  const [search,setSearch]=useState("");
  const [binInput,setBinInput]=useState("");
  const [savingBin,setSavingBin]=useState(false);
  const [sortMode,setSortMode]=useListSort("complete", COMPLETE_SORT_MODES, "purchased");

  const custById=useMemo(()=>{const m={};customers.forEach(c=>m[c.customer_id]=c);return m;},[customers]);
  const logsByCustomer=useMemo(()=>{const m={};contactLogs.forEach(l=>{if(!m[l.customer_id])m[l.customer_id]=[];m[l.customer_id].push(l);});return m;},[contactLogs]);

  const filtered=useMemo(()=>{
    let list=shipments.filter(s=>COMPLETE_STAGES.includes(s.stage));
    if(search){list=list.filter(s=>{const c=custById[s.customer_id]||{};return matchesQuery(search,s.item,c.name,c.email,c.phone,c.address,s.shipment_id,s.return_tracking,s.outbound_tracking);});}
    // Most recently PURCHASED first — created_at is the registration date, which
    // for a buy can be months earlier. Fall back through the later stamps.
    const doneAt=s=>new Date(s.purchased_at||s.paid_at||s.received_at||s.created_at||0);
    if(sortMode==="purchased") return [...list].sort((a,b)=>doneAt(b)-doneAt(a));
    return sortShipments(list, sortMode, s=>new Date(s.created_at||0));
  },[shipments,search,custById,sortMode]);

  const selectedShipment=useMemo(()=>shipments.find(s=>s.shipment_id===selected),[shipments,selected]);
  const selectedCustomer=useMemo(()=>selectedShipment?custById[selectedShipment.customer_id]:null,[selectedShipment,custById]);
  const selectedLogs=useMemo(()=>selectedShipment?(logsByCustomer[selectedShipment.customer_id]||[]):[],[selectedShipment,logsByCustomer]);

  useEffect(()=>{
    if(selectedShipment) setBinInput(String(selectedShipment.bin_number||""));
  },[selected]);

  async function saveBin(){
    if(!selectedShipment) return;
    setSavingBin(true);
    try {
      await apiPost({action:"updateShipment",shipment_id:selectedShipment.shipment_id,updates:{bin_number:binInput}});
      onUpdate({...selectedShipment,bin_number:binInput});
    } catch(e){alert("Failed: "+e.message);}
    setSavingBin(false);
  }

  const totalPurchased=filtered.reduce((sum,s)=>sum+(parseFloat(s.purchase_price)||0),0);

  return <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
    <div style={{width:isMobile?"100%":340,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selected?"none":"flex",flexDirection:"column",background:"#fff",flexShrink:0}}>
      <div style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`}}>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search purchased..." style={{flex:1,minWidth:0,boxSizing:"border-box",background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 10px",fontSize:12,outline:"none",color:G.text}}/>
          <SortSelect value={sortMode} onChange={setSortMode} modes={COMPLETE_SORT_MODES}/>
          <ScanButton onScan={(code)=>{
            const hit = shipments.some(s=>String(s.outbound_tracking||"").toUpperCase().includes(code)
                                       || String(s.return_tracking||"").toUpperCase().includes(code));
            setSearch(hit ? code : code.slice(-12));
          }}/>
        </div>
      </div>
      {totalPurchased>0&&<div style={{padding:"8px 14px",borderBottom:`1px solid ${G.border}`,background:"#F0FFF4",fontSize:12,color:G.green,fontWeight:700}}>Total purchased: {fmt$(totalPurchased)}</div>}
      <div style={{flex:1,overflow:"auto"}}>
        {filtered.length===0?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>No completed shipments</div>:
          filtered.map(s=>{
            const c=custById[s.customer_id]||{};
            return <div key={s.shipment_id} onClick={()=>setSelected(s.shipment_id)} style={{paddingLeft:16,paddingRight:16,paddingTop:12,paddingBottom:12,cursor:"pointer",borderBottom:`1px solid ${G.border}`,background:selected===s.shipment_id?"#FFF8EE":"#fff",borderLeft:selected===s.shipment_id?`3px solid ${G.gold}`:"3px solid transparent"}} onMouseEnter={e=>{if(selected!==s.shipment_id)e.currentTarget.style.background="#FDFAF6";}} onMouseLeave={e=>{if(selected!==s.shipment_id)e.currentTarget.style.background="#fff";}}>
              <div style={{display:"flex",alignItems:"flex-start",gap:10}}>
                <Avatar name={c.name||s.customer_id} size={32}/>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                    <div style={{fontWeight:600,fontSize:13,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{c.name||c.email||s.customer_id}</div>
                    {s.purchase_price&&<div style={{color:G.green,fontWeight:700,fontSize:12,flexShrink:0}}>{fmt$(s.purchase_price)}</div>}
                  </div>
                  <div style={{fontSize:11,color:G.muted,marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{displayItem(s)}</div>
                  <div style={{display:"flex",gap:6,marginTop:5,alignItems:"center"}}>
                    <span style={{background:s.stage==="returned"?"#F5F5F5":"#F0FFF4",color:s.stage==="returned"?G.muted:G.green,border:`1px solid ${s.stage==="returned"?G.muted:G.green}30`,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700}}>{s.stage==="returned"?"Returned":"Purchased ✓"}</span>
                    {s.bin_number&&<span style={{background:"#FFF8EE",color:G.gold,border:`1px solid ${G.gold}44`,borderRadius:4,padding:"1px 7px",fontSize:11,fontWeight:700}}>Bin {s.bin_number}</span>}
                    {s.payment_method&&<span style={{fontSize:10,color:G.muted}}>{s.payment_method}</span>}
                  </div>
                </div>
              </div>
            </div>;
          })
        }
      </div>
      <div style={{padding:"6px 12px",borderTop:`1px solid ${G.border}`,fontSize:11,color:G.muted}}>{filtered.length} purchased</div>
    </div>

    {selectedShipment?<div style={{flex:1,display:isMobile&&!selected?"none":"flex",flexDirection:"column",overflow:"hidden",position:isMobile?"fixed":"relative",inset:isMobile?"0":undefined,zIndex:isMobile?100:undefined,background:isMobile?"#fff":undefined}}>
      {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
        <button onClick={()=>setSelected(null)} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← Back</button>
      </div>}
      <div style={{padding:"12px 20px",borderBottom:`1px solid ${G.border}`,background:"#FFF8EE",display:"flex",alignItems:"center",gap:12}}>
        <div style={{fontSize:13,fontWeight:700,color:G.gold}}>Bin Number</div>
        <input value={binInput} onChange={e=>setBinInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&saveBin()} placeholder="Enter bin #" style={{width:100,background:"#fff",border:`2px solid ${G.gold}`,borderRadius:7,padding:"6px 12px",fontSize:18,fontWeight:700,color:G.gold,outline:"none",textAlign:"center"}}/>
        <Btn v="gold" small onClick={saveBin} disabled={savingBin||binInput===String(selectedShipment.bin_number||"")}>{savingBin?"Saving...":"Save Bin"}</Btn>
        {selectedShipment.bin_number&&<div style={{fontSize:12,color:G.muted}}>Currently: Bin {selectedShipment.bin_number}</div>}
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        <DetailPane shipment={selectedShipment} customer={selectedCustomer} contactLogs={selectedLogs} allShipments={shipments} allCustomers={customers} onUpdate={(s,c)=>{onUpdate(s,c);if(s.shipment_id===selected)setBinInput(String(s.bin_number||""));}} onNewShipment={onNewShipment} onClose={()=>setSelected(null)}/>
      </div>
    </div>:<div style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
      <div style={{fontSize:40,opacity:0.3}}>◈</div>
      <div style={{fontSize:14}}>Select a shipment</div>
    </div>}
  </div>;
}


// ══════════════════════════════════════════════════════════
// UPLOAD SHIP REPORTS MODAL
// ══════════════════════════════════════════════════════════

function UploadModal({onProcess, onClose, results, uploading}) {
  const [pirateshipFile, setPirateshipFile] = useState(null);
  const [fedexFile, setFedexFile] = useState(null);
  const psRef = useRef();
  const fxRef = useRef();

  return (
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}}
      onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:"#fff",borderRadius:12,width:"min(560px,95vw)",maxHeight:"85vh",overflow:"auto",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
        <div style={{fontWeight:700,fontSize:16,marginBottom:4,color:G.text}}>Upload Ship Reports</div>
        <div style={{fontSize:12,color:G.muted,marginBottom:20}}>Upload Pirateship and/or FedEx exports to reconcile tracking numbers</div>

        {!results ? <>
          <div style={{display:"flex",flexDirection:"column",gap:14}}>
            {/* Pirateship */}
            <div style={{border:`1px solid ${G.border}`,borderRadius:8,padding:14}}>
              <div style={{fontSize:11,fontWeight:700,color:G.purple,textTransform:"uppercase",letterSpacing:"0.08em",marginBottom:8}}>Pirateship Export (CSV)</div>
              <div style={{fontSize:11,color:G.muted,marginBottom:10}}>Outbound USPS tracking — matches by customer email</div>
              <input ref={psRef} type="file" accept=".csv,.xlsx" style={{display:"none"}} onChange={e=>setPirateshipFile(e.target.files[0])}/>
              <div style={{display:"flex",gap:8,alignItems:"center"}}>
                <Btn v="ghost" small onClick={()=>psRef.current.click()}>Choose File</Btn>
                {pirateshipFile
                  ? <span style={{fontSize:12,color:G.green,fontWeight:600}}>✓ {pirateshipFile.name}</span>
                  : <span style={{fontSize:12,color:G.muted}}>No file selected</span>}
              </div>
            </div>

            {/* FedEx */}
            <div style={{border:`1px solid ${G.border}`,borderRadius:8,padding:14}}>
              <div style={{fontSize:11,fontWeight:700,color:G.teal,textTransform:"uppercase",letterSpacing:"0.08em",marginBottom:8}}>FedEx Ship Report (CSV)</div>
              <div style={{fontSize:11,color:G.muted,marginBottom:10}}>Return tracking — matches by sender name. Moves shipment to Outbound Complete.</div>
              <input ref={fxRef} type="file" accept=".csv,.xlsx" style={{display:"none"}} onChange={e=>setFedexFile(e.target.files[0])}/>
              <div style={{display:"flex",gap:8,alignItems:"center"}}>
                <Btn v="ghost" small onClick={()=>fxRef.current.click()}>Choose File</Btn>
                {fedexFile
                  ? <span style={{fontSize:12,color:G.green,fontWeight:600}}>✓ {fedexFile.name}</span>
                  : <span style={{fontSize:12,color:G.muted}}>No file selected</span>}
              </div>
            </div>
          </div>

          <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:20}}>
            <Btn v="ghost" onClick={onClose}>Cancel</Btn>
            <Btn v="gold" onClick={()=>onProcess(pirateshipFile,fedexFile)}
              disabled={uploading||(!pirateshipFile&&!fedexFile)}>
              {uploading?"Processing...":"Process Reports"}
            </Btn>
          </div>
        </> : <>
          {/* Results */}
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <div style={{background:"#F0FFF4",borderRadius:8,padding:14,border:`1px solid ${G.green}30`}}>
              <div style={{fontSize:12,fontWeight:700,color:G.green,marginBottom:8}}>✓ Matched & Updated ({results.matched.length})</div>
              {results.matched.map((m,i)=><div key={i} style={{fontSize:11,color:G.text,marginBottom:4}}>
                <span style={{fontWeight:600}}>{m.name}</span> → {m.shipment_id} · {m.tracking}
              </div>)}
            </div>
            {results.unmatched.length>0&&<div style={{background:"#FFF8E1",borderRadius:8,padding:14,border:"1px solid #FFD54F"}}>
              <div style={{fontSize:12,fontWeight:700,color:"#E65100",marginBottom:8}}>⚠ Unmatched ({results.unmatched.length})</div>
              {results.unmatched.map((m,i)=><div key={i} style={{fontSize:11,color:G.text,marginBottom:4}}>
                <span style={{fontWeight:600}}>{m.name}</span> — {m.reason}
              </div>)}
            </div>}
            {results.errors.length>0&&<div style={{background:"#FFF0F0",borderRadius:8,padding:14,border:`1px solid ${G.red}30`}}>
              <div style={{fontSize:12,fontWeight:700,color:G.red,marginBottom:8}}>✗ Errors</div>
              {results.errors.map((e,i)=><div key={i} style={{fontSize:11,color:G.red}}>{e}</div>)}
            </div>}
          {results.debug&&<div style={{background:"#F5F5F5",borderRadius:8,padding:14,border:"1px solid #ddd",marginTop:8}}>
              <div style={{fontSize:11,fontWeight:700,color:"#666",marginBottom:6}}>Debug Info</div>
              <div style={{fontSize:11,color:"#555",fontFamily:"monospace"}}>
                Customers loaded: {results.debug.customersLoaded}<br/>
                Shipments loaded: {results.debug.shipmentsLoaded}<br/>
                RTF shipments: {results.debug.rtfCount}<br/>
                Name map sample: {results.debug.nameMapSample.join(', ')}
              </div>
            </div>}
          </div>
          <div style={{display:"flex",justifyContent:"flex-end",marginTop:20}}>
            <Btn v="gold" onClick={onClose}>Done</Btn>
          </div>
        </>}
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════
// FULFILL TAB
// ══════════════════════════════════════════════════════════

function FulfillTab({shipments,customers,contactLogs,onUpdate,onNewShipment,initialSelected}) {
  const [selected,setSelected]=useState(initialSelected||null);
  useEffect(()=>{ if(initialSelected) setSelected(initialSelected); },[initialSelected]);
  const isMobile=useIsMobile();
  const [search,setSearch]=useState("");
  const [selectedIds,setSelectedIds]=useState(new Set());
  const [bulkModal,setBulkModal]=useState(false);
  const [bulkStage,setBulkStage]=useState("outbound_complete");
  const [bulkSaving,setBulkSaving]=useState(false);
  const [uploadModal,setUploadModal]=useState(false);
  const [uploadResults,setUploadResults]=useState(null);
  const [uploading,setUploading]=useState(false);
  const [showDeferred,setShowDeferred]=useState(false);
  const [flaggedOnly,setFlaggedOnly]=useState(false);   // Nov 19: estimator risk high/low only
  const [sortMode,setSortMode]=useListSort("fulfill", SORT_MODES, "newest");

  const custById=useMemo(()=>{const m={};customers.forEach(c=>m[c.customer_id]=c);return m;},[customers]);
  const logsByCustomer=useMemo(()=>{const m={};contactLogs.forEach(l=>{if(!m[l.customer_id])m[l.customer_id]=[];m[l.customer_id].push(l);});return m;},[contactLogs]);

  // A shipment is "deferred" when deferred_at is set. Deferred items are
  // deliberately held — they drop out of the active queue so fresh leads
  // aren't buried under clutter, and live in the Deferred view until un-deferred.
  const isDeferred=(s)=>!!String(s.deferred_at||"").trim();

  const deferredCount=useMemo(()=>shipments.filter(s=>FULFILL_STAGES.includes(s.stage)&&isDeferred(s)).length,[shipments]);

  const filtered=useMemo(()=>{
    let list=shipments.filter(s=>FULFILL_STAGES.includes(s.stage));
    list=list.filter(s=>showDeferred?isDeferred(s):!isDeferred(s)); // active vs deferred view
    if(flaggedOnly) list=list.filter(s=>!!aiRiskLevel(s));
    if(search){list=list.filter(s=>{const c=custById[s.customer_id]||{};return matchesQuery(search,s.item,c.name,c.email,c.phone,c.address,s.shipment_id,s.return_tracking,s.outbound_tracking);});}
    // SEP 23: "Newest" here is newest ACTIVITY — an append to an old shipment should
    // rise to the top of Fulfill, not stay buried at its original registration date.
    return sortShipments(list, sortMode, activityAt);
  },[shipments,search,custById,showDeferred,flaggedOnly,sortMode]);

  const kits=filtered.filter(s=>normalizeShipType(s.shipping_type)==="kit");
  const labels=filtered.filter(s=>normalizeShipType(s.shipping_type)==="fedex");   // FedEx labels (incl. legacy 'label')
  const uspsLabels=filtered.filter(s=>normalizeShipType(s.shipping_type)==="usps");

  const selectedShipment=useMemo(()=>shipments.find(s=>s.shipment_id===selected),[shipments,selected]);
  const selectedCustomer=useMemo(()=>selectedShipment?custById[selectedShipment.customer_id]:null,[selectedShipment,custById]);
  const selectedLogs=useMemo(()=>selectedShipment?(logsByCustomer[selectedShipment.customer_id]||[]):[],[selectedShipment,logsByCustomer]);


  async function processShipReports(pirateshipFile, fedexFile) {
    setUploading(true);
    const results = { matched: [], unmatched: [], errors: [] };

    // Build lookup maps
    const emailToCustId = {};
    const nameToCustId = {};
    customers.forEach(c => {
      if (c.email) emailToCustId[c.email.toLowerCase().trim()] = c.customer_id;
      if (c.name) nameToCustId[c.name.toLowerCase().trim().replace(/\s+/g,' ').replace(/[^a-z0-9 ]/g,'')] = c.customer_id;
    });

    // Get ready_to_fulfill shipments, index by customer_id
    const rtfByCustomer = {};
    const outboundCompleteByCustomer = {};
    shipments.forEach(s => {
      if (s.stage === 'ready_to_fulfill') rtfByCustomer[s.customer_id] = s;
      if (s.stage === 'outbound_complete') outboundCompleteByCustomer[s.customer_id] = s;
    });

    // Parse CSV text
    function parseCSV(text) {
      // Handle XLSX-parsed JSON
      if (text.trim().startsWith('[')) {
        try { return JSON.parse(text); } catch(e) {}
      }
      // Handle CSV text
      const lines = text.trim().split('\n');
      const headers = lines[0].split(',').map(h => h.replace(/"/g,'').trim());
      return lines.slice(1).filter(l=>l.trim()).map(line => {
        const vals = []; let cur = ''; let inQ = false;
        for (let ch of line) {
          if (ch === '"') inQ = !inQ;
          else if (ch === ',' && !inQ) { vals.push(cur.trim()); cur = ''; }
          else cur += ch;
        }
        vals.push(cur.trim());
        const obj = {};
        headers.forEach((h,i) => obj[h] = (vals[i]||'').replace(/^"|"$/g,''));
        return obj;
      });
    }

    // Parse XLSX using SheetJS-style manual read — actually just read as text if CSV
    async function loadXLSX() {
      if (window.XLSX) return window.XLSX;
      return new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
        s.onload = () => res(window.XLSX);
        s.onerror = rej;
        document.head.appendChild(s);
      });
    }

    async function readFile(file) {
      if (file.name.endsWith('.xlsx') || file.name.endsWith('.xls')) {
        const XLSX = await loadXLSX();
        return new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = e => {
            try {
              const data = new Uint8Array(e.target.result);
              const workbook = XLSX.read(data, {type:'array'});
              const sheet = workbook.Sheets[workbook.SheetNames[0]];
              const rows = XLSX.utils.sheet_to_json(sheet, {defval:''});
              res(JSON.stringify(rows));
            } catch(err) { rej(err); }
          };
          reader.onerror = rej;
          reader.readAsArrayBuffer(file);
        });
      } else {
        return new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = e => res(e.target.result);
          reader.onerror = rej;
          reader.readAsText(file);
        });
      }
    }

    const updates = []; // {shipment_id, outbound_tracking, return_tracking, stage}

    // Process Pirateship (CSV) - match by email -> outbound tracking
    if (pirateshipFile) {
      try {
        const text = await readFile(pirateshipFile);
        const rows = parseCSV(text);
        rows.forEach(r => {
          const email = (r['Email'] || r['email'] || '').toLowerCase().trim();
          const tracking = (r['Tracking Number'] || r['tracking_number'] || r['TrackingNumber'] || '').trim();
          if (!email || !tracking) return;
          const custId = emailToCustId[email];
          if (!custId) { results.unmatched.push({source:'Pirateship', name:email, reason:'No customer found'}); return; }
          const ship = rtfByCustomer[custId];
          if (!ship) { results.unmatched.push({source:'Pirateship', name:email, reason:'No ready_to_fulfill shipment'}); return; }
          updates.push({shipment_id: ship.shipment_id, outbound_tracking: tracking, customer_id: custId, name: email});
          results.matched.push({source:'Pirateship', name:email, shipment_id:ship.shipment_id, tracking});
        });
      } catch(e) { results.errors.push('Pirateship parse error: ' + e.message); }
    }

    // Process FedEx (CSV) - match by senderContactName -> return tracking
    if (fedexFile) {
      try {
        const text = await readFile(fedexFile);
        const rows = parseCSV(text);
        rows.forEach(r => {
          const name = (r['senderContactName'] || '').toLowerCase().trim().replace(/\s+/g,' ').replace(/[^a-z0-9 ]/g,'');
          const tracking = (r['masterTrackingNumber'] || r['returnTrackingId'] || '').trim();
          if (!name || !tracking) return;
          // Try full name match first, then first+last word match
          let custId = nameToCustId[name];
          if (!custId) {
            // Try matching just first and last word (handles middle names/initials)
            const nameParts = name.split(' ').filter(Boolean);
            if (nameParts.length >= 2) {
              const shortName = nameParts[0] + ' ' + nameParts[nameParts.length-1];
              custId = Object.keys(nameToCustId).find(k => {
                const kParts = k.split(' ').filter(Boolean);
                return kParts[0] === nameParts[0] && kParts[kParts.length-1] === nameParts[nameParts.length-1];
              }) ? nameToCustId[Object.keys(nameToCustId).find(k => {
                const kParts = k.split(' ').filter(Boolean);
                return kParts[0] === nameParts[0] && kParts[kParts.length-1] === nameParts[nameParts.length-1];
              })] : null;
            }
          }
          if (!custId) { results.unmatched.push({source:'FedEx', name, reason:'No customer found'}); return; }
          // Find shipment - prefer rtf, fall back to outbound_complete
          const ship = rtfByCustomer[custId] || outboundCompleteByCustomer[custId];
          if (!ship) { results.unmatched.push({source:'FedEx', name, reason:'No active shipment'}); return; }
          // Add return tracking and mark outbound_complete
          const existing = updates.find(u => u.shipment_id === ship.shipment_id);
          if (existing) { existing.return_tracking = tracking; existing.stage = 'outbound_complete'; }
          else updates.push({shipment_id: ship.shipment_id, return_tracking: tracking, customer_id: custId, name, stage: 'outbound_complete'});
          results.matched.push({source:'FedEx', name, shipment_id:ship.shipment_id, tracking});
        });
      } catch(e) { results.errors.push('FedEx parse error: ' + e.message); }
    }

    // Apply all updates to Sheets + local state
    for (const u of updates) {
      const updateObj = {};
      if (u.outbound_tracking) updateObj.outbound_tracking = u.outbound_tracking;
      if (u.return_tracking) updateObj.return_tracking = u.return_tracking;
      // Move to outbound_complete if return tracking set
      if (u.return_tracking || u.stage === 'outbound_complete') updateObj.stage = 'outbound_complete';
      try {
        await apiPost({action:'updateShipment', shipment_id:u.shipment_id, updates:updateObj});
        const ship = shipments.find(s => s.shipment_id === u.shipment_id);
        if (ship) onUpdate({...ship, ...updateObj});
      } catch(e) { results.errors.push('Save error for ' + u.shipment_id + ': ' + e.message); }
    }

    // Add debug info
    results.debug = {
      customersLoaded: customers.length,
      shipmentsLoaded: shipments.length,
      rtfCount: Object.keys(rtfByCustomer).length,
      nameMapSample: Object.keys(nameToCustId).slice(0,5),
    };
    setUploadResults(results);
    setUploading(false);
  }

  function generateBatch(){
    const today=new Date().toISOString().slice(0,10);
    const SNAPPY_PHONE="8666130704";
    const SNAPPY_NAME="Snappy Gold";
    const SNAPPY_ADDR="1686 S FEDERAL HWY #318";
    const SNAPPY_ZIP="33483";
    const SNAPPY_CITY="DELRAY BEACH";
    const SNAPPY_STATE="FL";
    const SNAPPY_EMAIL="davidisaacweiss@yahoo.com";

    function parseAddr(addr){
      const parts=String(addr||"").split(",").map(x=>x.trim());
      // Try to extract state and zip from last parts
      let line1=parts[0]||"", city=parts[1]||"", state="", zip="";
      const stateZip=(parts[2]||"").trim().split(/\s+/);
      state=stateZip[0]||""; zip=stateZip[1]||parts[3]||"";
      return {line1, city, state, zip};
    }

    function fedexCSV(list){
      const headers=["serviceType","shipmentType","senderContactName","senderContactNumber","senderLine1","senderPostcode","senderCity","senderState","senderCountry","senderResidential","recipientContactName","recipientContactNumber","recipientLine1","recipientPostcode","recipientCity","recipientState","recipientCountry","recipientEmail","numberOfPackages","packageWeight","weightUnits","packageType","currencyType"];
      const rows=[headers];
      list.forEach(s=>{
        const c=custById[s.customer_id]||{};
        const a=parseAddr(c.address);
        const rawPhone=String(c.phone||"").replace(/\D/g,"").replace(/^1/,""); const phone=rawPhone.length>=10?rawPhone:SNAPPY_PHONE;
        rows.push([
          "FEDEX_GROUND","STANDALONE_RETURN",
          c.name||"Unknown", phone,
          a.line1, a.zip, a.city, a.state, "US", "Y",
          SNAPPY_NAME, SNAPPY_PHONE,
          SNAPPY_ADDR, SNAPPY_ZIP, SNAPPY_CITY, SNAPPY_STATE, "US",
          SNAPPY_EMAIL, "1","1","LBS","YOUR_PACKAGING","USD"
        ]);
      });
      return rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(",")).join("\n");
    }

    function pirateshipCSV(list){
      const headers=["Name","Company","Address1","Address2","City","State","Zip","Country","Email","Phone","Weight","Length","Width","Height","Reference1","Reference2"];
      const rows=[headers];
      list.forEach(s=>{
        const c=custById[s.customer_id]||{};
        const a=parseAddr(c.address);
        const phone=String(c.phone||"").replace(/\D/g,"");
        rows.push([c.name||"","",a.line1,"",a.city,a.state,a.zip,"US",c.email||"",phone,"1","9","6","2",s.shipment_id,s.customer_id]);
      });
      return rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(",")).join("\n");
    }

    function shippoCSV(list){
      // Shippo Orders CSV format (v2 template)
      // Return label: recipient = customer (ships FROM), order ships TO Snappy Gold
      const headers=["Order Number","Order Date","Recipient Name","Company","Email","Phone","Street Line 1","Street Number","Street Line 2","City","State/Province","Zip/Postal Code","Country","Item Title","SKU","Quantity","Item Weight","Item Weight Unit","Item Price","Item Currency","Order Weight","Order Weight Unit","Order Amount","Order Currency"];
      const rows=[headers];
      const today=new Date().toISOString().slice(0,10);
      list.forEach((s,i)=>{
        const c=custById[s.customer_id]||{};
        const a=parseAddr(c.address);
        const phone=String(c.phone||"").replace(/\D/g,"");
        rows.push([
          s.shipment_id,          // Order Number = shipment ID for easy tracking
          today,                  // Order Date
          c.name||"",             // Recipient Name (customer - ships FROM here)
          "",                     // Company
          c.email||"",            // Email
          phone,                  // Phone
          a.line1,                // Street Line 1
          "",                     // Street Number
          "",                     // Street Line 2
          a.city,                 // City
          a.state,                // State/Province
          a.zip,                  // Zip/Postal Code
          "US",                   // Country
          s.item||"Gold Jewelry", // Item Title
          s.shipment_id,          // SKU
          "1",                    // Quantity
          "1",                    // Item Weight
          "lb",                   // Item Weight Unit
          "0",                    // Item Price
          "USD",                  // Item Currency
          "1",                    // Order Weight
          "lb",                   // Order Weight Unit
          "0",                    // Order Amount
          "USD"                   // Order Currency
        ]);
      });
      return rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(",")).join("\n");
    }

    function downloadCSV(filename,csv){
      const blob=new Blob([csv],{type:"text/csv"});
      const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=filename; a.click();
    }

    // Use selected IDs if any are checked, otherwise use all filtered
    const batchSource = selectedIds.size > 0
      ? filtered.filter(s => selectedIds.has(s.shipment_id))
      : filtered;
    const fedexCustomers=batchSource.filter(s=>normalizeShipType(s.shipping_type)==="fedex");
    const uspsCustomers=batchSource.filter(s=>normalizeShipType(s.shipping_type)==="usps");
    const allLabelCustomers=[...fedexCustomers,...uspsCustomers];

    // 1. FedEx return labels CSV
    if(fedexCustomers.length>0){
      downloadCSV(`${today}_fedex_labels.csv`, fedexCSV(fedexCustomers));
    }

    // 2. Shippo USPS return labels CSV
    if(uspsCustomers.length>0){
      setTimeout(()=>downloadCSV(`${today}_shippo_usps_labels.csv`, shippoCSV(uspsCustomers)), 500);
    }

    // 3. Email copy doc (all label customers)
    if(allLabelCustomers.length>0){
      setTimeout(()=>{
        let doc=`<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:Verdana,sans-serif;font-size:10pt;color:#222;max-width:700px;margin:40px auto;line-height:1.6;}h1{font-size:12pt;border-bottom:1px solid #ccc;padding-bottom:8px;}.entry{border-bottom:1px solid #eee;padding:20px 0;}.label{font-size:9pt;color:#888;font-weight:bold;text-transform:uppercase;margin-bottom:2px;}.value{margin-bottom:10px;}.subject{font-weight:bold;color:#C8953C;}.body-text{white-space:pre-wrap;background:#f9f9f9;padding:12px;border-radius:4px;border:1px solid #eee;}</style></head><body><h1>Label Email Guide — ${new Date().toLocaleDateString()}</h1>`;
        allLabelCustomers.forEach((s,i)=>{
          const c=custById[s.customer_id]||{};
          const firstName=(c.name||"").trim().split(" ")[0]||"there";
          const item=s.item||"your item";
          const isFedex=normalizeShipType(s.shipping_type)==="fedex";
          const carrierName=isFedex?"FedEx":"USPS";
          const dropText=isFedex?"drop it at any FedEx location":"hand it to your postman or drop it at any post office";
          doc+=`[${i+1}] ${s.shipment_id} | ${s.customer_id} | ${carrierName}\n`;
          doc+=`TO: ${c.email||""}\n`;
          doc+=`NAME: ${c.name||""}  |  PHONE: ${fmtPhone(c.phone)}\n`;
          doc+=`ITEM: ${item}\n\n`;
          doc+=`SUBJECT: Your prepaid ${carrierName} label is ready, ${firstName}\n\n`;
          doc+=`Hi ${firstName},\n\n`;
          doc+=`Your prepaid ${carrierName} return label is attached to this email.\n\n`;
          doc+=`Just print the label, pack your ${item} in any sturdy box or padded envelope, attach it, and ${dropText} — completely free.\n\n`;
          doc+=`Feel free to include any other pieces you'd like me to look at while I have it. I'll evaluate everything within two business days and reach out with a firm offer. Don't like the number? I send it all back at no cost.\n\n`;
          doc+=`Any questions, just reply here or call/text me at 866-613-0704.\n\n`;
          doc+=`David\nSnappy Gold\n\n`;
          doc+="-".repeat(60)+"\n\n";
        });
        doc+='</body></html>';
        const blob=new Blob([doc],{type:"text/html"});
        const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=`${today}_label_email_copy.html`; a.click();
      }, 1000);
    }

    if(allLabelCustomers.length===0){
      alert("No label shipments in the fulfill queue.");
    }
  }

  async function doBulkStage(){
    setBulkSaving(true);
    for(const id of selectedIds){
      try{await apiPost({action:"updateShipment",shipment_id:id,updates:{stage:bulkStage}});}catch(e){console.error(e);}
    }
    // Update local state via onUpdate
    selectedIds.forEach(id=>{
      const s=shipments.find(x=>x.shipment_id===id);
      if(s) onUpdate({...s,stage:bulkStage});
    });
    setSelectedIds(new Set()); setBulkModal(false); setBulkSaving(false);
  }

  return <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
    {/* Left */}
    <div style={{width:isMobile?"100%":340,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selected?"none":"flex",flexDirection:"column",background:"#fff",flexShrink:0}}>
      <div style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:8}}>
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search..." style={{flex:1,background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 10px",fontSize:12,outline:"none",color:G.text}}/>
          <SortSelect value={sortMode} onChange={setSortMode} modes={SORT_MODES}/>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center",fontSize:11,color:G.muted}}>
          <span style={{background:"#F5F0FF",color:G.purple,borderRadius:4,padding:"2px 8px",fontWeight:600}}>{kits.length} kits</span>
          <span style={{background:"#EEF4FF",color:G.blue,borderRadius:4,padding:"2px 8px",fontWeight:600}}>{labels.length} FedEx</span>
          <span style={{background:"#F0FFF4",color:G.green,borderRadius:4,padding:"2px 8px",fontWeight:600}}>{uspsLabels.length} USPS</span>
          {selectedIds.size>0&&<button onClick={()=>setBulkModal(true)} style={{marginLeft:"auto",fontSize:10,padding:"2px 10px",borderRadius:4,background:G.gold,color:"#fff",border:"none",cursor:"pointer",fontWeight:700}}>Bulk ({selectedIds.size})</button>}
        </div>
        <div style={{display:"flex",gap:4}}>
          <button onClick={()=>setShowDeferred(false)} style={{flex:1,fontSize:11,fontWeight:700,padding:"5px 0",borderRadius:6,cursor:"pointer",border:`1px solid ${!showDeferred?G.gold:G.border}`,background:!showDeferred?G.gold:"#fff",color:!showDeferred?"#fff":G.muted}}>Active</button>
          <button onClick={()=>setShowDeferred(true)} style={{flex:1,fontSize:11,fontWeight:700,padding:"5px 0",borderRadius:6,cursor:"pointer",border:`1px solid ${showDeferred?G.gold:G.border}`,background:showDeferred?G.gold:"#fff",color:showDeferred?"#fff":G.muted}}>Deferred{deferredCount>0?` (${deferredCount})`:""}</button>
          <button onClick={()=>setFlaggedOnly(v=>!v)} title="Only shipments the estimator flagged (SUS or ?)" style={{flex:1,fontSize:11,fontWeight:700,padding:"5px 0",borderRadius:6,cursor:"pointer",border:`1px solid ${flaggedOnly?G.red:G.border}`,background:flaggedOnly?G.red:"#fff",color:flaggedOnly?"#fff":G.muted}}>Flagged only</button>
        </div>
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        {filtered.length===0?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>No shipments ready to fulfill</div>:
          filtered.map(s=><ShipmentRow key={s.shipment_id} shipment={s} customer={custById[s.customer_id]} selected={selected===s.shipment_id} onClick={()=>setSelected(s.shipment_id)} onCheck={checked=>{setSelectedIds(prev=>{const n=new Set(prev);checked?n.add(s.shipment_id):n.delete(s.shipment_id);return n;});}} checked={selectedIds.has(s.shipment_id)}/>)
        }
      </div>
      <div style={{padding:"6px 12px",borderTop:`1px solid ${G.border}`,fontSize:11,color:G.muted}}>{filtered.length} shipments ready</div>
    </div>
    {/* Right */}
    {selectedShipment
      ?<div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",position:isMobile?"fixed":"relative",inset:isMobile?"0":undefined,zIndex:isMobile?100:undefined,background:isMobile?"#fff":undefined}}>
        {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
          <button onClick={()=>setSelected(null)} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← Back</button>
        </div>}
        <div style={{flex:1,overflow:"auto"}}>
          <DetailPane shipment={selectedShipment} customer={selectedCustomer} contactLogs={selectedLogs} allShipments={shipments} allCustomers={customers} onUpdate={(s,c)=>{onUpdate(s,c);}} onNewShipment={onNewShipment} onClose={()=>setSelected(null)}/>
        </div>
      </div>
      :<div style={{flex:1,display:isMobile?"none":"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
        <div style={{fontSize:40,opacity:0.3}}>◈</div>
        <div style={{fontSize:14}}>Select a shipment</div>
      </div>
    }

    {/* Upload Ship Reports Modal */}
    {uploadModal&&<UploadModal
      onProcess={processShipReports}
      onClose={()=>{setUploadModal(false);setUploadResults(null);}}
      results={uploadResults}
      uploading={uploading}
    />}
    {/* Bulk modal */}
    {bulkModal&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <div style={{background:"#fff",borderRadius:12,width:"min(400px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
        <div style={{fontWeight:700,fontSize:15,marginBottom:4,color:G.text}}>Bulk Stage Update</div>
        <div style={{fontSize:12,color:G.muted,marginBottom:16}}>{selectedIds.size} shipments selected</div>
        <Sel label="Set all to" value={bulkStage} onChange={e=>setBulkStage(e.target.value)} options={STAGES.filter(s=>s!=="estimate_only").map(v=>({value:v,label:SL[v]||v}))}/>
        <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:16}}>
          <Btn v="ghost" onClick={()=>setBulkModal(false)}>Cancel</Btn>
          <Btn v="gold" onClick={doBulkStage} disabled={bulkSaving}>{bulkSaving?"Updating...":`Update ${selectedIds.size} Shipments`}</Btn>
        </div>
      </div>
    </div>}
  </div>;
}

// ══════════════════════════════════════════════════════════
// PROCESS TAB
// ══════════════════════════════════════════════════════════

function OutboundTab({shipments,customers,contactLogs,onUpdate,onNewShipment,initialSelected}) {
  const [selected,setSelected]=useState(initialSelected||null);
  useEffect(()=>{ if(initialSelected) setSelected(initialSelected); },[initialSelected]);
  const isMobile=useIsMobile();
  const [search,setSearch]=useState("");
  const [stageFilter,setStageFilter]=useState(null);
  const [selectedIds,setSelectedIds]=useState(new Set());
  const [bulkModal,setBulkModal]=useState(false);
  const [bulkStage,setBulkStage]=useState("received");
  const [sortMode,setSortMode]=useListSort("outbound", SORT_MODES, "newest");
  const [bulkSaving,setBulkSaving]=useState(false);
  const [uploadModal,setUploadModal]=useState(false);
  const [uploadResults,setUploadResults]=useState(null);
  const [uploading,setUploading]=useState(false);

  const custById=useMemo(()=>{const m={};customers.forEach(c=>m[c.customer_id]=c);return m;},[customers]);
  const logsByCustomer=useMemo(()=>{const m={};contactLogs.forEach(l=>{if(!m[l.customer_id])m[l.customer_id]=[];m[l.customer_id].push(l);});return m;},[contactLogs]);

  const filtered=useMemo(()=>{
    let list=shipments.filter(s=>OUTBOUND_STAGES.includes(s.stage));
    if(stageFilter) list=list.filter(s=>s.stage===stageFilter);
    if(search){list=list.filter(s=>{const c=custById[s.customer_id]||{};return matchesQuery(search,s.item,c.name,c.email,c.phone,c.address,s.shipment_id,s.return_tracking,s.outbound_tracking);});}
    return sortShipments(list, sortMode, s=>new Date(s.created_at||0));
  },[shipments,search,stageFilter,custById,sortMode]);

  const counts=useMemo(()=>{const m={};shipments.filter(s=>OUTBOUND_STAGES.includes(s.stage)).forEach(s=>m[s.stage]=(m[s.stage]||0)+1);return m;},[shipments]);

  const selectedShipment=useMemo(()=>shipments.find(s=>s.shipment_id===selected),[shipments,selected]);
  const selectedCustomer=useMemo(()=>selectedShipment?custById[selectedShipment.customer_id]:null,[selectedShipment,custById]);
  const selectedLogs=useMemo(()=>selectedShipment?(logsByCustomer[selectedShipment.customer_id]||[]):[],[selectedShipment,logsByCustomer]);

  async function doBulkStage(){
    setBulkSaving(true);
    for(const id of selectedIds){
      try{await apiPost({action:"updateShipment",shipment_id:id,updates:{stage:bulkStage}});}catch(e){console.error(e);}
    }
    selectedIds.forEach(id=>{const s=shipments.find(x=>x.shipment_id===id);if(s)onUpdate({...s,stage:bulkStage});});
    setSelectedIds(new Set()); setBulkModal(false); setBulkSaving(false);
  }

  return <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
    <div style={{width:isMobile?"100%":340,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selected?"none":"flex",flexDirection:"column",background:"#fff",flexShrink:0}}>
      <div style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:8}}>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search..." style={{flex:1,minWidth:0,boxSizing:"border-box",background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 10px",fontSize:12,outline:"none",color:G.text}}/>
          <SortSelect value={sortMode} onChange={setSortMode} modes={SORT_MODES}/>
        </div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
          <button onClick={()=>setStageFilter(null)} style={{background:!stageFilter?G.gold:"transparent",color:!stageFilter?"#fff":G.muted,border:`1px solid ${!stageFilter?G.gold:G.border}`,borderRadius:20,padding:"2px 10px",fontSize:10,fontWeight:700,cursor:"pointer"}}>All {Object.values(counts).reduce((a,b)=>a+b,0)}</button>
          {OUTBOUND_STAGES.filter(s=>counts[s]).map(s=><button key={s} onClick={()=>setStageFilter(stageFilter===s?null:s)} style={{background:stageFilter===s?SC[s]+"22":"transparent",color:stageFilter===s?SC[s]:G.muted,border:`1px solid ${stageFilter===s?SC[s]+"66":G.border}`,borderRadius:20,padding:"2px 8px",fontSize:10,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>{SL[s]} {counts[s]}</button>)}
          {selectedIds.size>0&&<button onClick={()=>setBulkModal(true)} style={{marginLeft:"auto",fontSize:10,padding:"2px 10px",borderRadius:4,background:G.gold,color:"#fff",border:"none",cursor:"pointer",fontWeight:700}}>Bulk ({selectedIds.size})</button>}
        </div>
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        {filtered.length===0?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>No shipments in process</div>:
          filtered.map(s=><ShipmentRow key={s.shipment_id} shipment={s} customer={custById[s.customer_id]} selected={selected===s.shipment_id} onClick={()=>setSelected(s.shipment_id)} onCheck={checked=>{setSelectedIds(prev=>{const n=new Set(prev);checked?n.add(s.shipment_id):n.delete(s.shipment_id);return n;});}} checked={selectedIds.has(s.shipment_id)}/>)
        }
      </div>
      <div style={{padding:"6px 12px",borderTop:`1px solid ${G.border}`,fontSize:11,color:G.muted}}>{filtered.length} shipments</div>
    </div>
    <DetailPane shipment={selectedShipment} customer={selectedCustomer} contactLogs={selectedLogs} allShipments={shipments} allCustomers={customers} onUpdate={(s,c)=>{onUpdate(s,c);}} onNewShipment={onNewShipment} onClose={()=>setSelected(null)}/>
    {bulkModal&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <div style={{background:"#fff",borderRadius:12,width:"min(400px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
        <div style={{fontWeight:700,fontSize:15,marginBottom:4,color:G.text}}>Bulk Stage Update</div>
        <div style={{fontSize:12,color:G.muted,marginBottom:16}}>{selectedIds.size} shipments selected</div>
        <Sel label="Set all to" value={bulkStage} onChange={e=>setBulkStage(e.target.value)} options={STAGES.filter(s=>s!=="estimate_only").map(v=>({value:v,label:SL[v]||v}))}/>
        <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:16}}>
          <Btn v="ghost" onClick={()=>setBulkModal(false)}>Cancel</Btn>
          <Btn v="gold" onClick={doBulkStage} disabled={bulkSaving}>{bulkSaving?"Updating...":`Update ${selectedIds.size}`}</Btn>
        </div>
      </div>
    </div>}
  </div>;
}

// ══════════════════════════════════════════════════════════
// FOLLOW UP TAB
// ══════════════════════════════════════════════════════════


// ══════════════════════════════════════════════════════════
// CONVERT LEAD TO SHIPMENT MODAL
// ══════════════════════════════════════════════════════════

function ConvertLeadModal({lead, onSave, onClose}) {
  const [stage, setStage] = useState("outbound_complete");
  const [shippingType, setShippingType] = useState("kit");
  const [item, setItem] = useState(lead.item||"");
  const [estimate, setEstimate] = useState(lead.estimate||"");
  const [outboundTracking, setOutboundTracking] = useState("");
  const [returnTracking, setReturnTracking] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    await onSave({
      stage, shipping_type:shippingType, item, estimate,
      outbound_tracking:outboundTracking, return_tracking:returnTracking,
      notes, received_at:"", purchase_price:"", appraised_value:"",
      payment_method:"", payment_info:"", sent_at:""
    });
    setSaving(false);
  }

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(520px,95vw)",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <div style={{fontWeight:700,fontSize:16,marginBottom:4,color:G.text}}>Create Shipment</div>
      <div style={{fontSize:12,color:G.muted,marginBottom:20}}>{lead.name||lead.email}</div>
      <div style={{display:"flex",flexDirection:"column",gap:12}}>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
          <Sel label="Stage" value={stage} onChange={e=>setStage(e.target.value)}
            options={STAGES.filter(s=>s!=="estimate_only").map(v=>({value:v,label:SL[v]||v}))}/>
          <Sel label="Shipping Type" value={shippingType} onChange={e=>setShippingType(e.target.value)}
            options={[{value:"kit",label:"Kit"},{value:"fedex",label:"FedEx Label"},{value:"usps",label:"USPS Label"}]}/>
        </div>
        <Inp label="Item" value={item} onChange={e=>setItem(e.target.value)}/>
        <Inp label="Estimate" value={estimate} onChange={e=>setEstimate(e.target.value)}/>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
          <Inp label="Outbound Tracking" value={outboundTracking} onChange={e=>setOutboundTracking(e.target.value)} mono/>
          <Inp label="Return Tracking" value={returnTracking} onChange={e=>setReturnTracking(e.target.value)} mono/>
        </div>
        <Inp label="Notes" value={notes} onChange={e=>setNotes(e.target.value)} rows={2} placeholder="Optional"/>
      </div>
      <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:20}}>
        <Btn v="ghost" onClick={onClose}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={saving}>{saving?"Creating...":"Create Shipment"}</Btn>
      </div>
    </div>
  </div>;
}

function LeadsTab({activeCustomerEmails,onCountChange}) {
  const isMobile=useIsMobile();
  const [leads,setLeads]=useState([]);
  const [loading,setLoading]=useState(false);
  const [selected,setSelected]=useState(null);
  const [search,setSearch]=useState("");

  useEffect(()=>{loadLeads();},[]);

  async function loadLeads(){
    setLoading(true);
    try {
      const res=await apiFetch({action:"crm_leads"});
      if(res.leads) setLeads(res.leads);
    } catch(e){console.error(e);}
    setLoading(false);
  }

  const [junkEmails,setJunkEmails]=useState(()=>new Set(getJunkList()));
  const [convertModal,setConvertModal]=useState(false);

  const filtered=useMemo(()=>{
    let list=leads.filter(l=>!activeCustomerEmails.has(String(l.email).toLowerCase())&&!junkEmails.has(String(l.email).toLowerCase()));
    if(search){list=list.filter(l=>matchesQuery(search,l.name,l.email,l.item,l.phone,l.address));}
    return [...list].sort((a,b)=>new Date(b.timestamp)-new Date(a.timestamp));
  },[leads,search,activeCustomerEmails,junkEmails]);

  useEffect(()=>{if(onCountChange)onCountChange(filtered.length);},[filtered.length]);

  const sel=selected?filtered.find(l=>l.email===selected):null;

  return <div style={{flex:1,display:"flex",overflow:"hidden"}}>
    {/* Left */}
    <div style={{width:340,borderRight:`1px solid ${G.border}`,display:"flex",flexDirection:"column",background:"#fff",flexShrink:0}}>
      <div style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`,display:"flex",gap:8,alignItems:"center"}}>
        <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search leads..." style={{flex:1,background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 10px",fontSize:12,outline:"none",color:G.text}}/>
        <Btn v="ghost" small onClick={loadLeads} disabled={loading}>{loading?"…":"⟳"}</Btn>
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        {loading?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>Loading...</div>:
        filtered.length===0?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>No incomplete leads</div>:
        filtered.map(l=>{
          const ds=daysSince(l.timestamp);
          const high=parseEstHigh(l.estimate);
          return <div key={l.email} onClick={()=>setSelected(l.email===selected?null:l.email)} style={{padding:"12px 16px",cursor:"pointer",borderBottom:`1px solid ${G.border}`,background:selected===l.email?"#FFF8EE":"#fff",borderLeft:selected===l.email?`3px solid ${G.gold}`:"3px solid transparent"}} onMouseEnter={e=>{if(selected!==l.email)e.currentTarget.style.background="#FDFAF6";}} onMouseLeave={e=>{if(selected!==l.email)e.currentTarget.style.background="#fff";}}>
            <div style={{display:"flex",alignItems:"flex-start",gap:10}}>
              <Avatar name={l.name||l.email} size={32}/>
              <div style={{flex:1,minWidth:0}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                  <div style={{fontWeight:600,fontSize:13,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{l.name||l.email}</div>
                  {high>0&&<div style={{color:G.gold,fontWeight:700,fontSize:12,flexShrink:0}}>{fmt$(high)}</div>}
                </div>
                <div style={{fontSize:11,color:G.muted,marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{l.item||"(no item)"}</div>
                <div style={{display:"flex",gap:6,marginTop:5,alignItems:"center"}}>
                  <span style={{background:"#FFF3E0",color:G.orange,border:`1px solid ${G.orange}30`,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700}}>Incomplete</span>
                  {ds!==null&&<span style={{fontSize:10,color:G.muted}}>{ds}d ago</span>}
                  {l.anySent&&<span style={{fontSize:10,color:G.green}}>✓ emailed</span>}
                </div>
              </div>
            </div>
          </div>;
        })}
      </div>
      <div style={{padding:"6px 12px",borderTop:`1px solid ${G.border}`,fontSize:11,color:G.muted}}>{filtered.length} incomplete leads</div>
    </div>
    {/* Right */}
    {sel?<div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",position:isMobile?"fixed":"relative",inset:isMobile?"0":undefined,zIndex:isMobile?100:undefined,background:isMobile?"#fff":undefined}}>
      {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
        <button onClick={()=>setSelected(null)} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← Back</button>
      </div>}
      <div style={{flex:1,overflow:"auto",padding:20}}>
      <div style={{display:"flex",gap:12,alignItems:"center",marginBottom:20}}>
        <Avatar name={sel.name||sel.email} size={48}/>
        <div>
          <div style={{fontWeight:700,fontSize:18,color:G.text}}>{sel.name||"(no name)"}</div>
          <div style={{fontSize:13,color:G.muted}}>{sel.email}</div>
        </div>
      </div>
      <div style={{display:"flex",gap:8,marginBottom:20,flexWrap:"wrap"}}>
        {sel.phone&&<><a href={`tel:${sel.phone}`} style={{textDecoration:"none"}}><Btn v="green">📞 Call</Btn></a><a href={smsHref(sel.phone)} style={{textDecoration:"none"}}><Btn v="blue">💬 Text</Btn></a></>}
        {sel.email&&<a href={emailHref(sel.email)} target="_blank" rel="noopener noreferrer" style={{textDecoration:"none"}}><Btn v="ghost">✉ Email</Btn></a>}
        <Btn v="purple" onClick={()=>setConvertModal(true)}>+ Shipment</Btn>
        <Btn v="danger" onClick={()=>{
          const email=String(sel.email||"").toLowerCase();
          if(!email) return;
          addToJunkList(email);
          setSelected(null);
          setJunkEmails(prev=>new Set([...prev,email]));
        }}>✕ Remove</Btn>
      </div>
      {convertModal&&sel&&<ConvertLeadModal lead={sel} onSave={async(shipData)=>{
        try {
          // Upsert customer first
          const custRes=await apiPost({action:"upsertCustomer",data:{email:sel.email,name:sel.name,phone:sel.phone,address:sel.address||"",source:sel.source||""}});
          const custId=custRes.customer_id||custRes;
          // Create shipment
          await apiPost({action:"createShipment",data:{customer_id:custId,...shipData}});
          setConvertModal(false);
          setSelected(null);
          // Add to active emails so they filter out
          setJunkEmails(prev=>new Set([...prev,sel.email.toLowerCase()]));
        } catch(e){alert("Failed: "+e.message);}
      }} onClose={()=>setConvertModal(false)}/>}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16}}>
        <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:10}}>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Lead Details</div>
          {sel.item&&<div><div style={{fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase",marginBottom:2}}>Item</div><div style={{fontSize:13,color:G.text}}>{sel.item}</div></div>}
          {sel.estimate&&<div><div style={{fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase",marginBottom:2}}>Estimate</div><div style={{fontSize:15,fontWeight:700,color:G.gold}}>{sel.estimate}</div></div>}
          {sel.source&&<div><div style={{fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase",marginBottom:2}}>Source</div><div style={{fontSize:13,color:G.text}}>{sel.source}</div></div>}
          <div><div style={{fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase",marginBottom:2}}>Submitted</div><div style={{fontSize:13,color:G.text}}>{sel.timestamp?new Date(sel.timestamp).toLocaleDateString():""}</div></div>
          {sel.anySent&&<div style={{background:"#F0FFF4",borderRadius:6,padding:"6px 10px",fontSize:12,color:G.green,fontWeight:600}}>✓ Follow-up email sent</div>}
        </div>
        <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:10}}>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Contact</div>
          {sel.phone&&<div><div style={{fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase",marginBottom:2}}>Phone</div><div style={{fontSize:13,color:G.text}}>{fmtPhone(sel.phone)}</div></div>}
          {sel.address&&<div><div style={{fontSize:10,fontWeight:700,color:G.muted,textTransform:"uppercase",marginBottom:2}}>Address</div><div style={{fontSize:13,color:G.text}}>{sel.address}</div></div>}
          {!sel.address&&<div style={{fontSize:12,color:G.muted,fontStyle:"italic"}}>No address on file</div>}
          {!sel.phone&&<div style={{fontSize:12,color:G.muted,fontStyle:"italic"}}>No phone on file</div>}
        </div>
      </div>
      {sel.photo&&String(sel.photo).indexOf('drive.google.com')!==-1&&(()=>{
        const url=String(sel.photo);
        const fileIdMatch=url.match(/\/d\/([^\/]+)\//);
        const fileId=fileIdMatch?fileIdMatch[1]:null;
        const thumbUrl=fileId?`https://drive.google.com/thumbnail?id=${fileId}&sz=w300`:null;
        return <div style={{background:"#fff",borderRadius:10,padding:16,border:`1px solid ${G.border}`,marginTop:16}}>
          <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Photo</div>
          <a href={url} target="_blank" rel="noopener noreferrer" style={{display:"block",border:`1px solid ${G.border}`,borderRadius:8,overflow:"hidden",width:160,height:160,background:G.bg}}>
            {thumbUrl
              ?<img src={thumbUrl} alt="photo" style={{width:"100%",height:"100%",objectFit:"cover"}} onError={e=>{e.target.style.display="none";}}/>
              :<div style={{width:"100%",height:"100%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:G.muted}}>View Photo</div>}
          </a>
        </div>;
      })()}
    </div></div>:<div style={{flex:1,display:isMobile?"none":"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
      <div style={{fontSize:40,opacity:0.3}}>◈</div>
      <div style={{fontSize:14}}>Select a lead to view details</div>
    </div>}
  </div>;
}

// ══════════════════════════════════════════════════════════
// CUSTOMERS TAB
// ══════════════════════════════════════════════════════════

// Nov 28: photo estimates tied to this email in Lead Intake (stamped at the
// Variant B gate / lead form). Shown for customers with no shipment.
function LeadPhotos({email}) {
  const [state,setState]=useState({loading:true,photos:[],error:""});
  useEffect(()=>{
    let live=true;
    if(!email){setState({loading:false,photos:[],error:""});return;}
    setState({loading:true,photos:[],error:""});
    apiPost({action:"getLeadPhotos",email}).then(r=>{
      if(!live)return;
      if(r&&r.success)setState({loading:false,photos:r.photos||[],error:""});
      else setState({loading:false,photos:[],error:(r&&r.error)||"Could not load photos"});
    }).catch(e=>{if(live)setState({loading:false,photos:[],error:String(e.message||e)});});
    return()=>{live=false;};
  },[email]);
  if(state.loading) return <div style={{padding:"4px 12px",fontSize:11,color:G.muted}}>Loading photo estimates…</div>;
  if(state.error) return <div style={{padding:"4px 12px",fontSize:11,color:G.red}}>{state.error}</div>;
  if(!state.photos.length) return null;
  return <div style={{display:"flex",flexDirection:"column",gap:6}}>
    <div style={{fontSize:11,fontWeight:700,color:G.muted,padding:"0 4px",textTransform:"uppercase",letterSpacing:"0.04em"}}>📷 Photo estimates ({state.photos.length})</div>
    {state.photos.map(p=><a key={p.drive_url} href={p.drive_url} target="_blank" rel="noopener noreferrer" style={{display:"flex",gap:10,alignItems:"center",background:"#fff",borderRadius:8,padding:8,border:`1px solid ${G.border}`,textDecoration:"none"}}>
      <img src={p.thumb_url} alt="" style={{width:56,height:56,objectFit:"cover",borderRadius:6,background:G.bg,flexShrink:0}}/>
      <div style={{minWidth:0,flex:1}}>
        <div style={{fontSize:12,fontWeight:600,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.item||"(no item name)"}</div>
        {p.estimate&&<div style={{fontSize:11,color:G.gold,fontWeight:700}}>{p.estimate}</div>}
        {p.ts&&<div style={{fontSize:10,color:G.muted}}>{new Date(p.ts).toLocaleString()}</div>}
      </div>
    </a>)}
  </div>;
}

function CustomersTab({customers,shipments,contactLogs,onUpdate,onNewShipment}) {
  const isMobile=useIsMobile();
  const [search,setSearch]=useState("");
  const [selected,setSelected]=useState(null);
  const [selectedShipId,setSelectedShipId]=useState(null);

  const custById=useMemo(()=>{const m={};customers.forEach(c=>m[c.customer_id]=c);return m;},[customers]);
  const logsByCustomer=useMemo(()=>{const m={};contactLogs.forEach(l=>{if(!m[l.customer_id])m[l.customer_id]=[];m[l.customer_id].push(l);});return m;},[contactLogs]);
  const shipsByCustomer=useMemo(()=>{const m={};shipments.forEach(s=>{if(!m[s.customer_id])m[s.customer_id]=[];m[s.customer_id].push(s);});return m;},[shipments]);

  const filtered=useMemo(()=>{
    if(!search) return customers;
    return customers.filter(c=>matchesQuery(search,c.name,c.email,c.phone,c.customer_id,c.address));
  },[customers,search]);

  const selCustomer=selected?custById[selected]:null;
  const selShipments=selected?(shipsByCustomer[selected]||[]).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)):[];
  const selShipment=selectedShipId?selShipments.find(s=>s.shipment_id===selectedShipId):null;
  const selLogs=selected?(logsByCustomer[selected]||[]):[];

  return <div style={{flex:1,display:"flex",overflow:"hidden",position:"relative"}}>
    {/* Left: customer list */}
    <div style={{width:isMobile?"100%":280,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selected?"none":"flex",flexDirection:"column",background:"#fff",flexShrink:0}}>
      <div style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`}}>
        <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search customers..." style={{width:"100%",boxSizing:"border-box",background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 10px",fontSize:12,outline:"none",color:G.text}}/>
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        {filtered.map(c=>{
          const ships=shipsByCustomer[c.customer_id]||[];
          const activeShip=ships.find(s=>["ready_to_fulfill","outbound_complete","received","inspected","pending_response","pending_payment","pending_leadsonline"].includes(s.stage));
          return <div key={c.customer_id} onClick={()=>{setSelected(c.customer_id);setSelectedShipId(null);}} style={{padding:"10px 14px",cursor:"pointer",borderBottom:`1px solid ${G.border}`,background:selected===c.customer_id?"#FFF8EE":"#fff",borderLeft:selected===c.customer_id?`3px solid ${G.gold}`:"3px solid transparent"}} onMouseEnter={e=>{if(selected!==c.customer_id)e.currentTarget.style.background="#FDFAF6";}} onMouseLeave={e=>{if(selected!==c.customer_id)e.currentTarget.style.background="#fff";}}>
            <div style={{display:"flex",gap:10,alignItems:"center"}}>
              <Avatar name={c.name||c.email} size={30}/>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontWeight:600,fontSize:13,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{c.name||"(no name)"}</div>
                <div style={{fontSize:11,color:G.muted,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{c.email}</div>
                <div style={{display:"flex",gap:6,marginTop:3,alignItems:"center"}}>
                  <span style={{fontSize:10,color:G.muted}}>{ships.length} shipment{ships.length!==1?"s":""}</span>
                  {activeShip&&<Badge stage={activeShip.stage} sm/>}
                </div>
              </div>
            </div>
          </div>;
        })}
      </div>
      <div style={{padding:"6px 12px",borderTop:`1px solid ${G.border}`,fontSize:11,color:G.muted}}>{filtered.length} customers</div>
    </div>

    {/* Middle: shipment list for selected customer */}
    {selCustomer&&<div style={{width:isMobile?"100%":260,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selectedShipId?"none":"flex",flexDirection:"column",background:G.bg,flexShrink:0}}>
      {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
        <button onClick={()=>{setSelected(null);setSelectedShipId(null);}} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← Customers</button>
      </div>}
      <div style={{padding:"12px 16px",borderBottom:`1px solid ${G.border}`,background:"#fff"}}>
        <div style={{display:"flex",gap:10,alignItems:"center",marginBottom:8}}>
          <Avatar name={selCustomer.name} size={36}/>
          <div>
            <div style={{fontWeight:700,fontSize:14,color:G.text}}>{selCustomer.name||"(no name)"}</div>
            <div style={{fontSize:11,color:G.muted}}>{selCustomer.email}</div>
          </div>
        </div>
        <div style={{display:"flex",gap:6}}>
          {selCustomer.phone&&<><a href={`tel:${selCustomer.phone}`} style={{textDecoration:"none"}}><Btn v="green" small>📞</Btn></a><a href={smsHref(selCustomer.phone)} style={{textDecoration:"none"}}><Btn v="blue" small>💬</Btn></a></>}
          {selCustomer.email&&<a href={emailHref(selCustomer.email)} target="_blank" rel="noopener noreferrer" style={{textDecoration:"none"}}><Btn v="ghost" small>✉</Btn></a>}
          <Btn v="purple" small onClick={async()=>{if(!selCustomer||!onNewShipment)return;try{const res=await apiPost({action:"createShipment",data:{customer_id:selCustomer.customer_id,stage:"ready_to_fulfill"}});const shipId=(res&&res.data)||res;if(!shipId||typeof shipId!=="string"){alert("Create shipment returned no ID");return;}const realShip={shipment_id:shipId,customer_id:selCustomer.customer_id,stage:"ready_to_fulfill",created_at:new Date().toISOString()};onNewShipment(realShip);setSelectedShipId(shipId);}catch(e){alert("Failed to create shipment: "+(e.message||e));}}}>+ Ship</Btn>
        </div>
      </div>
      <div style={{flex:1,overflow:"auto",padding:8,display:"flex",flexDirection:"column",gap:6}}>
        {selShipments.length===0?<><div style={{padding:16,textAlign:"center",color:G.muted,fontSize:12}}>No shipments</div><LeadPhotos email={selCustomer.email}/></>:
        selShipments.map(s=><div key={s.shipment_id} onClick={()=>setSelectedShipId(s.shipment_id)} style={{background:"#fff",borderRadius:8,padding:"10px 12px",cursor:"pointer",border:`1px solid ${selectedShipId===s.shipment_id?G.gold:G.border}`,boxShadow:selectedShipId===s.shipment_id?"0 0 0 2px "+G.gold+"33":"none"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8}}>
            <div style={{fontSize:12,fontWeight:600,color:G.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",flex:1}}>{displayItem(s)}</div>
            {parseEstHigh(s.estimate)>0&&<div style={{fontSize:11,color:G.gold,fontWeight:700,flexShrink:0}}>{fmt$(parseEstHigh(s.estimate))}</div>}
          </div>
          <div style={{display:"flex",gap:6,marginTop:6,alignItems:"center"}}>
            <Badge stage={s.stage} sm/>
            <span style={{fontSize:10,color:G.muted}}>{s.shipment_id}</span>
          </div>
        </div>)}
      </div>
    </div>}

    {/* Right: shipment detail */}
    {selCustomer&&selShipment?<div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",position:isMobile?"fixed":"relative",inset:isMobile?"0":undefined,zIndex:isMobile?100:undefined,background:isMobile?"#fff":undefined}}>
      {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
        <button onClick={()=>setSelectedShipId(null)} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← {selCustomer.name||"Back"}</button>
      </div>}
      <DetailPane shipment={selShipment} customer={selCustomer} contactLogs={selLogs} allShipments={shipments} allCustomers={customers} onUpdate={(s,c)=>{onUpdate(s,c);}} onNewShipment={s=>{onNewShipment(s);setSelectedShipId(s.shipment_id);}} onClose={()=>setSelectedShipId(null)}/>
    </div>
    :selCustomer?<div style={{flex:1,display:isMobile?"none":"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
      <div style={{fontSize:40,opacity:0.3}}>◈</div>
      <div style={{fontSize:14}}>Select a shipment to view details</div>
      <Btn v="gold" onClick={async()=>{if(!selCustomer||!onNewShipment)return;try{const res=await apiPost({action:"createShipment",data:{customer_id:selCustomer.customer_id,stage:"ready_to_fulfill"}});const shipId=(res&&res.data)||res;if(!shipId||typeof shipId!=="string"){alert("Create shipment returned no ID");return;}const realShip={shipment_id:shipId,customer_id:selCustomer.customer_id,stage:"ready_to_fulfill",created_at:new Date().toISOString()};onNewShipment(realShip);setSelectedShipId(shipId);}catch(e){alert("Failed to create shipment: "+(e.message||e));}}}>+ New Shipment</Btn>
    </div>
    :<div style={{flex:1,display:isMobile?"none":"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:12,color:G.muted}}>
      <div style={{fontSize:40,opacity:0.3}}>◈</div>
      <div style={{fontSize:14}}>Select a customer</div>
    </div>}
  </div>;
}

// ══════════════════════════════════════════════════════════
// MAIN APP
// ══════════════════════════════════════════════════════════


function UrgentTab({shipments,customers,contactLogs,onUpdate,onNewShipment}) {
  const [selected,setSelected]=useState(null);
  const isMobile=useIsMobile();
  const custById=useMemo(()=>{const m={};customers.forEach(c=>m[c.customer_id]=c);return m;},[customers]);
  const logsByCustomer=useMemo(()=>{const m={};contactLogs.forEach(l=>{if(!m[l.customer_id])m[l.customer_id]=[];m[l.customer_id].push(l);});return m;},[contactLogs]);
  const filtered=shipments.filter(s=>s.is_urgent==="true"||s.is_urgent===true);
  const selectedShipment=useMemo(()=>shipments.find(s=>s.shipment_id===selected),[shipments,selected]);
  const selectedCustomer=useMemo(()=>selectedShipment?custById[selectedShipment.customer_id]:null,[selectedShipment,custById]);
  const selectedLogs=useMemo(()=>selectedShipment?(logsByCustomer[selectedShipment.customer_id]||[]):[],[selectedShipment,logsByCustomer]);
  return <div style={{display:"flex",flex:1,overflow:"hidden",position:"relative"}}>
    <div style={{width:isMobile?"100%":320,borderRight:isMobile?"none":`1px solid ${G.border}`,display:isMobile&&selected?"none":"flex",flexDirection:"column",background:"#fff",overflow:"hidden"}}>
      <div style={{padding:"12px 16px",borderBottom:`1px solid ${G.border}`,fontSize:12,color:G.muted}}>{filtered.length} urgent {filtered.length===1?"shipment":"shipments"}</div>
      <div style={{flex:1,overflow:"auto"}}>
        {filtered.length===0
          ?<div style={{padding:24,textAlign:"center",color:G.muted,fontSize:13}}>No urgent shipments</div>
          :filtered.map(s=>{
            const c=custById[s.customer_id]||{};
            const isSelected=selected===s.shipment_id;
            return <div key={s.shipment_id} onClick={()=>setSelected(s.shipment_id)}
              style={{padding:"12px 16px",borderBottom:`1px solid ${G.border}`,cursor:"pointer",background:isSelected?"#FFF8EE":"#fff",borderLeft:isSelected?`3px solid ${G.red}`:"3px solid transparent"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
                <div style={{display:"flex",alignItems:"center",gap:8}}>
                  <div style={{width:32,height:32,borderRadius:"50%",background:G.red,color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,fontWeight:700,flexShrink:0}}>{(c.name||"?").split(" ").map(w=>w[0]).slice(0,2).join("")}</div>
                  <div><div style={{fontWeight:600,fontSize:13,color:G.text}}>{c.name||"Unknown"}</div><div style={{fontSize:11,color:G.muted,marginTop:1}}>{displayItem(s)}</div></div>
                </div>
                {s.estimate&&<div style={{fontSize:12,fontWeight:700,color:G.gold}}>{s.estimate}</div>}
              </div>
              <div style={{display:"flex",gap:6,marginTop:4}}>
                <span style={{background:SC[s.stage]+"22",color:SC[s.stage],borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700}}>{SL[s.stage]||s.stage}</span>
                <span style={{background:"#FFE8E8",color:G.red,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700}}>🚨 Urgent</span>
              </div>
            </div>;
          })
        }
      </div>
    </div>
    {selectedShipment
      ?<div style={{display:"flex",flexDirection:"column",flex:1,overflow:"hidden",position:isMobile?"fixed":"relative",inset:isMobile?"0":undefined,zIndex:isMobile?100:undefined,background:isMobile?"#fff":undefined}}>
        {isMobile&&<div style={{padding:"10px 16px",borderBottom:`1px solid ${G.border}`,background:G.dark,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
          <button onClick={()=>setSelected(null)} style={{background:"none",border:"none",color:G.gold,fontSize:14,fontWeight:700,cursor:"pointer",padding:"4px 0",display:"flex",alignItems:"center",gap:6}}>← Back</button>
        </div>}
        <div style={{flex:1,overflow:"auto",padding:16}}>
          <DetailPane shipment={selectedShipment} customer={selectedCustomer} contactLogs={selectedLogs} allShipments={shipments} allCustomers={customers} onUpdate={onUpdate} onNewShipment={onNewShipment} onClose={()=>setSelected(null)}/>
        </div>
      </div>
      :<div style={{display:isMobile?"none":"flex",alignItems:"center",justifyContent:"center",height:"100%",color:G.muted,fontSize:13,flex:1}}>Select a shipment to view details</div>
    }
  </div>;
}

// ══════════════════════════════════════════════════════════
// ANALYTICS TAB
// ══════════════════════════════════════════════════════════

const ANALYTICS_STORAGE_KEY = "sg_analytics_settings";

function loadAnalyticsSettings() {
  try { return JSON.parse(localStorage.getItem(ANALYTICS_STORAGE_KEY)||"{}"); } catch { return {}; }
}
function saveAnalyticsSettings(s) {
  try { localStorage.setItem(ANALYTICS_STORAGE_KEY, JSON.stringify(s)); } catch {}
}

// ═══════════════════════════════════════════════════════════════════
//  SalesTab — JUN 2
//  List of sales (resale to dealers/buyers like Barry's Pawn). Supports
//  add/edit/delete. Each sale references one or more shipments (bundle).
// ═══════════════════════════════════════════════════════════════════
function SalesTab({shipments, customers}) {
  const ex = useExcludedCustomers(shipments, customers);
  const [allSales, setSales] = useState([]);
  const sales = useMemo(()=>ex.sales(allSales),[allSales,ex]);   // what every figure below reads
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [typeFilter, setTypeFilter] = useState("all");   // all | sale | loss | expected
  const [editingSale, setEditingSale] = useState(null);
  const [openLots, setOpenLots] = useState({});          // lot id → its rows are showing

  async function loadSales() {
    setLoading(true);
    try {
      const r = await apiFetch({action:"getSales"});
      setSales(r?.sales || []);
    } catch(e) { console.error(e); }
    setLoading(false);
  }
  useEffect(() => { loadSales(); }, []);

  const shipById = useMemo(() => {
    const m = {}; shipments.forEach(s => m[s.shipment_id] = s); return m;
  }, [shipments]);
  const custById = useMemo(() => {
    const m = {}; customers.forEach(c => m[c.customer_id] = c); return m;
  }, [customers]);

  // Refiner/bulk-melt sales have no linked shipment, so there's no real cost
  // basis — they were showing $0 cost / 100% profit, which inflated totals.
  // For those we IMPUTE a cost from an assumed margin (cost = revenue × (1-margin))
  // and mark it with an asterisk. The margin is editable per-sale in the Sale
  // modal (margin_assumption); blank falls back to the default below.
  // AUG 3: when a sale has no linked shipment we can't know the real cost, so
  // we impute one from an assumed margin. Raised 20 → 30 (i.e. cost = 70% of
  // revenue) to match what DW actually pays relative to resale.
  // NOTE: this is an ASSUMPTION, not a recorded cost — every imputed figure is
  // marked with * in the table so it never reads as measured.
  const UNLINKED_DEFAULT_MARGIN = 30;   // percent
  const REFINER_DEFAULT_MARGIN = UNLINKED_DEFAULT_MARGIN;  // legacy alias
  // eBay takes a cut of gross (final value fee + fixed per-order). Rather than
  // hand-discounting the sale amount — which made the books impossible to
  // reconcile against eBay's own report — record GROSS "Sold For" as the sale
  // amount and subtract the fee here as its own line.
  // EBAY_FEE_PCT: module-level (shared with computeRealizedMargin and the Rules tab).
  function isEbaySale(sale) {
    return /ebay/i.test(String(sale.buyer_name || ""));
  }
  function isRefinerSale(sale) {
    return !String(sale.shipment_ids || "").trim();
  }
  function saleAssumedMarginPct(sale) {
    const v = parseFloat(sale.margin_assumption);
    return (!isNaN(v) && v >= 0 && v < 100) ? v : REFINER_DEFAULT_MARGIN;
  }
  // Render a stored date as YYYY-MM-DD regardless of how it was stored
  // (ISO string, JS Date string, or already-short). Display-only.
  function fmtSaleDate(v) {
    const raw = String(v || "").trim();
    if (!raw) return "—";
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);   // already ISO-ish
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const d = new Date(raw);                            // JS Date string etc
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear();
      const mo = String(d.getMonth()+1).padStart(2,"0");
      const da = String(d.getDate()).padStart(2,"0");
      return `${y}-${mo}-${da}`;
    }
    return raw.slice(0,10);
  }

  // AUG 3: a row is now one of four kinds.
  //   sale          — money actually received (the default; everything pre-existing)
  //   loss          — item paid for that will never produce revenue (breakage, lost
  //                   in transit). Cost counts against you, revenue is 0.
  //   expected      — anticipated revenue not yet realised. Kept OUT of actuals so
  //                   the real numbers stay honest; totalled separately.
  //   discretionary — gifted or kept. Realized, not projected: the item left
  //                   inventory at a known value, so it counts in gross and
  //                   profit. No marketplace fee — nothing was listed or sold.
  //   melt          — one item of a settled refiner lot (Inventory → Lots writes
  //                   these). Real money; edited nowhere but the lot.
  function saleType(sale) {
    const t = String(sale.sale_type || "").toLowerCase().trim();
    return (t === "loss" || t === "expected" || t === "discretionary" || t === "melt") ? t : "sale";
  }

  function summarizeSale(sale) {
    const ids = String(sale.shipment_ids || "").split(",").map(s => s.trim()).filter(Boolean);
    const ships = ids.map(id => shipById[id]).filter(Boolean);
    const type = saleType(sale);
    const revenue = type === "loss" ? 0 : (parseFloat(sale.amount) || 0);
    let totalCost = ships.reduce((sum, s) => sum + (parseFloat(s.purchase_price) || 0), 0);
    let imputed = false;
    let assumedPct = null;
    // A typed-in cost beats any assumption — use it whenever there's no linked
    // shipment. This is how a loss with no known SHP still carries a real cost.
    const manual = parseFloat(sale.manual_cost);
    const hasManual = !isNaN(manual) && manual > 0;
    if (ships.length === 0 && hasManual) totalCost = manual;
    // Dec 14: a linked row costs its cost_basis — the part of the shipments it
    // used up — so several partial sales of one shipment add up to its paid
    // amount once, never once per row. Blank (pre-migration) = whole shipment.
    const cb = saleNum(sale.cost_basis);
    // Melt and item write-off rows always know their cost, even for stock that
    // never was a shipment.
    const fromItem = type === "melt" || isItemWriteOff(sale);
    if ((ships.length > 0 || fromItem) && cb !== null) totalCost = cb;
    // No linked shipments (refiner, bulk melt, or simply unmatched) → impute
    // cost at the assumed margin.
    if (isRefinerSale(sale) && !hasManual && revenue > 0 && !fromItem) {
      assumedPct = saleAssumedMarginPct(sale);
      totalCost = revenue * (1 - assumedPct/100);
      imputed = true;
    }
    // eBay fee: flat % of gross, computed here so the recorded amount can stay
    // gross and reconcile 1:1 against eBay's orders report.
    const isEbay = isEbaySale(sale) && type === "sale";
    const fees = isEbay ? revenue * (EBAY_FEE_PCT/100) : 0;
    const netRevenue = revenue - fees;
    const profit = netRevenue - totalCost;
    const margin = totalCost > 0 ? (profit / totalCost) * 100 : null;
    const customerNames = [...new Set(ships.map(s => custById[s.customer_id]?.name).filter(Boolean))].join(", ");
    const items = ships.map(s => s.item || s.shipment_id).filter(Boolean);
    // Back end still to come on a sale (auction/consignment). Projection only —
    // never in revenue, fees or profit above.
    const expectedExtra = type === "sale" ? Math.max(0, parseFloat(sale.expected_extra) || 0) : 0;
    return { ids, ships, totalCost, profit, margin, customerNames, items, imputed, assumedPct, fees, netRevenue, isEbay, type, hasManual, expectedExtra };
  }

  // Actuals exclude "expected" rows entirely — projections must never inflate
  // real revenue. Losses contribute cost (negative profit) but no revenue.
  const actual   = sales.filter(s => saleType(s) !== "expected");
  const lossRows = sales.filter(s => saleType(s) === "loss");
  const expRows  = sales.filter(s => saleType(s) === "expected");

  const totalRevenue = actual.reduce((sum, s) => sum + summarizeSale(s).netRevenue, 0);
  const totalGross   = actual.reduce((sum, s) => sum + (saleType(s)==="loss" ? 0 : (parseFloat(s.amount)||0)), 0);
  const totalProfit  = actual.reduce((sum, s) => sum + summarizeSale(s).profit, 0);
  const totalFees    = actual.reduce((sum, s) => sum + summarizeSale(s).fees, 0);
  const totalCostAll = actual.reduce((sum, s) => sum + summarizeSale(s).totalCost, 0);
  const totalLost    = lossRows.reduce((sum, s) => sum + summarizeSale(s).totalCost, 0);
  const totalExpected= expRows.reduce((sum, s) => sum + (parseFloat(s.amount)||0), 0)
                     + sales.reduce((sum, s) => sum + summarizeSale(s).expectedExtra, 0);
  // Discretionary is inside actual/gross/profit above — this is just its own
  // visible subtotal, so "how much did we give away or keep" stays answerable.
  const discRows     = sales.filter(s => saleType(s) === "discretionary");
  const totalDiscretionary = discRows.reduce((sum, s) => sum + (parseFloat(s.amount)||0), 0);
  const roiPct       = totalCostAll > 0 ? (totalProfit / totalCostAll) * 100 : null;

  const shown = sales.filter(s => typeFilter === "all" ? true : saleType(s) === typeFilter);

  // Footer totals: the header's arithmetic, over the rows the filter is showing.
  // Expected rows are projections — the header keeps them out of actuals, so the
  // footer does too, which is what makes All match the header line exactly. The
  // Expected view is the one place they're totalled, and it says "projected".
  const totalsOf = rows => rows.filter(x => typeFilter === "expected" || saleType(x) !== "expected").reduce((t, x) => {
    const v = summarizeSale(x);
    t.gross  += saleType(x) === "loss" ? 0 : (parseFloat(x.amount) || 0);
    t.fees   += v.fees;
    t.cost   += v.totalCost;
    t.profit += v.profit;
    t.expected += v.expectedExtra;
    t.rows++; if (v.imputed) t.imputed = true;
    return t;
  }, {gross:0, fees:0, cost:0, profit:0, expected:0, rows:0, imputed:false});
  const foot = totalsOf(shown);
  const footSkipped = shown.length - foot.rows;   // expected rows in view but not in the totals

  // Dec 14: rows that share a shipment sit together, newest group first.
  // A row joins the group of the first of its shipments that appears on
  // another shown row.
  const groupByShipment = byDate => {
    const count = {}; byDate.forEach(x=>saleIdsOf(x).forEach(id=>{count[id]=(count[id]||0)+1;}));
    const keyOf = x => saleIdsOf(x).find(id=>count[id]>1) || null;
    const seen = {}, out = [];
    byDate.forEach(x=>{
      const k = keyOf(x);
      if (!k) { out.push({sale:x,group:null}); return; }
      if (seen[k]) return;
      seen[k] = true;
      const members = byDate.filter(y=>keyOf(y)===k);
      members.forEach((y,i)=>out.push({sale:y,group:k,first:i===0,size:members.length}));
    });
    return out;
  };
  // Rows whose item note is a lot id sit under one header for the lot, collapsed
  // until clicked. The lot takes the place of its newest row. Display only: the
  // counts, filters and totals above read the rows themselves.
  const lotOf = x => (String(x.item_note||"").trim().toUpperCase().match(/^LOT-\d+$/)||[])[0] || "";
  const shownOrdered = (()=>{
    const byDate = shown.slice().sort((a,b)=>new Date(b.sale_date||b.created_at)-new Date(a.sale_date||a.created_at));
    const out = groupByShipment(byDate.filter(x=>!lotOf(x))), dateOf = x => new Date(x.sale_date||x.created_at).getTime();   // NaN (undated) never matches below
    [...new Set(byDate.map(lotOf).filter(Boolean))].forEach(id=>{
      const rows = byDate.filter(x=>lotOf(x)===id);
      const entry = {lot:{id, rows, totals:totalsOf(rows), shipments:new Set(rows.flatMap(saleIdsOf)).size, manual:rows.filter(x=>!saleIdsOf(x).length).length}};
      // Before the first older row, but never in the middle of a shipment's group.
      const at = out.findIndex(e=>e.sale ? (!e.group||e.first) && dateOf(e.sale)<=dateOf(rows[0]) : dateOf(e.lot.rows[0])<dateOf(rows[0]));
      out.splice(at<0?out.length:at, 0, entry);
    });
    return out.flatMap(e=>e.lot && openLots[e.lot.id] ? [e, ...groupByShipment(e.lot.rows)] : [e]);
  })();
  const partIdx = salesStateIndex(allSales, shipById);

  return <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",padding:24,background:G.bg}}>
    {showAdd && <SaleModal shipments={shipments} customers={customers} sales={allSales} onSave={()=>{setShowAdd(false);loadSales();}} onCancel={()=>setShowAdd(false)} initialShipmentIds={[]}/>}
    {editingSale && <SaleModal shipments={shipments} customers={customers} sales={allSales} sale={editingSale} onSave={()=>{setEditingSale(null);loadSales();}} onCancel={()=>setEditingSale(null)} initialShipmentIds={String(editingSale.shipment_ids||"").split(",").map(x=>x.trim()).filter(Boolean)}/>}

    <div style={{display:"flex",alignItems:"center",marginBottom:20,gap:14}}>
      <h2 style={{margin:0,fontSize:22,color:G.text}}>Sales</h2>
      <div style={{flex:1}}/>
      <div style={{fontSize:13,color:G.muted}}>
        Gross: <strong style={{color:G.text}}>${totalGross.toFixed(2)}</strong>
        {totalFees>0 && <>{" · "}Fees: <strong style={{color:G.red}}>−${totalFees.toFixed(2)}</strong></>}
        {" · "}Cost: <strong style={{color:G.text}}>${totalCostAll.toFixed(2)}</strong>
        {" · "}Profit: <strong style={{color:totalProfit>=0?G.green:G.red}}>${totalProfit.toFixed(2)}</strong>
        {roiPct!==null && <>{" · "}ROI: <strong style={{color:roiPct>=0?G.green:G.red}}>{roiPct.toFixed(0)}%</strong></>}
      </div>
      <Btn v="gold" onClick={()=>setShowAdd(true)}>+ Add Sale</Btn>
    </div>

    {/* Type filter + the two side ledgers kept out of actuals */}
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:14,flexWrap:"wrap"}}>
      {[["all","All"],["sale","Sales"],["melt","Melt"],["loss","Losses"],["expected","Expected"],["discretionary","Discretionary"]].map(([v,label])=>{
        const on = typeFilter===v;
        const n = v==="all" ? sales.length : sales.filter(x=>saleType(x)===v).length;
        return <button key={v} onClick={()=>setTypeFilter(v)} style={{
          padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:on?G.gold:"transparent",color:on?"#fff":G.muted,
          border:`1px solid ${on?G.gold:G.border}`}}>{label}{n>0?` ${n}`:""}</button>;
      })}
      {ex.has && <button onClick={ex.toggle} title={ex.tip} style={{padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",marginLeft:8,
        background:ex.active?G.dark:"transparent",color:ex.active?G.cream:G.muted,border:`1px solid ${ex.active?G.dark:G.border}`}}>{ex.label}</button>}
      <div style={{flex:1}}/>
      {totalLost>0 && <span style={{fontSize:12,color:G.red}}>
        Lost: <strong>−${totalLost.toFixed(2)}</strong>
      </span>}
      {totalExpected>0 && <span style={{fontSize:12,color:G.blue,marginLeft:12}} title="Expected-type rows plus the expected back end on sale rows. Not in Gross or Profit.">
        Expected: <strong>${totalExpected.toFixed(2)}</strong>
      </span>}
      {discRows.length>0 && <span style={{fontSize:12,color:G.purple,marginLeft:12}} title="Gifted or kept. Counted in Gross and Profit above — shown here so it can be told apart from money received.">
        Discretionary: <strong>{discRows.length} · ${totalDiscretionary.toFixed(2)}</strong>
      </span>}
    </div>

    {loading ? <div style={{color:G.muted}}>Loading…</div> :
     shown.length === 0 ? <div style={{padding:48,textAlign:"center",color:G.muted,background:"#fff",borderRadius:10,border:`1px solid ${G.border}`}}>
       <div style={{fontSize:32,marginBottom:12}}>💰</div>
       <div style={{fontSize:14}}>No sales recorded yet.</div>
       <div style={{fontSize:12,marginTop:6}}>Click "+ Add Sale" to record your first sale.</div>
     </div> :
     <div style={{flex:1,overflow:"auto"}}>
       <table style={{width:"100%",borderCollapse:"collapse",background:"#fff",borderRadius:10,border:`1px solid ${G.border}`}}>
         <thead>
           <tr style={{background:"#1A1816",color:G.gold,fontSize:11,letterSpacing:"0.08em",textTransform:"uppercase"}}>
             <th style={{textAlign:"left",padding:"10px 12px",borderTopLeftRadius:10}}>Date</th>
             <th style={{textAlign:"left",padding:"10px 12px"}}>Buyer</th>
             <th style={{textAlign:"left",padding:"10px 12px"}}>Items</th>
             <th style={{textAlign:"left",padding:"10px 12px"}}>Item note</th>
             <th style={{textAlign:"left",padding:"10px 12px"}}>Payment</th>
             <th style={{textAlign:"right",padding:"10px 12px"}}>Cost basis</th>
             <th style={{textAlign:"right",padding:"10px 12px"}}>Sold For</th>
             <th style={{textAlign:"right",padding:"10px 12px"}}>Fees</th>
             <th style={{textAlign:"right",padding:"10px 12px"}}>Profit</th>
             <th style={{textAlign:"right",padding:"10px 12px"}}>Margin</th>
             <th style={{padding:"10px 12px",borderTopRightRadius:10}}/>
           </tr>
         </thead>
         <tbody>
           {shownOrdered.map(({sale,group,first,size,lot}) => {
             if (lot) {
               const t = lot.totals, open = !!openLots[lot.id], num = {padding:"10px 12px",textAlign:"right"};
               const star = t.imputed && <span style={{color:G.gold,fontWeight:700}} title="Includes an assumed cost">*</span>;
               const buyers = [...new Set(lot.rows.map(x=>String(x.buyer_name||"").trim()).filter(Boolean))].join(", ");
               return <tr key={"lot-"+lot.id} onClick={()=>setOpenLots(o=>({...o,[lot.id]:!o[lot.id]}))} title={open?"Hide this lot's rows":"Show this lot's rows"}
                 style={{borderBottom:`1px solid ${G.border}`,fontSize:13,fontWeight:600,background:"#FFF8EE",cursor:"pointer"}}>
                 <td style={{padding:"10px 12px",borderLeft:`3px solid ${G.gold}`,whiteSpace:"nowrap"}}>
                   <button aria-expanded={open} style={{background:"none",border:"none",padding:0,font:"inherit",fontWeight:700,color:G.gold,cursor:"pointer"}}>{open?"▾":"▸"} {lot.id}</button>
                   <div style={{fontSize:11,fontWeight:400,color:G.muted,marginTop:2}}>{fmtSaleDate(lot.rows[0].sale_date || lot.rows[0].created_at)}</div>
                 </td>
                 <td style={{padding:"10px 12px"}}>{buyers||"—"}</td>
                 <td colSpan={3} style={{padding:"10px 12px",fontSize:12,fontWeight:400,color:G.muted}}>
                   {lot.shipments} shipment{lot.shipments!==1?"s":""}{lot.manual>0?` · ${lot.manual} with no shipment`:""}
                 </td>
                 <td style={{...num,color:G.muted}}>${t.cost.toFixed(2)}{star}</td>
                 <td style={num}>${t.gross.toFixed(2)}</td>
                 <td style={{...num,color:G.muted,fontSize:12}}>{t.fees>0 ? "−$"+t.fees.toFixed(2) : "—"}</td>
                 <td style={{...num,color:t.profit>=0?G.green:G.red}}>${t.profit.toFixed(2)}{star}</td>
                 <td style={{...num,fontSize:12,color:G.muted}}>{t.cost>0 ? (t.profit/t.cost*100).toFixed(0)+"%" : "—"}{star}</td>
                 <td/>
               </tr>;
             }
             const s = summarizeSale(sale);
             const gst = group ? partIdx[group] : null;
             const groupHead = group && first ? <tr key={"g-"+group+"-"+sale.sale_id} style={{background:"#FFF8EE"}}>
               <td colSpan={11} style={{padding:"6px 12px",fontSize:11,fontWeight:700,color:G.gold,borderLeft:`3px solid ${G.gold}`,letterSpacing:"0.04em"}}>
                 {group} · {size} sale rows{gst ? (gst.closed ? " · closed out" : ` · open — $${gst.remaining_cost.toFixed(2)} cost / $${gst.remaining_appraised.toFixed(2)} appraised left`) : ""}
               </td>
             </tr> : null;
             const tint = s.type==="loss" ? "#FFF6F6" : s.type==="expected" ? "#F5F8FF" : s.type==="discretionary" ? "#FAF4FF" : "#fff";
             const chip = s.type==="loss"
               ? <span style={{background:"#FFE8E8",color:G.red,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,marginLeft:6}}>LOSS</span>
               : s.type==="expected"
               ? <span style={{background:"#E8F0FF",color:G.blue,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,marginLeft:6}}>EXPECTED</span>
               : s.type==="discretionary"
               ? <span style={{background:"#F3E8FF",color:G.purple,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,marginLeft:6}}>DISCRETIONARY</span>
               : s.type==="melt"
               ? <span style={{background:"#FFF4E0",color:G.orange,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700,marginLeft:6}}>MELT</span>
               : null;
             return <Fragment key={sale.sale_id}>{groupHead}<tr style={{borderBottom:`1px solid ${G.border}`,fontSize:13,background:tint}}>
               <td style={{padding:"10px 12px",color:G.muted,borderLeft:group?`3px solid ${G.gold}`:undefined}}>{fmtSaleDate(sale.sale_date || sale.created_at)}</td>
               <td style={{padding:"10px 12px",fontWeight:600}}>{sale.buyer_name}{chip}</td>
               <td style={{padding:"10px 12px",fontSize:12,color:G.muted,maxWidth:300}}>
                 <div>{s.items.length} item{s.items.length!==1?"s":""}{s.customerNames?` · from ${s.customerNames}`:""}</div>
                 <div style={{fontSize:11,marginTop:2}}>{s.ids.join(", ")}{sale._shared&&" · their share only"}</div>
               </td>
               <td style={{padding:"10px 12px",fontSize:12,color:G.text,maxWidth:200}}>
                 {sale.item_note || <span style={{color:G.muted}}>—</span>}
                 {s.ids.length>0 && saleNum(sale.cost_basis)!==null && !saleTrue(sale.closes_shipment) && <div style={{fontSize:10,fontWeight:700,color:G.orange,marginTop:2}}>PARTIAL</div>}
               </td>
               <td style={{padding:"10px 12px",fontSize:12,color:G.muted,textTransform:"capitalize"}}>{sale.payment_method ? sale.payment_method.replace(/_/g," ") : "—"}</td>
               <td style={{padding:"10px 12px",textAlign:"right",color:G.muted}} title={s.imputed?`Assumed cost — no linked shipment. Imputed at ${s.assumedPct}% margin. Edit the sale to change.`:""}>
                 ${s.totalCost.toFixed(2)}{s.imputed && <span style={{color:G.gold,fontWeight:700}}>*</span>}
               </td>
               <td style={{padding:"10px 12px",textAlign:"right",fontWeight:600,fontStyle:s.type==="expected"?"italic":"normal",color:s.type==="loss"?G.muted:G.text}}>
                 {s.type==="loss" ? "—" : "$"+(parseFloat(sale.amount)||0).toFixed(2)}
                 {s.expectedExtra>0 && <div style={{fontSize:11,fontWeight:400,fontStyle:"italic",color:G.blue}}>+${s.expectedExtra.toFixed(2)} expected</div>}
               </td>
               <td style={{padding:"10px 12px",textAlign:"right",color:G.muted,fontSize:12}} title={s.isEbay?`eBay fee auto-calculated at ${EBAY_FEE_PCT}% of gross`:"No marketplace fee"}>
                 {s.fees>0 ? "−$"+s.fees.toFixed(2) : "—"}
               </td>
               <td style={{padding:"10px 12px",textAlign:"right",color:s.profit>=0?G.green:G.red,fontWeight:600}}>
                 ${s.profit.toFixed(2)}{s.imputed && <span style={{color:G.gold,fontWeight:700}}>*</span>}
               </td>
               <td style={{padding:"10px 12px",textAlign:"right",fontSize:12,color:G.muted}}>{s.margin!==null?s.margin.toFixed(0)+"%":"—"}{s.imputed && <span style={{color:G.gold,fontWeight:700}}>*</span>}</td>
               <td style={{padding:"10px 12px",textAlign:"right"}}>
                 {s.type==="melt" ? <span style={{fontSize:11,color:G.muted}} title="Written when the lot was settled">from lot</span>
                 : isItemWriteOff(sale) ? <span style={{fontSize:11,color:G.muted}} title="Written by Gift / write off on the item">from item</span> : <>
                 <Btn v="ghost" small onClick={()=>setEditingSale(allSales.find(x=>x.sale_id===sale.sale_id)||sale)}>Edit</Btn>
                 <Btn v="ghost" small onClick={async()=>{
                   if(!confirm("Delete this sale?")) return;
                   const r = await apiPost({action:"deleteSale",sale_id:sale.sale_id});
                   if(r?.success) loadSales(); else alert("Delete failed: "+(r?.error||"unknown"));
                 }}>Delete</Btn></>}
               </td>
             </tr></Fragment>;
           })}
         </tbody>
         {(()=>{
           const ft = {position:"sticky",bottom:0,background:"#F5EFE6",borderTop:`2px solid ${G.border}`,padding:"10px 12px",fontWeight:700,fontSize:13,zIndex:1};
           const num = {...ft,textAlign:"right"};
           return <tfoot>
             <tr>
               <td colSpan={5} style={{...ft,borderBottomLeftRadius:10}}>
                 {typeFilter==="expected" ? "Projected total" : "Total"}
                 <span style={{fontWeight:400,color:G.muted,marginLeft:8,fontSize:12}}>
                   {shown.length} row{shown.length!==1?"s":""}
                   {footSkipped>0 ? ` · excludes ${footSkipped} expected` : ""}
                 </span>
               </td>
               <td style={num}>${foot.cost.toFixed(2)}</td>
               <td style={num}>${foot.gross.toFixed(2)}{foot.expected>0 && <div style={{fontSize:11,fontWeight:400,fontStyle:"italic",color:G.blue}}>+${foot.expected.toFixed(2)} expected</div>}</td>
               <td style={{...num,color:foot.fees>0?G.red:G.muted,fontSize:12}}>{foot.fees>0 ? "−$"+foot.fees.toFixed(2) : "—"}</td>
               <td style={{...num,color:foot.profit>=0?G.green:G.red}}>${foot.profit.toFixed(2)}</td>
               <td style={num}/>
               <td style={{...ft,borderBottomRightRadius:10}}/>
             </tr>
           </tfoot>;
         })()}
       </table>
       {shown.some(sl=>summarizeSale(sl).imputed) && <div style={{padding:"10px 12px",fontSize:12,color:G.muted,fontStyle:"italic"}}>
         <span style={{color:G.gold,fontWeight:700}}>*</span> No linked shipment (refiner, bulk melt, or unmatched), so cost is <b>assumed</b> from a margin % (default {UNLINKED_DEFAULT_MARGIN}%, editable per sale via Edit) — not a recorded cost. Link a shipment to replace the assumption with the real purchase price. eBay fees are auto-calculated at {EBAY_FEE_PCT}% of gross and deducted before profit.
       </div>}
     </div>
    }

    <InventoryEstimatePanel
      totalProfit={totalProfit}
      totalLost={totalLost}
      totalExpected={totalExpected}
      totalCostAll={totalCostAll}
      excluding={ex.active}
    />
  </div>;
}

// ═══════════════════════════════════════════════════════════════
//  INVENTORY ESTIMATE (Aug 3)
//  A hand-maintained figure for what the unsold inventory is worth.
//  Deliberately manual for now — deriving it from appraised_value would be
//  wrong while a lot of purchased shipments still have no appraisal on file.
//  NOTE: stored in localStorage, so it is PER-DEVICE — set it on your phone
//  and the desktop won't see it. Fine for a number you revise occasionally;
//  say the word and it can move to a Script Property so it follows the account.
// ═══════════════════════════════════════════════════════════════
const INVENTORY_EST_KEY = "sg_inventory_estimate";

function InventoryEstimatePanel({totalProfit, totalLost, totalExpected, totalCostAll, excluding}) {
  const [val, setVal] = useState("");
  const [updated, setUpdated] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  // Stored server-side (Script Property) so every device sees the same number;
  // localStorage is only a cache for the instant before the fetch returns.
  useEffect(()=>{
    try {
      const raw = JSON.parse(localStorage.getItem(INVENTORY_EST_KEY) || "null");
      if (raw) { setVal(String(raw.value ?? "")); setUpdated(raw.updated || ""); }
    } catch {}
    (async()=>{
      try {
        const r = await apiPost({action:"getSetting", key_name:"inventory_estimate"});
        if (r && r.success && r.value) {
          setVal(String(r.value.value ?? "")); setUpdated(r.value.updated || "");
          try { localStorage.setItem(INVENTORY_EST_KEY, JSON.stringify(r.value)); } catch {}
        }
      } catch {}
    })();
  },[]);

  async function save(){
    const n = parseFloat(String(draft).replace(/[^0-9.]/g,""));
    if (isNaN(n) || n < 0) { alert("Enter a dollar amount, e.g. 12500"); return; }
    const r = await apiPost({action:"setSetting", key_name:"inventory_estimate", value:n});
    if (!(r && r.success)) { alert("Save failed: " + ((r && r.error) || "no response")); return; }
    try { localStorage.setItem(INVENTORY_EST_KEY, JSON.stringify(r.value)); } catch {}
    setVal(String(n)); setUpdated(r.value.updated); setEditing(false);
  }

  const inv = parseFloat(val) || 0;
  // Realised profit, plus what's still sitting in the bins and what's expected
  // to land. Losses are already inside realised profit, so they don't come off again.
  const projected = totalProfit + inv + totalExpected;

  const cell = {padding:"10px 14px"};
  const lbl  = {fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:4};

  return <div style={{marginTop:20,background:"#fff",borderRadius:10,border:`1px solid ${G.border}`,padding:16}}>
    <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:12,flexWrap:"wrap"}}>
      <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Inventory Estimate</div>
      <div style={{fontSize:11,color:G.muted}}>
        Hand-entered value of unsold stock{updated ? ` · updated ${String(updated).slice(0,10)}` : " · not set yet"}
      </div>
      <div style={{flex:1}}/>
      {!editing
        ? <Btn v="ghost" small onClick={()=>{setDraft(val);setEditing(true);}}>{val ? "Update" : "Set estimate"}</Btn>
        : <div style={{display:"flex",alignItems:"center",gap:6}}>
            <span style={{fontSize:14,fontWeight:700,color:G.gold}}>$</span>
            <input autoFocus value={draft} onChange={e=>setDraft(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter")save();if(e.key==="Escape")setEditing(false);}}
              placeholder="12500" inputMode="decimal"
              style={{width:120,padding:"6px 10px",fontSize:14,fontWeight:600,border:`1px solid ${G.gold}`,borderRadius:6,outline:"none"}}/>
            <Btn v="green" small onClick={save}>Save</Btn>
            <Btn v="ghost" small onClick={()=>setEditing(false)}>Cancel</Btn>
          </div>}
    </div>

    <div style={{display:"flex",flexWrap:"wrap",gap:10}}>
      <div style={{...cell,flex:1,minWidth:150,background:G.bg,borderRadius:8}}>
        <div style={lbl}>Realised profit</div>
        <div style={{fontSize:20,fontWeight:700,color:totalProfit>=0?G.green:G.red,fontFamily:"monospace"}}>${totalProfit.toFixed(0)}</div>
        <div style={{fontSize:10,color:G.muted,marginTop:2}}>sales, net of fees &amp; cost</div>
      </div>
      <div style={{...cell,flex:1,minWidth:150,background:"#FFF8EE",borderRadius:8}}>
        <div style={lbl}>Inventory on hand</div>
        <div style={{fontSize:20,fontWeight:700,color:G.gold,fontFamily:"monospace"}}>${inv.toFixed(0)}</div>
        <div style={{fontSize:10,color:G.muted,marginTop:2}}>your estimate{excluding?" · all customers":""}</div>
      </div>
      <div style={{...cell,flex:1,minWidth:150,background:"#F5F8FF",borderRadius:8}}>
        <div style={lbl}>Expected</div>
        <div style={{fontSize:20,fontWeight:700,color:G.blue,fontFamily:"monospace"}}>${totalExpected.toFixed(0)}</div>
        <div style={{fontSize:10,color:G.muted,marginTop:2}}>rows marked expected</div>
      </div>
      <div style={{...cell,flex:1,minWidth:150,background:"#FFF6F6",borderRadius:8}}>
        <div style={lbl}>Lost / written off</div>
        <div style={{fontSize:20,fontWeight:700,color:G.red,fontFamily:"monospace"}}>−${totalLost.toFixed(0)}</div>
        <div style={{fontSize:10,color:G.muted,marginTop:2}}>breakage, loss, gifts</div>
      </div>
      <div style={{...cell,flex:1,minWidth:170,background:G.dark,borderRadius:8}}>
        <div style={{...lbl,color:G.goldLt}}>Projected position</div>
        <div style={{fontSize:22,fontWeight:700,color:G.cream,fontFamily:"monospace"}}>${projected.toFixed(0)}</div>
        <div style={{fontSize:10,color:"#9a9188",marginTop:2}}>profit + inventory + expected · losses already in profit</div>
      </div>
    </div>
  </div>;
}

// ── Partial sales (Dec 14) — mirrors _salesStateIndex in Code.gs ──────────
// Each Sales row's cost_basis is the part of its shipments' paid amount it uses
// up, split across a bundle in proportion to what each was paid. A row with no
// cost_basis (before migrateSalesCostBasis) uses up the whole shipment and
// closes it.
const saleIdsOf = sale => String(sale.shipment_ids||"").split(",").map(x=>x.trim()).filter(Boolean);
const saleNum = v => { const n=parseFloat(String(v??"").replace(/[^0-9.\-]/g,"")); return isNaN(n)?null:n; };
const saleTrue = v => v===true || /^(true|yes|1)$/i.test(String(v??"").trim());
function salesStateIndex(sales, shipById, excludeSaleId) {
  const out = {};
  const st = id => out[id] || (out[id] = { sales:[], shares:[], consumed:0, closed:false,
    paid: parseFloat(shipById[id]?.purchase_price)||0, appraised: parseFloat(shipById[id]?.appraised_value)||0 });
  (sales||[]).forEach(sale => {
    if (excludeSaleId && sale.sale_id===excludeSaleId) return;
    const ids = saleIdsOf(sale); if (!ids.length) return;
    // Bundle split by what each shipment still had left (rows in sheet order).
    const leftOf = id => Math.max(0, st(id).paid - st(id).consumed);
    const leftTotal = ids.reduce((t,id)=>t+leftOf(id),0);
    const paidTotal = ids.reduce((t,id)=>t+st(id).paid,0);
    const cb = saleNum(sale.cost_basis), legacy = cb===null;
    const shares = {}; ids.forEach(id => { shares[id] = leftTotal>0 ? leftOf(id)/leftTotal : (paidTotal>0 ? st(id).paid/paidTotal : 1/ids.length); });
    ids.forEach(id => {
      const x = st(id), share = shares[id];
      x.sales.push(sale); x.shares.push(share);
      x.consumed += legacy ? x.paid : cb*share;
      if (legacy || saleTrue(sale.closes_shipment)) x.closed = true;
    });
  });
  Object.values(out).forEach(x => {
    x.remaining_cost = Math.max(0, Math.round((x.paid - x.consumed)*100)/100);
    x.remaining_appraised = x.paid>0 ? Math.max(0, x.appraised*(x.remaining_cost/x.paid)) : (x.consumed>0 ? 0 : x.appraised);
  });
  return out;
}

// SaleModal — add or edit a sale
function SaleModal({shipments, customers, sale, sales, onSave, onCancel, initialShipmentIds}) {
  const isEdit = !!sale;
  const [buyerName, setBuyerName] = useState(sale?.buyer_name || "");
  const [amount, setAmount] = useState(sale?.amount || "");
  const [paymentMethod, setPaymentMethod] = useState(sale?.payment_method || "");
  const [saleDate, setSaleDate] = useState(sale?.sale_date || new Date().toISOString().slice(0,10));
  const [notes, setNotes] = useState(sale?.notes || "");
  const [selectedShipIds, setSelectedShipIds] = useState(initialShipmentIds || []);
  const [shipFilter, setShipFilter] = useState("");
  const [saving, setSaving] = useState(false);
  // Refiner/bulk-melt sale: metal sold to a refiner can't be tied to one inbound
  // shipment (many items pooled into one melt), so allow recording without a link.
  const [refinerSale, setRefinerSale] = useState(!!(sale && String(sale.shipment_ids||"").trim()==="" ));
  const [marginAssumption, setMarginAssumption] = useState(sale?.margin_assumption ?? "");
  // sale | loss | expected | discretionary
  const [entryType, setEntryType] = useState(() => {
    const t = String(sale?.sale_type || "").toLowerCase().trim();
    return (t === "loss" || t === "expected" || t === "discretionary") ? t : "sale";
  });
  // Typed-in cost for rows with no linked shipment — a loss usually has no SHP
  // to point at, but you still know roughly what you paid.
  const [manualCost, setManualCost] = useState(sale?.manual_cost ?? "");
  const [expectedExtra, setExpectedExtra] = useState(sale?.expected_extra ?? "");
  // Dec 14: partial sales. Cost basis pre-fills with what's left of the linked
  // shipments' cost; "Closes out" defaults to cost basis ≥ remaining until the
  // box is touched.
  const [costBasis, setCostBasis] = useState(sale && String(sale.cost_basis??"").trim()!=="" ? String(sale.cost_basis) : null);  // null = follow remaining
  const [itemNote, setItemNote] = useState(sale?.item_note || "");
  const [closesTouched, setClosesTouched] = useState(!!(sale && String(sale.closes_shipment??"").trim()!=="" && String(sale.cost_basis??"").trim()!==""));
  const [closesChecked, setClosesChecked] = useState(saleTrue(sale?.closes_shipment));

  const custById = useMemo(() => {
    const m = {}; customers.forEach(c => m[c.customer_id] = c); return m;
  }, [customers]);

  // Eligible shipments: we own the item once paid (pending_leadsonline) or done (complete)
  const eligible = useMemo(() => {
    const eligibleStages = ["complete","pending_leadsonline"];
    return shipments
      .filter(s => eligibleStages.includes(s.stage) || selectedShipIds.includes(s.shipment_id))
      .map(s => ({
        ...s,
        customerName: custById[s.customer_id]?.name || "",
        searchKey: `${s.shipment_id} ${s.item||""} ${custById[s.customer_id]?.name||""}`.toLowerCase(),
      }))
      .filter(s => !shipFilter || s.searchKey.includes(shipFilter.toLowerCase()))
      .sort((a,b) => new Date(b.purchased_at||b.created_at) - new Date(a.purchased_at||a.created_at));
  }, [shipments, custById, shipFilter, selectedShipIds]);

  function toggleShipment(shipId) {
    setSelectedShipIds(prev => prev.includes(shipId) ? prev.filter(x=>x!==shipId) : [...prev, shipId]);
  }

  async function save() {
    if (!buyerName.trim()) { alert("Buyer name required"); return; }
    if (entryType === "loss") {
      if (!amount || isNaN(parseFloat(amount))) setAmount("0");
    } else if (!amount || isNaN(parseFloat(amount))) { alert("Amount must be a number"); return; }
    // AUG 3: linking is now OPTIONAL. Previously you had to either link a
    // shipment or tick "Refiner / bulk melt" — so unmatched sales got labelled
    // as refiner melts just to get past this gate, which polluted the data.
    // An unlinked sale simply gets an imputed cost, clearly marked with * .
    if (cbTooBig) { alert(`Cost basis $${cbValue.toFixed(2)} is more than the remaining cost $${remainingCost.toFixed(2)}`); return; }
    setSaving(true);
    try {
      const action = isEdit ? "updateSale" : "addSale";
      const unlinked = refinerSale || selectedShipIds.length === 0;
      const shipIdsStr = unlinked ? "" : selectedShipIds.join(",");
      // Only stamp "[Refiner sale]" when the box is actually ticked — an
      // unlinked eBay/retail sale is not a refiner melt.
      const noteStr = refinerSale && notes.trim() && !/refiner/i.test(notes) ? ("[Refiner sale] " + notes.trim()) : (refinerSale && !notes.trim() ? "[Refiner sale]" : notes.trim());
      const marginStr = unlinked ? String(marginAssumption ?? "").trim() : "";
      const fields = {buyer_name:buyerName.trim(),amount:parseFloat(amount).toFixed(2),payment_method:paymentMethod,sale_date:saleDate,notes:noteStr,shipment_ids:shipIdsStr,margin_assumption:marginStr,
        sale_type: entryType,
        // Only a sale carries a back end; clear it if the row is re-typed.
        expected_extra: entryType === "sale" && parseFloat(expectedExtra) > 0 ? parseFloat(expectedExtra).toFixed(2) : "",
        manual_cost: String(manualCost ?? "").trim() === "" ? "" : String(parseFloat(manualCost) || ""),
        item_note: itemNote.trim(),
        // Partial sales: linked rows only. Unlinked rows keep manual/imputed cost.
        cost_basis: unlinked ? "" : cbValue.toFixed(2),
        closes_shipment: unlinked ? "" : (closes ? "TRUE" : "FALSE")};
      const payload = isEdit
        ? {action,sale_id:sale.sale_id,updates:fields}
        : {action,data:fields};
      const r = await apiPost(payload);
      if (r?.success) onSave(); else alert("Save failed: "+(r?.error||"unknown"));
    } catch(e) { alert("Save failed: "+(e.message||e)); }
    setSaving(false);
  }

  // What the OTHER sale rows left on the selected shipments.
  const shipByIdAll = useMemo(()=>{ const m={}; shipments.forEach(s=>m[s.shipment_id]=s); return m; },[shipments]);
  const partState = useMemo(()=>salesStateIndex(sales, shipByIdAll, sale?.sale_id), [sales, shipByIdAll, sale]);
  const linkedIds = refinerSale ? [] : selectedShipIds;
  const remainingCost = Math.round(linkedIds.reduce((t,id)=>t+(partState[id] ? partState[id].remaining_cost : (parseFloat(shipByIdAll[id]?.purchase_price)||0)),0)*100)/100;
  const cbValue = costBasis===null ? remainingCost : (saleNum(costBasis) ?? 0);
  const closesDefault = cbValue >= remainingCost - 0.005;
  const closes = closesTouched ? closesChecked : closesDefault;
  const cbTooBig = linkedIds.length>0 && cbValue > remainingCost + 0.005;
  // Remaining after this sale: cost_basis split across the shipments by paid.
  const after = (()=>{
    const paidTotal = linkedIds.reduce((t,id)=>t+(parseFloat(shipByIdAll[id]?.purchase_price)||0),0);
    let cost=0, appr=0;
    linkedIds.forEach(id=>{
      const s = shipByIdAll[id]||{}, paid = parseFloat(s.purchase_price)||0, ap = parseFloat(s.appraised_value)||0;
      const before = partState[id] ? partState[id].remaining_cost : paid;
      // same split as the backend: by what's left, else by paid
      const share = remainingCost>0 ? before/remainingCost : (paidTotal>0 ? paid/paidTotal : 1/linkedIds.length);
      const left = Math.max(0, before - cbValue*share);
      cost += left; appr += paid>0 ? ap*(left/paid) : 0;
    });
    return {cost, appr};
  })();
  const totalCost = linkedIds.length ? cbValue : 0;
  const profit = (parseFloat(amount) || 0) - totalCost;

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:20}} onClick={e=>e.target===e.currentTarget&&onCancel()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(700px,95vw)",maxHeight:"90vh",overflow:"auto",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <h2 style={{margin:"0 0 6px",fontSize:18,color:G.text}}>{isEdit ? "Edit Sale" : "Record New Sale"}</h2>
      <div style={{fontSize:13,color:G.muted,marginBottom:18}}>Track what you sold, to whom, for how much.</div>

      <div style={{marginBottom:14}}>
        <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:6,textTransform:"uppercase",letterSpacing:0.5}}>Entry type</label>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          {[["sale","💵 Sale","Money received"],
            ["loss","⚠️ Loss","Paid for, no revenue — breakage, lost in transit"],
            ["expected","📈 Expected","Anticipated, not yet realised"],
            ["discretionary","🎁 Discretionary","Gifted or kept — record what it could have sold for"]].map(([v,label,hint])=>{
            const on = entryType===v;
            const col = v==="loss"?G.red:v==="expected"?G.blue:v==="discretionary"?G.purple:G.green;
            return <div key={v} onClick={()=>setEntryType(v)} title={hint} style={{
              flex:1,minWidth:130,textAlign:"center",padding:"9px 6px",borderRadius:6,fontSize:13,fontWeight:600,cursor:"pointer",
              border:`1px solid ${on?col:G.border}`,background:on?col+"18":"#fff",color:on?col:G.muted}}>{label}</div>;
          })}
        </div>
        <div style={{fontSize:11,color:G.muted,marginTop:6,lineHeight:1.45}}>
          {entryType==="sale" && "Counts toward revenue and profit."}
          {entryType==="loss" && "No revenue — the cost below counts against profit. Amount is ignored."}
          {entryType==="expected" && "Kept out of actual revenue and profit; totalled separately so projections never inflate the real numbers."}
          {entryType==="discretionary" && "Gifted or kept. Counts toward gross and profit like a sale — no marketplace fees, since nothing was listed."}
        </div>
      </div>

      {/* Manual cost — the only way a loss with no linked shipment carries a cost */}
      <div style={{marginBottom:14}}>
        <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>
          Cost {selectedShipIds.length>0 ? "(overridden by linked shipment)" : "(optional — what you paid)"}
        </label>
        <input value={manualCost} onChange={e=>setManualCost(e.target.value)} placeholder="e.g. 250"
          inputMode="decimal" disabled={selectedShipIds.length>0}
          style={{width:160,padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,
            background:selectedShipIds.length>0?"#F5F5F3":"#fff"}}/>
        <div style={{fontSize:11,color:G.muted,marginTop:4}}>
          {selectedShipIds.length>0
            ? "A shipment is linked, so its purchase price is used."
            : "Enter it if you know it — that replaces the assumed cost and drops the *."}
        </div>
      </div>

      <label style={{display:"flex",alignItems:"center",gap:8,padding:"10px 12px",marginBottom:16,border:`1px solid ${refinerSale?G.gold:G.border}`,borderRadius:8,background:refinerSale?"#FFF8EE":"#fff",cursor:"pointer",fontSize:13,color:G.text}}>
        <input type="checkbox" checked={refinerSale} onChange={e=>setRefinerSale(e.target.checked)} style={{width:16,height:16}}/>
        <span><b>Refiner / bulk melt</b> — metal pooled and sold to a refiner. Tick only if this really was a melt; for an unmatched eBay or retail sale just leave the shipment list empty.</span>
      </label>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:14}}>
        <div>
          <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Buyer name</label>
          <input value={buyerName} onChange={e=>setBuyerName(e.target.value)} placeholder="e.g. Barry's Pawn" style={{width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box"}}/>
        </div>
        <div>
          <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>
            {entryType==="discretionary" ? "Value (what it could have sold for)" : "Sale amount ($)"}
          </label>
          <input type="number" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="535.00" style={{width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box"}}/>
          {entryType==="sale" && <div style={{marginTop:10}}>
            <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Expected back-end ($)</label>
            <input type="number" step="0.01" value={expectedExtra} onChange={e=>setExpectedExtra(e.target.value)} placeholder="optional" style={{width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box"}}/>
            <div style={{fontSize:11,color:G.muted,marginTop:4,lineHeight:1.45}}>Additional revenue you expect later (auction/consignment back end). Not counted as actual until you move it into Sale amount.</div>
          </div>}
        </div>
        <div>
          <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Payment method</label>
          <select value={paymentMethod} onChange={e=>setPaymentMethod(e.target.value)} style={{width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box",background:"#fff"}}>
            <option value="">— select —</option>
            <option value="cash">Cash</option>
            <option value="check">Check</option>
            <option value="zelle">Zelle</option>
            <option value="venmo">Venmo</option>
            <option value="ach">ACH / Wire</option>
            <option value="credit_card">Credit card</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Sale date</label>
          <input type="date" value={saleDate} onChange={e=>setSaleDate(e.target.value)} style={{width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box"}}/>
        </div>
      </div>

      <div style={{marginBottom:14}}>
        <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Notes</label>
        <textarea value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Anything worth remembering — payment terms, condition adjustments, etc." rows={2} style={{width:"100%",padding:10,fontSize:14,fontFamily:"inherit",border:`1px solid ${G.border}`,borderRadius:6,resize:"vertical",boxSizing:"border-box"}}/>
      </div>

      {refinerSale ? (
        <div style={{marginBottom:14,padding:"12px 14px",border:`1px dashed ${G.border}`,borderRadius:8,background:"#FAFAF8",fontSize:13,color:G.muted}}>
          Refiner sale — not linked to individual shipments. Enter the total refiner payout as the sale amount. Use the notes field for weight, purity, and which bins/batch this covered.
          <div style={{marginTop:10,display:"flex",alignItems:"center",gap:8}}>
            <label style={{fontSize:12,fontWeight:600,color:G.text,whiteSpace:"nowrap"}}>Assumed margin %</label>
            <input value={marginAssumption} onChange={e=>setMarginAssumption(e.target.value)} placeholder="30"
              inputMode="decimal"
              style={{width:80,padding:"6px 8px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6}}/>
            <span style={{fontSize:11,color:G.muted}}>
              cost = {(() => { const m=parseFloat(marginAssumption); const pct=(!isNaN(m)&&m>=0&&m<100)?m:30; return (100-pct).toFixed(0); })()}% of revenue · blank = 30% default
            </span>
          </div>
        </div>
      ) : (
      <div style={{marginBottom:14}}>
        <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>
          Shipments sold ({selectedShipIds.length} selected{selectedShipIds.length>0 && `, cost basis $${totalCost.toFixed(2)}, profit $${profit.toFixed(2)}`})
        </label>
        <input value={shipFilter} onChange={e=>setShipFilter(e.target.value)} placeholder="Filter by name, item, or shipment ID…" style={{width:"100%",padding:"8px 12px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box",marginBottom:8}}/>
        {selectedShipIds.length === 0 && (
          <div style={{marginBottom:8,padding:"8px 10px",background:"#FFF8EE",border:`1px solid ${G.gold}55`,borderRadius:6,fontSize:12,color:G.text,lineHeight:1.45}}>
            No shipment linked — that's fine. Cost will be <b>assumed</b> at 30% margin (cost = 70% of the sale amount) and shown with a <b>*</b> so it never reads as a real figure. Link one whenever you know which inbound it came from.
          </div>
        )}
        <div style={{border:`1px solid ${G.border}`,borderRadius:6,maxHeight:260,overflow:"auto"}}>
          {eligible.length === 0 ? <div style={{padding:14,color:G.muted,fontSize:13}}>No purchased shipments match.</div> :
            eligible.map(s => {
              const sel = selectedShipIds.includes(s.shipment_id);
              return <div key={s.shipment_id} onClick={()=>toggleShipment(s.shipment_id)} style={{padding:"10px 12px",borderBottom:`1px solid ${G.border}`,cursor:"pointer",background:sel?"#FFF8E1":"#fff",display:"flex",alignItems:"center",gap:10}}>
                <input type="checkbox" checked={sel} readOnly style={{cursor:"pointer"}}/>
                <div style={{flex:1,fontSize:13}}>
                  <div style={{fontWeight:600}}>{s.shipment_id} · {s.customerName}</div>
                  <div style={{fontSize:12,color:G.muted}}>{s.item || "(no item)"}</div>
                </div>
                <div style={{fontSize:12,color:G.muted,textAlign:"right"}}>
                  <div>Cost: ${parseFloat(s.purchase_price||0).toFixed(2)}</div>
                  {partState[s.shipment_id] && <div style={{color:partState[s.shipment_id].closed?G.red:G.orange}}>
                    {partState[s.shipment_id].closed ? "closed out" : `$${partState[s.shipment_id].remaining_cost.toFixed(2)} left · ${partState[s.shipment_id].sales.length} sale${partState[s.shipment_id].sales.length!==1?"s":""}`}
                  </div>}
                </div>
              </div>;
            })}
        </div>
      </div>
      )}

      {/* Dec 14: partial sales */}
      <div style={{marginBottom:14}}>
        <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Item</label>
        <input value={itemNote} onChange={e=>setItemNote(e.target.value)} placeholder="Which piece this was, e.g. 14K rope chain (of 3 items)"
          style={{width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box"}}/>
      </div>
      {linkedIds.length>0 && <div style={{marginBottom:16,padding:"12px 14px",border:`1px solid ${cbTooBig?G.red:G.border}`,borderRadius:8,background:"#FCFAF6"}}>
        <div style={{display:"flex",alignItems:"flex-end",gap:14,flexWrap:"wrap"}}>
          <div>
            <label style={{display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5}}>Cost basis ($)</label>
            <input type="number" step="0.01" min="0" value={costBasis===null ? remainingCost.toFixed(2) : costBasis}
              onChange={e=>setCostBasis(e.target.value)}
              style={{width:140,padding:"10px 12px",fontSize:14,border:`1px solid ${cbTooBig?G.red:G.border}`,borderRadius:6}}/>
          </div>
          <div style={{fontSize:12,color:G.muted,paddingBottom:10}}>
            of ${remainingCost.toFixed(2)} remaining cost
            {costBasis!==null && <button type="button" onClick={()=>setCostBasis(null)} style={{marginLeft:8,background:"none",border:"none",color:G.gold,cursor:"pointer",fontSize:12,padding:0,textDecoration:"underline"}}>use all</button>}
          </div>
          <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:G.text,cursor:"pointer",paddingBottom:10}}>
            <input type="checkbox" checked={closes} onChange={e=>{setClosesTouched(true);setClosesChecked(e.target.checked);}} style={{width:16,height:16}}/>
            Closes out shipment
          </label>
        </div>
        {cbTooBig && <div style={{fontSize:12,color:G.red,marginTop:6}}>More than the remaining cost.</div>}
        <div style={{fontSize:12,color:G.text,marginTop:8}}>
          Remaining after this sale: <b>${after.cost.toFixed(2)}</b> cost / <b>${after.appr.toFixed(2)}</b> appraised
          {closes && after.cost>0.005 && <span style={{color:G.orange}}> — closing out leaves this unaccounted in inventory</span>}
        </div>
      </div>}

      <div style={{display:"flex",justifyContent:"flex-end",gap:10}}>
        <Btn v="ghost" onClick={onCancel} disabled={saving}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={saving}>{saving ? "Saving…" : (isEdit ? "Save changes" : "Record sale")}</Btn>
      </div>
    </div>
  </div>;
}

function AnalyticsTab({shipments, customers}) {
  const today = new Date();
  const thirtyDaysAgo = new Date(today); thirtyDaysAgo.setDate(today.getDate()-30);
  const fmt$ = n => n!=null&&n!==""&&!isNaN(Number(n)) ? "$"+Number(n).toLocaleString(undefined,{minimumFractionDigits:0,maximumFractionDigits:0}) : "—";
  const fmtN = n => n!=null&&n!==""&&!isNaN(Number(n)) ? Number(n).toLocaleString(undefined,{minimumFractionDigits:0,maximumFractionDigits:0}) : "—";

  // Date range state
  const [range, setRange] = useState("all"); // "all" | "30d" | "custom"
  const [customFrom, setCustomFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate()-30);
    return d.toISOString().slice(0,10);
  });
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0,10));

  // Settings state
  const [showSettings, setShowSettings] = useState(false);
  const saved = loadAnalyticsSettings();
  const [inboundCost, setInboundCost] = useState(saved.inboundCost ?? 14);
  const [outboundCost, setOutboundCost] = useState(saved.outboundCost ?? 7);
  const [adSpendEntries, setAdSpendEntries] = useState(saved.adSpendEntries || []); // [{month:"2026-03", amount:1800}]
  const [adSpendInput, setAdSpendInput] = useState({month: new Date().toISOString().slice(0,7), amount:""});

  function saveSettings(updates={}) {
    const s = { inboundCost, outboundCost, adSpendEntries, ...updates };
    saveAnalyticsSettings(s);
  }

  // Filter shipments by date range
  const filtered = useMemo(() => {
    if (range === "all") return shipments;
    const from = range === "30d" ? thirtyDaysAgo : new Date(customFrom+"T00:00:00");
    const to   = range === "custom" ? new Date(customTo+"T23:59:59") : today;
    return shipments.filter(s => {
      const d = new Date(s.created_at);
      return d >= from && d <= to;
    });
  }, [shipments, range, customFrom, customTo]);

  // Compute metrics
  const metrics = useMemo(() => {
    const purchased  = filtered.filter(s => ["complete","pending_leadsonline","pending_payment"].includes(s.stage));
    const returned   = filtered.filter(s => s.stage === "returned");
    const received   = filtered.filter(s => ["received","inspected","pending_response"].includes(s.stage));
    const outbound   = filtered.filter(s => s.stage === "outbound_complete");
    const kits       = filtered.filter(s => s.stage === "outbound_complete" && normalizeShipType(s.shipping_type) === "kit");

    const revenue    = purchased.reduce((sum,s) => sum + (parseFloat(s.appraised_value)||0), 0);
    const projectedOutbound = outbound.reduce((sum,s) => {
      const parts = String(s.estimate||"").replace(/[$,]/g,"").split(/[–\-]/).map(p=>parseFloat(p.trim())).filter(n=>!isNaN(n));
      return sum + (parts.length ? Math.max(...parts) : 0);
    }, 0);
    const projectedReceived = received.reduce((sum,s) => {
      const parts = String(s.estimate||"").replace(/[$,]/g,"").split(/[–\-]/).map(p=>parseFloat(p.trim())).filter(n=>!isNaN(n));
      return sum + (parts.length ? Math.max(...parts) : 0);
    }, 0);
    const purchaseCosts = purchased.reduce((sum,s) => sum + (parseFloat(s.purchase_price)||0), 0);
    const inboundTotal  = (purchased.length + returned.length + received.length) * Number(inboundCost);
    const outboundTotal = kits.length * Number(outboundCost);

    // Ad spend for range
    let adSpend = 0;
    if (range === "all") {
      adSpend = adSpendEntries.reduce((sum,e) => sum + (parseFloat(e.amount)||0), 0);
    } else {
      const from = range === "30d" ? thirtyDaysAgo : new Date(customFrom+"T00:00:00");
      const to   = range === "custom" ? new Date(customTo+"T23:59:59") : today;
      adSpend = adSpendEntries.filter(e => {
        const d = new Date(e.month+"-01");
        return d >= new Date(from.getFullYear(), from.getMonth(), 1) &&
               d <= new Date(to.getFullYear(), to.getMonth(), 1);
      }).reduce((sum,e) => sum + (parseFloat(e.amount)||0), 0);
    }

    const totalCosts = purchaseCosts + inboundTotal + outboundTotal + adSpend;
    const grossProfit = revenue - purchaseCosts - inboundTotal - outboundTotal;
    const netProfit   = grossProfit - adSpend;

    // Stage counts
    const stageCounts = {};
    filtered.forEach(s => { stageCounts[s.stage] = (stageCounts[s.stage]||0)+1; });

    const completeCount = purchased.length + returned.length;
    const marginPerPurchase = purchased.length > 0 ? (revenue - purchaseCosts) / purchased.length : 0;
    const marginPerComplete = completeCount > 0 ? (revenue - purchaseCosts) / completeCount : 0;

    return { revenue, purchaseCosts, inboundTotal, outboundTotal, adSpend, totalCosts, grossProfit, netProfit, stageCounts,
      purchasedCount: purchased.length, returnedCount: returned.length, receivedCount: received.length,
      outboundCount: outbound.length, kitsCount: kits.length, completeCount,
      marginPerPurchase, marginPerComplete };
  }, [filtered, inboundCost, outboundCost, adSpendEntries]);

  // KPI card component
  function KPI({label, value, sub, color, big}) {
    return <div style={{background:"#fff",borderRadius:10,padding:"16px 20px",border:`1px solid ${G.border}`,flex:1,minWidth:140}}>
      <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:6}}>{label}</div>
      <div style={{fontSize:big?28:22,fontWeight:700,color:color||G.text,fontFamily:"monospace"}}>{value}</div>
      {sub&&<div style={{fontSize:11,color:G.muted,marginTop:4}}>{sub}</div>}
    </div>;
  }

  // Pipeline bar chart
  const PIPELINE_STAGES = [
    {key:"ready_to_fulfill", label:"Fulfill"},
    {key:"outbound_complete", label:"Outbound"},
    {key:"received", label:"Received"},
    {key:"inspected", label:"Inspected"},
    {key:"complete", label:"Complete"},
    {key:"purchased", label:"Purchased"},
    {key:"returned", label:"Returned"},
    {key:"dead", label:"Dead"},
  ];
  const maxCount = Math.max(...PIPELINE_STAGES.map(s => metrics.stageCounts[s.key]||0), 1);

  return <div style={{flex:1,overflow:"auto",padding:20,display:"flex",flexDirection:"column",gap:20}}>

    {/* Date range selector */}
    <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
      <div style={{fontSize:13,fontWeight:700,color:G.text}}>Period:</div>
      {[["all","All Time"],["30d","Last 30 Days"],["custom","Custom"]].map(([v,l])=>
        <button key={v} onClick={()=>setRange(v)} style={{padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:range===v?G.gold:"transparent",color:range===v?"#fff":G.muted,
          border:`1px solid ${range===v?G.gold:G.border}`}}>{l}</button>
      )}
      {range==="custom"&&<>
        <input type="date" value={customFrom} onChange={e=>setCustomFrom(e.target.value)} style={{padding:"4px 8px",borderRadius:6,border:`1px solid ${G.border}`,fontSize:12}}/>
        <span style={{fontSize:12,color:G.muted}}>to</span>
        <input type="date" value={customTo} onChange={e=>setCustomTo(e.target.value)} style={{padding:"4px 8px",borderRadius:6,border:`1px solid ${G.border}`,fontSize:12}}/>
      </>}
      <div style={{flex:1}}/>
      <button onClick={()=>setShowSettings(s=>!s)} style={{padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
        background:showSettings?G.dark:"transparent",color:showSettings?"#fff":G.muted,border:`1px solid ${showSettings?G.dark:G.border}`}}>
        ⚙ Settings
      </button>
    </div>

    {/* Settings panel */}
    {showSettings&&<div style={{background:"#fff",borderRadius:10,padding:20,border:`1px solid ${G.border}`,display:"flex",flexDirection:"column",gap:16}}>
      <div style={{fontSize:12,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Cost Settings</div>
      <div style={{display:"flex",gap:16,flexWrap:"wrap"}}>
        <div>
          <div style={{fontSize:11,color:G.muted,marginBottom:4}}>Inbound shipping cost per package ($)</div>
          <input type="number" value={inboundCost} onChange={e=>setInboundCost(e.target.value)}
            onBlur={()=>saveSettings({inboundCost})}
            style={{width:100,padding:"6px 10px",borderRadius:6,border:`1px solid ${G.border}`,fontSize:14,fontWeight:700}}/>
        </div>
        <div>
          <div style={{fontSize:11,color:G.muted,marginBottom:4}}>Outbound kit shipping cost ($)</div>
          <input type="number" value={outboundCost} onChange={e=>setOutboundCost(e.target.value)}
            onBlur={()=>saveSettings({outboundCost})}
            style={{width:100,padding:"6px 10px",borderRadius:6,border:`1px solid ${G.border}`,fontSize:14,fontWeight:700}}/>
        </div>
      </div>
      <div>
        <div style={{fontSize:12,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:8}}>Ad Spend by Month</div>
        <div style={{display:"flex",gap:8,alignItems:"center",marginBottom:10}}>
          <input type="month" value={adSpendInput.month} onChange={e=>setAdSpendInput(p=>({...p,month:e.target.value}))}
            style={{padding:"5px 8px",borderRadius:6,border:`1px solid ${G.border}`,fontSize:12}}/>
          <span style={{fontSize:12,color:G.muted}}>$</span>
          <input type="number" value={adSpendInput.amount} onChange={e=>setAdSpendInput(p=>({...p,amount:e.target.value}))}
            placeholder="e.g. 1800" style={{width:100,padding:"5px 8px",borderRadius:6,border:`1px solid ${G.border}`,fontSize:12}}/>
          <button onClick={()=>{
            if(!adSpendInput.amount) return;
            const updated = [...adSpendEntries.filter(e=>e.month!==adSpendInput.month), {month:adSpendInput.month, amount:parseFloat(adSpendInput.amount)}]
              .sort((a,b)=>a.month.localeCompare(b.month));
            setAdSpendEntries(updated); saveSettings({adSpendEntries:updated});
            setAdSpendInput(p=>({...p,amount:""}));
          }} style={{padding:"5px 14px",borderRadius:6,background:G.gold,color:"#fff",border:"none",fontSize:12,fontWeight:600,cursor:"pointer"}}>Save</button>
        </div>
        {adSpendEntries.length>0&&<table style={{fontSize:12,borderCollapse:"collapse",width:"100%",maxWidth:300}}>
          <thead><tr><th style={{textAlign:"left",color:G.muted,fontWeight:600,padding:"4px 8px"}}>Month</th><th style={{textAlign:"right",color:G.muted,fontWeight:600,padding:"4px 8px"}}>Amount</th><th/></tr></thead>
          <tbody>{adSpendEntries.map(e=><tr key={e.month}>
            <td style={{padding:"3px 8px",color:G.text}}>{e.month}</td>
            <td style={{padding:"3px 8px",color:G.text,textAlign:"right",fontWeight:600}}>{fmt$(e.amount)}</td>
            <td style={{padding:"3px 8px"}}><button onClick={()=>{
              const updated=adSpendEntries.filter(x=>x.month!==e.month);
              setAdSpendEntries(updated); saveSettings({adSpendEntries:updated});
            }} style={{background:"none",border:"none",color:G.muted,cursor:"pointer",fontSize:11}}>✕</button></td>
          </tr>)}</tbody>
        </table>}
      </div>
    </div>}

    {/* Row 1: Revenue strip */}
    <div>
      <div style={{fontSize:11,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:10}}>Revenue</div>
      <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
        <KPI label="Estimated Revenue" value={fmt$(metrics.revenue)} sub={`${metrics.purchasedCount} purchased`} color={G.green}/>
        <KPI label="Purchase Costs" value={fmt$(metrics.purchaseCosts)} sub={`Paid to ${metrics.purchasedCount} customers`} color={G.red}/>
        <KPI label="Gross Margin" value={fmt$(metrics.revenue - metrics.purchaseCosts)} sub="Revenue − Purchase Costs" color={metrics.revenue-metrics.purchaseCosts>=0?G.green:G.red}/>
        <KPI label="Margin / Purchase" value={fmt$(metrics.marginPerPurchase)} sub={`÷ ${metrics.purchasedCount} purchased`} color={G.teal}/>
        <KPI label="Margin / Complete" value={fmt$(metrics.marginPerComplete)} sub={`÷ ${metrics.completeCount} complete`} color={G.blue}/>
      </div>
    </div>

    {/* Row 2: Operating costs */}
    <div>
      <div style={{fontSize:11,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:10}}>Operating Costs</div>
      <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
        <KPI label="Ad Spend" value={fmt$(metrics.adSpend)} sub="Manual entry" color={G.purple}/>
        <KPI label="Outbound (Kits)" value={fmt$(metrics.outboundTotal)} sub={`${metrics.kitsCount} kits × $${outboundCost}`} color={G.orange}/>
        <KPI label="Inbound Shipping" value={fmt$(metrics.inboundTotal)} sub={`${metrics.purchasedCount+metrics.returnedCount+metrics.receivedCount} packages × $${inboundCost}`} color={G.orange}/>
      </div>
    </div>

    {/* Row 3: Profit */}
    <div>
      <div style={{fontSize:11,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:10}}>Profit</div>
      <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
        <KPI label="Gross Profit" value={fmt$(metrics.grossProfit)} sub="Revenue − Purchase − Shipping" color={metrics.grossProfit>=0?G.green:G.red} big/>
        <KPI label="Net Profit" value={fmt$(metrics.netProfit)} sub="Gross Profit − Ad Spend" color={metrics.netProfit>=0?G.green:G.red} big/>
        <KPI label="Total Costs" value={fmt$(metrics.totalCosts)} sub="All costs combined" color={G.red}/>
      </div>
    </div>

    {/* Pipeline */}
    <div>
      <div style={{fontSize:11,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:10}}>Pipeline</div>
      <div style={{background:"#fff",borderRadius:10,padding:20,border:`1px solid ${G.border}`}}>
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {PIPELINE_STAGES.map(({key,label})=>{
            const count = metrics.stageCounts[key]||0;
            const pct = Math.round((count/maxCount)*100);
            const color = SC[key]||G.muted;
            return <div key={key} style={{display:"flex",alignItems:"center",gap:10}}>
              <div style={{width:90,fontSize:11,color:G.muted,textAlign:"right",flexShrink:0}}>{label}</div>
              <div style={{flex:1,background:G.bg,borderRadius:4,height:20,overflow:"hidden"}}>
                <div style={{width:pct+"%",height:"100%",background:color,borderRadius:4,transition:"width 0.3s",minWidth:count>0?4:0}}/>
              </div>
              <div style={{width:28,fontSize:12,fontWeight:700,color:color,flexShrink:0}}>{count}</div>
            </div>;
          })}
        </div>
      </div>
    </div>

    {/* Kit vs Label cohort comparison */}
    <CohortComparison shipments={shipments} fmt$={fmt$} fmtN={fmtN}/>

  </div>;
}

// ══════════════════════════════════════════════════════════
// COHORT COMPARISON WIDGET — kit vs label vs usps
// ══════════════════════════════════════════════════════════

function CohortComparison({shipments, fmt$, fmtN}) {
  // Default sent date range: 90 days ago → today
  const [sentFrom, setSentFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate()-90);
    return d.toISOString().slice(0,10);
  });
  const [sentTo, setSentTo] = useState(() => new Date().toISOString().slice(0,10));
  // Default return date range: same window, but receive_at can be empty (filter will OR-include nulls)
  const [retFrom, setRetFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate()-90);
    return d.toISOString().slice(0,10);
  });
  const [retTo, setRetTo] = useState(() => new Date().toISOString().slice(0,10));
  const [retOnly, setRetOnly] = useState(false); // if false, return-date filter is optional (only filters returned items)

  const cohorts = useMemo(() => {
    const sentFromDate = new Date(sentFrom + "T00:00:00");
    const sentToDate = new Date(sentTo + "T23:59:59");
    const retFromDate = new Date(retFrom + "T00:00:00");
    const retToDate = new Date(retTo + "T23:59:59");

    // A shipment was "sent" when it transitioned to outbound_complete.
    // We don't store that timestamp specifically, so use created_at as proxy
    // for fulfilment date (most shipments are fulfilled within hours of being created).
    function shipmentSentDate(s) {
      return s.sent_at ? new Date(s.sent_at) : (s.created_at ? new Date(s.created_at) : null);
    }
    function shipmentReceivedDate(s) {
      return s.received_at ? new Date(s.received_at) : null;
    }

    // Filter shipments by sent date window
    const inSentWindow = shipments.filter(s => {
      // Only include shipments that actually got sent (any stage past ready_to_fulfill)
      const wasSent = ["outbound_complete","received","inspected","pending_response","pending_payment","pending_leadsonline","complete","returned"].includes(s.stage);
      if (!wasSent) return false;
      const d = shipmentSentDate(s);
      return d && d >= sentFromDate && d <= sentToDate;
    });

    // Group by shipping_type
    const groups = {kit: [], label: [], usps: []};
    inSentWindow.forEach(s => {
      const type = normalizeShipType(s.shipping_type);
      if (type === "kit") groups.kit.push(s);
      else if (type === "fedex") groups.label.push(s);   // group key "label" = FedEx label (incl. legacy 'label')
      else if (type === "usps") groups.usps.push(s);
    });

    // For each group, compute: sent, received-back (within return window if filter active), purchased, totals
    function compute(group) {
      const sent = group.length;
      // Items that came back: received_at within return window
      // If retOnly is on, MUST have a received_at AND it must be in the window
      // If retOnly is off, count any item that has reached received-or-beyond stage AND if it has received_at, that date must be in window
      const cameBack = group.filter(s => {
        const isReceivedOrBeyond = ["received","inspected","pending_response","pending_payment","pending_leadsonline","complete","returned"].includes(s.stage);
        if (!isReceivedOrBeyond) return false;
        const r = shipmentReceivedDate(s);
        if (retOnly) {
          return r && r >= retFromDate && r <= retToDate;
        } else {
          // If we have a received_at timestamp, honor the filter; if missing, still count the shipment
          if (!r) return true;
          return r >= retFromDate && r <= retToDate;
        }
      });
      const purchased = cameBack.filter(s => ["complete","pending_leadsonline","pending_payment"].includes(s.stage));
      const returned  = cameBack.filter(s => s.stage === "returned");
      const totalPurchaseValue = purchased.reduce((sum,s) => sum + (parseFloat(s.purchase_price)||0), 0);
      const totalAppraisedValue = purchased.reduce((sum,s) => sum + (parseFloat(s.appraised_value)||0), 0);
      const avgPurchase = purchased.length > 0 ? totalPurchaseValue / purchased.length : 0;
      return {
        sent, received: cameBack.length, purchased: purchased.length, returned: returned.length,
        receiveRate: sent > 0 ? (cameBack.length / sent) : 0,
        purchaseRate: cameBack.length > 0 ? (purchased.length / cameBack.length) : 0,
        avgPurchase, totalPurchaseValue, totalAppraisedValue,
      };
    }

    return {
      kit: compute(groups.kit),
      label: compute(groups.label),
      usps: compute(groups.usps),
    };
  }, [shipments, sentFrom, sentTo, retFrom, retTo, retOnly]);

  // Detect interesting findings to surface as a banner
  const insight = useMemo(() => {
    const k = cohorts.kit, l = cohorts.label;
    if (k.sent < 5 || l.sent < 5) return null; // not enough data
    const rateGap = Math.abs(k.receiveRate - l.receiveRate);
    if (rateGap < 0.05) {
      return {type:"warn", text:`⚠️ Receive-back rates are within ${(rateGap*100).toFixed(1)}% of each other (kit ${(k.receiveRate*100).toFixed(1)}% vs label ${(l.receiveRate*100).toFixed(1)}%) — kit is not driving more conversions.`};
    } else if (k.receiveRate > l.receiveRate + 0.05) {
      return {type:"good", text:`✓ Kits convert ${((k.receiveRate-l.receiveRate)*100).toFixed(1)}% better than labels (${(k.receiveRate*100).toFixed(1)}% vs ${(l.receiveRate*100).toFixed(1)}%) — kit cost is earning its keep.`};
    } else {
      return {type:"surprise", text:`⚠️ Labels convert ${((l.receiveRate-k.receiveRate)*100).toFixed(1)}% better than kits (${(l.receiveRate*100).toFixed(1)}% vs ${(k.receiveRate*100).toFixed(1)}%) — kit is hurting more than helping.`};
    }
  }, [cohorts]);

  const Cell = ({val, sub, color}) => <td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:color||G.text, textAlign:"right"}}>
    <div style={{fontWeight:600}}>{val}</div>
    {sub && <div style={{fontSize:11, color:G.muted, marginTop:2}}>{sub}</div>}
  </td>;

  const HeaderCell = ({children}) => <th style={{padding:"10px 12px", textAlign:"right", fontSize:11, color:G.muted, fontWeight:700, letterSpacing:"0.05em", textTransform:"uppercase"}}>{children}</th>;

  return <div>
    <div style={{fontSize:11,fontWeight:700,color:G.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:10}}>Kit vs Label Cohort Comparison</div>
    <div style={{background:"#fff",borderRadius:10,padding:20,border:`1px solid ${G.border}`}}>

      {/* Date filters */}
      <div style={{display:"flex",flexWrap:"wrap",gap:16,marginBottom:16,alignItems:"flex-end"}}>
        <div>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.05em",textTransform:"uppercase",marginBottom:4}}>Sent date</div>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            <input type="date" value={sentFrom} onChange={e=>setSentFrom(e.target.value)} style={{padding:"5px 7px",border:`1px solid ${G.border}`,borderRadius:5,fontSize:12,background:G.bg}}/>
            <span style={{color:G.muted,fontSize:11}}>to</span>
            <input type="date" value={sentTo} onChange={e=>setSentTo(e.target.value)} style={{padding:"5px 7px",border:`1px solid ${G.border}`,borderRadius:5,fontSize:12,background:G.bg}}/>
          </div>
        </div>
        <div>
          <div style={{fontSize:10,fontWeight:700,color:G.muted,letterSpacing:"0.05em",textTransform:"uppercase",marginBottom:4}}>Return date</div>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            <input type="date" value={retFrom} onChange={e=>setRetFrom(e.target.value)} style={{padding:"5px 7px",border:`1px solid ${G.border}`,borderRadius:5,fontSize:12,background:G.bg}}/>
            <span style={{color:G.muted,fontSize:11}}>to</span>
            <input type="date" value={retTo} onChange={e=>setRetTo(e.target.value)} style={{padding:"5px 7px",border:`1px solid ${G.border}`,borderRadius:5,fontSize:12,background:G.bg}}/>
          </div>
        </div>
        <label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:G.text,cursor:"pointer"}}>
          <input type="checkbox" checked={retOnly} onChange={e=>setRetOnly(e.target.checked)} style={{margin:0}}/>
          Strict return-date filter
        </label>
      </div>

      {/* Insight banner */}
      {insight && <div style={{
        marginBottom:14, padding:"10px 14px", borderRadius:8, fontSize:13, fontWeight:500,
        background: insight.type==="warn" ? "#FFF8E6" : insight.type==="good" ? "#F0FFF4" : "#FFF0F0",
        color:    insight.type==="warn" ? "#8B6F00" : insight.type==="good" ? G.green     : G.red,
        border:`1px solid ${insight.type==="warn" ? "#FFE082" : insight.type==="good" ? G.green+"30" : G.red+"30"}`
      }}>{insight.text}</div>}

      {/* Comparison table */}
      <div style={{overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead>
            <tr style={{background:G.bg}}>
              <th style={{padding:"10px 12px", textAlign:"left", fontSize:11, color:G.muted, fontWeight:700, letterSpacing:"0.05em", textTransform:"uppercase"}}>Metric</th>
              <HeaderCell>Kit</HeaderCell>
              <HeaderCell>Label</HeaderCell>
              <HeaderCell>USPS</HeaderCell>
            </tr>
          </thead>
          <tbody>
            <tr><td style={{padding:"10px 12px", fontSize:13, color:G.text, fontWeight:500}}>Sent</td>
              <Cell val={fmtN(cohorts.kit.sent)}/>
              <Cell val={fmtN(cohorts.label.sent)}/>
              <Cell val={fmtN(cohorts.usps.sent)}/>
            </tr>
            <tr><td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:G.text, fontWeight:500}}>Received back</td>
              <Cell val={fmtN(cohorts.kit.received)} sub={cohorts.kit.sent>0?(cohorts.kit.receiveRate*100).toFixed(1)+"%":"—"}/>
              <Cell val={fmtN(cohorts.label.received)} sub={cohorts.label.sent>0?(cohorts.label.receiveRate*100).toFixed(1)+"%":"—"}/>
              <Cell val={fmtN(cohorts.usps.received)} sub={cohorts.usps.sent>0?(cohorts.usps.receiveRate*100).toFixed(1)+"%":"—"}/>
            </tr>
            <tr><td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:G.text, fontWeight:500}}>Purchased</td>
              <Cell val={fmtN(cohorts.kit.purchased)} sub={cohorts.kit.received>0?(cohorts.kit.purchaseRate*100).toFixed(0)+"% of received":"—"} color={G.green}/>
              <Cell val={fmtN(cohorts.label.purchased)} sub={cohorts.label.received>0?(cohorts.label.purchaseRate*100).toFixed(0)+"% of received":"—"} color={G.green}/>
              <Cell val={fmtN(cohorts.usps.purchased)} sub={cohorts.usps.received>0?(cohorts.usps.purchaseRate*100).toFixed(0)+"% of received":"—"} color={G.green}/>
            </tr>
            <tr><td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:G.text, fontWeight:500}}>Returned</td>
              <Cell val={fmtN(cohorts.kit.returned)}/>
              <Cell val={fmtN(cohorts.label.returned)}/>
              <Cell val={fmtN(cohorts.usps.returned)}/>
            </tr>
            <tr><td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:G.text, fontWeight:500}}>Avg purchase</td>
              <Cell val={fmt$(cohorts.kit.avgPurchase)}/>
              <Cell val={fmt$(cohorts.label.avgPurchase)}/>
              <Cell val={fmt$(cohorts.usps.avgPurchase)}/>
            </tr>
            <tr><td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:G.text, fontWeight:500}}>Total $ paid</td>
              <Cell val={fmt$(cohorts.kit.totalPurchaseValue)}/>
              <Cell val={fmt$(cohorts.label.totalPurchaseValue)}/>
              <Cell val={fmt$(cohorts.usps.totalPurchaseValue)}/>
            </tr>
            <tr><td style={{padding:"10px 12px", borderTop:`1px solid ${G.border}`, fontSize:13, color:G.text, fontWeight:500}}>Total $ appraised</td>
              <Cell val={fmt$(cohorts.kit.totalAppraisedValue)} color={G.gold}/>
              <Cell val={fmt$(cohorts.label.totalAppraisedValue)} color={G.gold}/>
              <Cell val={fmt$(cohorts.usps.totalAppraisedValue)} color={G.gold}/>
            </tr>
          </tbody>
        </table>
      </div>

      <div style={{marginTop:14,fontSize:11,color:G.muted,lineHeight:1.5}}>
        <strong>How to read this:</strong> "Sent" = shipments fulfilled in the sent-date window. "Received back" = of those, how many came back (received/inspected/offer_made/purchased/returned stages). "Strict return-date filter" requires the received_at timestamp to fall in the return window — useful for measuring return velocity within a defined window. Without it, items missing received_at still count.
      </div>
    </div>
  </div>;
}


// ═══════════════════════════════════════════════════════════════
//  MARKETING — affiliate registry, link generator, cohort analysis (Aug 3)
//
//  Links use ?ref=<code>, NOT utm_source. captureUtmParams() in App.jsx
//  overwrites utm_source with 'facebook' whenever an fbclid is present, so
//  an influencer's credit would vanish exactly when their post does well.
//  `ref` can't collide with anything.
//
//  Attribution is FIRST-TOUCH: a customer belongs to whichever affiliate
//  appeared on their earliest ref-bearing lead row, permanently.
// ═══════════════════════════════════════════════════════════════

const SITE_BASE = "https://snappy.gold";

function pct(v){ return v===null||v===undefined ? "—" : (v*100).toFixed(0)+"%"; }
function money(v){ const n=parseFloat(v)||0; return (n<0?"-$":"$")+Math.abs(n).toLocaleString(undefined,{maximumFractionDigits:0}); }

function AffiliateModal({affiliate, onSave, onCancel}) {
  const isEdit = !!affiliate;
  const [refCode,setRefCode]   = useState(affiliate?.ref_code || "");
  const [name,setName]         = useState(affiliate?.name || "");
  const [contact,setContact]   = useState(affiliate?.contact || "");
  const [cpl,setCpl]           = useState(affiliate?.cpl ?? "10");
  const [bonusAmt,setBonusAmt] = useState(affiliate?.bonus_amount ?? "25");
  const [bonusThr,setBonusThr] = useState(affiliate?.bonus_threshold ?? "50");
  const [active,setActive]     = useState(String(affiliate?.active ?? "yes").toLowerCase() !== "no");
  const [channelType,setChannelType] = useState(
    String(affiliate?.channel_type || "affiliate").toLowerCase() === "campaign" ? "campaign" : "affiliate");
  const [adSpend,setAdSpend]   = useState(affiliate?.ad_spend ?? "");
  const [notes,setNotes]       = useState(affiliate?.notes || "");
  const [saving,setSaving]     = useState(false);

  const cleanCode = String(refCode).trim().toLowerCase().replace(/[^a-z0-9_-]/g,"");
  const link = cleanCode ? `${SITE_BASE}/?ref=${cleanCode}` : "";

  async function save(){
    if(!cleanCode){ alert("A ref code is required — letters, numbers, - and _ only."); return; }
    if(!name.trim()){ alert("Give the affiliate a name so you know who this is."); return; }
    setSaving(true);
    try{
      const fields = { ref_code:cleanCode, name:name.trim(), contact:contact.trim(),
        cpl:String(parseFloat(cpl)||0), bonus_amount:String(parseFloat(bonusAmt)||0),
        bonus_threshold:String(parseFloat(bonusThr)||0), active:active?"yes":"no", notes:notes.trim(),
        channel_type:channelType, ad_spend:String(parseFloat(adSpend)||0) };
      const res = isEdit
        ? await apiPost({action:"updateAffiliate", affiliate_id:affiliate.affiliate_id, updates:fields})
        : await apiPost({action:"addAffiliate", data:fields});
      if(res && res.success) onSave();
      else { alert("Save failed: "+((res&&res.error)||"unknown")); setSaving(false); }
    }catch(e){ alert("Save failed: "+(e.message||e)); setSaving(false); }
  }

  const lbl = {display:"block",fontSize:11,fontWeight:600,color:G.muted,marginBottom:4,textTransform:"uppercase",letterSpacing:0.5};
  const field = {width:"100%",padding:"10px 12px",fontSize:14,border:`1px solid ${G.border}`,borderRadius:6,boxSizing:"border-box"};

  return <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:20}} onClick={e=>e.target===e.currentTarget&&onCancel()}>
    <div style={{background:"#fff",borderRadius:12,width:"min(560px,95vw)",maxHeight:"90vh",overflow:"auto",padding:24,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
      <h2 style={{margin:"0 0 6px",fontSize:18,color:G.text}}>{isEdit?"Edit affiliate":"New affiliate"}</h2>
      <div style={{fontSize:13,color:G.muted,marginBottom:18}}>Give them a short code — it becomes their tracking link.</div>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:14}}>
        <div>
          <label style={lbl}>Name</label>
          <input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Jane Doe / TikTok" style={field}/>
        </div>
        <div>
          <label style={lbl}>Ref code</label>
          <input value={refCode} onChange={e=>setRefCode(e.target.value)} placeholder="jane" style={field}/>
        </div>
      </div>

      {link && <div style={{marginBottom:14,padding:"10px 12px",background:"#FFF8EE",border:`1px solid ${G.gold}55`,borderRadius:6}}>
        <div style={{fontSize:10,fontWeight:700,color:G.gold,textTransform:"uppercase",letterSpacing:"0.08em",marginBottom:4}}>Their link</div>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <code style={{flex:1,fontSize:13,wordBreak:"break-all"}}>{link}</code>
          <Btn v="ghost" small onClick={()=>{navigator.clipboard?.writeText(link); alert("Copied!");}}>Copy</Btn>
        </div>
      </div>}

      <div style={{marginBottom:14}}>
        <label style={lbl}>Contact (optional)</label>
        <input value={contact} onChange={e=>setContact(e.target.value)} placeholder="email / handle / phone" style={field}/>
      </div>

      <div style={{marginBottom:14}}>
        <label style={lbl}>How you pay for this traffic</label>
        <div style={{display:"flex",gap:8}}>
          {[["affiliate","👤 Per lead","An affiliate/influencer paid per registration"],
            ["campaign","📣 Ad spend","A paid campaign — cost is what you spent, e.g. Google Ads"]].map(([v,label,hint])=>{
            const on = channelType===v;
            const col = v==="campaign" ? G.blue : G.purple;
            return <div key={v} onClick={()=>setChannelType(v)} title={hint} style={{
              flex:1,textAlign:"center",padding:"9px 6px",borderRadius:6,fontSize:13,fontWeight:600,cursor:"pointer",
              border:`1px solid ${on?col:G.border}`,background:on?col+"18":"#fff",color:on?col:G.muted}}>{label}</div>;
          })}
        </div>
      </div>

      {channelType === "affiliate" ? <>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:14,marginBottom:6}}>
          <div>
            <label style={lbl}>$ per registration</label>
            <input value={cpl} onChange={e=>setCpl(e.target.value)} inputMode="decimal" style={field}/>
          </div>
          <div>
            <label style={lbl}>Purchase bonus $</label>
            <input value={bonusAmt} onChange={e=>setBonusAmt(e.target.value)} inputMode="decimal" style={field}/>
          </div>
          <div>
            <label style={lbl}>Bonus if purchase ≥</label>
            <input value={bonusThr} onChange={e=>setBonusThr(e.target.value)} inputMode="decimal" style={field}/>
          </div>
        </div>
        <div style={{fontSize:11,color:G.muted,marginBottom:14,lineHeight:1.45}}>
          Paid per completed registration, plus the bonus on each purchase clearing the threshold.
          Changing these re-prices <b>all</b> of this affiliate's history — if you're renegotiating, consider
          a new code instead so past cohorts keep their old rate.
        </div>
      </> : <>
        <div style={{marginBottom:6}}>
          <label style={lbl}>Ad spend to date ($)</label>
          <input value={adSpend} onChange={e=>setAdSpend(e.target.value)} inputMode="decimal" placeholder="e.g. 1250" style={{...field,width:180}}/>
        </div>
        <div style={{fontSize:11,color:G.muted,marginBottom:14,lineHeight:1.45}}>
          Hand-entered, like the inventory estimate — update it as the campaign runs. Cost here is what you
          actually spent, not registrations × a rate, so <b>Net = margin − spend</b> is true ROI.
          On the mature view the spend is <b>prorated</b> by registration share, since mature cohorts are only
          part of the traffic that spend bought.
        </div>
      </>}

      <div style={{marginBottom:14}}>
        <label style={lbl}>Notes</label>
        <textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={2} placeholder="Terms agreed, where they post, etc." style={{...field,fontFamily:"inherit",resize:"vertical"}}/>
      </div>

      <label style={{display:"flex",alignItems:"center",gap:8,marginBottom:18,cursor:"pointer",fontSize:13,color:G.text}}>
        <input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)} style={{width:16,height:16}}/>
        <span>Active — link is live and payouts accrue</span>
      </label>

      <div style={{display:"flex",justifyContent:"flex-end",gap:10}}>
        <Btn v="ghost" onClick={onCancel} disabled={saving}>Cancel</Btn>
        <Btn v="gold" onClick={save} disabled={saving}>{saving?"Saving…":(isEdit?"Save changes":"Create affiliate")}</Btn>
      </div>
    </div>
  </div>;
}

// ══════════════════════════════════════════════════════════
// ROI TAB (Sep 8) — spend vs. what it actually produced.
// Everything here comes from ONE server call (getMarketingRoi) that joins the
// Ad Spend ledger against first-touch attribution and shipment outcomes.
// Spend lands in the ledger automatically (Meta Insights daily trigger,
// Google Ads Script daily); flyers/FlexOffers/etc. are entered by hand below.
// ══════════════════════════════════════════════════════════

function roiDateStr(d){ return d.toISOString().slice(0,10); }
// Shipping cost assumptions (DW, Sep 9): every arrived package costs ~$12 inbound
// (pay-on-scan label), and every return (arrived but not purchased) costs ~$5 to send back.
// eBay takes a cut of gross — one value for the Sales tab, realized margin (ROI) and the Rules tab.
const EBAY_FEE_PCT = 15;
const ROI_SHIP_IN  = 12;
const ROI_SHIP_RET = 5;
const roiShipping = (arrived, purchased) => (arrived||0)*ROI_SHIP_IN + Math.max(0,(arrived||0)-(purchased||0))*ROI_SHIP_RET;


// ── Realized margin (business-level, all-time) ─────────────────────────
// DW's formula: gross sales − fees + expected + inventory on hand − what was paid.
// Mirrors the Sales tab's rules exactly (15% eBay fee on gross, `expected` rows
// and sale rows' expected_extra back end counted here, `loss` rows contribute cost only, inventory from the Sales
// tab's hand-entered estimate) so the two tabs never disagree.
// Not attributable by channel/window — a refiner lot doesn't know which ad it
// came from — so this is one figure for the whole business.
// ── "Exclude EY" (Dec 31) ─────────────────────────────────────────────
// Customers named in EXCLUDED_CUSTOMERS on the Settings sheet, left out of every
// ROI and Sales figure except ad spend while the toggle is on. One toggle, shown
// on both tabs and remembered on this device. An Apps Script version without the
// setting returns none, and the toggle doesn't show.
const buyerNorm = v => String(v||"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
// Same test as _roiBuyerIs in marketing.gs.
const buyerIsOneOf = (buyer, names) => { const b=buyerNorm(buyer); return names.some(x=>{ const n=buyerNorm(x); return !!n && (b===n || (n.includes(" ") && ` ${b} `.includes(` ${n} `))); }); };
// Sales rows without those customers: gone when they are the buyer or own every
// linked shipment; a row shared with someone else keeps the others' part, split
// the way salesStateIndex splits its cost.
function salesWithoutCustomers(sales, shipments, ids, names){
  const shipById={}; (shipments||[]).forEach(s=>{ shipById[s.shipment_id]=s; });
  const theirs = id => ids.includes(String(shipById[id]?.customer_id||""));
  const idx = salesStateIndex(sales, shipById), cut = v => +v.toFixed(6);
  return sales.flatMap(sale=>{
    if(buyerIsOneOf(sale.buyer_name, names)) return [];
    const all=saleIdsOf(sale), kept=all.filter(id=>!theirs(id));
    if(kept.length===all.length) return [sale];
    if(!kept.length) return [];
    const part = kept.reduce((t,id)=>t+idx[id].shares[idx[id].sales.indexOf(sale)],0), cb = saleNum(sale.cost_basis);
    return [{...sale, shipment_ids:kept.join(","), amount:cut((parseFloat(sale.amount)||0)*part), cost_basis:cb===null?"":cut(cb*part),
      expected_extra:cut((parseFloat(sale.expected_extra)||0)*part)||"", _shared:true}];
  });
}
const EXCLUDED_IDS_KEY = "snappy_excluded_customer_ids";   // last ids read, so a remembered "on" applies from the first load
function useExcludedCustomers(shipments, customers){
  const [on,setOn] = useSticky("snappy_exclude_customers", false);
  const [setting,setSetting] = useState(()=>{ try{ return localStorage.getItem(EXCLUDED_IDS_KEY)||""; }catch{ return ""; } });
  useEffect(()=>{ (async()=>{
    try{
      const r = await apiPost({action:"getSetting", key_name:"EXCLUDED_CUSTOMERS"});
      if(!(r&&r.success)) return;
      const v = String(r.value?.value||"");
      setSetting(v); try{ localStorage.setItem(EXCLUDED_IDS_KEY, v); }catch{}
    }catch(e){ console.warn("EXCLUDED_CUSTOMERS:", e); }
  })(); },[]);
  return useMemo(()=>{
    const ids = [...new Set(setting.split(",").map(x=>x.trim()).filter(Boolean))];
    const who = ids.map(id=>{
      const name = String((customers||[]).find(c=>c.customer_id===id)?.name||"").trim();
      const ships = (shipments||[]).filter(s=>s.customer_id===id);
      const paid = ships.filter(s=>["complete","pending_payment","pending_leadsonline"].includes(String(s.stage||"").toLowerCase())).reduce((t,s)=>t+(parseFloat(s.purchase_price)||0),0);
      return {id, name, initials:name.split(/\s+/).filter(Boolean).map(w=>w[0].toUpperCase()).join("")||id, count:ships.length, paid};
    });
    const active = on && ids.length>0;
    return { has:ids.length>0, active, param:active?ids.join(","):"", toggle:()=>setOn(v=>!v),
      label:"Exclude "+who.map(w=>w.initials).join(", "),
      tip:"Removes "+who.map(w=>`${w.id}${w.name?" "+w.name:""} (${w.count} shipment${w.count===1?"":"s"}, ${money(w.paid)} paid)`).join(" and ")+" from all figures.",
      ships: xs=>active ? (xs||[]).filter(s=>!ids.includes(String(s.customer_id||""))) : (xs||[]),
      sales: xs=>active ? salesWithoutCustomers(xs, shipments, ids, who.map(w=>w.name)) : xs };
  },[setting,on,shipments,customers]);
}

function computeRealizedMargin(sales, shipments, excludeOver, inventoryRec) {
  const PURCHASED = ["complete","pending_payment","pending_leadsonline"];
  const shipById = {}; shipments.forEach(s=>{ shipById[s.shipment_id]=s; });
  const isExcluded = s => excludeOver>0 && (parseFloat(s.purchase_price)||0) > excludeOver;
  const typeOf = sale => { const t=String(sale.sale_type||"").toLowerCase().trim(); return (t==="loss"||t==="expected"||t==="discretionary"||t==="melt")?t:"sale"; };

  let gross=0, imputed=0, fees=0, expected=0, lossCost=0, excludedSales=0;
  sales.forEach(sale=>{
    const ids = String(sale.shipment_ids||"").split(",").map(x=>x.trim()).filter(Boolean);
    const linked = ids.map(id=>shipById[id]).filter(Boolean);
    if (linked.length && linked.every(isExcluded)) { excludedSales++; return; }   // outlier's resale drops with his cost
    const amt = parseFloat(sale.amount)||0;
    const t = typeOf(sale);
    if (t==="expected") { expected += amt; return; }
    if (t==="loss") {
      // cost of a loss with no SHP lives only in manual_cost; linked losses are already in paid
      if (!linked.length) lossCost += parseFloat(sale.manual_cost)||0;
      return;
    }
    gross += amt;
    if (isImputedGift(sale)) imputed += amt;
    // A sale's expected back end is a projection like an expected row: it goes
    // to `expected`, never gross, and no fee comes off it.
    if (t==="sale") expected += Math.max(0, parseFloat(sale.expected_extra)||0);
    // Discretionary items were gifted or kept — realized like a sale, but never
    // listed, so no marketplace fee comes off them. Melt proceeds count in gross
    // and carry no fee either.
    if (t==="sale" && /ebay/i.test(String(sale.buyer_name||""))) fees += amt*(EBAY_FEE_PCT/100);
  });

  let paid=0, purchases=0, excludedPaid=0;
  shipments.forEach(s=>{
    if (!PURCHASED.includes(String(s.stage||"").toLowerCase())) return;
    const p = parseFloat(s.purchase_price)||0;
    if (isExcluded(s)) { excludedPaid += p; return; }
    paid += p; purchases++;
  });

  let inventory=0, inventoryUpdated="";
  if (inventoryRec) { inventory=parseFloat(inventoryRec.value)||0; inventoryUpdated=inventoryRec.updated||""; }
  else { try { const raw=JSON.parse(localStorage.getItem(INVENTORY_EST_KEY)||"null"); if(raw){ inventory=parseFloat(raw.value)||0; inventoryUpdated=raw.updated||""; } } catch {} }

  const cost = paid + lossCost;
  const margin = gross - fees + expected + inventory - cost;
  return { gross, imputed, fees, expected, inventory, inventoryUpdated, paid, lossCost, cost, purchases, margin, excludedSales, excludedPaid };
}

function RoiTab({shipments:allShipments, customers}) {
  const ex = useExcludedCustomers(allShipments, customers);
  const shipments = useMemo(()=>ex.ships(allShipments),[ex,allShipments]);
  const isMobile = useIsMobile();
  const [data,setData]       = useState(null);
  const [loading,setLoading] = useState(true);
  const [err,setErr]         = useState("");
  const [preset,setPreset]   = useState("all");        // 30d | 90d | ytd | all | custom
  const [from,setFrom]       = useState("2026-01-01");
  const [to,setTo]           = useState(()=>roiDateStr(new Date()));
  const [view,setView]       = useState("mature");     // mature | all — default Mature 14 (DW, Sep 11)
  const [matureDays,setMatureDays] = useState(14);
  const [channel,setChannel] = useState("");           // source filter: "" = all
  const [custType,setCustType] = useState("all");      // all | first | repeat
  const [excludeOn,setExcludeOn]   = useState(true);    // outlier guard — on by default, $5k
  const [excludeOver,setExcludeOver] = useState(5000);
  const [open,setOpen]       = useState({});           // channel key → expanded
  const [syncing,setSyncing] = useState(false);
  const [ledger,setLedger]   = useState([]);
  const [showLedger,setShowLedger] = useState(false);
  const [entry,setEntry]     = useState({date:roiDateStr(new Date()),channel:"cfd_flyer",campaign:"",spend:"",notes:""});
  const [allSales,setSales]  = useState(null);        // all Sales rows, for realized margin
  const sales = useMemo(()=>allSales&&ex.sales(allSales),[allSales,ex]);
  const [spendRows,setSpendRows] = useState(null);     // all-time spend rows, for realized net
  const [sideErr,setSideErr]     = useState("");       // sales / spend fetch problems
  const [drill,setDrill]         = useState(null);     // count drill-down (RecordsDrawer)

  const loadSide = useCallback(async ()=>{
    const errs=[];
    try{ const r=await apiPost({action:"getSales"}); if(r&&r.success) setSales(r.sales||[]); else errs.push("sales: "+((r&&r.error)||"no response")); }catch(e){ errs.push("sales: "+(e.message||e)); }
    try{ const r=await apiPost({action:"getAdSpend"}); if(r&&r.success) setSpendRows(r.rows||[]); else errs.push("spend: "+((r&&r.error)||"no response")); }catch(e){ errs.push("spend: "+(e.message||e)); }
    setSideErr(errs.join(" · "));
  },[]);
  useEffect(()=>{ loadSide(); },[loadSide]);
  // Spend charged against realized margin follows the maturity toggle: in Mature
  // mode, spend newer than the cutoff is excluded (its results haven't landed yet).
  const allSpend = useMemo(()=>{
    if(!spendRows) return null;
    const cutoff = view==="mature" ? roiDateStr(new Date(Date.now()-matureDays*86400000)) : null;
    return spendRows.reduce((sum,x)=> (cutoff && String(x.date)>cutoff) ? sum : sum+(parseFloat(x.spend)||0), 0);
  },[spendRows,view,matureDays]);
  // Inventory comes from getMarketingRoi now — the appraised value of what's
  // actually on the shelf — not the hand-typed estimate on the Sales tab.
  const realized = useMemo(()=> sales ? computeRealizedMargin(sales, shipments||[], excludeOn?(parseFloat(excludeOver)||0):0, {value: data?.inventory_value||0, updated:""}) : null, [sales,shipments,excludeOn,excludeOver,data]);
  const allShipping = useMemo(()=>{
    const ARR=["received","inspected","pending_response","pending_payment","pending_leadsonline","complete","returned"];
    const PUR=["complete","pending_payment","pending_leadsonline"];
    let a=0,pu=0; (shipments||[]).forEach(s=>{ const st=String(s.stage||"").toLowerCase(); const arrived=ARR.includes(st)||!!String(s.received_at||"").trim(); if(arrived){a++; if(PUR.includes(st)) pu++;} });
    return { arrived:a, purchased:pu, cost:roiShipping(a,pu) };
  },[shipments]);

  const PRESETS = [
    ["yesterday","Yesterday"],["t7","Trailing 7 days"],["t14","Trailing 14 days"],["30d","Last 30 days"],
    ["90d","Last 90 days"],["mtd","Month to date"],["ytd","Year to date"],["all","All time"],["custom","Custom range"],
  ];
  function applyPreset(p){
    setPreset(p);
    const t=new Date(); const f=new Date();
    const y=new Date(); y.setDate(y.getDate()-1);           // yesterday = last full day
    if(p==="yesterday"){ f.setTime(y.getTime()); t.setTime(y.getTime()); }
    else if(p==="t7") { f.setTime(y.getTime()); f.setDate(f.getDate()-6); t.setTime(y.getTime()); }   // 7 days ending yesterday
    else if(p==="t14"){ f.setTime(y.getTime()); f.setDate(f.getDate()-13); t.setTime(y.getTime()); }
    else if(p==="30d") f.setDate(t.getDate()-30);
    else if(p==="90d") f.setDate(t.getDate()-90);
    else if(p==="mtd") f.setDate(1);
    else if(p==="ytd") f.setMonth(0,1);
    else if(p==="all") f.setFullYear(2026,0,1);
    else return;
    setFrom(roiDateStr(f)); setTo(roiDateStr(t));
  }

  const load = useCallback(async (nocache=false)=>{
    setLoading(true); setErr("");
    try{
      const r = await apiPost({action:"getMarketingRoi", from, to, mature_days:matureDays, exclude_over: excludeOn ? (parseFloat(excludeOver)||0) : 0, exclude_customers:ex.param, nocache:nocache||undefined});
      if(r && r.success) setData(r); else setErr((r&&r.error)||"Couldn't load ROI");
    }catch(e){ setErr(e.message||String(e)); }
    setLoading(false);
  },[from,to,matureDays,excludeOn,excludeOver,ex.param]);

  const loadLedger = useCallback(async ()=>{
    try{ const r=await apiPost({action:"getAdSpend", from, to}); if(r&&r.success) setLedger(r.rows||[]); }catch{}
  },[from,to]);

  useEffect(()=>{ load(); },[load]);
  useEffect(()=>{ if(showLedger) loadLedger(); },[showLedger,loadLedger]);

  async function syncMeta(){
    setSyncing(true);
    try{
      const r=await apiPost({action:"syncMetaSpend", days_back:7});
      if(!(r&&r.success)) alert("Meta sync failed: "+((r&&r.error)||"unknown"));
      await load(true); if(showLedger) loadLedger();
    }catch(e){ alert("Meta sync failed: "+(e.message||e)); }
    setSyncing(false);
  }

  async function addEntry(){
    if(!entry.date||!entry.channel||!(parseFloat(entry.spend)>=0)){ alert("Date, channel and a spend amount are required."); return; }
    const r=await apiPost({action:"addAdSpend", data:{...entry, spend:parseFloat(entry.spend)}});
    if(r&&r.success){ setEntry(e=>({...e,spend:"",notes:""})); loadLedger(); load(true); }
    else alert("Save failed: "+((r&&r.error)||"unknown"));
  }
  async function delEntry(row){
    if(!confirm(`Delete ${row.date} · ${row.channel} · ${money(row.spend)}?`)) return;
    const r=await apiPost({action:"deleteAdSpend", spend_id:row.spend_id});
    if(r&&r.success){ loadLedger(); load(true); } else alert("Delete failed");
  }

  // ── derived ──
  const V = view;
  // Realized columns: Sales rows credited to the source of their shipment. The
  // server sends gross, the part eBay takes a fee on, and cost; an Apps Script
  // version from before them sends none, and the columns stay hidden.
  const RZ_KEYS = ["rz_gross","rz_ebay","rz_imputed","rz_cost"];
  const hasRealized = !!(data && data.realized);
  const realizedPnl = m => m.rz_gross - m.rz_ebay*(EBAY_FEE_PCT/100) - m.rz_cost;
  // First-time vs repeat: server sends totals plus the repeat share (rep_*);
  // first-time = total − repeat. Registrations and spend are never split.
  const slice = (m)=>{
    if(!m) return m;
    const rzPart = f => hasRealized ? Object.fromEntries(RZ_KEYS.map(k=>[k,f(k)])) : {};
    if(custType==="repeat") return {...m, ...rzPart(k=>m["rep_"+k]), fulfilled:m.rep_fulfilled||0, arrived:m.rep_arrived||0, purchased:m.rep_purchased||0, paid:m.rep_paid||0, appraised:m.rep_appraised||0, margin:m.rep_margin||0, missingAppr:m.rep_missingAppr||0};
    if(custType==="first")  return {...m, ...rzPart(k=>m[k]-m["rep_"+k]), fulfilled:(m.fulfilled||0)-(m.rep_fulfilled||0), arrived:m.arrived-(m.rep_arrived||0), purchased:m.purchased-(m.rep_purchased||0), paid:m.paid-(m.rep_paid||0), appraised:m.appraised-(m.rep_appraised||0), margin:m.margin-(m.rep_margin||0), missingAppr:m.missingAppr-(m.rep_missingAppr||0)};
    return m;
  };
  // ── Count drill-down. Every number sends the tab's own params (window,
  //    maturity, outlier cap, First-time/Repeat chip) to getMarketingRoiRecords,
  //    which walks the same cohort getMarketingRoi does — so the drawer lists
  //    exactly the rows behind the number clicked, recovered attribution included.
  function roiDrill(metric, chanKey, adsetKey, label){
    setDrill({
      metric, name: label,
      action: "getMarketingRoiRecords",
      params: {from, to, mature_days:matureDays, exclude_over: excludeOn?(parseFloat(excludeOver)||0):0, exclude_customers:ex.param,
               channel: chanKey||"", adset: adsetKey||""},
      extraCols: ROI_EXTRA_COLS,
      repeatFilter: custType,
      subtitle: [from+" → "+to, custType==="first"?"first-time only":custType==="repeat"?"repeat only":""].filter(Boolean).join(" · "),
      slug: "roi_" + ((chanKey||"all") + (adsetKey?"_"+adsetKey:"")).replace(/[^a-z0-9_]+/gi,""),
    });
  }
  function roiCount(metric, value, chanKey, adsetKey, label, style){
    if(!value) return <td style={style}>{value||0}</td>;
    return <td style={style}>
      <span onClick={()=>roiDrill(metric, chanKey, adsetKey, label)} title="Show the records behind this number"
        style={{cursor:"pointer",borderBottom:`1px dotted ${G.muted}`}}>{value}</span>
    </td>;
  }

  const chanSel0 = data && channel ? data.channels.find(c=>c.key===channel) : null;
  const sliceChan = c=>({...c, all:slice(c.all), mature:slice(c.mature), adsets:(c.adsets||[]).map(a=>({...a, all:slice(a.all), mature:slice(a.mature)}))});
  const chanSel = chanSel0 ? sliceChan(chanSel0) : null;
  const tot = data ? (chanSel ? chanSel[V] : slice(data.totals[V])) : null;
  const visibleChannels = data ? (chanSel ? [chanSel] : data.channels.map(sliceChan)) : [];
  const per = (m)=>({
    costReg:      m.regs      ? m.spend/m.regs      : null,
    costFulfilled:(m.fulfilled||0) ? m.spend/m.fulfilled : null,
    costArrival:  m.arrived   ? m.spend/m.arrived   : null,
    costPurchase: m.purchased ? m.spend/m.purchased : null,
    fulfilledPct: m.regs      ? (m.fulfilled||0)/m.regs*100 : null,
    shipPct:      (m.fulfilled||0) ? m.arrived/m.fulfilled*100 : null,
    buyPct:       m.arrived   ? m.purchased/m.arrived*100 : null,
    shipping:     roiShipping(m.arrived, m.purchased),
    net:          m.margin - m.spend - roiShipping(m.arrived, m.purchased),
    roi:          m.spend ? (m.margin - m.spend - roiShipping(m.arrived, m.purchased))/m.spend*100 : null,
  });
  const pct = v => v==null ? "—" : Math.round(v)+"%";
  const cost = v => v==null ? "—" : money(v);
  const tipImputed = m => m.rz_imputed>0 ? `\nincl. ${money(m.rz_imputed)} imputed (gifts)` : "";
  // The four realized cells of a channel, ad set or Total row.
  const realizedCells = m => {
    if(!hasRealized) return null;
    const any = m.rz_gross||m.rz_cost, fees = m.rz_ebay*(EBAY_FEE_PCT/100), ship = roiShipping(m.arrived,m.purchased);
    const pnl = realizedPnl(m), net = pnl-ship-(m.spend||0), showNet = any||ship||m.spend;
    const dash = <span style={{color:G.muted}}>—</span>, tone = v=>({...td,fontWeight:600,color:v>=0?G.green:G.red});
    return <>
      <td style={td} title={"Sales tab rows (sale, melt, discretionary) from these shipments, before fees."+tipImputed(m)}>{any?money(m.rz_gross):dash}</td>
      <td style={any?tone(pnl):td} title={`${itemMoney(m.rz_gross)} gross − ${itemMoney(fees)} eBay fees − ${itemMoney(m.rz_cost)} cost of what was sold or lost.${m.paid>0?` ${pct(m.rz_cost/m.paid*100)} sold through, by cost.`:""}`}>{any?money(pnl):dash}</td>
      <td style={showNet?tone(net):td} title={`${itemMoney(pnl)} realized P&L − ${itemMoney(ship)} shipping − ${itemMoney(m.spend||0)} ad spend. Unsold stock is not in it.`}>{showNet?money(net):dash}</td>
      <td style={td} title="Realized net ÷ ad spend">{pct(m.spend?net/m.spend*100:null)}</td>
    </>;
  };
  // Tooltip fragments. Kept beside the arithmetic they describe so a change to
  // one is visible next to the other.
  const tipOutlier = excludeOn
    ? `With the outlier guard on, a purchase over ${money(parseFloat(excludeOver)||0)} keeps its count but its dollars are left out.`
    : "The outlier guard is off, so every purchase counts in full.";
  const tipCohort = view==="mature"
    ? `Mature view counts only cohorts registered ${matureDays}+ days ago.`
    : "All cohorts count, however recent.";
  const weeks = data ? data.weekly.filter(w=>V==="all"||w.mature).map(w=>{
    if(!channel) return w;
    const b=(w.by&&w.by[channel])||{spend:0,regs:0,arrived:0,purchased:0,paid:0};
    return {...w, ...b};
  }) : [];

  const th = {padding:"9px 10px",textAlign:"right",fontSize:11,color:G.muted,fontWeight:700,letterSpacing:"0.05em",textTransform:"uppercase",whiteSpace:"nowrap"};
  const td = {padding:"9px 10px",textAlign:"right",fontSize:13,borderTop:`1px solid ${G.border}`,whiteSpace:"nowrap"};
  const chip = (on,label,onClick,dark)=><button key={label} onClick={onClick} style={{padding:"5px 12px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
    background:on?(dark?G.dark:G.gold):"transparent",color:on?(dark?G.cream:"#fff"):G.muted,border:`1px solid ${on?(dark?G.dark:G.gold):G.border}`}}>{label}</button>;

  const freshness = data ? Object.keys(data.spend_freshness||{}).map(k=>`${k==="facebook"?"Meta":k==="google"?"Google":k} through ${data.spend_freshness[k]}`).join(" · ") : "";

  return <div style={{flex:1,overflow:"auto",padding:isMobile?12:24,background:G.bg}}>
    {drill && <RecordsDrawer drill={drill} matureDays={matureDays} view={V} onClose={()=>setDrill(null)}/>}
    <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:14,flexWrap:"wrap"}}>
      <h2 style={{margin:0,fontSize:22,color:G.text}}>ROI</h2>
      <div style={{fontSize:11,color:G.muted}}>{freshness ? `Spend: ${freshness}` : "No spend in the ledger yet"}{data&&data.cached?" · cached":""}</div>
      <div style={{flex:1}}/>
      <Btn v="ghost" small onClick={()=>{load(true);loadSide();}} disabled={loading}>{loading?"…":"⟳ Recompute"}</Btn>
      <Btn v="blue" small onClick={syncMeta} disabled={syncing}>{syncing?"Pulling Meta…":"⇣ Pull Meta spend"}</Btn>
      <Btn v={showLedger?"dark":"gold"} small onClick={()=>setShowLedger(s=>!s)}>{showLedger?"Hide ledger":"Spend ledger"}</Btn>
    </div>

    {/* Controls */}
    <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:"12px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
      <span style={{fontSize:12,fontWeight:700,color:G.text}}>Registered:</span>
      <select value={preset} onChange={e=>applyPreset(e.target.value)}
        style={{padding:"5px 10px",borderRadius:8,fontSize:12,fontWeight:600,border:`1px solid ${G.gold}`,background:"#fff",color:G.text,cursor:"pointer"}}>
        {PRESETS.map(([p,l])=><option key={p} value={p}>{l}</option>)}
      </select>
      {preset!=="custom"&&<span style={{fontSize:11,color:G.muted}}>{from}{to!==from?` → ${to}`:""}</span>}
      {preset==="custom"&&<>
        <input type="date" value={from} onChange={e=>setFrom(e.target.value)} style={{fontSize:12,padding:"4px 6px",border:`1px solid ${G.border}`,borderRadius:6}}/>
        <span style={{fontSize:12,color:G.muted}}>to</span>
        <input type="date" value={to} onChange={e=>setTo(e.target.value)} style={{fontSize:12,padding:"4px 6px",border:`1px solid ${G.border}`,borderRadius:6}}/>
      </>}
      <span style={{width:1,height:22,background:G.border,margin:"0 4px"}}/>
      {chip(view==="mature","Mature only",()=>setView("mature"),true)}
      {chip(view==="all","Everything",()=>setView("all"),true)}
      {view==="mature"&&[14,30,60,90].map(d=><button key={d} onClick={()=>setMatureDays(d)} style={{padding:"3px 9px",borderRadius:6,fontSize:11,fontWeight:600,cursor:"pointer",
        background:matureDays===d?G.dark:"transparent",color:matureDays===d?G.cream:G.muted,border:`1px solid ${matureDays===d?G.dark:G.border}`}}>{d}d</button>)}
      <span style={{width:1,height:22,background:G.border,margin:"0 4px"}}/>
      {chip(excludeOn,"Exclude outliers",()=>setExcludeOn(v=>!v),true)}
      {excludeOn&&<>
        <span style={{fontSize:12,color:G.muted}}>purchases over $</span>
        <input type="number" value={excludeOver} onChange={e=>setExcludeOver(e.target.value)} onBlur={()=>load()} onKeyDown={e=>{if(e.key==="Enter")load();}}
          style={{width:76,fontSize:12,padding:"4px 6px",border:`1px solid ${G.border}`,borderRadius:6}}/>
      </>}
      {ex.has && <span title={ex.tip}>{chip(ex.active,ex.label,ex.toggle,true)}</span>}
      {data && data.channels.length>1 && <div style={{flexBasis:"100%",display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:4}}>
        <span style={{fontSize:12,fontWeight:700,color:G.text}}>Source:</span>
        {chip(!channel,"All sources",()=>setChannel(""))}
        {data.channels.map(c=>chip(channel===c.key, c.label + (c.all.regs?` · ${c.all.regs}`:""), ()=>setChannel(channel===c.key?"":c.key)))}
        <span style={{width:1,height:22,background:G.border,margin:"0 4px"}}/>
        <span style={{fontSize:12,fontWeight:700,color:G.text}}>Shipments:</span>
        {[["all","All"],["first","First-time"],["repeat","Repeat"]].map(([v,l])=>chip(custType===v,l,()=>setCustType(v),true))}
      </div>}
      <div style={{flexBasis:"100%",fontSize:11,color:G.muted,lineHeight:1.5,marginTop:2}}>
        Spend is charged to the week it was spent; registrations, arrivals and purchases are credited to the week the person <b>registered</b>.
        Packages land 7–20 days after registration, so "Everything" always makes the last two weeks look like money on fire. <b>Mature</b> drops
        registrations (and spend) newer than {matureDays} days so cohorts are judged only once they've had time to ship.
      </div>
    </div>

    {err && <div style={{background:"#FFF0F0",border:`1px solid ${G.red}40`,borderRadius:8,padding:12,fontSize:13,color:G.red,marginBottom:16}}>{err}</div>}
    {sideErr && <div style={{background:"#FFF8E6",border:`1px solid ${G.gold}66`,borderRadius:8,padding:"8px 12px",fontSize:12,color:G.muted,marginBottom:12}}>Realized strip is missing data ({sideErr}). Recompute retries.</div>}

    {showLedger && <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:16,marginBottom:16}}>
      <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:10}}>Spend ledger — add a manual entry</div>
      <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"140px 150px 1fr 110px 1fr auto",gap:8,alignItems:"end",marginBottom:14}}>
        <Inp label="Date" type="date" value={entry.date} onChange={e=>setEntry(x=>({...x,date:e.target.value}))}/>
        <Inp label="Channel" value={entry.channel} onChange={e=>setEntry(x=>({...x,channel:e.target.value}))} placeholder="cfd_flyer, flexoffers…"/>
        <Inp label="Campaign / note" value={entry.campaign} onChange={e=>setEntry(x=>({...x,campaign:e.target.value}))} placeholder="1,000 flyers in CFD kits"/>
        <Inp label="Spend $" type="number" value={entry.spend} onChange={e=>setEntry(x=>({...x,spend:e.target.value}))}/>
        <Inp label="Notes" value={entry.notes} onChange={e=>setEntry(x=>({...x,notes:e.target.value}))}/>
        <Btn v="gold" onClick={addEntry}>+ Add</Btn>
      </div>
      <div style={{fontSize:11,color:G.muted,marginBottom:10}}>Channel must match the <code>?ref=</code> code people land with (e.g. <code>cfd_flyer</code>, <code>flexoffers</code>) so the spend joins to its registrations. <code>facebook</code> and <code>google</code> rows are written automatically — don't hand-enter those.</div>
      <div style={{maxHeight:260,overflow:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr>{["Date","Channel","Campaign","Ad set","Spend","Source",""].map((h,i)=><th key={i} style={{...th,textAlign:i>=4&&i<5?"right":"left"}}>{h}</th>)}</tr></thead>
          <tbody>{ledger.length===0
            ? <tr><td colSpan={7} style={{...td,textAlign:"left",color:G.muted}}>No spend rows in this window.</td></tr>
            : ledger.slice(0,200).map(r=><tr key={r.spend_id}>
              <td style={{...td,textAlign:"left"}}>{r.date}</td>
              <td style={{...td,textAlign:"left"}}>{r.channel}</td>
              <td style={{...td,textAlign:"left",whiteSpace:"normal"}}>{r.campaign}</td>
              <td style={{...td,textAlign:"left",whiteSpace:"normal"}}>{r.adset}</td>
              <td style={td}>{money(r.spend)}</td>
              <td style={{...td,textAlign:"left",fontSize:11,color:G.muted}}>{r.source}</td>
              <td style={td}>{r.source==="manual"&&<Btn v="ghost" small onClick={()=>delEntry(r)}>✕</Btn>}</td>
            </tr>)}</tbody>
        </table>
      </div>
    </div>}

    {loading && !data ? <div style={{color:G.muted}}>Loading…</div> : data && <>
      {/* ONE strip. The funnel cards always follow the filters. The money cards
          switch basis: with nothing filtered away (all time, all sources, both
          customer types) they are the realized Sales-tab numbers; otherwise
          they are the appraised-basis figures for the slice on screen, and each
          one says so in its subtitle. */}
      {(()=>{
        const p = per(tot);
        const realizedBasis = preset==="all" && !channel && custType==="all";
        const R = realizedBasis ? realized : null;
        const pending = realizedBasis && !realized;          // Sales rows still loading
        const mark = t => realizedBasis ? t : [t,"appraised basis · filtered"].filter(Boolean).join(" · ");
        const dash = <span style={{color:G.muted}}>—</span>;
        const show = (v,render) => pending ? dash : (v==null ? dash : render(v));

        const grossV  = pending ? null : (R ? R.gross + R.expected : tot.appraised);
        const feesV   = pending ? null : (R ? R.fees : null);
        const invV    = pending ? null : (R ? R.inventory : null);
        const paidV   = pending ? null : (R ? R.paid + R.lossCost : tot.paid);
        const shipV   = pending ? null : (R ? allShipping.cost : p.shipping);
        const marginV = pending ? null : (R ? (grossV - feesV + invV - paidV - shipV) : (tot.margin - shipV));
        const netV    = marginV==null ? null : marginV - (tot.spend||0);
        const roiPct  = (netV!=null && tot.spend) ? netV/tot.spend*100 : null;

        const cards=[
        ["Spend", money(tot.spend), null,
          `Ad Spend rows dated inside this window, matched to a channel by its ?ref= code. ${view==="mature"?"Mature view counts only spend dated on or before the cutoff. ":""}The First-time/Repeat chip never splits spend.`],
        ["Registrations", tot.regs, cost(p.costReg)+" each",
          `One per email whose first completed registration — address and shipping method both present — falls in this window, credited first-touch to the channel that introduced them, including the ones recovered by session or IP. ${tipCohort} The First-time/Repeat chip never splits registrations.`],
        ["Fulfilled", tot.fulfilled||0, pct(p.fulfilledPct)+" of regs · "+cost(p.costFulfilled)+" each",
          "Shipments from those registrants that got a prepaid label — stage outbound_complete or beyond, or any outbound tracking number on the row. Counted per shipment, so one person sending two boxes counts twice."],
        ["Arrived", tot.arrived, pct(p.shipPct)+" of fulfilled · "+cost(p.costArrival)+" each",
          "Shipments that reached us: stage received, inspected, pending response, pending payment, pending LeadsOnline, complete or returned — or any row carrying a received date."],
        ["Purchased", tot.purchased, pct(p.buyPct)+" buy · "+cost(p.costPurchase)+" each",
          "Shipments we bought: stage pending payment, pending LeadsOnline or complete. The buy rate is over arrivals, not registrations."],
        ["Paid", show(paidV, v=>"−"+money(v)),
          mark(R ? `${R.purchases} purchases`+(R.lossCost?" + losses":"") : (tot.purchased?money(tot.paid/tot.purchased)+" avg":null)),
          R
            ? `What we paid customers for every shipment the business has bought — stage pending payment, pending LeadsOnline or complete, all-time — plus the typed cost of loss rows with no linked shipment. ${tipOutlier}`
            : `What we paid customers for the purchases in this slice, summed from each shipment's purchase price. ${tipOutlier}`],
        ["Gross sales", show(grossV, v=>money(v)),
          mark(R ? ("sale + melt + discretionary"+(R.expected>0?` · incl. ${money(R.expected)} expected`:"")) : "appraised value of this slice"),
          R
            ? `Sum of the amount on Sales tab rows of type sale, melt (settled refiner lots) and discretionary — gifted or kept items are realized, so they count; loss rows never do. Gross means before fees.${R.expected>0?` It also carries ${money(R.expected)} expected — expected-type rows plus the expected back end on sale rows — which is money not yet received.`:""} All-time and business-wide.${R.imputed>0?`\nincl. ${money(R.imputed)} imputed (gifts)`:""}`
            : "On the appraised basis there are no sales to total, so this is the appraised value of the purchased shipments in the filtered slice — what they're worth to us, not what anything sold for."],
        ["Fees", show(feesV, v=>"−"+money(v)),
          mark(R ? `${EBAY_FEE_PCT}% on eBay sales` : "not applicable"),
          R
            ? `${EBAY_FEE_PCT}% of that row's gross, charged only when the buyer name contains "eBay" — the amount recorded stays gross so it reconciles against eBay's own report. No other buyer is charged a fee, and discretionary rows never are.`
            : "Marketplace fees only exist once something actually sells, so they have no meaning on the appraised basis. Clear the filters to see them."],
        ["Inventory", show(invV, v=>money(v)),
          mark(R ? `${data.inventory_count||0} owned item${(data.inventory_count||0)===1?"":"s"} · appraised` : "whole-business figure"),
          R
            ? `Live from the Inventory tab's own rule: the appraised value of everything we've bought that hasn't sold and still sits in a bin, plus manual items added on the Inventory tab. A purchase with a blank appraisal adds nothing, so this reads low until those are graded.${data.in_lots_cost===undefined?"":` In lots (at cost): ${money(data.in_lots_cost)} across ${data.in_lots_count} item${data.in_lots_count===1?"":"s"} in unsettled refiner lots, not included here.`}`
            : "Inventory on hand is a whole-business figure with no source or date to filter by, so it's left out of a filtered slice — and out of the appraised margin, which is already appraised minus paid."],
        ["Shipping", show(shipV, v=>"−"+money(v)),
          mark(R ? `${allShipping.arrived} in × $${ROI_SHIP_IN} + ${Math.max(0,allShipping.arrived-allShipping.purchased)} returns × $${ROI_SHIP_RET}`
                 : `${tot.arrived} in × $${ROI_SHIP_IN} + ${Math.max(0,tot.arrived-tot.purchased)} returns × $${ROI_SHIP_RET}`),
          `An assumption, not a ledger — no carrier invoice is read. Every arrival is charged inbound postage, and every arrival we didn't buy is charged return postage on top.${R?" Counted over every shipment in the business, not just this window.":""}`],
        ["Margin", show(marginV, v=>money(v)),
          mark(R ? "gross − fees + inventory − paid − shipping" : "appraised − paid − shipping"),
          R
            ? "What the realized numbers leave once what we paid out and the shipping assumption are taken off. Marketing spend is not in here — it comes off in Net. Expected sales and inventory are estimates, so this sits above cash actually banked."
            : `Appraised value minus what we paid, less the shipping assumption, over purchased shipments that actually carry an appraisal — a blank appraised_value contributes nothing, so this reads low until those are graded. ${tipOutlier}`],
        ["Net", show(netV, v=>money(v)),
          mark(netV==null ? null : (tot.spend ? `after ${money(tot.spend)} spend · ${pct(roiPct)} ROI` : "no spend")),
          `Margin − spend: what the Margin card shows, less the ${money(tot.spend)} on the Spend card. Shipping is already inside Margin. ROI % is that net divided by the same spend${realizedBasis?"":" for this slice"}, which never includes shipping. ${tipOutlier}`],
      ];
      return <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"repeat(6,1fr)",gap:10,marginBottom:16}}>
        {cards.map(([l,v,sub,tip])=>{ const hero = l==="Margin"||l==="Net";
          const num = l==="Margin" ? marginV : l==="Net" ? netV : null;
          return <div key={l} title={tip||""} style={{background:hero?"#FBF8F3":"#fff",border:`1px solid ${hero?G.gold+"66":G.border}`,borderRadius:10,padding:"12px 14px"}}>
            <div style={{fontSize:11,color:G.muted,fontWeight:600}}>{l}</div>
            <div style={{fontSize:22,fontWeight:700,marginTop:2,color:num==null?G.text:(num>=0?G.green:G.red)}}>{v}</div>
            {sub&&<div style={{fontSize:11,color:G.muted,marginTop:2}}>{sub}</div>}
          </div>;})}
      </div>;})()}

      {/* Weekly trend */}
      {weeks.length>1 && <RoiWeeklyChart weeks={weeks}/>}

      {/* Channel table */}
      <div style={{overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",background:"#fff",borderRadius:10,overflow:"hidden",border:`1px solid ${G.border}`}}>
          <thead><tr style={{background:"#1A1816",color:G.gold}}>
            <th style={{...th,textAlign:"left"}}>Channel</th>
            <th style={th}>Spend</th><th style={th}>Regs</th><th style={th}>Fulfilled</th><th style={th}>Arrived</th><th style={th}>Ship %</th>
            <th style={th}>Bought</th><th style={th}>Buy %</th><th style={th}>Paid</th><th style={th}>Margin</th>
            <th style={th}>Shipping</th><th style={th}>Net</th>
            {hasRealized&&<><th style={th}>Realized gross</th><th style={th}>Realized P&amp;L</th><th style={th}>Realized net</th><th style={th}>Realized ROI %</th></>}
            <th style={th}>$/reg</th><th style={th}>$/arrival</th><th style={th}>$/purchase</th>
          </tr></thead>
          <tbody>
            {visibleChannels.map(c=>{
              const m=c[V]; const p=per(m); const isOpen=!!open[c.key] || !!chanSel;
              const sub=c.adsets.filter(a=>a[V].spend>0||a[V].regs>0);
              const row=(label,m,p,indent,key,dChan,dAdset,dLabel)=><tr key={key} style={{background:indent?"#FBF8F3":"#fff"}}>
                <td style={{...td,textAlign:"left",fontWeight:indent?400:600,paddingLeft:indent?28:10,fontSize:indent?12:13,color:indent?G.muted:G.text,whiteSpace:"normal"}}>{label}</td>
                <td style={td}>{m.spend?money(m.spend):<span style={{color:G.muted}}>—</span>}</td>
                {roiCount("regs",m.regs,dChan,dAdset,dLabel,td)}
                {roiCount("fulfilled",m.fulfilled||0,dChan,dAdset,dLabel,td)}
                {roiCount("arrived",m.arrived,dChan,dAdset,dLabel,td)}
                <td style={td}>{pct(p.shipPct)}</td>
                {roiCount("purchased",m.purchased,dChan,dAdset,dLabel,td)}
                <td style={td}>{pct(p.buyPct)}</td>
                <td style={td}>{money(m.paid)}</td><td style={td}>{money(m.margin)}</td>
                <td style={td}>{p.shipping?money(p.shipping):<span style={{color:G.muted}}>—</span>}</td>
                <td style={{...td,fontWeight:600,color:(m.spend||p.shipping)?(p.net>=0?G.green:G.red):G.muted}}>{(m.spend||p.shipping)?money(p.net):"—"}</td>
                {realizedCells(m)}
                <td style={td}>{cost(p.costReg)}</td><td style={td}>{cost(p.costArrival)}</td><td style={td}>{cost(p.costPurchase)}</td>
              </tr>;
              return [
                row(<span style={{cursor:sub.length?"pointer":"default"}} onClick={()=>sub.length&&setOpen(o=>({...o,[c.key]:!o[c.key]}))}>
                  {sub.length>0&&<span style={{display:"inline-block",width:14,color:G.muted}}>{isOpen?"▾":"▸"}</span>}{c.label}
                  {sub.length>0&&<span style={{marginLeft:6,fontSize:10,color:G.muted}}>{sub.length} ad set{sub.length>1?"s":""}</span>}
                </span>, m, p, false, c.key, c.key, "", c.label),
                ...(isOpen ? sub.map(a=>row(a.label,a[V],per(a[V]),true,c.key+"/"+a.key,c.key,a.key,c.label+" — "+a.label)) : [])
              ];
            })}
            {(()=>{ const p=per(tot); return <tr style={{background:"#F5EFE6",fontWeight:700}}>
              <td style={{...td,textAlign:"left"}}>Total</td>
              <td style={td}>{money(tot.spend)}</td>
              {roiCount("regs",tot.regs,channel,"",chanSel?chanSel.label:"All channels",td)}
              {roiCount("fulfilled",tot.fulfilled||0,channel,"",chanSel?chanSel.label:"All channels",td)}
              {roiCount("arrived",tot.arrived,channel,"",chanSel?chanSel.label:"All channels",td)}
              <td style={td}>{pct(p.shipPct)}</td>
              {roiCount("purchased",tot.purchased,channel,"",chanSel?chanSel.label:"All channels",td)}
              <td style={td}>{pct(p.buyPct)}</td><td style={td}>{money(tot.paid)}</td><td style={td}>{money(tot.margin)}</td>
              <td style={td}>{money(p.shipping)}</td>
              <td style={{...td,color:p.net>=0?G.green:G.red}}>{money(p.net)}</td>
              {realizedCells(tot)}
              <td style={td}>{cost(p.costReg)}</td><td style={td}>{cost(p.costArrival)}</td><td style={td}>{cost(p.costPurchase)}</td>
            </tr>;})()}
            {/* Has no registration date, so it only belongs beside the whole history. */}
            {hasRealized && preset==="all" && !channel && custType==="all" && (()=>{
              const u=data.realized.untied, x=data.realized.excluded, pnl=realizedPnl(u);
              const left = [V!=="all"&&"registrations too recent for Mature", (x.rz_gross||x.rz_cost)&&`${itemMoney(x.rz_gross)} gross from outlier shipments`].filter(Boolean);
              const tip = `Sales rows with no shipment, manual items, and shipments whose customer has no registration on file. Sales with no recorded cost use the Sales tab's assumed margin.${tipImputed(u)}\n`
                + `Total + this line = ${itemMoney(tot.rz_gross+u.rz_gross)} gross, ${itemMoney(realizedPnl(tot)+pnl)} P&L. `
                + (left.length ? `The Sales tab also has ${left.join(" and ")}.` : "That is the Sales tab's gross and profit.");
              return <tr title={tip} style={{color:G.muted}}>
                <td style={{...td,textAlign:"left"}}>Not tied to a source</td><td style={td} colSpan={11}/>
                <td style={td}>{money(u.rz_gross)}</td><td style={{...td,fontWeight:600,color:pnl>=0?G.green:G.red}}>{money(pnl)}</td>
                <td style={td}>—</td><td style={td}>—</td><td style={td} colSpan={3}/>
              </tr>;
            })()}
          </tbody>
        </table>
      </div>

      <div style={{fontSize:11,color:G.muted,lineHeight:1.6,marginTop:12}}>
        {data.unmatched_spend[V]>0 && <div>{money(data.unmatched_spend[V])} of spend has a channel with no campaign or ad set name — it counts toward the channel total but not any sub-row.</div>}
        <div>Direct / unknown is the untagged share; on past reads it's been ~22% of arrivals and mostly paid traffic that lost its click id. Every paid channel's real cost per arrival is a little lower than shown.</div>
        <div>Margin uses appraised value, which is blank on some purchases — those show up in the "missing appraisal" count and drag Net down until they're graded.</div>
        <div><b>Shipping</b> is an assumption, not a ledger: ${ROI_SHIP_IN} per arrived package (inbound label) plus ${ROI_SHIP_RET} per return (arrived but not bought). Net subtracts spend and shipping; ROI % is net ÷ marketing spend only.</div>
        {hasRealized&&<div><b>Realized</b> columns are Sales tab rows credited to the source that brought the customer in, by registration date, not sale date. P&amp;L = gross − eBay fees − cost of what was sold or lost. Realized net also takes off Shipping and Spend. Stock not sold yet is left out, so recent windows read low.</div>}
        <div><b>Fulfilled</b> = a prepaid label went out. Ship % is arrived ÷ fulfilled — the real ship rate — not arrived ÷ registrations.</div>
        {custType==="repeat" && data.repeat_sources && data.repeat_sources.length>0 && <div style={{margin:"10px 0 6px"}}>
          <div style={{fontSize:12,fontWeight:700,color:G.text,marginBottom:6}}>What brought repeaters back <span style={{fontWeight:400,color:G.muted}}>— the registration touch nearest each repeat label · {data.repeat_registrations} re-registrations all-time</span></div>
          <table style={{borderCollapse:"collapse",background:"#fff",border:`1px solid ${G.border}`,borderRadius:8}}>
            <thead><tr>{["Return touch","Fulfilled","Arrived","Bought","Paid"].map((h,i)=><th key={h} style={{...th,textAlign:i?"right":"left"}}>{h}</th>)}</tr></thead>
            <tbody>{data.repeat_sources.map(r=><tr key={r.key}>
              <td style={{...td,textAlign:"left",whiteSpace:"normal"}}>{r.label}</td>
              <td style={td}>{r.fulfilled}</td><td style={td}>{r.arrived}</td><td style={td}>{r.purchased}</td><td style={td}>{money(r.paid)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        <div>A shipment counts as <b>repeat</b> when the same customer already had an earlier shipment arrive. Registrations and spend aren't split — a repeat seller's later packages are credited to the channel that first acquired them.</div>
        {tot&&tot.inferred>0&&<div>{tot.inferred} registration{tot.inferred>1?"s":""} attributed by following the person's earlier untagged session or IP back to a tagged visit, rather than a tag on their own row.</div>}
        {data.excluded&&data.excluded.count>0&&<div>Outliers excluded from the money columns (still counted as registrations, arrivals and purchases): {data.excluded.shipments.map(x=>`${x.shipment_id} ${money(x.paid)} paid / ${money(x.appraised)} appraised`).join(" · ")}.</div>}
      </div>
    </>}
  </div>;
}

// Spend bars + arrivals/purchases lines, by week. Plain SVG — no chart library in this bundle.
function RoiWeeklyChart({weeks}) {
  const W=Math.max(weeks.length*28,480), H=170, padL=44, padR=36, padT=12, padB=28;
  const iw=W-padL-padR, ih=H-padT-padB;
  const maxSpend=Math.max(1,...weeks.map(w=>w.spend));
  const maxN=Math.max(1,...weeks.map(w=>Math.max(w.regs,w.arrived,w.purchased)));
  const bw=iw/weeks.length;
  const x=i=>padL+i*bw+bw/2;
  const ySpend=v=>padT+ih-(v/maxSpend)*ih;
  const yN=v=>padT+ih-(v/maxN)*ih;
  const path=(key)=>weeks.map((w,i)=>(i?"L":"M")+x(i).toFixed(1)+","+yN(w[key]).toFixed(1)).join(" ");
  const lbl=d=>{ const m=+d.slice(5,7), day=+d.slice(8,10); return `${m}/${day}`; };
  return <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:"12px 16px",marginBottom:16,overflowX:"auto"}}>
    <div style={{display:"flex",gap:14,fontSize:11,color:G.muted,marginBottom:6,alignItems:"center"}}>
      <span style={{fontWeight:700,color:G.text,fontSize:12}}>By week</span>
      <span><span style={{display:"inline-block",width:10,height:10,background:G.gold+"66",borderRadius:2,verticalAlign:-1,marginRight:4}}/>Spend</span>
      <span><span style={{display:"inline-block",width:14,height:2,background:G.blue,verticalAlign:3,marginRight:4}}/>Registrations</span>
      <span><span style={{display:"inline-block",width:14,height:2,background:G.teal,verticalAlign:3,marginRight:4}}/>Arrived</span>
      <span><span style={{display:"inline-block",width:14,height:2,background:G.green,verticalAlign:3,marginRight:4}}/>Purchased</span>
    </div>
    <svg width={W} height={H} style={{display:"block",fontFamily:"inherit"}}>
      <text x={padL-6} y={padT+8} textAnchor="end" fontSize="10" fill={G.muted}>{money(maxSpend)}</text>
      <text x={padL-6} y={padT+ih} textAnchor="end" fontSize="10" fill={G.muted}>$0</text>
      <text x={W-padR+6} y={padT+8} fontSize="10" fill={G.muted}>{maxN}</text>
      <text x={W-padR+6} y={padT+ih} fontSize="10" fill={G.muted}>0</text>
      <line x1={padL} x2={W-padR} y1={padT+ih} y2={padT+ih} stroke={G.border}/>
      {weeks.map((w,i)=><g key={w.week}>
        <rect x={x(i)-bw*0.32} y={ySpend(w.spend)} width={bw*0.64} height={padT+ih-ySpend(w.spend)} fill={G.gold} opacity={w.mature?0.45:0.2}>
          <title>{`Week of ${w.week}\nSpend ${money(w.spend)} · ${w.regs} regs · ${w.arrived} arrived · ${w.purchased} bought · ${money(w.paid)} paid`}</title>
        </rect>
        {(i%Math.ceil(weeks.length/10)===0)&&<text x={x(i)} y={H-8} textAnchor="middle" fontSize="10" fill={G.muted}>{lbl(w.week)}</text>}
      </g>)}
      <path d={path("regs")} fill="none" stroke={G.blue} strokeWidth="1.5"/>
      <path d={path("arrived")} fill="none" stroke={G.teal} strokeWidth="2"/>
      <path d={path("purchased")} fill="none" stroke={G.green} strokeWidth="2"/>
    </svg>
    <div style={{fontSize:11,color:G.muted,marginTop:4}}>Lighter bars are weeks still inside the maturity window.</div>
  </div>;
}

// ═══════════════════════════════════════════════════════════════
//  MARKETING — customer-referral grouping + count drill-down (Sep 23)
//
//  referral.gs gives every paid customer their own r-<name>-<id> affiliate
//  row, so the registry and the funnel table grow by one row per customer and
//  the channels that cost money get buried in them. The r-… rows collapse into
//  a single group row, expandable inline. The aggregate is recomputed the way
//  _finaliseBucket does it server-side — rates from the summed counts (never an
//  average of the children's percentages) and payout summed, because each
//  referrer carries their own cpl and bonus.
// ═══════════════════════════════════════════════════════════════
function isReferralCode(c){ return /^r-/i.test(String(c||"")); }
const REF_GROUP_ID = "__customer_referrals__";

function useSticky(key, initial){
  const [v,setV] = useState(()=>{ try{ const s=localStorage.getItem(key); return s===null?initial:JSON.parse(s); }catch{ return initial; } });
  useEffect(()=>{ try{ localStorage.setItem(key,JSON.stringify(v)); }catch{} },[key,v]);
  return [v,setV];
}

function Chevron({open}){
  return <span style={{display:"inline-block",width:12,fontSize:10,color:G.muted,transform:open?"rotate(90deg)":"none",transition:"transform 0.15s"}}>▶</span>;
}

function sumBucket(list, which){
  const b = {registrations:0,arrived:0,purchased:0,paid:0,appraised:0,qualifying:0,payout:0};
  let prorated = false;
  list.forEach(a=>{
    const s = a[which] || {};
    b.registrations += s.registrations||0; b.arrived += s.arrived||0; b.purchased += s.purchased||0;
    b.paid += s.paid||0; b.appraised += s.appraised||0; b.qualifying += s.qualifying||0; b.payout += s.payout||0;
    if(s.spend_prorated) prorated = true;
  });
  b.ship_rate     = b.registrations ? b.arrived/b.registrations : null;
  b.purchase_rate = b.arrived ? b.purchased/b.arrived : null;
  b.margin = Math.round((b.appraised - b.paid)*100)/100;
  b.net    = Math.round((b.margin - b.payout)*100)/100;
  b.cost_per_reg     = b.registrations ? b.payout/b.registrations : null;
  b.cost_per_arrival = b.arrived ? b.payout/b.arrived : null;
  b.spend_prorated = prorated;
  return b;
}

// ── Drill-down: the records behind a REGS / ARRIVED / PURCHASED count ──
const DRILL_LABEL = {regs:"Registrations", fulfilled:"Fulfilled", arrived:"Arrived", purchased:"Purchased"};
const DRILL_COLS = [
  {k:"customer_id",   label:"Customer"},
  {k:"shipment_id",   label:"Shipment"},
  {k:"name",          label:"Name"},
  {k:"email",         label:"Email"},
  {k:"registered_at", label:"Registered", type:"date"},
  {k:"sent_at",       label:"Label sent", type:"date"},
  {k:"arrived_at",    label:"Arrived",    type:"date"},
  {k:"purchased_at",  label:"Purchased",  type:"date"},
  {k:"paid",          label:"Paid",       type:"money"},
  {k:"stage",         label:"Stage"},
];
// Only shown when the set actually carries FlexOffers clicks.
const DRILL_FLEX_COLS = [
  {k:"flex_click_id",      label:"Flex click ID"},
  {k:"flex_postback_sent", label:"Postback", type:"postback"},
];
// The ROI tab adds these four to the right of Stage.
const ROI_EXTRA_COLS = [
  {k:"channel",     label:"Channel"},
  {k:"adset",       label:"Ad set"},
  {k:"first_touch", label:"First touch"},
  {k:"mature",      label:"Mature", type:"flag"},
];
function drillDate(v){ if(!v) return ""; const d=new Date(v); return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString(); }

function RecordsDrawer({drill, matureDays, view, onClose}){
  const [recs,setRecs]   = useState(null);
  const [err,setErr]     = useState("");
  const [trunc,setTrunc] = useState(false);
  const [sort,setSort]   = useState({k:"registered_at", dir:"desc"});

  useEffect(()=>{
    let dead = false;
    (async()=>{
      setRecs(null); setErr("");
      try{
        const r = await apiPost({action:drill.action, ...drill.params});
        if(dead) return;
        if(r && r.success){ setRecs(r.records||[]); setTrunc(!!r.truncated); }
        else setErr((r&&r.error)||"Couldn't load records");
      }catch(e){ if(!dead) setErr(e.message||String(e)); }
    })();
    return ()=>{ dead = true; };
  },[drill,matureDays]);

  useEffect(()=>{
    const esc = e=>{ if(e.key==="Escape") onClose(); };
    window.addEventListener("keydown",esc);
    return ()=>window.removeEventListener("keydown",esc);
  },[onClose]);

  // Filter on exactly the flags the server set, so a drill-down can never
  // disagree with the number it was opened from: cohort view first, then metric.
  // counts_reg is one row per customer — a customer who sent two boxes is one
  // registration but two arrivals.
  const filtered = (recs||[]).filter(r=>{
    if(view==="mature" && !r.mature) return false;
    // Registrations are never split by First-time / Repeat — same as the table.
    if(drill.metric==="regs") return r.counts_reg;
    if(drill.repeatFilter==="repeat" && !r.repeat) return false;
    if(drill.repeatFilter==="first"  &&  r.repeat) return false;
    if(drill.metric==="fulfilled") return r.fulfilled;
    if(drill.metric==="arrived")   return r.arrived;
    return r.purchased;
  });
  const showFlex = filtered.some(r=>r.flex_click_id);
  const cols = DRILL_COLS.concat(drill.extraCols||[]).concat(showFlex?DRILL_FLEX_COLS:[]);

  const sorted = filtered.slice().sort((a,b)=>{
    const col = cols.find(c=>c.k===sort.k) || {};
    let x=a[sort.k], y=b[sort.k];
    if(col.type==="money"){ x=parseFloat(x)||0; y=parseFloat(y)||0; }
    else if(col.type==="date"||col.type==="postback"){ x=x?(new Date(x).getTime()||0):0; y=y?(new Date(y).getTime()||0):0; }
    else if(col.type==="flag"){ x=x?1:0; y=y?1:0; }
    else { x=String(x||"").toLowerCase(); y=String(y||"").toLowerCase(); }
    if(x<y) return sort.dir==="asc"?-1:1;
    if(x>y) return sort.dir==="asc"?1:-1;
    return 0;
  });

  function toggleSort(k){ setSort(s=> s.k===k ? {k, dir:s.dir==="asc"?"desc":"asc"} : {k, dir:"asc"}); }

  function exportCsv(){
    const q = v => `"${String(v==null?"":v).replace(/"/g,'""')}"`;
    const head = cols.map(c=>q(c.label)).join(",");
    const body = sorted.map(r=>cols.map(c=>q(c.type==="money" ? (parseFloat(r[c.k])||0).toFixed(2) : r[c.k])).join(",")).join("\n");
    const blob = new Blob([head+"\n"+body],{type:"text/csv"});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${drill.slug}_${drill.metric}_${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const cell = {padding:"7px 10px",fontSize:12,borderTop:`1px solid ${G.border}`,whiteSpace:"nowrap",color:G.text};
  return <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:1200,display:"flex",justifyContent:"flex-end"}}>
    <div onClick={e=>e.stopPropagation()} style={{width:"min(1100px, 96vw)",height:"100%",background:"#fff",display:"flex",flexDirection:"column",boxShadow:"-8px 0 30px rgba(0,0,0,0.25)"}}>
      <div style={{padding:"14px 20px",borderBottom:`1px solid ${G.border}`,display:"flex",alignItems:"center",gap:12,flexShrink:0}}>
        <div style={{minWidth:0}}>
          <div style={{fontSize:16,fontWeight:700,color:G.text}}>{drill.name} — {DRILL_LABEL[drill.metric]}</div>
          <div style={{fontSize:11,color:G.muted,marginTop:2}}>
            {view==="mature" ? `mature cohorts only · registered ${matureDays}+ days ago` : "all cohorts"}
            {drill.subtitle ? ` · ${drill.subtitle}` : ""}
          </div>
        </div>
        <div style={{flex:1}}/>
        <span style={{fontSize:12,color:G.muted,whiteSpace:"nowrap"}}>{recs===null?"":`${sorted.length} record${sorted.length===1?"":"s"}`}</span>
        <Btn v="ghost" small onClick={exportCsv} disabled={!sorted.length}>Export CSV</Btn>
        <Btn v="ghost" small onClick={onClose}>✕</Btn>
      </div>
      <div style={{flex:1,overflow:"auto"}}>
        {err && <div style={{padding:20,color:G.red,fontSize:13}}>{err}</div>}
        {!err && recs===null && <div style={{padding:20,color:G.muted,fontSize:13}}>Loading…</div>}
        {!err && recs!==null && !sorted.length && <div style={{padding:32,color:G.muted,fontSize:13,textAlign:"center"}}>No records behind this number.</div>}
        {!err && !!sorted.length && <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr style={{background:G.dark,color:G.gold}}>
            {cols.map(c=><th key={c.k} onClick={()=>toggleSort(c.k)}
              style={{padding:"9px 10px",fontSize:11,fontWeight:700,textAlign:"left",cursor:"pointer",whiteSpace:"nowrap",letterSpacing:"0.04em",textTransform:"uppercase",position:"sticky",top:0,background:G.dark}}>
              {c.label}{sort.k===c.k ? <span style={{marginLeft:4}}>{sort.dir==="asc"?"▲":"▼"}</span> : null}
            </th>)}
          </tr></thead>
          <tbody>
            {sorted.map((r,i)=><tr key={(r.shipment_id||r.email)+"_"+i} style={{background:i%2?"#FAF9F7":"#fff"}}>
              {cols.map(c=><td key={c.k} style={{...cell,...(c.k==="email"?{whiteSpace:"normal",wordBreak:"break-all"}:{})}}>
                {c.type==="date"     ? (drillDate(r[c.k]) || <span style={{color:G.muted}}>—</span>)
                 : c.type==="money"  ? (r[c.k]
                     ? <span title={r.outlier?"Over the outlier cap — the purchase is counted, but these dollars are excluded from the ROI totals":""}>{money(r[c.k])}{r.outlier?"*":""}</span>
                     : <span style={{color:G.muted}}>—</span>)
                 : c.type==="flag"   ? (r[c.k] ? <span style={{color:G.green}}>✓</span> : <span style={{color:G.muted}}>—</span>)
                 : c.type==="postback" ? (r.flex_postback_sent
                     ? <span style={{color:G.green}}>✓ {drillDate(r.flex_postback_sent)}</span>
                     : <span style={{color:G.muted}}>not fired</span>)
                 : (r[c.k] || <span style={{color:G.muted}}>—</span>)}
              </td>)}
            </tr>)}
          </tbody>
        </table>}
        {trunc && <div style={{padding:12,fontSize:11,color:G.orange}}>Capped at the first 5,000 rows — narrow the view to see the rest.</div>}
      </div>
    </div>
  </div>;
}


function MarketingTab() {
  const [stats,setStats]     = useState(null);
  const [loading,setLoading] = useState(true);
  const [err,setErr]         = useState("");
  const [matureDays,setMatureDays] = useState(30);
  const [view,setView]       = useState("mature");   // mature | all
  const [showAdd,setShowAdd] = useState(false);
  const [editing,setEditing] = useState(null);
  const [raw,setRaw]         = useState([]);         // full affiliate rows (for edit)
  const [drill,setDrill]     = useState(null);       // {metric, name, codes, slug}
  const [linksOpen,setLinksOpen] = useSticky("snappy_mkt_links_referrals", false);
  const [tableOpen,setTableOpen] = useSticky("snappy_mkt_table_referrals", false);

  const load = useCallback(async ()=>{
    setLoading(true); setErr("");
    try{
      const [statRes, listRes] = await Promise.all([
        apiPost({action:"getAffiliateStats", mature_days:matureDays}),
        apiPost({action:"getAffiliates"}),
      ]);
      if(statRes && statRes.success) setStats(statRes); else setErr((statRes&&statRes.error)||"Couldn't load stats");
      if(listRes && listRes.success) setRaw(listRes.affiliates||[]);
    }catch(e){ setErr(e.message||String(e)); }
    setLoading(false);
  },[matureDays]);

  useEffect(()=>{ load(); },[load]);

  async function remove(a){
    if(!confirm(`Delete ${a.name}? Their historical attribution stays in Lead Intake, but they'll drop off this report.`)) return;
    const res = await apiPost({action:"deleteAffiliate", affiliate_id:a.affiliate_id});
    if(res && res.success) load(); else alert("Delete failed: "+((res&&res.error)||"unknown"));
  }

  const rows = stats ? stats.affiliates : [];
  const refRows  = rows.filter(a=>isReferralCode(a.ref_code));
  const mainRows = rows.filter(a=>!isReferralCode(a.ref_code));
  const groupRow = refRows.length ? {
    affiliate_id: REF_GROUP_ID, group: true, active: true, channel_type: "affiliate",
    name: `Customer referrals (${refRows.length})`, ref_code: "",
    codes: refRows.map(a=>a.ref_code),
    mature: sumBucket(refRows,"mature"), all: sumBucket(refRows,"all"),
  } : null;
  // Same order the server sorts by, with the group row taking its place on the
  // strength of the whole cohort rather than any one referrer.
  const tableRows = (groupRow ? mainRows.concat([groupRow]) : mainRows)
    .sort((x,y)=>((y.all&&y.all.registrations)||0)-((x.all&&x.all.registrations)||0));
  const th = {padding:"10px 12px",textAlign:"right",fontSize:11,color:G.muted,fontWeight:700,letterSpacing:"0.05em",textTransform:"uppercase"};
  const td = {padding:"10px 12px",textAlign:"right",fontSize:13,borderTop:`1px solid ${G.border}`};

  function openDrill(a, metric){
    const codes = a.group ? a.codes : [a.ref_code];
    setDrill({
      metric, name: a.name,
      action: "getAffiliateRecords",
      params: {ref_codes: codes, mature_days: matureDays},
      subtitle: codes.length>1 ? `${codes.length} ref codes` : "",
      slug: (a.group ? "customer_referrals" : a.ref_code) || "affiliate",
    });
  }
  function countCell(a, metric, value, style){
    if(!value) return <td style={style}>0</td>;
    return <td style={style}>
      <span onClick={()=>openDrill(a,metric)} title="Show the records behind this number"
        style={{cursor:"pointer",borderBottom:`1px dotted ${G.muted}`}}>{value}</span>
    </td>;
  }

  function linkRow(a, child){
    const link = `${SITE_BASE}/?ref=${a.ref_code}`;
    const full = raw.find(x=>x.affiliate_id===a.affiliate_id) || a;
    return <div key={a.affiliate_id} style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",marginLeft:child?22:0,background:a.active?G.bg:"#F7F5F2",borderRadius:6,opacity:a.active?1:0.6}}>
      <div style={{minWidth:child?118:140,fontWeight:600,fontSize:13,color:G.text}}>
        {a.name}{!a.active && <span style={{marginLeft:6,fontSize:10,color:G.muted}}>(inactive)</span>}
      </div>
      <code style={{flex:1,fontSize:12,color:G.muted,wordBreak:"break-all"}}>{link}</code>
      <span style={{fontSize:11,color:G.muted,whiteSpace:"nowrap"}}>
        {a.channel_type==="campaign"
          ? `spend ${money(a.ad_spend)}`
          : `$${a.cpl}/reg${a.bonus_amount>0?` + $${a.bonus_amount} ≥ $${a.bonus_threshold}`:""}`}
      </span>
      <Btn v="ghost" small onClick={()=>{navigator.clipboard?.writeText(link); alert("Copied!");}}>Copy</Btn>
      <Btn v="ghost" small onClick={()=>setEditing(full)}>Edit</Btn>
      <Btn v="ghost" small onClick={()=>remove(a)}>Delete</Btn>
    </div>;
  }

  function statRow(a, child){
    const b = (view==="mature" ? a.mature : a.all) || {};
    const netCol = b.net>=0 ? G.green : G.red;
    const tdc = child ? {...td,background:"#FAF9F7"} : td;
    return <tr key={a.affiliate_id} style={{opacity:a.active?1:0.55}}>
      <td style={{...tdc,textAlign:"left",fontWeight:600,paddingLeft:child?30:12,cursor:a.group?"pointer":"default"}}
          onClick={a.group?()=>setTableOpen(!tableOpen):undefined}>
        {a.group ? <Chevron open={tableOpen}/> : null}{a.group?" ":""}{a.name}
        {a.channel_type==="campaign" && <span style={{marginLeft:6,background:"#E8F0FF",color:G.blue,borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700}}>AD</span>}
        <div style={{fontSize:11,color:G.muted,fontWeight:400}}>
          {a.group ? `${refRows.length} referrer${refRows.length===1?"":"s"} — click to ${tableOpen?"collapse":"expand"}` : `?ref=${a.ref_code}`}
        </div>
      </td>
      {countCell(a,"regs",b.registrations,tdc)}
      {countCell(a,"arrived",b.arrived,tdc)}
      <td style={{...tdc,color:G.muted}}>{pct(b.ship_rate)}</td>
      {countCell(a,"purchased",b.purchased,{...tdc,color:G.green,fontWeight:600})}
      <td style={{...tdc,color:G.muted}}>{pct(b.purchase_rate)}</td>
      <td style={tdc}>{money(b.margin)}</td>
      <td style={{...tdc,color:G.red}} title={b.spend_prorated?"Ad spend prorated by this cohort's share of registrations":""}>
        {money(b.payout)}{b.spend_prorated?"*":""}
      </td>
      <td style={{...tdc,color:netCol,fontWeight:700}}>{money(b.net)}</td>
      <td style={{...tdc,color:G.muted}}>{b.cost_per_reg===null||b.cost_per_reg===undefined?"—":money(b.cost_per_reg)}</td>
      <td style={{...tdc,color:G.muted}}>{b.cost_per_arrival===null||b.cost_per_arrival===undefined?"—":money(b.cost_per_arrival)}</td>
    </tr>;
  }

  // Flattened rather than nested so a group and its children stay valid table
  // rows (no fragment wrapper inside <tbody>).
  const linkBody = [];
  mainRows.forEach(a=>linkBody.push(linkRow(a,false)));
  if(groupRow){
    linkBody.push(<div key="__reflinks" onClick={()=>setLinksOpen(!linksOpen)}
      style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:G.bg,borderRadius:6,cursor:"pointer"}}>
      <Chevron open={linksOpen}/>
      <div style={{minWidth:128,fontWeight:600,fontSize:13,color:G.text}}>Customer referrals ({refRows.length})</div>
      <code style={{flex:1,fontSize:12,color:G.muted}}>{SITE_BASE}/?ref=r-…</code>
      <span style={{fontSize:11,color:G.muted,whiteSpace:"nowrap"}}>{linksOpen?"hide":"show"} individual codes</span>
    </div>);
    if(linksOpen) refRows.forEach(a=>linkBody.push(linkRow(a,true)));
  }
  const tableBody = [];
  tableRows.forEach(a=>{
    tableBody.push(statRow(a,false));
    if(a.group && tableOpen) refRows.forEach(x=>tableBody.push(statRow(x,true)));
  });

  return <div style={{flex:1,overflow:"auto",padding:24,background:G.bg}}>
    {showAdd && <AffiliateModal onSave={()=>{setShowAdd(false);load();}} onCancel={()=>setShowAdd(false)}/>}
    {editing && <AffiliateModal affiliate={editing} onSave={()=>{setEditing(null);load();}} onCancel={()=>setEditing(null)}/>}
    {drill && <RecordsDrawer drill={drill} matureDays={matureDays} view={view} onClose={()=>setDrill(null)}/>}

    <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:16,flexWrap:"wrap"}}>
      <h2 style={{margin:0,fontSize:22,color:G.text}}>Marketing</h2>
      <div style={{flex:1}}/>
      <Btn v="ghost" small onClick={load} disabled={loading}>{loading?"…":"⟳ Refresh"}</Btn>
      <Btn v="gold" onClick={()=>setShowAdd(true)}>+ Add Affiliate</Btn>
    </div>

    {/* Cohort maturity — the guard against judging an affiliate too early */}
    <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:"12px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}>
      <div style={{fontSize:12,fontWeight:700,color:G.text}}>Counting:</div>
      {[["mature","Mature cohorts only"],["all","Everything"]].map(([v,label])=>{
        const on = view===v;
        return <button key={v} onClick={()=>setView(v)} style={{padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:on?G.gold:"transparent",color:on?"#fff":G.muted,border:`1px solid ${on?G.gold:G.border}`}}>{label}</button>;
      })}
      {view==="mature" && <>
        <span style={{fontSize:12,color:G.muted}}>registered at least</span>
        {[14,30,60,90].map(d=>{
          const on = matureDays===d;
          return <button key={d} onClick={()=>setMatureDays(d)} style={{padding:"4px 10px",borderRadius:6,fontSize:12,fontWeight:600,cursor:"pointer",
            background:on?G.dark:"transparent",color:on?G.cream:G.muted,border:`1px solid ${on?G.dark:G.border}`}}>{d}d ago</button>;
        })}
      </>}
      <div style={{flexBasis:"100%",fontSize:11,color:G.muted,lineHeight:1.5,marginTop:4}}>
        Packages arrive on a long tail — the post-label drip alone runs to day 12. A cohort that's only a
        week old will show a terrible ship rate purely because it hasn't matured. <b>Judge CPL on the mature view.</b>
      </div>
    </div>

    {err && <div style={{background:"#FFF0F0",border:`1px solid ${G.red}40`,borderRadius:8,padding:12,fontSize:13,color:G.red,marginBottom:16}}>{err}</div>}

    {loading && !stats ? <div style={{color:G.muted}}>Loading…</div> :
     rows.length === 0 ? <div style={{padding:48,textAlign:"center",color:G.muted,background:"#fff",borderRadius:10,border:`1px solid ${G.border}`}}>
       <div style={{fontSize:32,marginBottom:12}}>🔗</div>
       <div style={{fontSize:14}}>No affiliates yet.</div>
       <div style={{fontSize:12,marginTop:6}}>Add one to generate a tracking link and start measuring.</div>
     </div> : <>

      {/* Links */}
      <div style={{background:"#fff",borderRadius:10,border:`1px solid ${G.border}`,padding:16,marginBottom:16}}>
        <div style={{fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:12}}>Tracking links</div>
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {linkBody}
        </div>
      </div>

      {/* Cohort funnel */}
      <div style={{overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",background:"#fff",borderRadius:10,overflow:"hidden",border:`1px solid ${G.border}`}}>
          <thead>
            <tr style={{background:"#1A1816",color:G.gold}}>
              <th style={{...th,textAlign:"left"}}>Affiliate</th>
              <th style={th}>Regs</th>
              <th style={th}>Arrived</th>
              <th style={th}>Ship&nbsp;%</th>
              <th style={th}>Purchased</th>
              <th style={th}>Buy&nbsp;%</th>
              <th style={th}>Margin</th>
              <th style={th}>Cost</th>
              <th style={th}>Net</th>
              <th style={th}>Cost / reg</th>
              <th style={th}>Cost / arrival</th>
            </tr>
          </thead>
          <tbody>
            {tableBody}
          </tbody>
        </table>
      </div>

      <div style={{marginTop:12,fontSize:11,color:G.muted,lineHeight:1.6}}>
        <b>Cost</b> is payout owed for affiliate rows, or ad spend for <span style={{color:G.blue,fontWeight:700}}>AD</span> rows;
        a <b>*</b> means spend was prorated to this cohort's share of registrations.
        <b> Net</b> = expected margin − cost. Negative means the traffic costs more than it produces —
        that's the signal to cut the CPL or the budget. <b>Margin</b> uses <code>appraised_value</code>, which is blank on a lot of
        purchased shipments, so it reads LOW until appraisals are filled in; the counts are reliable regardless.
      </div>

      {stats && stats.unknown_refs && stats.unknown_refs.length > 0 && (
        <div style={{marginTop:16,background:"#FFF8EC",border:`1px solid ${G.orange}55`,borderRadius:8,padding:"12px 14px",fontSize:12,color:G.text,lineHeight:1.55}}>
          <strong style={{color:G.orange}}>⚠ Unrecognised ref codes seen in traffic:</strong>{" "}
          {stats.unknown_refs.map(u=>`?ref=${u.ref_code} (${u.count})`).join(", ")}.
          {" "}Either a typo in a link that's live, or an affiliate you haven't registered yet — those leads
          aren't being credited to anyone.
        </div>
      )}
    </>}

    <FunnelSection/>
  </div>;
}

// Dec 14: Funnel — funnelByStep's per-day counts (read route funnel_by_day,
// cached 10 min server-side like ROI). Day = ET date of the estimate; lead
// onward is that day's cohort followed to today.
const FUNNEL_SINCE = "2026-11-19";
function etToday(){ return new Date().toLocaleDateString("en-CA",{timeZone:"America/New_York"}); }
function dayDiff(a,b){ return Math.round((new Date(b+"T12:00:00Z")-new Date(a+"T12:00:00Z"))/86400000); }
function FunnelSection(){
  const [preset,setPreset] = useSticky("snappy_mkt_funnel_preset","14d");
  const [cFrom,setCFrom]   = useState(FUNNEL_SINCE);
  const [cTo,setCTo]       = useState(etToday());
  const [data,setData]     = useState(null);
  const [loading,setLoading] = useState(false);
  const [err,setErr]       = useState("");

  const today = etToday();
  const from = preset==="7d" ? null : preset==="14d" ? null : preset==="since" ? FUNNEL_SINCE : cFrom;
  const to   = preset==="custom" ? cTo : today;
  const days = preset==="7d" ? 7 : preset==="14d" ? 14 : Math.max(1, dayDiff(from, today)+1);

  const load = useCallback(async (nocache=false)=>{
    setLoading(true); setErr("");
    try{
      const r = await apiFetch({action:"funnel_by_day", days, ...(nocache?{nocache:1}:{})});
      if(r && r.success) setData(r); else setErr((r&&(r.error||r.message))||"Couldn't load funnel");
    }catch(e){ setErr(e.message||String(e)); }
    setLoading(false);
  },[days]);
  useEffect(()=>{ load(); },[load]);

  const rows = (data?.rows||[])
    .filter(r=>(!from || r.day>=from) && r.day<=to)
    .sort((a,b)=>a.day<b.day?1:-1);
  const K = ["est","gate","lead","ship","scan","arr","buy","purchase_total"];
  const tot = {}; K.forEach(k=>tot[k]=rows.reduce((t,r)=>t+(Number(r[k])||0),0));
  const n = v => v ? v : "";
  const pc = (a,b) => (a && b) ? Math.round(a/b*100)+"%" : "";
  const per = (a,b) => (a && b) ? "$"+Math.round(a/b).toLocaleString() : "";
  const th = {padding:"8px 10px",textAlign:"right",fontSize:11,color:G.muted,fontWeight:700,letterSpacing:"0.05em",textTransform:"uppercase"};
  const td = {padding:"7px 10px",textAlign:"right",fontSize:13,borderTop:`1px solid ${G.border}`};
  const line = (r, foot) => {
    const st = foot ? {...td,fontWeight:700,borderTop:`2px solid ${G.border}`,background:G.bg} : td;
    return <tr key={foot?"total":r.day}>
      <td style={{...st,textAlign:"left"}}>{foot?"Total":r.day}</td>
      {["est","gate","lead","ship","scan","arr","buy"].map(k=><td key={k} style={st}>{n(r[k])}</td>)}
      <td style={st}>{pc(r.lead,r.est)}</td>
      <td style={st}>{pc(r.ship,r.est)}</td>
      <td style={st}>{pc(r.buy,r.arr)}</td>
      <td style={st}>{per(r.purchase_total,r.buy)}</td>
    </tr>;
  };
  const pBtn = (id,label) => <button key={id} onClick={()=>setPreset(id)} style={{padding:"4px 10px",fontSize:12,borderRadius:6,cursor:"pointer",
    border:`1px solid ${preset===id?G.gold:G.border}`,background:preset===id?"#FFF8EE":"#fff",color:preset===id?G.gold:G.text,fontWeight:preset===id?700:400}}>{label}</button>;

  return <div style={{marginTop:28}}>
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10,flexWrap:"wrap"}}>
      <h3 style={{margin:0,fontSize:17,color:G.text,marginRight:8}}>Funnel</h3>
      {pBtn("7d","7d")}{pBtn("14d","14d")}{pBtn("since","Since 11/19")}{pBtn("custom","Custom")}
      {preset==="custom" && <>
        <input type="date" value={cFrom} max={cTo} onChange={e=>e.target.value&&setCFrom(e.target.value)} style={{fontSize:12,padding:"3px 6px"}}/>
        <span style={{fontSize:12,color:G.muted}}>to</span>
        <input type="date" value={cTo} min={cFrom} max={today} onChange={e=>e.target.value&&setCTo(e.target.value)} style={{fontSize:12,padding:"3px 6px"}}/>
      </>}
      <div style={{flex:1}}/>
      {data?.cached && <span style={{fontSize:11,color:G.muted}}>cached</span>}
      <Btn v="ghost" small onClick={()=>load(true)} disabled={loading}>{loading?"…":"⟳ Refresh"}</Btn>
    </div>
    {err && <div style={{color:G.red,fontSize:13,marginBottom:8}}>{err}</div>}
    <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,overflowX:"auto"}}>
      <table style={{width:"100%",borderCollapse:"collapse"}}>
        <thead><tr>
          <th style={{...th,textAlign:"left"}}>Day</th>
          {["est","gate","lead","ship","scan","arr","buy","lead%","ship%","buy%","$/buy"].map(h=><th key={h} style={th}>{h}</th>)}
        </tr></thead>
        <tbody>
          {!data && loading && <tr><td colSpan={12} style={{...td,textAlign:"center",color:G.muted}}>Loading…</td></tr>}
          {rows.map(r=>line(r,false))}
          {rows.length>0 && line(tot,true)}
        </tbody>
      </table>
    </div>
  </div>;
}


// ═══════════════════════════════════════════════════════════════
//  BARCODE SCANNER (Aug 6)
//  Matching an arriving box to its shipment. Every shipping label carries a
//  Code128 barcode holding the tracking number, so we read the barcode rather
//  than photographing the label and OCR'ing it — instant, exact, free, offline,
//  and no vision-API call. On a tracking number "nearly right" is useless.
//
//  Carriers pad the encoded value: USPS IMpb prefixes 420 + destination ZIP,
//  and some labels carry a leading application identifier. normalizeScan strips
//  those, and the caller falls back to a suffix match if the full value misses.
// ═══════════════════════════════════════════════════════════════
function normalizeScan(raw){
  let v=String(raw||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
  // USPS IMpb: 420 + 5-digit ZIP (optionally +4) prepended to the 22-digit code
  if(/^420\d{5}/.test(v)) v = v.length>=35 ? v.slice(12) : v.slice(8);
  // GS1 application identifier for SSCC
  if(/^00\d{18}$/.test(v)) v = v.slice(2);
  return v;
}

function ScanButton({onScan, title="Scan tracking barcode"}){
  const [open,setOpen]=useState(false);
  const [err,setErr]=useState("");
  const videoRef=useRef(null);
  const streamRef=useRef(null);
  const rafRef=useRef(null);
  const supported = typeof window!=="undefined" && "BarcodeDetector" in window;

  function stop(){
    cancelAnimationFrame(rafRef.current);
    if(streamRef.current){ streamRef.current.getTracks().forEach(t=>t.stop()); streamRef.current=null; }
    setOpen(false);
  }

  useEffect(()=>{
    if(!open) return undefined;
    let cancelled=false;
    (async()=>{
      try{
        const detector=new window.BarcodeDetector({formats:["code_128","code_39","itf","pdf417","data_matrix","qr_code"]});
        const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment"}});
        if(cancelled){ stream.getTracks().forEach(t=>t.stop()); return; }
        streamRef.current=stream;
        const v=videoRef.current;
        if(v){ v.srcObject=stream; await v.play().catch(()=>{}); }
        const loop=async()=>{
          if(cancelled||!videoRef.current) return;
          try{
            const codes=await detector.detect(videoRef.current);
            if(codes && codes.length){
              const val=normalizeScan(codes[0].rawValue);
              if(val && val.length>=8){
                if(navigator.vibrate) navigator.vibrate(40);
                onScan(val);
                stop();
                return;
              }
            }
          }catch(e){ /* frame not ready — keep looping */ }
          rafRef.current=requestAnimationFrame(loop);
        };
        rafRef.current=requestAnimationFrame(loop);
      }catch(e){
        setErr(e && e.name==="NotAllowedError" ? "Camera permission denied." : "Couldn't start the camera.");
      }
    })();
    return ()=>{ cancelled=true; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[open]);

  if(!supported){
    return <button type="button" title="Barcode scanning needs Chrome on Android, or iOS 17+ Safari" disabled
      style={{...scanBtnStyle,opacity:0.35,cursor:"default"}}>⛶</button>;
  }

  return <>
    <button type="button" onClick={()=>{setErr("");setOpen(true);}} title={title} style={scanBtnStyle}>⛶</button>
    {open && <div onClick={e=>e.target===e.currentTarget&&stop()}
      style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.88)",zIndex:2000,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{color:"#fff",fontSize:13,marginBottom:12,textAlign:"center"}}>
        Point at the barcode on the shipping label
      </div>
      <div style={{position:"relative",width:"min(92vw,460px)",aspectRatio:"4/3",borderRadius:12,overflow:"hidden",background:"#000"}}>
        <video ref={videoRef} playsInline muted style={{width:"100%",height:"100%",objectFit:"cover"}}/>
        <div style={{position:"absolute",left:"8%",right:"8%",top:"38%",height:"24%",border:"2px solid #C8953C",borderRadius:8,boxShadow:"0 0 0 9999px rgba(0,0,0,0.35)"}}/>
      </div>
      {err && <div style={{color:"#F87171",fontSize:12,marginTop:12,textAlign:"center",maxWidth:340}}>{err}</div>}
      <button type="button" onClick={stop} style={{marginTop:18,padding:"10px 22px",borderRadius:8,border:"1px solid rgba(255,255,255,0.35)",background:"transparent",color:"#fff",fontSize:14,cursor:"pointer",fontFamily:"inherit"}}>Cancel</button>
    </div>}
  </>;
}

const scanBtnStyle={
  flexShrink:0,width:32,height:30,borderRadius:7,cursor:"pointer",
  border:`1px solid ${G.border}`,background:G.bg,color:G.muted,
  fontSize:15,lineHeight:1,display:"inline-flex",alignItems:"center",justifyContent:"center",
  padding:0,fontFamily:"inherit",
};

// ═══════════════════════════════════════════════════════════════
//  SEP 14: Rules tab — READ-ONLY. Every rule, trigger and message comes from
//  the live Apps Script code (getRules / rules.gs reads constants and calls
//  the real template functions); the eBay fee and ROI shipping assumptions
//  come from the constants in this file. Nothing here is hand-written policy.
// ═══════════════════════════════════════════════════════════════
function RulesCard({title,subtitle,open,onToggle,children}) {
  return <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,marginBottom:12,overflow:"hidden"}}>
    <button onClick={onToggle} style={{width:"100%",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"12px 16px",background:"none",border:"none",cursor:"pointer",textAlign:"left",fontFamily:"inherit"}}>
      <span style={{fontSize:12,color:G.muted,width:12}}>{open?"▾":"▸"}</span>
      <span style={{fontWeight:700,fontSize:14,color:G.text}}>{title}</span>
      {subtitle&&<span style={{fontSize:11,color:G.muted,marginLeft:"auto"}}>{subtitle}</span>}
    </button>
    {open&&<div style={{padding:"0 16px 14px"}}>{children}</div>}
  </div>;
}

function RuleList({rules}) {
  if(!rules) return null;
  if(rules.error) return <div style={{color:G.red,fontSize:12}}>{rules.error}</div>;
  return <ul style={{margin:0,paddingLeft:18,display:"flex",flexDirection:"column",gap:8}}>
    {rules.map((r,i)=><li key={i} style={{fontSize:13,color:r.ok?G.text:G.orange,lineHeight:1.5}}>
      {r.text}
      {r.evidence&&r.evidence.length>0&&<details style={{marginTop:2}}>
        <summary style={{fontSize:11,color:G.muted,cursor:"pointer"}}>source</summary>
        {r.evidence.map((e,j)=><div key={j} style={{fontFamily:"monospace",fontSize:11,color:G.muted,background:G.bg,borderRadius:4,padding:"3px 6px",marginTop:3,overflowX:"auto",whiteSpace:"pre"}}><span style={{color:G.blue}}>{e.where}</span>{"  "}{e.line}</div>)}
      </details>}
    </li>)}
  </ul>;
}

function RulesCopy({c}) {
  return <div style={{marginTop:10}}>
    <div style={{fontSize:11,color:G.muted,marginBottom:3,display:"flex",gap:6,flexWrap:"wrap"}}>
      <b style={{color:G.text}}>{c.touch}</b><span>· {c.channel}</span>{c.variant&&<span style={{color:G.blue,fontWeight:700}}>· {c.variant}</span>}
    </div>
    <pre style={{margin:0,fontFamily:"monospace",fontSize:12,lineHeight:1.5,background:"#FAF7F2",border:`1px solid ${G.border}`,borderRadius:6,padding:"8px 10px",whiteSpace:"pre-wrap",wordBreak:"break-word",color:c.error?G.red:G.text}}>
      {(c.subject?`Subject: ${c.subject}\n\n`:"")+(c.body||"")}
    </pre>
  </div>;
}

// ═══════════════════════════════════════════════════════════════
//  INVENTORY (Sep 28) — what's on the shelf, by bin. Read-only.
//  Server-side getInventoryByBin decides what's here and what's sold; this
//  only groups, filters and renders. Clicking a row hands the shipment id to
//  the same deep-link path /crm?shp=SHP-1234 uses, so it opens in whichever
//  queue holds it.
// ═══════════════════════════════════════════════════════════════
function invMoney(v){ const n=parseFloat(v)||0; return "$"+n.toLocaleString(undefined,{maximumFractionDigits:0}); }
function invDays(n){ return n===null||n===undefined ? "—" : n+"d"; }
function listedDays(x){ const t=new Date(x.listed_at).getTime(); return isNaN(t)?0:Math.max(0,Math.floor((Date.now()-t)/86400000)); }

// ── Refiner lots (Dec 28) — backend apps-script/lots.js ───────────────────
// The only typed amount is the settlement; refiner and tracking are optional.
const LOT_CHANNELS = ["gold_scrap","scrap"];
const TROY_OZ_G = 31.1035;
// Last resort when /api/metals is down. Same figures as FALLBACK_SPOT in App.jsx.
const LOT_FALLBACK_SPOT = { gold_oz:3600, silver_oz:43, platinum_oz:1335, source:"fallback" };
async function fetchLotSpot(){
  try{
    const r=await fetch("/api/metals"), d=r.ok?await r.json():null;
    if(d&&d.gold_oz&&d.silver_oz) return {...LOT_FALLBACK_SPOT, ...d, source:d.source||"live"};
  }catch(e){ console.warn("spot price unavailable:",e); }
  return LOT_FALLBACK_SPOT;
}
// Metal value of one item at spot; null when its weight, karat or metal can't say.
function lotItemMelt(x, spot){
  const w=itemNum(x.weight_g), k=itemNum(x.karat);
  if(!(w>0)||!(k>0)||k>1000) return null;
  const metal=x.metal||(k<=24?"gold":k===925?"silver":""), oz=spot[metal+"_oz"];
  return oz ? w*(k<=24?k/24:k/1000)*oz/TROY_OZ_G : null;
}
function lotSummary(lot, spot){
  const grams={}; let payout=0, unpriced=0, cost=0, noWeight=0;
  lot.items.forEach(x=>{
    cost+=itemNum(x.cost);
    const w=itemNum(x.weight_g), k=String(x.karat||"");
    if(w>0){ const key=k?(parseFloat(k)<=24?k+"K":k):"no karat"; grams[key]=(grams[key]||0)+w; } else noWeight++;
    const v=lotItemMelt(x,spot); if(v===null) unpriced++; else payout+=v;
  });
  const parts=Object.keys(grams).sort((a,b)=>(parseFloat(a)||9999)-(parseFloat(b)||9999)).map(k=>`${k} ${Math.round(grams[k]*100)/100}g`);
  if(noWeight) parts.push(`${noWeight} no weight`);
  return {cost, payout:Math.round(payout*100)/100, unpriced, grams:parts.join(" · ")||"—"};
}
function printLotManifest(lot, sum){
  const n=v=>itemNum(v), cell=(v,r)=>`<td${r?' class="r"':""}>${addrEsc(v)}</td>`;
  const rows=lot.items.map(x=>`<tr>${cell(x.item_id)}${cell(x.description)}${cell(x.shipment_id||"—")}${cell(x.customer||"—")}${cell(x.metal||"—")}${cell(x.karat||"—")}${cell(n(x.weight_g)>0?n(x.weight_g):"—",1)}${cell(itemMoney(n(x.cost)),1)}</tr>`).join("");
  const w=window.open("","_blank","width=900,height=800");
  if(!w){ alert("Popup blocked — allow popups for this site to print the manifest."); return; }
  w.document.open();
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${addrEsc(lot.lot_id)} manifest</title><style>
    body{font:12px/1.4 Helvetica,Arial,sans-serif;color:#000;margin:24px} h1{font-size:18px;margin:0 0 4px} p{margin:0 0 12px;color:#444}
    table{width:100%;border-collapse:collapse} th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #ccc} .r{text-align:right}
    tr{break-inside:avoid} @media print{button{display:none} body{margin:0}}</style></head><body>
    <button onclick="window.print()">Print</button>
    <h1>${addrEsc(lot.lot_id)} · ${addrEsc(itemChannelLabel(lot.kind))}</h1>
    <p>${lot.items.length} item${lot.items.length===1?"":"s"} · ${addrEsc(sum.grams)} · cost ${itemMoney(sum.cost)}${lot.refiner?" · "+addrEsc(lot.refiner):""}${lot.tracking?" · tracking "+addrEsc(lot.tracking):""}</p>
    <table><thead><tr><th>Item</th><th>Description</th><th>Shipment</th><th>Customer</th><th>Metal</th><th>Karat</th><th class="r">Weight g</th><th class="r">Cost</th></tr></thead><tbody>${rows}</tbody></table>
    </body></html>`);
  w.document.close(); w.focus();
}

function LotsView({lots, onChanged, onOpenShipment}){
  const [spot,setSpot]=useState(null);
  const [openId,setOpenId]=useState(null);
  const [busy,setBusy]=useState(false);
  const [form,setForm]=useState(null);   // {type:"ship",refiner,tracking} | {type:"settle",amount}
  useEffect(()=>{ let live=true; fetchLotSpot().then(s=>{ if(live) setSpot(s); }); return ()=>{live=false;}; },[]);

  async function send(body){
    setBusy(true);
    try{
      const r=await apiPost(body);
      if(r&&r.success){ setForm(null); await onChanged(); }
      else alert("Couldn't save "+body.lot_id+": "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't save "+body.lot_id+": "+(e.message||e)); }
    setBusy(false);
  }
  const amount = form&&form.type==="settle" ? String(form.amount).replace(/[$,\s]/g,"") : "";
  const amountOk = /^\d+(\.\d{1,2})?$/.test(amount);
  function settle(lot,sum){
    if(!amountOk) return;
    if(!confirm(`Settle ${lot.lot_id} for ${itemMoney(parseFloat(amount))}?\n\n${lot.items.length} item${lot.items.length===1?"":"s"}, cost ${itemMoney(sum.cost)}. This records the proceeds in Sales and can't be undone here.`)) return;
    send({action:"settleLot", lot_id:lot.lot_id, amount, expected_payout:sum.payout});
  }

  const th={padding:"8px 10px",fontSize:11,color:G.muted,fontWeight:700,letterSpacing:"0.05em",textTransform:"uppercase",textAlign:"left"};
  const td={padding:"9px 10px",fontSize:13,borderTop:`1px solid ${G.border}`,textAlign:"left"};
  const right={textAlign:"right"};
  const inp={padding:"6px 9px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6};
  const col={open:G.blue,shipped:G.orange,settled:G.green};
  if(!lots.length) return <div style={{padding:48,textAlign:"center",color:G.muted,background:"#fff",borderRadius:10,border:`1px solid ${G.border}`,fontSize:14}}>
    No lots yet. Tick ready gold scrap or scrap items on the By age or By bin view, then Add to lot.</div>;
  if(!spot) return <div style={{color:G.muted}}>Loading…</div>;

  const ordered=[...lots].sort((a,b)=>String(b.lot_id).localeCompare(String(a.lot_id),undefined,{numeric:true}));
  return <div>
    <div style={{fontSize:11,color:G.muted,marginBottom:8}}>
      Expected payout is the metal value at spot, before the refiner's cut: gold {itemMoney(spot.gold_oz)}/oz, silver {itemMoney(spot.silver_oz)}/oz
      {spot.source==="fallback"&&<b style={{color:G.orange}}> (live prices unavailable, using fallback spot)</b>}
    </div>
    <div style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,overflowX:"auto"}}>
      <table style={{width:"100%",borderCollapse:"collapse"}}>
        <thead><tr><th style={th}>Lot</th><th style={th}>Kind</th><th style={{...th,...right}}>Items</th><th style={th}>Grams by karat</th>
          <th style={{...th,...right}}>Cost</th><th style={{...th,...right}}>Expected payout</th><th style={{...th,...right}}>Settled for</th><th style={th}>Status</th></tr></thead>
        <tbody>{ordered.map(lot=>{
          const sum=lotSummary(lot,spot), isOpen=openId===lot.lot_id;
          // A settled lot keeps the expectation recorded when it shipped.
          const expected=lot.status==="settled" ? (lot.expected_payout===""?null:itemNum(lot.expected_payout)) : sum.payout;
          return <Fragment key={lot.lot_id}>
            <tr onClick={()=>{ setOpenId(isOpen?null:lot.lot_id); setForm(null); }} style={{cursor:"pointer",background:isOpen?"#FBF8F3":"transparent"}}>
              <td style={{...td,fontWeight:600}}>{isOpen?"▾":"▸"} {lot.lot_id}</td>
              <td style={td}>{lot.historical?"Historical":itemChannelLabel(lot.kind)}</td>
              <td style={{...td,...right}}>{lot.items.length}</td>
              <td style={{...td,color:G.muted}}>{sum.grams}</td>
              <td style={{...td,...right}}>{itemMoney(sum.cost)}</td>
              <td style={{...td,...right}}>{expected===null?"—":itemMoney(expected)}
                {lot.status!=="settled"&&sum.unpriced>0&&<div style={{fontSize:10,color:G.muted}} title="No usable weight, karat or metal on file">+ {sum.unpriced} not priced</div>}</td>
              <td style={{...td,...right,fontWeight:600}}>{lot.status==="settled"?itemMoney(itemNum(lot.settlement_amount)):"—"}</td>
              <td style={td}><span style={{fontSize:10,fontWeight:700,textTransform:"uppercase",color:col[lot.status]||G.muted}}>{lot.status}</span>
                {(lot.refiner||lot.tracking)&&<div style={{fontSize:11,color:G.muted}}>{[lot.refiner,lot.tracking].filter(Boolean).join(" · ")}</div>}</td>
            </tr>
            {isOpen&&<tr><td colSpan={8} style={{...td,background:"#FBF8F3"}}>
              <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:10}}>
                <Btn v="ghost" small onClick={()=>printLotManifest(lot,sum)}>🖨 Print</Btn>
                {lot.status==="open"&&<Btn v="blue" small disabled={busy} onClick={()=>setForm({type:"ship",refiner:"",tracking:""})}>Mark shipped</Btn>}
                {lot.status!=="settled"&&<Btn v="gold" small disabled={busy} onClick={()=>setForm({type:"settle",amount:""})}>Enter settlement</Btn>}
                {form&&form.type==="ship"&&lot.status==="open"&&<>
                  <input value={form.refiner} onChange={e=>{const v=e.target.value;setForm(f=>({...f,refiner:v}));}} placeholder="Refiner (optional)" style={inp}/>
                  <input value={form.tracking} onChange={e=>{const v=e.target.value;setForm(f=>({...f,tracking:v}));}} placeholder="Tracking (optional)" style={inp}/>
                  <Btn v="green" small disabled={busy} onClick={()=>send({action:"markLotShipped",lot_id:lot.lot_id,refiner:form.refiner,tracking:form.tracking,expected_payout:sum.payout})}>{busy?"Saving…":"Confirm shipped"}</Btn>
                  <Btn v="ghost" small onClick={()=>setForm(null)}>Cancel</Btn></>}
                {form&&form.type==="settle"&&<>
                  <input autoFocus inputMode="decimal" value={form.amount} onChange={e=>{const v=e.target.value;setForm(f=>({...f,amount:v}));}}
                    onKeyDown={e=>{ if(e.key==="Enter"&&!busy) settle(lot,sum); }} placeholder="Settlement $" style={{...inp,width:130}}/>
                  <Btn v="green" small disabled={busy||!amountOk} onClick={()=>settle(lot,sum)}>{busy?"Saving…":"Settle lot"}</Btn>
                  <Btn v="ghost" small onClick={()=>setForm(null)}>Cancel</Btn></>}
              </div>
              <table style={{width:"100%",borderCollapse:"collapse",background:"#fff"}}>
                <thead><tr><th style={th}>Item</th><th style={th}>Shipment</th><th style={th}>Customer</th><th style={th}>Metal</th><th style={th}>Karat</th>
                  <th style={{...th,...right}}>Weight g</th><th style={{...th,...right}}>Cost</th>{lot.status==="settled"&&<th style={{...th,...right}}>Proceeds</th>}</tr></thead>
                <tbody>{lot.items.map(x=><tr key={x.item_id}>
                  <td style={td}>{x.description}<div style={{fontSize:10,color:G.muted}}>{x.item_id}</div></td>
                  <td style={td}>{x.shipment_id?<a href="#" onClick={e=>{e.preventDefault();onOpenShipment&&onOpenShipment(x.shipment_id);}} style={{color:G.blue}}>{x.shipment_id}</a>:"—"}</td>
                  <td style={td}>{x.customer||"—"}</td><td style={td}>{x.metal||"—"}</td><td style={td}>{x.karat||"—"}</td>
                  <td style={{...td,...right}}>{itemNum(x.weight_g)>0?itemNum(x.weight_g):"—"}</td>
                  <td style={{...td,...right}}>{itemMoney(itemNum(x.cost))}</td>
                  {lot.status==="settled"&&<td style={{...td,...right,fontWeight:600}}>{itemMoney(itemNum(x.proceeds))}</td>}
                </tr>)}</tbody>
              </table>
            </td></tr>}
          </Fragment>;
        })}</tbody>
      </table>
    </div>
  </div>;
}

function InventoryTab({onOpenShipment}) {
  const isMobile = useIsMobile();
  const [data,setData]       = useState(null);
  const [loading,setLoading] = useState(true);
  const [err,setErr]         = useState("");
  const [readyOnly,setReadyOnly] = useState(false);
  const [status,setStatus]   = useState("all");   // all | owned | pending
  const [window_,setWindow]  = useState("any");   // any | 7 | 30 | 90 | older30
  const [showEmpty,setShowEmpty] = useState(false);
  const [editing,setEditing] = useState(false);
  const [busy,setBusy]       = useState("");      // shipment_id being written
  const [listing,setListing] = useState(null);   // rowKey of the row whose List form is open
  const [lForm,setLForm]     = useState({where:"eBay", other:"", price:"", url:""});
  const [moved,setMoved]     = useState({});      // shipment_id → new bin, applied locally until the next load
  const [view,setView]       = useState("age");   // age | bin | lots
  // null = the backend has no lots yet (or the read failed): no checkboxes, no
  // Lots view, and so no lot action is ever POSTed to a version without them.
  const [lots,setLots]       = useState(null);
  const [picked,setPicked]   = useState({});      // rowKey → true, ticked for Add to lot
  const [rowMenu,setRowMenu] = useState(null);    // {row, x, y}: the open ⋯ menu
  const [writeOff,setWriteOff] = useState(null);  // the row its dialog is open for
  const [chanF,setChanF]     = useState("all");   // all | an ITEM_CHANNELS value
  // Manual items (Inventory Items tab): the add form and the one row open for edit.
  const blankItem = ()=>({description:"", cost:"", appraised:"", bin:"", acquired_date:new Date().toISOString().slice(0,10), note:"", channel:"unsorted"});
  const [adding,setAdding]   = useState(false);
  const [aForm,setAForm]     = useState(blankItem);
  const [editItem,setEditItem] = useState(null);  // id of the manual item being edited
  const [eForm,setEForm]     = useState(blankItem);

  const load = useCallback(async ()=>{
    setLoading(true); setErr("");
    apiFetch({action:"getLots"}).then(r=>{ if(r&&r.success) setLots(r.lots||[]); }).catch(e=>console.warn("getLots:",e));
    try{
      const r=await apiPost({action:"getInventoryByBin"});
      if(r&&r.success){ setData(r); setMoved({}); setPicked({}); } else setErr((r&&r.error)||"Couldn't load inventory");
    }catch(e){ setErr(e.message||String(e)); }
    setLoading(false);
  },[]);
  useEffect(()=>{ load(); },[load]);

  // Bin edits go through the ordinary updateShipment path — the same write the
  // bin prompt uses, with its guard against timestamp values. Nothing else on
  // the row is touched.
  async function setBin(item, nextBin){
    const next = String(nextBin||"").trim();
    if(next === String(item.bin)) return;
    setBusy(item.shipment_id);
    try{
      const r = item.kind==="manual"
        ? await apiPost({action:"updateInventoryItem", id:item.shipment_id, updates:{bin: next}})
        : await apiPost({action:"updateShipment", shipment_id:item.shipment_id, updates:{bin_number: next}});
      const ok = r===true || (r && typeof r==="object" && !r.error);
      if(ok) setMoved(m=>({...m,[item.shipment_id]: next}));
      else alert("Couldn't move "+item.shipment_id+": "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't move "+item.shipment_id+": "+(e.message||e)); }
    setBusy("");
  }
  async function emptyBin(bin, items){
    if(!items.length) return;
    // Items share their shipment's bin, so clear each shipment once.
    items = items.filter((x,i)=>items.findIndex(y=>y.shipment_id===x.shipment_id)===i);
    if(!confirm(`Clear bin ${bin}?\n\n${items.length} item${items.length!==1?"s":""} lose their bin and drop off Inventory — a shipment with no bin isn't on the shelf any more. The shipments themselves are untouched.`)) return;
    for(const it of items) await setBin(it, "");
  }

  // Listing writes go through setListing, then the tab reloads so what's on
  // screen is what the sheet says — no optimistic listing state to drift.
  async function saveListing(item, listed_on, listed_price, listed_url){
    setBusy(item.shipment_id);
    try{
      const r = await apiPost({action:"setListing", shipment_id:item.shipment_id,
        listed_on:listed_on||"", listed_price:listed_price||"", listed_url:listed_url||""});
      if(r && r.success){ setListing(null); await load(); }
      else alert("Couldn't save the listing: "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't save the listing: "+(e.message||e)); }
    setBusy("");
  }
  // One item's channel, then reload — same as listings. A shipment nobody has
  // split sends its shipment_id and the backend makes its one item.
  async function saveChannel(x, channel){
    setBusy(x.shipment_id);
    try{
      const r = await apiPost(x.kind==="manual"
        ? {action:"updateInventoryItem", id:x.shipment_id, updates:{channel}}
        : {action:"updateItem", item_id:x.item_id||"", shipment_id:x.shipment_id, updates:{channel}});
      if(r && r.success) await load();
      else alert("Couldn't save the channel: "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't save the channel: "+(e.message||e)); }
    setBusy("");
  }
  // Never-split shipments need the backend that knows the above (data.channel_edit).
  const canChannel = x => x.kind==="manual" || !!x.item_id || !!(data&&data.channel_edit);
  // Manual items: add / edit go straight to the Inventory Items tab, then reload.
  async function addItem(){
    setBusy("__add");
    try{
      const r = await apiPost({action:"addInventoryItem", data:aForm});
      if(r && r.success){ setAdding(false); setAForm(blankItem()); await load(); }
      else alert("Couldn't add the item: "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't add the item: "+(e.message||e)); }
    setBusy("");
  }
  function openEdit(x){
    if(editItem===x.shipment_id){ setEditItem(null); return; }
    setEForm({description:x.description||x.item||"", cost:x.cost?String(x.cost):"", appraised:x.appraised?String(x.appraised):"",
      bin:x.bin||"", acquired_date:x.acquired_date||"", note:x.note||"", channel:x.channel||"unsorted"});
    setEditItem(x.shipment_id);
  }
  async function saveItem(x){
    setBusy(x.shipment_id);
    try{
      const r = await apiPost({action:"updateInventoryItem", id:x.shipment_id, updates:eForm});
      if(r && r.success){ setEditItem(null); await load(); }
      else alert("Couldn't save "+x.shipment_id+": "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't save "+x.shipment_id+": "+(e.message||e)); }
    setBusy("");
  }
  async function confirmWriteOff(sent){
    const x = writeOff;
    let r = null;
    try{
      r = await apiPost({action:"writeOffItem", item_id:x.item_id||"", shipment_id:x.kind==="manual"?"":x.shipment_id, ...sent});
      if(!r || !r.success) return "Not saved: "+((r&&r.error)||"no response");
    }catch(e){ return "Not saved: "+(e.message||e); }
    _salesCache.rows = null;
    setWriteOff(null);
    const problem = giftValueProblem(sent, r); if(problem) alert(problem);
    await load();
    return "";
  }
  // Paid for and here. data.write_off: the backend has the action.
  const canWriteOff = x => !!(data&&data.write_off) && (x.kind==="manual" || ["pending_leadsonline","complete"].includes(x.stage));
  function openList(item){
    setLForm({where:"eBay", other:"", price: item.appraised ? String(item.appraised) : "", url:""});
    setListing(rowKey(item));
  }

  // A row is an item; a shipment nobody has split has no item_id and is one row.
  const rowKey = x => x.item_id || x.shipment_id;
  const chanOf = x => x.channel || "unsorted";
  const norm = v => { const t=String(v==null?"":v).trim(); const m=t.match(/^(?:bin\s*)?(\d+)$/i); return m?String(parseInt(m[1],10)):t.toUpperCase(); };
  // Apply local moves, then lay every shelf out — empty ones included.
  const byBin = {};
  (data?.bins||[]).forEach(b=>b.items.forEach(x=>{
    const edited = moved[x.shipment_id]!==undefined ? norm(moved[x.shipment_id]) : null;
    // No bin, no inventory — same rule the server applies on the next load.
    if(edited==="") return;
    const key = edited===null ? x.bin : edited;
    (byBin[key] = byBin[key] || []).push({...x, bin:key});
  }));
  const shelves = data?.all_bins||[];
  // The date filter reads whichever date the item is actually dated by: the
  // purchase date once it's ours, the arrival date while it isn't. An item with
  // neither can't be placed in a window, so a window filter drops it.
  const ageDays = x => {
    const iso = x.purchased ? x.paid_at : x.arrived_at;
    if(!iso) return null;
    const t = new Date(iso).getTime();
    return isNaN(t) ? null : Math.floor((Date.now()-t)/86400000);
  };
  const keep = x => {
    if(readyOnly && !x.ready) return false;
    if(status==="owned" && !x.purchased) return false;
    if(status==="pending" && x.purchased) return false;
    if(status==="listed" && !x.listed_on) return false;
    if(chanF!=="all" && chanOf(x)!==chanF) return false;
    if(window_!=="any"){
      const d = ageDays(x);
      if(d===null) return false;
      if(window_==="older30" ? d <= 30 : d > parseInt(window_,10)) return false;
    }
    return true;
  };
  const rows = bin => (byBin[bin]||[]).filter(keep);
  const s = data?.summary;
  // Ready and headed for the refiner: the only rows with a checkbox.
  const canLot = x => !!x.ready && LOT_CHANNELS.includes(chanOf(x));
  const pickedRows = Object.values(byBin).flat().filter(x=>picked[rowKey(x)]&&canLot(x)&&keep(x));
  async function addPickedToLot(){
    setBusy("__lot");
    try{
      const r = await apiPost({action:"addToLot", items:pickedRows.map(x=>({item_id:x.item_id||"", shipment_id:x.kind==="manual"?"":x.shipment_id}))});
      if(r && r.success) await load();
      else alert("Couldn't add to a lot: "+((r&&r.error)||"no response"));
    }catch(e){ alert("Couldn't add to a lot: "+(e.message||e)); }
    setBusy("");
  }
  // Empty means the shelf really holds nothing — a shelf hidden by a filter is
  // not empty, it just has nothing matching.
  const emptyShelves = shelves.filter(b=>!(byBin[b]||[]).length);
  const shownBins = shelves.filter(b=>rows(b).length);
  const shownItems = shownBins.flatMap(rows);
  const shownOwned = shownItems.filter(x=>x.purchased);
  // By age: one flat list, oldest arrival first; no arrival date sinks to the bottom.
  const byAge = [...shownItems].sort((a,b)=>{
    const da=a.days_since_arrival, db=b.days_since_arrival;
    if(da==null) return db==null?0:1;
    if(db==null) return -1;
    return db-da;
  });
  const filtered = readyOnly || status!=="all" || window_!=="any" || chanF!=="all";
  const allItems = Object.values(byBin).flat();
  // Listings live on the shipment, so count each shipment once.
  const listedItems = allItems.filter((x,i)=>x.listed_on && allItems.findIndex(y=>y.shipment_id===x.shipment_id)===i);
  const listedAsking = listedItems.reduce((t,x)=>t+(parseFloat(x.listed_price)||0),0);
  const retailItems = allItems.filter(x=>chanOf(x)==="retail");
  const retailAppraised = retailItems.reduce((t,x)=>t+(parseFloat(x.appraised)||0),0);

  // Owned stock on screen, by channel.
  const byChannel = ITEM_CHANNELS.map(([v,label])=>{
    const xs = shownOwned.filter(x=>chanOf(x)===v), sum = k=>xs.reduce((t,x)=>t+(parseFloat(x[k])||0),0);
    return {v, label, count:xs.length, cost:sum("paid"), est:sum("appraised")};
  });

  const card = {background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:"12px 14px"};
  const th   = {padding:"8px 10px",fontSize:11,color:G.muted,fontWeight:700,letterSpacing:"0.05em",textTransform:"uppercase",textAlign:"right"};
  const td   = {padding:"9px 10px",fontSize:13,borderTop:`1px solid ${G.border}`,textAlign:"right"};
  const chip = (bg,color,text,title)=><span title={title||""} style={{background:bg,color,borderRadius:4,padding:"2px 8px",fontSize:10,fontWeight:700,whiteSpace:"nowrap"}}>{text}</span>;

  const itemFields = (f, setF) => <div style={{display:"flex",alignItems:"flex-end",gap:10,flexWrap:"wrap"}}>
    {[["description","Description",220,"text"],["cost","Cost $",90,"number"],["appraised","Appraised $",100,"number"],
      ["bin","Bin",64,"text"],["acquired_date","Acquired",140,"date"],["note","Note",200,"text"]].map(([k,label,w,type])=>
      <div key={k} style={k==="description"||k==="note"?{flex:1,minWidth:w}:undefined}>
        <div style={{fontSize:10,color:G.muted,fontWeight:700,textTransform:"uppercase",marginBottom:4}}>{label}</div>
        <input value={f[k]} type={type} onChange={e=>{ const v=e.target.value; setF(p=>({...p,[k]:v})); }}
          style={{width:(k==="description"||k==="note")?"100%":w,boxSizing:"border-box",padding:"6px 9px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6}}/>
      </div>)}
    <div>
      <div style={{fontSize:10,color:G.muted,fontWeight:700,textTransform:"uppercase",marginBottom:4}}>Channel</div>
      <ChannelSelect value={f.channel} onChange={v=>setF(p=>({...p,channel:v}))}/>
    </div>
  </div>;

  const binInput = x => <td style={{...td,textAlign:"left"}} onClick={e=>e.stopPropagation()}>
    <input defaultValue={x.bin} disabled={busy===x.shipment_id}
      onBlur={e=>setBin(x,e.target.value)}
      onKeyDown={e=>{ if(e.key==="Enter") e.currentTarget.blur(); }}
      placeholder="—"
      style={{width:64,padding:"5px 8px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6}}/>
  </td>;
  // One table for both views; binCol adds the Bin column the flat By-age list needs.
  const invTable = (items, binCol) =>
    <table style={{width:"100%",borderCollapse:"collapse"}}>
      <thead><tr>
        {lots && <th style={{...th,width:20}}/>}
        {binCol && <th style={{...th,textAlign:"left"}}>Bin</th>}
        <th style={{...th,textAlign:"left"}}>SHP</th>
        <th style={{...th,textAlign:"left"}}>Customer</th>
        <th style={{...th,textAlign:"left"}}>Item</th>
        <th style={{...th,textAlign:"left"}}>Stage</th>
        <th style={th}>Paid</th>
        <th style={th}>Appraised</th>
        <th style={th}>Days</th>
        <th style={{...th,textAlign:"left"}}>Ready</th>
        <th style={{...th,textAlign:"left"}}>Channel</th>
        {editing && !binCol && <th style={{...th,textAlign:"left"}}>Bin</th>}
      </tr></thead>
      <tbody>
        {items.flatMap(x=>[<tr key={rowKey(x)}
          onClick={editing?undefined:(x.kind==="manual"?()=>openEdit(x):()=>onOpenShipment&&onOpenShipment(x.shipment_id))}
          title={editing?"":(x.kind==="manual"?"Edit this manual item":"Open this shipment in its queue")}
          style={{cursor:editing?"default":"pointer",opacity:busy===x.shipment_id?0.5:1}}
          onMouseEnter={e=>{ if(!editing) e.currentTarget.style.background="#FBF8F3"; }}
          onMouseLeave={e=>{ if(!editing) e.currentTarget.style.background="transparent"; }}>
          {lots && <td style={{...td,cursor:"default"}} onClick={e=>e.stopPropagation()}>
            {canLot(x) && <input type="checkbox" aria-label={"Select "+rowKey(x)} checked={!!picked[rowKey(x)]} disabled={busy==="__lot"}
              onChange={e=>{ const on=e.target.checked; setPicked(p=>({...p,[rowKey(x)]:on})); }} style={{width:15,height:15,cursor:"pointer"}}/>}
          </td>}
          {binCol && (editing ? binInput(x) : <td style={{...td,textAlign:"left",fontWeight:600}}>{x.bin}</td>)}
          <td style={{...td,textAlign:"left",fontWeight:600}}>
            {x.kind==="manual"
              ? <span style={{display:"inline-flex",alignItems:"center",gap:6}}>{chip("#F0EDE8",G.text,"M","Manual item — not a shipment")}{x.shipment_id}</span>
              : <>{x.shipment_id}{x.items_in_shipment>1 && <div style={{fontSize:10,fontWeight:400,color:G.muted}}>{x.item_id}</div>}</>}
          </td>
          <td style={{...td,textAlign:"left"}}>{x.customer||"—"}</td>
          <td style={{...td,textAlign:"left",color:G.muted,maxWidth:260,whiteSpace:"normal"}}>{x.item||"—"}</td>
          <td style={{...td,textAlign:"left"}}>
            <span style={{display:"inline-flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
              {x.kind==="manual" ? <span style={{color:G.muted}}>—</span> : <Badge stage={x.stage} sm/>}
              {x.partial_sales>0 && chip("#FFF4E0",G.orange,`PARTIAL ×${x.partial_sales}`,`${x.partial_sales} sale row${x.partial_sales!==1?"s":""} recorded — Paid and Appraised show what's left`)}
            </span>
          </td>
          <td style={td} title={x.cost_adjusted?"Shared out from what the shipment has left; the item costs on file don't add up to it":""}>{x.purchased?invMoney(x.paid):<span style={{color:G.muted}}>—</span>}</td>
          <td style={td}>{x.appraised?invMoney(x.appraised):<span style={{color:G.muted}}>—</span>}</td>
          <td style={{...td,color:G.muted}}>{invDays(x.days_since_arrival)}</td>
          <td style={{...td,textAlign:"left"}} onClick={x.purchased?(e=>e.stopPropagation()):undefined}>
            {x.kind==="manual"
              ? chip("#E8F5E9",G.green,"READY","Manual item — owned outright, no hold")
              : x.listed_on
              ? <span style={{display:"inline-flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                  {x.listed_url
                    ? <a href={x.listed_url} target="_blank" rel="noopener noreferrer" onClick={e=>e.stopPropagation()} style={{textDecoration:"none"}}>
                        {chip("#E8F0FF",G.blue,`LISTED · ${x.listed_on}${x.listed_price?" · "+invMoney(x.listed_price):""} · ${listedDays(x)}d`,"Open the listing")}
                      </a>
                    : chip("#E8F0FF",G.blue,`LISTED · ${x.listed_on}${x.listed_price?" · "+invMoney(x.listed_price):""} · ${listedDays(x)}d`,`Listed ${String(x.listed_at).slice(0,10)}`)}
                  <Btn v="ghost" small disabled={busy===x.shipment_id} onClick={()=>saveListing(x,"")}>Unlist</Btn>
                </span>
              : x.purchased
              ? (x.ready
                  ? <span style={{display:"inline-flex",alignItems:"center",gap:6}}>
                      {chip("#E8F5E9",G.green,"READY",`Hold cleared ${String(x.hold_clears_on).slice(0,10)}`)}
                      <Btn v="ghost" small disabled={busy===x.shipment_id} onClick={()=>openList(x)}>List</Btn>
                    </span>
                  : chip("#FFF4E5",G.orange,`HOLD ${x.hold_days_left}d`,`Hold clears ${String(x.hold_clears_on).slice(0,10)}`))
              : chip("#F0EDE8",G.muted,"NOT READY","Not purchased yet — the hold clock starts at purchase")}
          </td>
          <td style={{...td,textAlign:"left"}} onClick={e=>e.stopPropagation()}>
            <span style={{display:"inline-flex",alignItems:"center",gap:6}}>
            {canWriteOff(x) && <button aria-label={"Actions for "+rowKey(x)} title="More actions" disabled={busy===x.shipment_id}
              onClick={e=>{ const b=e.currentTarget.getBoundingClientRect(); setRowMenu({row:x, right:Math.max(8,window.innerWidth-b.right), top:Math.min(b.bottom+4,window.innerHeight-50)}); }}
              style={{padding:"3px 8px",fontSize:13,fontWeight:700,border:`1px solid ${G.border}`,borderRadius:6,background:"#fff",color:G.muted,cursor:"pointer"}}>⋯</button>}
            <ChannelSelect label={"Channel for "+rowKey(x)} value={chanOf(x)} onChange={v=>saveChannel(x,v)}
              disabled={busy===x.shipment_id||!canChannel(x)} title={canChannel(x)?"":"Publish the new Apps Script version to change this one here"}/>
            </span>
          </td>
          {editing && !binCol && binInput(x)}
        </tr>,
        editItem===x.shipment_id && x.kind==="manual" && <tr key={x.shipment_id+"_edit"}>
          <td colSpan={((editing||binCol)?10:9)+(lots?1:0)} style={{...td,textAlign:"left",background:"#FBF8F3"}} onClick={e=>e.stopPropagation()}>
            {itemFields(eForm, setEForm)}
            <div style={{display:"flex",gap:8,marginTop:10,alignItems:"center"}}>
              <Btn v="gold" small disabled={busy===x.shipment_id || !eForm.description.trim()} onClick={()=>saveItem(x)}>
                {busy===x.shipment_id?"Saving…":"Save"}
              </Btn>
              <Btn v="ghost" small onClick={()=>setEditItem(null)}>Cancel</Btn>
              <span style={{fontSize:11,color:G.muted}}>Blank the bin to take it off the shelf.</span>
            </div>
          </td>
        </tr>,
        listing===rowKey(x) && <tr key={rowKey(x)+"_list"}>
          <td colSpan={((editing||binCol)?10:9)+(lots?1:0)} style={{...td,textAlign:"left",background:"#F7FAFF"}} onClick={e=>e.stopPropagation()}>
            <div style={{display:"flex",alignItems:"flex-end",gap:10,flexWrap:"wrap"}}>
              <div>
                <div style={{fontSize:10,color:G.muted,fontWeight:700,textTransform:"uppercase",marginBottom:4}}>Where</div>
                <div style={{display:"flex",gap:6}}>
                  {["eBay","Beached Gold","Other"].map(w=>{
                    const on = lForm.where===w;
                    return <button key={w} onClick={()=>setLForm(f=>({...f,where:w}))} style={{padding:"5px 12px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
                      background:on?G.blue:"transparent",color:on?"#fff":G.muted,border:`1px solid ${on?G.blue:G.border}`}}>{w}</button>;
                  })}
                </div>
              </div>
              {lForm.where==="Other" && <div>
                <div style={{fontSize:10,color:G.muted,fontWeight:700,textTransform:"uppercase",marginBottom:4}}>Name</div>
                <input value={lForm.other} onChange={e=>setLForm(f=>({...f,other:e.target.value}))} placeholder="where"
                  style={{width:130,padding:"6px 9px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6}}/>
              </div>}
              <div>
                <div style={{fontSize:10,color:G.muted,fontWeight:700,textTransform:"uppercase",marginBottom:4}}>Asking $</div>
                <input value={lForm.price} onChange={e=>setLForm(f=>({...f,price:e.target.value}))} type="number" placeholder="0.00"
                  style={{width:110,padding:"6px 9px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6}}/>
              </div>
              <div style={{flex:1,minWidth:180}}>
                <div style={{fontSize:10,color:G.muted,fontWeight:700,textTransform:"uppercase",marginBottom:4}}>URL (optional)</div>
                <input value={lForm.url} onChange={e=>setLForm(f=>({...f,url:e.target.value}))} placeholder="https://…"
                  style={{width:"100%",boxSizing:"border-box",padding:"6px 9px",fontSize:13,border:`1px solid ${G.border}`,borderRadius:6}}/>
              </div>
              <Btn v="gold" small disabled={busy===x.shipment_id || (lForm.where==="Other" && !lForm.other.trim())}
                onClick={()=>saveListing(x, lForm.where==="Other"?lForm.other.trim():lForm.where, lForm.price, lForm.url)}>
                {busy===x.shipment_id?"Saving…":"Save listing"}
              </Btn>
              <Btn v="ghost" small onClick={()=>setListing(null)}>Cancel</Btn>
            </div>
          </td>
        </tr>])}
      </tbody>
    </table>;

  return <div style={{flex:1,overflow:"auto",padding:isMobile?12:24,background:G.bg}}>
    <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:16,flexWrap:"wrap"}}>
      {rowMenu && <div style={{position:"fixed",inset:0,zIndex:900}} onClick={()=>setRowMenu(null)}>
        <button onClick={()=>setWriteOff(rowMenu.row)} style={{position:"fixed",right:rowMenu.right,top:rowMenu.top,padding:"9px 14px",fontSize:13,textAlign:"left",
          background:"#fff",color:G.text,border:`1px solid ${G.border}`,borderRadius:8,boxShadow:"0 6px 20px rgba(0,0,0,0.18)",cursor:"pointer"}}>Gift / write off</button>
      </div>}
      {writeOff && <WriteOffModal name={writeOff.item||rowKey(writeOff)} cost={writeOff.paid} est={writeOff.appraised} linked={writeOff.kind!=="manual"}
        hold={writeOff.kind==="manual"?null:holdUntil(writeOff.hold_clears_on)} onConfirm={confirmWriteOff} onClose={()=>setWriteOff(null)}/>}
      <h2 style={{margin:0,fontSize:22,color:G.text}}>Inventory</h2>
      <div style={{fontSize:11,color:G.muted}}>
        {data?`${data.bin_count} bins · unsold stock · ${data.hold_days}-day hold from the purchase date`:"on the shelf and unsold"}
      </div>
      <div style={{flex:1}}/>
      <label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:G.text,cursor:"pointer"}}>
        <input type="checkbox" checked={readyOnly} onChange={e=>setReadyOnly(e.target.checked)} style={{width:15,height:15}}/>
        Ready only
      </label>
      {lots && view!=="lots" && <Btn v="gold" small disabled={!pickedRows.length||!!busy} onClick={addPickedToLot}>
        {busy==="__lot"?"Adding…":`Add to lot${pickedRows.length?` (${pickedRows.length})`:""}`}</Btn>}
      <Btn v={adding?"gold":"ghost"} small onClick={()=>setAdding(v=>!v)}>{adding?"Cancel add":"+ Add item"}</Btn>
      <Btn v={editing?"gold":"ghost"} small onClick={()=>setEditing(v=>!v)}>{editing?"✓ Done editing":"✎ Edit bins"}</Btn>
      <Btn v="ghost" small onClick={load} disabled={loading}>{loading?"…":"⟳ Refresh"}</Btn>
    </div>

    {err && <div style={{background:"#FFF0F0",border:`1px solid ${G.red}40`,borderRadius:8,padding:12,fontSize:13,color:G.red,marginBottom:16}}>{err}</div>}
    {adding && <div style={{...{background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:"12px 14px"},marginBottom:12}}>
      <div style={{fontSize:12,fontWeight:700,color:G.text,marginBottom:8}}>Add a manual item <span style={{fontWeight:400,color:G.muted}}>— stock that didn't come in as a shipment. Counts as owned and ready; adds to inventory value only.</span></div>
      {itemFields(aForm, setAForm)}
      <div style={{display:"flex",gap:8,marginTop:10}}>
        <Btn v="gold" small disabled={busy==="__add" || !aForm.description.trim() || !String(aForm.bin).trim()} onClick={addItem}>
          {busy==="__add"?"Adding…":"Add item"}
        </Btn>
        <Btn v="ghost" small onClick={()=>{ setAdding(false); setAForm(blankItem()); }}>Cancel</Btn>
      </div>
    </div>}
    {editing && <div style={{background:"#FFF8E6",border:`1px solid ${G.gold}66`,borderRadius:8,padding:"10px 12px",fontSize:12,color:G.text,lineHeight:1.5,marginBottom:12}}>
      Type a bin number on any row to move it, blank it to take it off the shelf, or use <b>Clear bin</b> on a header.
      A shipment with no bin drops off this tab entirely — the shipment itself is untouched, and its sale (if there was one) still belongs in the Sales tab.
    </div>}

    {s && <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr":"repeat(5,1fr)",gap:10,marginBottom:16}}>
      <div style={card}>
        <div style={{fontSize:11,color:G.muted,fontWeight:600}}>Owned</div>
        <div style={{fontSize:22,fontWeight:700,color:G.text,marginTop:2}}>{s.owned_count}</div>
        <div style={{fontSize:11,color:G.muted,marginTop:2}}>{invMoney(s.owned_paid)} paid · {invMoney(s.owned_appraised)} appraised</div>
        {!!s.manual_count && <div style={{fontSize:11,color:G.muted,marginTop:2}}>+ {s.manual_count} manual · {invMoney(s.manual_cost)} cost · {invMoney(s.manual_appraised)} appraised</div>}
      </div>
      <div style={card}>
        <div style={{fontSize:11,color:G.muted,fontWeight:600}}>Not yet purchased</div>
        <div style={{fontSize:22,fontWeight:700,color:G.text,marginTop:2}}>{s.unpurchased_count}</div>
        <div style={{fontSize:11,color:G.muted,marginTop:2}}>{invMoney(s.unpurchased_appraised)} appraised</div>
      </div>
      <div style={card}>
        <div style={{fontSize:11,color:G.muted,fontWeight:600}}>Hold status</div>
        <div style={{fontSize:22,fontWeight:700,marginTop:2}}>
          <span style={{color:G.green}}>{s.ready} ready</span>
          <span style={{color:G.muted,fontWeight:400,fontSize:16}}> · </span>
          <span style={{color:G.orange}}>{s.hold} on hold</span>
        </div>
        <div style={{fontSize:11,color:G.muted,marginTop:2}}>owned items only · {emptyShelves.length} empty bin{emptyShelves.length!==1?"s":""}</div>
      </div>
      <div style={card}>
        <div style={{fontSize:11,color:G.muted,fontWeight:600}}>Listed</div>
        <div style={{fontSize:22,fontWeight:700,color:listedItems.length?G.blue:G.text,marginTop:2}}>{listedItems.length}</div>
        <div style={{fontSize:11,color:G.muted,marginTop:2}}>{invMoney(listedAsking)} asking</div>
      </div>
      <div style={card}>
        <div style={{fontSize:11,color:G.muted,fontWeight:600}}>Retail</div>
        <div style={{fontSize:22,fontWeight:700,color:G.text,marginTop:2}}>{retailItems.length}</div>
        <div style={{fontSize:11,color:G.muted,marginTop:2}}>{invMoney(retailAppraised)} appraised</div>
      </div>
    </div>}

    {data && <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,flexWrap:"wrap"}}>
      <span style={{fontSize:11,color:G.muted,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em"}}>View</span>
      {[["age","By age"],["bin","By bin"],...(lots?[["lots",`Lots${lots.length?` ${lots.length}`:""}`]]:[])].map(([v,label])=>{
        const on = view===v;
        return <button key={v} onClick={()=>setView(v)} style={{padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:on?G.teal:"transparent",color:on?"#fff":G.muted,border:`1px solid ${on?G.teal:G.border}`}}>{label}</button>;
      })}
      {view!=="lots" && <>
      <span style={{fontSize:11,color:G.muted,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em",marginLeft:8}}>Status</span>
      {[["all","All"],["owned","Owned"],["pending","Not yet purchased"],["listed","Listed"]].map(([v,label])=>{
        const on = status===v;
        return <button key={v} onClick={()=>setStatus(v)} style={{padding:"5px 14px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:on?G.gold:"transparent",color:on?"#fff":G.muted,border:`1px solid ${on?G.gold:G.border}`}}>{label}</button>;
      })}
      <span style={{fontSize:11,color:G.muted,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em",marginLeft:8}}
        title="Purchase date for owned items, arrival date for anything not yet purchased">Date</span>
      {[["any","Any"],["7","Last 7d"],["30","Last 30d"],["90","Last 90d"],["older30","Older than 30d"]].map(([v,label])=>{
        const on = window_===v;
        return <button key={v} onClick={()=>setWindow(v)} style={{padding:"5px 12px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:on?G.dark:"transparent",color:on?G.cream:G.muted,border:`1px solid ${on?G.dark:G.border}`}}>{label}</button>;
      })}
      <span style={{fontSize:11,color:G.muted,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em",marginLeft:8}}>Channel</span>
      {[["all","All"],...ITEM_CHANNELS].map(([v,label])=>{
        const on = chanF===v;
        return <button key={v} onClick={()=>setChanF(v)} style={{padding:"5px 12px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",
          background:on?G.dark:"transparent",color:on?G.cream:G.muted,border:`1px solid ${on?G.dark:G.border}`}}>{label}</button>;
      })}
      {filtered && <button onClick={()=>{setStatus("all");setWindow("any");setReadyOnly(false);setChanF("all");}}
        style={{padding:"5px 12px",borderRadius:20,fontSize:12,fontWeight:600,cursor:"pointer",background:"transparent",color:G.muted,border:`1px dashed ${G.border}`}}>Clear filters</button>}
      </>}
    </div>}

    {loading && !data ? <div style={{color:G.muted}}>Loading…</div> :
     view==="lots" && lots ? <LotsView lots={lots} onChanged={load} onOpenShipment={onOpenShipment}/> : <>
     {!shownBins.length && <div style={{padding:48,textAlign:"center",color:G.muted,background:"#fff",borderRadius:10,border:`1px solid ${G.border}`,marginBottom:16}}>
       <div style={{fontSize:32,marginBottom:12}}>📦</div>
       <div style={{fontSize:14}}>{filtered?"Nothing matches these filters.":"Every bin is empty."}</div>
     </div>}
     {view==="age" && !!byAge.length && <div style={{marginBottom:16,background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,overflowX:"auto"}}>
       {invTable(byAge, true)}
     </div>}
     {view==="bin" && shownBins.map(bin=>{
       const items = rows(bin);
       const owned = items.filter(x=>x.purchased);
       const paid = owned.reduce((t,x)=>t+(parseFloat(x.paid)||0),0);
       const appraised = items.reduce((t,x)=>t+(parseFloat(x.appraised)||0),0);
       return <div key={bin} style={{marginBottom:16,background:"#fff",border:`1px solid ${G.border}`,borderRadius:10}}>
         <div style={{display:"flex",alignItems:"baseline",gap:10,padding:"10px 14px",borderBottom:`1px solid ${G.border}`,flexWrap:"wrap"}}>
           <span style={{fontSize:14,fontWeight:700,color:G.text}}>Bin {bin}</span>
           <span style={{fontSize:11,color:G.muted}}>
             {items.length} item{items.length!==1?"s":""} · {owned.length} owned · {invMoney(paid)} paid · {invMoney(appraised)} appraised
           </span>
           <div style={{flex:1}}/>
           {editing && <Btn v="ghost" small onClick={()=>emptyBin(bin, items)}>Clear bin</Btn>}
         </div>
         <div style={{overflowX:"auto"}}>{invTable(items, false)}</div>
       </div>;
     })}

     {/* Totals for whatever the filters are showing */}
     {!!shownItems.length && <div style={{display:"flex",alignItems:"baseline",gap:10,padding:"12px 14px",marginBottom:12,background:"#F5EFE6",border:`1px solid ${G.border}`,borderRadius:10,flexWrap:"wrap",fontWeight:700,fontSize:13,color:G.text}}>
       <span>Total{filtered?" (filtered)":""}</span>
       <span style={{fontWeight:400,color:G.muted,fontSize:12}}>
         {shownItems.length} item{shownItems.length!==1?"s":""} in {shownBins.length} bin{shownBins.length!==1?"s":""} · {shownOwned.length} owned
       </span>
       <div style={{flex:1}}/>
       <span>{invMoney(shownOwned.reduce((t,x)=>t+(parseFloat(x.paid)||0),0))} paid</span>
       <span style={{color:G.muted}}>·</span>
       <span>{invMoney(shownItems.reduce((t,x)=>t+(parseFloat(x.appraised)||0),0))} appraised</span>
     </div>}

     {!!shownOwned.length && <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"repeat(5,1fr)",gap:10,marginBottom:12}}>
       {byChannel.map(c=><div key={c.v} style={card}>
         <div style={{fontSize:11,color:G.muted,fontWeight:600}}>{c.label}{filtered?" (filtered)":""}</div>
         <div style={{fontSize:18,fontWeight:700,color:G.text,marginTop:2}}>{c.count}</div>
         <div style={{fontSize:11,color:G.muted,marginTop:2}}>{invMoney(c.cost)} cost · {invMoney(c.est)} est. value</div>
       </div>)}
     </div>}

     {/* Empty shelves live at the bottom, out of the way until asked for */}
     {!!emptyShelves.length && <div style={{background:"#FBFAF8",border:`1px dashed ${G.border}`,borderRadius:10,padding:"10px 14px"}}>
       <div onClick={()=>setShowEmpty(v=>!v)} style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:12,fontWeight:700,color:G.muted}}>
         <span style={{display:"inline-block",width:12,transform:showEmpty?"rotate(90deg)":"none",transition:"transform 0.15s"}}>▸</span>
         {emptyShelves.length} empty bin{emptyShelves.length!==1?"s":""}
       </div>
       {showEmpty && <div style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:10}}>
         {emptyShelves.map(b=><span key={b} style={{background:"#fff",border:`1px solid ${G.border}`,borderRadius:6,padding:"3px 9px",fontSize:12,color:G.muted}}>{b}</span>)}
       </div>}
     </div>}
    </>}
  </div>;
}

function RulesTab() {
  const isMobile = useIsMobile();
  const [data,setData]       = useState(null);
  const [loading,setLoading] = useState(true);
  const [err,setErr]         = useState("");
  const [open,setOpen]       = useState({intake:true});
  const [email,setEmail]     = useState("");
  const [ex,setEx]           = useState(null);
  const [exBusy,setExBusy]   = useState(false);
  const toggle = k => setOpen(o=>({...o,[k]:!o[k]}));

  const load = useCallback(async ()=>{
    setLoading(true); setErr("");
    try{
      const r=await apiPost({action:"getRules"});
      if(r&&r.success) setData(r); else setErr((r&&r.error)||"Couldn't load rules");
    }catch(e){ setErr(e.message||String(e)); }
    setLoading(false);
  },[]);
  useEffect(()=>{ load(); },[load]);

  async function explain(){
    const v=email.trim(); if(!v) return;
    setExBusy(true); setEx(null);
    try{ const r=await apiPost({action:"explainRegistration",email:v}); setEx(r||{success:false,error:"no response"}); }
    catch(e){ setEx({success:false,error:e.message||String(e)}); }
    setExBusy(false);
  }

  const when = ts => ts ? (fmtDateTime(ts)||String(ts)) : "—";
  const seqs = data && Array.isArray(data.sequences) ? data.sequences : [];
  const localMoney = [
    {ok:true,text:`eBay sales: ${EBAY_FEE_PCT}% of gross is deducted as fees (Sales tab and realized margin).`,evidence:[{where:"src/crm.jsx",line:`const EBAY_FEE_PCT = ${EBAY_FEE_PCT};`}]},
    {ok:true,text:`ROI shipping assumption: $${ROI_SHIP_IN} per package that arrives, plus $${ROI_SHIP_RET} return postage for each arrival that isn't purchased.`,evidence:[{where:"src/crm.jsx",line:`const ROI_SHIP_IN = ${ROI_SHIP_IN}; const ROI_SHIP_RET = ${ROI_SHIP_RET};`}]},
  ];
  const guardColor = k => k==="dnc"?G.red:(k==="implausible"||k==="duplicate")?G.orange:k==="typo"?G.blue:G.muted;
  const h4 = {fontSize:11,fontWeight:700,color:G.gold,letterSpacing:"0.08em",textTransform:"uppercase",margin:"14px 0 6px"};

  return <div style={{flex:1,overflow:"auto",padding:isMobile?12:24,background:G.bg}}>
    <div style={{maxWidth:980,margin:"0 auto"}}>
      <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:6,flexWrap:"wrap"}}>
        <h2 style={{margin:0,fontSize:22,color:G.text}}>Rules</h2>
        {data&&<div style={{fontSize:11,color:G.muted}}>Read from the live code {when(data.generated_at)}{data.cached?" · cached (10 min)":""}</div>}
        <div style={{flex:1}}/>
        <Btn v="ghost" small onClick={load} disabled={loading}>{loading?"…":"⟳ Reload"}</Btn>
      </div>
      {data&&data.sample&&<div style={{fontSize:11,color:G.muted,marginBottom:14}}>Copy rendered for a sample customer: {data.sample.first} · {data.sample.phrase} · {data.sample.estimate}. Nothing is sent.</div>}
      {err&&<div style={{background:"#fff",border:`1px solid ${G.red}55`,borderRadius:10,padding:"12px 16px",color:G.red,fontSize:13,marginBottom:12}}>{err}</div>}
      {loading&&!data&&<div style={{color:G.muted,fontSize:13}}>Reading rules from the code…</div>}

      {data&&<>
        <RulesCard title="1. Intake" subtitle="handleLeadIngestion · createShipment · dnc.gs" open={!!open.intake} onToggle={()=>toggle("intake")}>
          <RuleList rules={data.intake}/>
        </RulesCard>

        <RulesCard title="2. Sequences" subtitle={`${seqs.length} automated / manual senders`} open={!!open.sequences} onToggle={()=>toggle("sequences")}>
          {data.sequences&&data.sequences.error&&<div style={{color:G.red,fontSize:12}}>{data.sequences.error}</div>}
          {seqs.map(s=><RulesCard key={s.key} title={s.label}
              subtitle={s.trigger ? (s.trigger.manual ? `manual · ${s.trigger.cadence}` : `${s.trigger.cadence||"cadence unreadable"} · ${s.trigger.installed?"trigger installed":"TRIGGER MISSING"}`) : ""}
              open={!!open["seq_"+s.key]} onToggle={()=>toggle("seq_"+s.key)}>
            {s.trigger&&<div style={{fontSize:12,marginBottom:10,color:s.trigger.manual?G.muted:(s.trigger.installed?G.green:G.red)}}>
              {s.trigger.manual ? "Manual" : "Trigger"}: <span style={{fontFamily:"monospace"}}>{s.trigger.handler}</span>{s.trigger.cadence?` — ${s.trigger.cadence}`:""}{!s.trigger.manual&&(s.trigger.installed?" (installed)":" (not installed)")} · {s.file}
            </div>}
            <RuleList rules={s.rules}/>
            {(s.copy&&s.copy.length>0||s.copy_note)&&<div style={h4}>Copy</div>}
            {s.copy_note&&<div style={{fontSize:12,color:G.muted}}>{s.copy_note}</div>}
            {(s.copy||[]).map((c,i)=><RulesCopy key={i} c={c}/>)}
          </RulesCard>)}
        </RulesCard>

        <RulesCard title="3. Label routing" subtitle="generateAndSendLabel · _buyShippoLabel" open={!!open.routing} onToggle={()=>toggle("routing")}>
          <RuleList rules={data.routing}/>
        </RulesCard>

        <RulesCard title="4. Money & policy" open={!!open.money} onToggle={()=>toggle("money")}>
          <RuleList rules={data.money}/>
          <div style={{marginTop:8}}><RuleList rules={localMoney}/></div>
        </RulesCard>

      </>}

      <RulesCard title="5. Explain a registration" subtitle="what ingestion did for one email" open={open.explain!==false} onToggle={()=>setOpen(o=>({...o,explain:o.explain===false}))}>
        <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr":"1fr auto",gap:10,alignItems:"end"}}>
          <Inp label="Customer email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="name@example.com"/>
          <Btn v="gold" onClick={explain} disabled={exBusy||!email.trim()}>{exBusy?"Checking…":"Explain"}</Btn>
        </div>
        {ex&&!ex.success&&<div style={{color:G.red,fontSize:12,marginTop:10}}>{ex.error}</div>}
        {ex&&ex.success&&<div style={{marginTop:6}}>
          <div style={h4}>Guards</div>
          <ul style={{margin:0,paddingLeft:18}}>{(ex.guards||[]).length===0
            ? <li style={{fontSize:13,color:G.muted}}>No guard applies (not on Do Not Contact, plausible email, one customer row).</li>
            : ex.guards.map((g,i)=><li key={i} style={{fontSize:13,color:guardColor(g.kind),lineHeight:1.5}}>{g.text}</li>)}</ul>

          <div style={h4}>Customer</div>
          <div style={{fontSize:13}}>{ex.customer ? <>{ex.customer.customer_id} · {ex.customer.name||"(no name)"} · {ex.customer.email}{ex.customer.phone?` · ${fmtPhone(ex.customer.phone)}`:""}</> : <span style={{color:G.muted}}>Not found</span>}</div>

          <div style={h4}>Lead Intake rows {ex.total_leads>ex.leads.length?`(latest ${ex.leads.length} of ${ex.total_leads})`:""}</div>
          {ex.leads.length===0&&<div style={{fontSize:12,color:G.muted}}>No Lead Intake rows for this email.</div>}
          {ex.leads.map(l=><div key={l.row} style={{borderTop:`1px solid ${G.border}`,padding:"8px 0",fontSize:12}}>
            <div style={{color:G.muted,display:"flex",gap:8,flexWrap:"wrap"}}>
              <span>{when(l.ts)}</span><span>row {l.row}</span>{l.type&&<span>{l.type}</span>}
              <span>shipping: {l.shipping||"—"}</span><span>address: {l.has_address?"yes":"no"}</span>
            </div>
            {(l.item||l.estimate)&&<div style={{marginTop:2}}>{l.item}{l.estimate?` (${l.estimate})`:""}</div>}
            <div style={{marginTop:3,fontWeight:700,color:G.text}}>{l.decision}</div>
            {l.auto_reply&&<div style={{marginTop:3,fontFamily:"monospace",fontSize:11,color:G.muted,wordBreak:"break-word"}}>{l.auto_reply}</div>}
          </div>)}

          <div style={h4}>Shipments</div>
          {ex.shipments.length===0&&<div style={{fontSize:12,color:G.muted}}>None.</div>}
          {ex.shipments.map(s=><div key={s.shipment_id} style={{fontSize:12,padding:"3px 0",display:"flex",gap:8,flexWrap:"wrap"}}>
            <b>{s.shipment_id}</b><span>{s.stage}</span><span>{s.shipping_type||"no type"}</span>
            <span style={{color:G.muted}}>created {when(s.created_at)}{s.sent_at?` · sent ${when(s.sent_at)}`:""}{s.received_at?` · received ${when(s.received_at)}`:""}</span>
            {s.item&&<span style={{color:G.muted}}>· {s.item}</span>}
          </div>)}

          {ex.debug.length>0&&<><div style={h4}>DebugLog</div>
            {ex.debug.map((d,i)=><div key={i} style={{fontFamily:"monospace",fontSize:11,color:G.muted,wordBreak:"break-word"}}>{when(d.ts)} {d.event} {d.detail}</div>)}</>}
          {(ex.notes||[]).map((n,i)=><div key={i} style={{fontSize:11,color:G.muted,marginTop:8}}>{n}</div>)}
        </div>}
      </RulesCard>

      {data&&<RulesCard title="6. Stages & actions" subtitle={Array.isArray(data.stages)?`${data.stages.length} CRM actions`:"not available"} open={!!open.stages} onToggle={()=>toggle("stages")}>
        {data.stages&&data.stages.error&&<div style={{color:G.red,fontSize:12}}>{data.stages.error}</div>}
        {!data.stages&&<div style={{fontSize:12,color:G.orange}}>This section needs a newer rules.gs than the deployed Apps Script version — push and cut a new version, then reload.</div>}
        {Array.isArray(data.stages)&&data.stages.length===0&&<div style={{fontSize:12,color:G.orange}}>No actions returned.</div>}
        {(Array.isArray(data.stages)?data.stages:[]).map((a,i)=><div key={i} style={{borderTop:i?`1px solid ${G.border}`:"none",paddingTop:i?12:0,marginTop:i?12:0}}>
          <div style={{fontWeight:700,fontSize:13,color:G.text}}>{a.action}</div>
          <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",margin:"4px 0 6px"}}>
            <span style={{fontSize:11,fontFamily:"monospace",background:G.bg,borderRadius:3,padding:"1px 6px",color:G.muted}}>{a.from}</span>
            <span style={{fontSize:11,color:G.muted}}>→</span>
            <span style={{fontSize:11,fontFamily:"monospace",background:String(a.to).indexOf("unchanged")===0?G.bg:G.green+"14",border:`1px solid ${String(a.to).indexOf("unchanged")===0?G.border:G.green+"33"}`,borderRadius:3,padding:"1px 6px",color:String(a.to).indexOf("unchanged")===0?G.muted:G.green}}>{a.to}</span>
            <span style={{fontSize:10,color:G.muted,marginLeft:"auto"}}>{a.file}</span>
          </div>
          <RuleList rules={a.rules}/>
        </div>)}
      </RulesCard>}
    </div>
  </div>;
}

// ═══════════════════════════════════════════════════════════════
//  SEP 14: Comms tab — sequence health, Postmark deliverability, Do Not
//  Contact, and what the drip / post-label senders would send next.
//  Data: getCommsDashboard (comms-dashboard.gs, cached 5 min server-side).
// ═══════════════════════════════════════════════════════════════
const COMMS_STALE_MS = 3*86400000;
const COMMS_MANUAL_STALE_MS = 14*86400000;   // manual sends (offers, re-engage, recovery, referral) go out in batches
function CommsTab() {
  const isMobile = useIsMobile();
  const [data,setData]       = useState(null);
  const [loading,setLoading] = useState(true);
  const [err,setErr]         = useState("");
  const [dncVal,setDncVal]   = useState("");
  const [dncReason,setDncReason] = useState("");
  const [adding,setAdding]   = useState(false);

  const load = useCallback(async ()=>{
    setLoading(true); setErr("");
    try{
      const r=await apiPost({action:"getCommsDashboard"});
      if(r&&r.success) setData(r); else setErr((r&&r.error)||"Couldn't load comms dashboard");
    }catch(e){ setErr(e.message||String(e)); }
    setLoading(false);
  },[]);
  useEffect(()=>{ load(); },[load]);

  async function addDnc(){
    const value=dncVal.trim();
    if(!value){ alert("Enter an email or phone number."); return; }
    setAdding(true);
    try{
      const r=await apiPost({action:"addDoNotContact", value, reason:dncReason.trim()});
      if(r&&r.success){ if(r.already) alert(value+" is already on the Do Not Contact list."); setDncVal(""); setDncReason(""); await load(); }
      else alert("Add failed: "+((r&&r.error)||"unknown"));
    }catch(e){ alert("Add failed: "+(e.message||e)); }
    setAdding(false);
  }

  const num = v => v==null ? "—" : Number(v).toLocaleString();
  const when = ts => ts ? (fmtDateTime(ts)||String(ts)) : "never";
  const rate = (part,whole) => whole ? ` (${(part/whole*100).toFixed(part/whole<0.1?1:0)}%)` : "";
  const isGrey = s => {
    const age = s.last_send ? Date.now()-new Date(s.last_send).getTime() : Infinity;
    if(s.manual) return age > COMMS_MANUAL_STALE_MS;
    return !s.trigger_installed || age > COMMS_STALE_MS;
  };

  const box = {background:"#fff",border:`1px solid ${G.border}`,borderRadius:10,padding:"14px 16px"};
  const h3 = {margin:"0 0 10px",fontSize:14,color:G.text,fontWeight:700};
  const th = {padding:"8px 10px",textAlign:"right",fontSize:11,color:G.muted,fontWeight:700,letterSpacing:"0.05em",textTransform:"uppercase",whiteSpace:"nowrap"};
  const td = {padding:"8px 10px",textAlign:"right",fontSize:13,borderTop:`1px solid ${G.border}`,whiteSpace:"nowrap"};
  const errLine = msg => <div style={{color:G.red,fontSize:12}}>{msg}</div>;

  const seqs = data && Array.isArray(data.sequences) ? data.sequences : [];
  const pm = data && data.postmark;
  const dnc = data && data.dnc;
  const due = data && data.due;

  const cards = <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"repeat(auto-fill,minmax(220px,1fr))",gap:isMobile?8:12}}>
    {seqs.map(s=>{
      const grey=isGrey(s);
      return <div key={s.key} style={{...box,padding:isMobile?"10px 12px":"12px 14px",background:grey?"#EEEBE6":"#fff"}}>
        <div style={{display:"flex",alignItems:"center",gap:7}}>
          <span style={{width:8,height:8,borderRadius:"50%",flexShrink:0,background:grey?G.muted:G.green}}/>
          <div style={{fontWeight:700,fontSize:13,color:grey?G.muted:G.text}}>{s.label}</div>
          {s.manual&&<span style={{marginLeft:"auto",fontSize:10,fontWeight:700,letterSpacing:"0.04em",textTransform:"uppercase",color:G.blue,background:"#EEF4FF",border:`1px solid ${G.blue}30`,borderRadius:4,padding:"1px 6px"}}>manual</span>}
        </div>
        <div style={{fontSize:11,color:G.muted,marginTop:4}}>last send: {s.estimated&&s.last_send?"≈ ":""}{when(s.last_send)}</div>
        {s.error ? <div style={{marginTop:8}}>{errLine(s.error)}</div> :
          <div style={{display:"flex",gap:isMobile?10:16,marginTop:8}}>
            {[["7d",s.sent_7d],["30d",s.sent_30d],["total",s.total]].map(([l,v])=><div key={l}>
              <div style={{fontSize:isMobile?16:18,fontWeight:700,color:grey?G.muted:G.text}}>{num(v)}</div>
              <div style={{fontSize:10,color:G.muted,textTransform:"uppercase",letterSpacing:"0.05em"}}>{l}</div>
            </div>)}
          </div>}
        {(s.trigger_installed||!s.manual)&&<div style={{fontSize:11,marginTop:8,color:s.trigger_installed?G.green:G.red}}>
          {s.trigger_installed ? `trigger: ${s.trigger_handlers.join(", ")}` : "trigger missing"}
        </div>}
        {s.note&&<div style={{fontSize:10,color:G.muted,marginTop:2}}>{s.note}</div>}
      </div>;
    })}
  </div>;

  const WIN = [["d7","Last 7 days"],["d30","Last 30 days"]];
  const deliverability = <div style={box}>
    <h3 style={h3}>Deliverability (Postmark)</h3>
    {!pm ? null : pm.error ? errLine(pm.error) :
      <div style={{overflowX:"auto"}}>
        <table style={{borderCollapse:"collapse",width:"100%"}}>
          <thead>
            <tr><th style={{...th,textAlign:"left"}}/>{WIN.map(([k,l])=><th key={k} colSpan={4} style={{...th,textAlign:"center",borderLeft:`1px solid ${G.border}`}}>{l}</th>)}</tr>
            <tr><th style={{...th,textAlign:"left"}}>Stream / tag</th>{WIN.map(([k])=>["Sent","Bounced","Spam","Unique opens"].map((c,i)=><th key={k+c} style={{...th,...(i===0?{borderLeft:`1px solid ${G.border}`}:{})}}>{c}</th>))}</tr>
          </thead>
          <tbody>
            {(pm.rows||[]).map(r=><tr key={r.key}>
              <td style={{...td,textAlign:"left"}}><span style={{fontSize:10,color:G.muted,textTransform:"uppercase",marginRight:6}}>{r.kind}</span>{r.label}</td>
              {WIN.map(([k])=>{
                const w=r[k];
                if(!w) return <td key={k} colSpan={4} style={{...td,borderLeft:`1px solid ${G.border}`}}>—</td>;
                if(w.error) return <td key={k} colSpan={4} style={{...td,textAlign:"left",color:G.red,fontSize:11,borderLeft:`1px solid ${G.border}`,whiteSpace:"normal"}}>{w.error}</td>;
                const sub = t => <span style={{color:G.muted,fontSize:11}}>{t}</span>;
                return [
                  <td key={k+"s"} style={{...td,borderLeft:`1px solid ${G.border}`,fontWeight:700}}>{num(w.sent)}</td>,
                  <td key={k+"b"} style={{...td,color:w.sent&&w.bounced/w.sent>0.05?G.red:G.text}}>{num(w.bounced)}{sub(rate(w.bounced,w.sent))}</td>,
                  <td key={k+"x"} style={{...td,color:w.spam?G.red:G.text}}>{num(w.spam)}{sub(rate(w.spam,w.sent))}</td>,
                  <td key={k+"o"} style={td}>{num(w.unique_opens)}{sub(rate(w.unique_opens,w.sent))}</td>,
                ];
              })}
            </tr>)}
          </tbody>
        </table>
      </div>}
  </div>;

  const dncBlock = <div style={box}>
    <h3 style={h3}>Do Not Contact</h3>
    {!dnc ? null : dnc.error ? errLine(dnc.error) : <>
      <div style={{display:"flex",gap:24,marginBottom:12}}>
        <div><div style={{fontSize:20,fontWeight:700}}>{num(dnc.total)}</div><div style={{fontSize:10,color:G.muted,textTransform:"uppercase",letterSpacing:"0.05em"}}>total</div></div>
        <div><div style={{fontSize:20,fontWeight:700}}>{num(dnc.added_7d)}</div><div style={{fontSize:10,color:G.muted,textTransform:"uppercase",letterSpacing:"0.05em"}}>added 7d</div></div>
      </div>
      <div style={{overflowX:"auto",marginBottom:14}}>
        <table style={{borderCollapse:"collapse",width:"100%"}}>
          <thead><tr>{["Added","Email / phone","Reason","Source"].map(c=><th key={c} style={{...th,textAlign:"left"}}>{c}</th>)}</tr></thead>
          <tbody>
            {(dnc.recent||[]).length===0&&<tr><td colSpan={4} style={{...td,textAlign:"left",color:G.muted}}>No entries yet</td></tr>}
            {(dnc.recent||[]).map(r=><tr key={r.dnc_id||r.added_at}>
              <td style={{...td,textAlign:"left",color:G.muted,fontSize:12}}>{when(r.added_at)}</td>
              <td style={{...td,textAlign:"left"}}>{[r.email,fmtPhone(r.phone)].filter(Boolean).join(" · ")}</td>
              <td style={{...td,textAlign:"left",whiteSpace:"normal",fontSize:12}}>{r.reason}</td>
              <td style={{...td,textAlign:"left",color:G.muted,fontSize:12}}>{r.source}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </>}
    <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr":"1fr 1fr auto",gap:10,alignItems:"end"}}>
      <Inp label="Email or phone" value={dncVal} onChange={e=>setDncVal(e.target.value)} placeholder="name@example.com or 561-555-0100"/>
      <Inp label="Reason" value={dncReason} onChange={e=>setDncReason(e.target.value)} placeholder="e.g. asked to stop by phone"/>
      <Btn v="danger" onClick={addDnc} disabled={adding||!dncVal.trim()}>{adding?"Adding…":"+ Add to Do Not Contact"}</Btn>
    </div>
    <div style={{fontSize:11,color:G.muted,marginTop:6}}>Also blocks the customer's other email/phone when they match a customer record.</div>
  </div>;

  const dueList = (title, d, row) => <div style={{marginBottom:18}}>
    <div style={{display:"flex",alignItems:"baseline",gap:8,marginBottom:6}}>
      <div style={{fontWeight:700,fontSize:13}}>{title}</div>
      {d&&!d.error&&<div style={{fontSize:11,color:G.muted}}>{d.items.length}{d.items.length>=d.cap?` (per-run cap ${d.cap})`:""}</div>}
    </div>
    {!d ? null : d.error ? errLine(d.error) : d.items.length===0 ? <div style={{fontSize:12,color:G.muted}}>Nothing due</div> :
      <div style={{display:"flex",flexDirection:"column"}}>{d.items.map((it,i)=><div key={i} style={{fontSize:12,padding:"6px 0",borderTop:i?`1px solid ${G.border}`:"none"}}>{row(it)}</div>)}</div>}
  </div>;

  const rail = <div style={box}>
    <h3 style={h3}>Due next</h3>
    <div style={{fontSize:11,color:G.muted,marginBottom:12}}>What each sender would send on its next run (dry run, nothing sent).</div>
    {due&&dueList("Pre-registration drip", due.drip, it=><>
      <span style={{fontWeight:700,color:G.orange}}>{it.stage}</span> <span style={{wordBreak:"break-all"}}>{it.email}</span> <span style={{color:G.muted}}>· {it.hours}h</span>
    </>)}
    {due&&dueList("Post-label v2", due.post_label, it=><>
      <span style={{fontWeight:700,color:G.purple}}>{it.key}</span> {it.channel} <span style={{color:G.muted}}>({it.carrier})</span> · {it.first} <span style={{color:G.muted}}>· {it.shipment_id} · day {it.day}</span>
    </>)}
    {due&&due.post_label&&due.post_label.sms_quiet_hours&&<div style={{fontSize:11,color:G.muted}}>SMS quiet hours now — SMS touches wait until 9am ET.</div>}
  </div>;

  return <div style={{flex:1,overflow:"auto",padding:isMobile?12:24,background:G.bg}}>
    <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:14,flexWrap:"wrap"}}>
      <h2 style={{margin:0,fontSize:22,color:G.text}}>Comms</h2>
      {data&&<div style={{fontSize:11,color:G.muted}}>As of {when(data.generated_at)}{data.cached?" · cached (5 min)":""}</div>}
      <div style={{flex:1}}/>
      <Btn v="ghost" small onClick={load} disabled={loading}>{loading?"…":"⟳ Reload"}</Btn>
    </div>
    {err&&<div style={{...box,borderColor:G.red+"55",color:G.red,fontSize:13,marginBottom:16}}>{err}</div>}
    {loading&&!data&&<div style={{color:G.muted,fontSize:13}}>Loading comms dashboard…</div>}
    {data&&<div style={{display:"flex",flexDirection:isMobile?"column":"row",gap:16,alignItems:isMobile?"stretch":"flex-start"}}>
      <div style={{flex:1,minWidth:0,display:"flex",flexDirection:"column",gap:16}}>
        {data.sequences&&data.sequences.error ? <div style={box}>{errLine(data.sequences.error)}</div> : cards}
        {deliverability}
        {dncBlock}
      </div>
      <div style={{width:isMobile?"auto":320,flexShrink:0}}>{rail}</div>
    </div>}
  </div>;
}

// ═══════════════════════════════════════════════════════════════
//  SEP 14: shipping_type is 'fedex' (emailed FedEx label), 'usps' (emailed USPS
//  label) or 'kit' (FedEx kit). Before Sep 14 the site stored FedEx as 'label',
//  and Postgres already maps label → 'fedex' (its shipping_carrier enum has no
//  'label'), so legacy rows are read as fedex here — nothing is rewritten.
//  Same helper as normalizeShipType() in Code.gs: lower-case + trim, 'label' →
//  'fedex', blank stays '' and anything else is returned as-is. Blank is NOT
//  treated as USPS any more (replaces the AUG 17 shipType default): Fulfill
//  refuses to generate a label for a blank or unrecognized type.
// ═══════════════════════════════════════════════════════════════
function normalizeShipType(v){
  const t = String(v==null?"":v).trim().toLowerCase();
  return t==="label" ? "fedex" : t;
}

// ═══════════════════════════════════════════════════════════════
//  SEP 23: intake appends to a shipment that is already in Fulfill instead of
//  creating a new one. Code.gs stamps last_activity_at on every append (items,
//  photos, message) in the low-level writer. Items are joined with " + " in the
//  item column and added to notes as "+ <item> (<estimate>)", so the count of
//  appended items comes from whichever of those two is higher.
// ═══════════════════════════════════════════════════════════════
function appendedCount(s){
  const items = String(s?.item||"").split(/\s*\+\s*/).filter(Boolean).length;
  const noteLines = String(s?.notes||"").split("\n").filter(l=>l.trim().startsWith("+")).length;
  return Math.max(items>1 ? items-1 : 0, noteLines);
}
function activityAt(s){ return new Date(s?.last_activity_at || s?.created_at || 0); }

// Nov 23: list sort for Fulfill / Outbound / Received / Complete, remembered
// per tab in localStorage. "Newest"/"Oldest" use the tab's own date (dateOf);
// estimate ties fall back to newest. Complete adds its purchase-date order.
const LIST_SORT_LABELS = { purchased:"Purchased", newest:"Newest", oldest:"Oldest", est:"Estimate high→low" };
function useListSort(tab, modes, initial){
  const [v,setV]=useSticky("snappy_sort_"+tab, initial);
  return [modes.includes(v)?v:initial, setV];
}
function sortShipments(list, mode, dateOf){
  const t=s=>dateOf(s).getTime()||0;
  const arr=[...list];
  if(mode==="oldest") return arr.sort((a,b)=>t(a)-t(b));
  if(mode==="est") return arr.sort((a,b)=>(parseEstHigh(b.estimate)-parseEstHigh(a.estimate))||(t(b)-t(a)));
  return arr.sort((a,b)=>t(b)-t(a));
}
function SortSelect({value,onChange,modes}){
  return (
    <select value={value} onChange={e=>onChange(e.target.value)} title="Sort the list"
      style={{flexShrink:0,background:G.bg,border:`1px solid ${G.border}`,borderRadius:7,padding:"6px 6px",fontSize:12,color:G.text,outline:"none",cursor:"pointer"}}>
      {modes.map(m=><option key={m} value={m}>{LIST_SORT_LABELS[m]}</option>)}
    </select>
  );
}
const SORT_MODES = ["newest","oldest","est"];
const COMPLETE_SORT_MODES = ["purchased","newest","oldest","est"];
function wasUpdated(s){
  if(!s?.last_activity_at || !s?.created_at) return false;
  return activityAt(s) > new Date(s.created_at) && appendedCount(s) > 0;
}

export default function SnappyGoldCRM() {
  const isMobile=useIsMobile();
  const [unlocked,setUnlocked]=useState(false);
  const [authChecked,setAuthChecked]=useState(false);
useEffect(()=>{
  fetch(AUTH_URL,{credentials:"same-origin"})
    .then(r=>r.json())
    .then(d=>{ if(d&&d.authed) setUnlocked(true); })
    .catch(()=>{})
    .finally(()=>setAuthChecked(true));
},[]);
  const [customers,setCustomers]=useState([]);
  const [shipments,setShipments]=useState([]);
  const [contactLogs,setContactLogs]=useState([]);
  const [loading,setLoading]=useState(false);
  const [lastLoaded,setLastLoaded]=useState(null);
  const [error,setError]=useState(null);
  const [tab,setTab]=useState("fulfill");
  const [showManualEntry,setShowManualEntry]=useState(false);
  // Deep link: /crm?shp=SHP-1234 opens that shipment in whichever queue holds it
  // (used by the new-registration SMS/email alerts).
  const [deepLink,setDeepLink]=useState(()=>{ try{ return new URLSearchParams(window.location.search).get("shp")||null; }catch{ return null; } });
  useEffect(()=>{
    if(!deepLink||!shipments.length) return;
    const s=shipments.find(x=>x.shipment_id===deepLink);
    if(!s) return;
    const st=String(s.stage||"").toLowerCase();
    if(FULFILL_STAGES.includes(st)) setTab("fulfill");
    else if(OUTBOUND_STAGES.includes(st)) setTab("outbound");
    else if(RECEIVED_STAGES.includes(st)) setTab("received");
    else if(COMPLETE_STAGES.includes(st)) setTab("complete");
    try{ window.history.replaceState(null,"",window.location.pathname); }catch{}
  },[deepLink,shipments]);
  // Inventory rows reuse the deep-link path above. Clearing first means clicking
  // the same row twice still routes — the effect keys off deepLink changing.
  function openShipmentFromTab(id){ setDeepLink(null); setTimeout(()=>setDeepLink(id),0); }
  const [tsFlash,setTsFlash]=useState(false);

  // Auto-refresh every 5 minutes when tab is visible
  useEffect(()=>{
    const interval = setInterval(()=>{
      if(!document.hidden) {
        loadData(true).then(()=>{ setTsFlash(true); setTimeout(()=>setTsFlash(false), 1200); });
      }
    }, 5 * 60 * 1000);
    return ()=>clearInterval(interval);
  },[]);

  async function loadData(force=false){
    // Always show cache immediately as placeholder while fetching fresh data
    const cache=getCache();
    if(cache){setCustomers(cache.customers||[]);setShipments(cache.shipments||[]);setContactLogs(cache.contactLogs||[]);setLastLoaded(cache._ts);}
    setLoading(true); setError(null);
    try {
      // PERF PATCH (May 19): use getShipmentsLite to skip attribution join on initial load.
      // Cuts load from ~5-6s → ~1s. Attribution loads lazily when a shipment detail opens.
      // SEP 3 PERF: getContactLog returns the ENTIRE log — every entry for every
      // customer — and it was blocking the first paint. But it's only ever read
      // per-customer, when a detail pane opens. So the two things the queues
      // actually need are awaited, and the log streams in behind them.
      const [cr,sr]=await Promise.all([apiFetch({action:"getCustomers"}),apiFetch({action:"getShipmentsLite"})]);
      const c=Array.isArray(cr)?cr:[]; const s=Array.isArray(sr)?sr:[];
      setCustomers(c); setShipments(s); setLastLoaded(Date.now());
      setLoading(false);   // queues are usable now; don't hold the spinner for the log

      apiFetch({action:"getContactLog"}).then(lr=>{
        const l=Array.isArray(lr)?lr:[];
        setContactLogs(l);
        if(c.length||s.length) setCache({customers:c,shipments:s,contactLogs:l});
      }).catch(()=>{
        // Log failed: the CRM still works, detail panes just show no history.
        if(c.length||s.length) setCache({customers:c,shipments:s,contactLogs:[]});
      });
    } catch(e){setError("Failed to load: "+e.message);}
    setLoading(false);
  }

  useEffect(()=>{if(unlocked) loadData();},[unlocked]);

  // Active customer emails (those with non-estimate_only shipments)
  const activeCustomerEmails=useMemo(()=>{
    const emails=new Set();
    const active=shipments.filter(s=>["ready_to_fulfill","outbound_complete","received","inspected","pending_response","pending_payment","pending_leadsonline"].includes(s.stage));
    const custById={};customers.forEach(c=>{custById[c.customer_id]=c;});
    active.forEach(s=>{const c=custById[s.customer_id];if(c&&c.email)emails.add(String(c.email).toLowerCase());});
    return emails;
  },[shipments,customers]);

  function handleUpdate(updatedShipment,updatedCustomer){
    setShipments(prev=>prev.map(s=>s.shipment_id===updatedShipment.shipment_id?updatedShipment:s));
    if(updatedCustomer) setCustomers(prev=>prev.map(c=>c.customer_id===updatedCustomer.customer_id?{...c,...updatedCustomer}:c));
    const cache=getCache();
    if(cache) setCache({...cache,shipments:cache.shipments.map(s=>s.shipment_id===updatedShipment.shipment_id?updatedShipment:s),customers:updatedCustomer?cache.customers.map(c=>c.customer_id===updatedCustomer.customer_id?{...c,...updatedCustomer}:c):cache.customers});
  }

  function handleNewShipment(newShipment){
    setShipments(prev=>[newShipment,...prev]);
    const cache=getCache();
    if(cache) setCache({...cache,shipments:[newShipment,...cache.shipments]});
  }

  const TABS=[{id:"fulfill",label:"Fulfill",color:G.purple},{id:"outbound",label:"Outbound",color:G.purple},{id:"received",label:"Received",color:G.teal},{id:"complete",label:"Complete",color:G.green},{id:"urgent",label:"Urgent",color:G.red},{id:"leads",label:"Incomplete Leads",color:G.orange},{id:"sales",label:"Sales",color:G.green},{id:"customers",label:"Customers",color:G.blue},{id:"marketing",label:"Marketing",color:G.teal},{id:"roi",label:"ROI",color:G.gold},{id:"analytics",label:"Analytics",color:G.gold},{id:"comms",label:"Comms",color:G.blue},{id:"inventory",label:"Inventory",color:G.teal},{id:"rules",label:"Rules",color:G.muted}];
  const [followUpCount,setFollowUpCount]=useState(0);

  const fulfillCount=shipments.filter(s=>s.stage==="ready_to_fulfill").length;
  const outboundCount=shipments.filter(s=>OUTBOUND_STAGES.includes(s.stage)).length;
  const receivedCount=shipments.filter(s=>RECEIVED_STAGES.includes(s.stage)).length;
  const completeCount=shipments.filter(s=>COMPLETE_STAGES.includes(s.stage)).length;
  const urgentCount=shipments.filter(s=>s.is_urgent==="true"||s.is_urgent===true).length;

if(!authChecked) return <div style={{minHeight:"100vh",background:G.dark}}/>;
if(!unlocked) return <PinGate onUnlock={()=>setUnlocked(true)}/>;

  return <div style={{height:"100vh",display:"flex",flexDirection:"column",background:G.bg,fontFamily:"'Georgia','Times New Roman',serif",color:G.text}}>
    {/* Top bar */}
    <div style={{background:G.dark,borderBottom:`2px solid ${G.gold}44`,padding:"0 12px",display:"flex",alignItems:"center",gap:8,height:48,flexShrink:0}}>
      <div style={{color:G.gold,fontWeight:700,fontSize:16,letterSpacing:"0.08em",flexShrink:0}}>SNAPPY<span style={{color:G.cream}}>.GOLD</span></div>
      <div style={{color:G.muted,fontSize:11,flexShrink:0,display:isMobile?"none":"block"}}>CRM v5</div>
      <div style={{flex:1}}/>
      {error&&<div style={{color:G.red,fontSize:11}}>{error}</div>}
      {lastLoaded&&<div style={{color:tsFlash?G.gold:G.muted,fontSize:11,fontWeight:tsFlash?700:400,transition:"color 0.3s, font-weight 0.3s"}}>Loaded {new Date(lastLoaded).toLocaleTimeString()}</div>}
      <button onClick={()=>loadData(true)} disabled={loading} style={{background:"transparent",color:G.muted,border:`1px solid #444`,borderRadius:6,padding:"4px 12px",fontSize:11,fontWeight:600,cursor:loading?"not-allowed":"pointer"}}>{loading?"Loading…":"⟳ Refresh"}</button>
      <button onClick={()=>setShowManualEntry(true)} style={{background:G.gold,color:"#1A1816",border:"none",borderRadius:6,padding:"4px 12px",fontSize:11,fontWeight:700,cursor:"pointer"}}>+ New Entry</button>
    </div>
    {showManualEntry&&<ManualEntryModal onSaved={()=>{setShowManualEntry(false);loadData(true);}} onClose={()=>setShowManualEntry(false)}/>}

    {/* Tab bar */}
    <div style={{background:"#fff",borderBottom:`1px solid ${G.border}`,padding:"0 16px",display:"flex",gap:0,flexShrink:0,overflowX:"auto",WebkitOverflowScrolling:"touch",scrollbarWidth:"none"}}>
      {TABS.map(t=>{
        const count=t.id==="fulfill"?fulfillCount:t.id==="outbound"?outboundCount:t.id==="received"?receivedCount:t.id==="complete"?completeCount:t.id==="urgent"?urgentCount:t.id==="leads"?followUpCount:t.id==="customers"?customers.length:null;
        const active=tab===t.id;
        return <button key={t.id} onClick={()=>setTab(t.id)} style={{padding:"12px 20px",background:"none",border:"none",borderBottom:active?`3px solid ${t.color}`:"3px solid transparent",color:active?t.color:G.muted,fontWeight:active?700:400,fontSize:13,cursor:"pointer",display:"flex",alignItems:"center",gap:6,transition:"all 0.15s",fontFamily:"inherit"}}>
          {t.label}
          {count!==null&&count>0&&<span style={{background:active?t.color+"22":"#F0EAE0",color:active?t.color:G.muted,borderRadius:10,padding:"1px 7px",fontSize:10,fontWeight:700}}>{count}</span>}
        </button>;
      })}
    </div>

    {/* Tab content */}
    <div style={{flex:1,display:"flex",overflow:"hidden"}}>
      {tab==="fulfill"  &&<FulfillTab   shipments={shipments} customers={customers} contactLogs={contactLogs} onUpdate={handleUpdate} onNewShipment={handleNewShipment} initialSelected={deepLink}/>}
      {tab==="outbound" &&<OutboundTab  shipments={shipments} customers={customers} contactLogs={contactLogs} onUpdate={handleUpdate} onNewShipment={handleNewShipment} initialSelected={deepLink}/>}
      {tab==="received" &&<ReceivedTab  shipments={shipments} customers={customers} contactLogs={contactLogs} onUpdate={handleUpdate} onNewShipment={handleNewShipment} initialSelected={deepLink}/>}
      {tab==="complete" &&<CompleteTab  shipments={shipments} customers={customers} contactLogs={contactLogs} onUpdate={handleUpdate} onNewShipment={handleNewShipment} initialSelected={deepLink}/>}
      {tab==="urgent"   &&<UrgentTab    shipments={shipments} customers={customers} contactLogs={contactLogs} onUpdate={handleUpdate} onNewShipment={handleNewShipment}/>}
      {tab==="leads"    &&<LeadsTab     activeCustomerEmails={activeCustomerEmails} onCountChange={setFollowUpCount}/>}
      {tab==="customers"&&<CustomersTab customers={customers} shipments={shipments} contactLogs={contactLogs} onUpdate={handleUpdate} onNewShipment={handleNewShipment}/>}
      {tab==="sales"    &&<SalesTab     shipments={shipments} customers={customers}/>}
      {tab==="marketing"&&<MarketingTab/>}
      {tab==="roi"      &&<RoiTab shipments={shipments} customers={customers}/>}
      {tab==="analytics"&&<AnalyticsTab shipments={shipments} customers={customers}/>}
      {tab==="comms"    &&<CommsTab/>}
      {tab==="inventory"&&<InventoryTab onOpenShipment={openShipmentFromTab}/>}
      {tab==="rules"    &&<RulesTab/>}
    </div>
  </div>;
}
