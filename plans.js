"use strict";
/* ============================================================================
   Construction > Plans: each pool's plan pages.
   Owners and Administrators add pages: phone photos, or PDFs (each page is turned
   into an image in the browser). Everything is shrunk before upload and stored
   privately through the receipt-photo server function. Crew, Office Staff, Owners
   and Administrators can view. Uses sql/12_plans.sql and vendor/pdfjs.
   Loaded after receipts.js and uses its photoCall().
   ========================================================================== */

const PLAN_ROLES=["Owner","Administrator","Construction Crew","Office Staff"];
function canViewPlans(e){ return !!e && (e.roles||[]).some(r=>PLAN_ROLES.indexOf(r)>=0); }
const PLAN_MAX_SIDE=2400;                 // sharp enough to read measurements, still small
const planUrls={};

// canvas -> base64 JPEG, stepping quality down until it's under ~1.2 MB
function canvasJpeg(c){
  let q=0.82, data;
  do{ data=c.toDataURL("image/jpeg",q); q-=0.08; }while(data.length*0.75>1200000 && q>0.4);
  return data.split(",")[1];
}
function sizedCanvas(w,h){
  const k=Math.min(1,PLAN_MAX_SIDE/Math.max(w,h));
  const c=document.createElement("canvas"); c.width=Math.max(1,Math.round(w*k)); c.height=Math.max(1,Math.round(h*k));
  const g=c.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,c.width,c.height);
  return {c,g,k};
}
async function planImageFromPhoto(file){
  const url=URL.createObjectURL(file);
  try{
    const img=await new Promise((ok,bad)=>{ const i=new Image(); i.onload=()=>ok(i); i.onerror=()=>bad(new Error(file.name+" isn't a photo or PDF.")); i.src=url; });
    const {c,g}=sizedCanvas(img.naturalWidth,img.naturalHeight); g.drawImage(img,0,0,c.width,c.height);
    return canvasJpeg(c);
  } finally { URL.revokeObjectURL(url); }
}
// load PDF.js only when a PDF is picked
let pdfjsReady=null;
function loadPdfjs(){
  if(!pdfjsReady) pdfjsReady=new Promise((ok,bad)=>{
    const s=document.createElement("script"); s.src="vendor/pdfjs/pdf.min.js";
    s.onload=()=>{ window.pdfjsLib.GlobalWorkerOptions.workerSrc="vendor/pdfjs/pdf.worker.min.js"; ok(window.pdfjsLib); };
    s.onerror=()=>{ pdfjsReady=null; bad(new Error("Couldn't load the PDF reader. Check the connection and try again.")); };
    document.head.appendChild(s);
  });
  return pdfjsReady;
}
// each page of a PDF -> {image, page, pages}
async function* pdfPages(file){
  const lib=await loadPdfjs();
  let doc;
  try{ doc=await lib.getDocument({data:await file.arrayBuffer()}).promise; }
  catch(e){ throw new Error(file.name+" couldn't be opened as a PDF."+(/password/i.test(e.message)?" It's password protected.":"")); }
  for(let n=1;n<=doc.numPages;n++){
    const page=await doc.getPage(n);
    const v1=page.getViewport({scale:1});
    const scale=Math.min(4,PLAN_MAX_SIDE/Math.max(v1.width,v1.height));
    const vp=page.getViewport({scale});
    const c=document.createElement("canvas"); c.width=Math.round(vp.width); c.height=Math.round(vp.height);
    const g=c.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,c.width,c.height);
    await page.render({canvasContext:g, viewport:vp}).promise;
    yield {image:canvasJpeg(c), page:n, pages:doc.numPages};
    page.cleanup();
  }
  doc.destroy();
}

async function loadPlanUrls(paths){
  const need=[...new Set(paths)].filter(p=>p && !planUrls[p]);
  for(let i=0;i<need.length;i+=100){
    const d=await photoCall({action:"plan_urls", paths:need.slice(i,i+100)});
    Object.assign(planUrls,d.urls||{});
  }
}

/* ---------- the screen ---------- */
async function viewPlans(){
  setView('<select id="plJob" class="pick" aria-label="Pool" style="width:100%;margin-bottom:12px"></select>'+
    '<div id="plTools"></div><div id="plBody">'+loading()+'</div>');
  let pools;
  try{ pools=await rpc("plan_pools",{p_token:App.token}); }
  catch(e){ if(e.code!=="expired" && $("plBody")) $("plBody").innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  if(!stillOn("plans")) return;
  if(!pools.length){ $("plBody").innerHTML='<p class="muted">No pools on the schedule.</p>'; return; }
  if(!pools.some(p=>p.id===App.planJob)) App.planJob=(pools.find(p=>p.pages)||pools[0]).id;
  const sel=$("plJob");
  sel.innerHTML=pools.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+(p.pages?' ('+p.pages+' page'+(p.pages===1?'':'s')+')':'')+'</option>').join("");
  sel.value=App.planJob;
  sel.onchange=()=>{ App.planJob=sel.value; drawPlans(pools); };
  drawPlans(pools);
}
async function drawPlans(pools){
  const jobId=App.planJob, pool=pools.find(p=>p.id===jobId), admin=isAdmin(App.me);
  const tools=$("plTools"), host=$("plBody"); if(!host) return;
  tools.innerHTML=admin?'<div class="row" style="margin-bottom:10px"><label class="btn primary sm">+ Add plans'+
    '<input type="file" id="plAdd" accept="image/*,application/pdf,.pdf" multiple hidden></label>'+
    '<span class="muted small">Photos of the plans, or PDFs from a computer. Each PDF page becomes its own page here.</span></div><div id="plMsg"></div>':'';
  host.innerHTML=loading();
  let list;
  try{ list=await rpc("plan_list",{p_token:App.token, p_job_id:jobId}); await loadPlanUrls(list.map(p=>p.photo_path)); }
  catch(e){ if(e.code!=="expired") host.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  if(App.planJob!==jobId || !$("plBody")) return;
  const name=p=>p.title||p.source_name||"Plan page";
  host.innerHTML=list.length?'<div class="pl-grid">'+list.map((p,i)=>'<div class="pl-page" data-i="'+i+'">'+
      (planUrls[p.photo_path]?'<img src="'+esc(planUrls[p.photo_path])+'" alt="'+esc(name(p))+'" loading="lazy">':'<div class="rc-nophoto">Unavailable</div>')+
      '<div class="pl-cap">'+esc(name(p))+'</div>'+
      (admin?'<div class="pl-acts"><button class="btn ghost sm" data-a="up" '+(i===0?'disabled':'')+' aria-label="Move earlier">&larr;</button>'+
        '<button class="btn ghost sm" data-a="down" '+(i===list.length-1?'disabled':'')+' aria-label="Move later">&rarr;</button>'+
        '<button class="btn ghost sm" data-a="name">Rename</button><button class="btn ghost sm" data-a="del">Remove</button></div>':'')+
    '</div>').join("")+'</div>'
    :'<p class="muted">No plans for '+esc(pool?pool.name:"this pool")+' yet.'+(admin?' Use + Add plans.':'')+'</p>';
  host.querySelectorAll(".pl-page").forEach(el=>{
    const i=+el.dataset.i, p=list[i];
    const img=el.querySelector("img"); if(img) img.onclick=()=>openPlanViewer(list,i,name);
    if(!admin) return;
    el.querySelector('[data-a="up"]').onclick=e=>withBusy(e.target,async()=>{ await rpc("plan_move",{p_token:App.token,p_id:p.id,p_dir:-1}); drawPlans(pools); });
    el.querySelector('[data-a="down"]').onclick=e=>withBusy(e.target,async()=>{ await rpc("plan_move",{p_token:App.token,p_id:p.id,p_dir:1}); drawPlans(pools); });
    el.querySelector('[data-a="name"]').onclick=()=>{
      const t=prompt("Name for this page (e.g. Layout, Plumbing, Electrical):",p.title||""); if(t===null) return;
      rpc("plan_title",{p_token:App.token,p_id:p.id,p_title:t}).then(()=>drawPlans(pools)).catch(failMsg);
    };
    el.querySelector('[data-a="del"]').onclick=e=>{
      if(!confirm("Remove \""+name(p)+"\" from "+(pool?pool.name:"this pool")+"'s plans? It's deleted for good.")) return;
      withBusy(e.target,async()=>{ await photoCall({action:"plan_delete", id:p.id}); toast("Page removed"); bump(-1); drawPlans(pools); });
    };
  });
  const bump=n=>{ if(pool){ pool.pages=Math.max(0,pool.pages+n);
    const o=$("plJob") && $("plJob").querySelector('option[value="'+CSS.escape(pool.id)+'"]');
    if(o) o.textContent=pool.name+(pool.pages?' ('+pool.pages+' page'+(pool.pages===1?'':'s')+')':''); } };
  if($("plAdd")) $("plAdd").onchange=async e=>{
    const files=[...e.target.files]; if(!files.length) return;
    const msg=$("plMsg"); let done=0; const failed=[];
    const say=t=>{ if(msg) msg.innerHTML='<div class="notice">'+esc(t)+'</div>'; };
    for(const f of files){
      try{
        if(f.type==="application/pdf" || /\.pdf$/i.test(f.name)){
          say("Opening "+f.name+"…");
          for await (const pg of pdfPages(f)){
            say("Uploading "+f.name+": page "+pg.page+" of "+pg.pages+"…");
            await photoCall({action:"plan_upload", job_id:jobId, image:pg.image, source_name:f.name+(pg.pages>1?" (page "+pg.page+" of "+pg.pages+")":"")});
            done++;
          }
        } else {
          say("Uploading "+f.name+"…");
          await photoCall({action:"plan_upload", job_id:jobId, image:await planImageFromPhoto(f), source_name:f.name});
          done++;
        }
      }catch(err){ failed.push(f.name+": "+err.message); }
    }
    if(msg) msg.innerHTML="";
    toast(done+" page"+(done===1?"":"s")+" added");
    if(failed.length) alert("Some didn't upload:\n"+failed.join("\n"));
    bump(done); drawPlans(pools);
  };
}

/* ---------- full-screen viewer: next / previous, zoom ---------- */
function openPlanViewer(list,start,name){
  let i=start, zoom=1;
  const s=document.createElement("div"); s.className="scrim pl-viewer";
  s.innerHTML='<div class="pl-bar"><button class="btn sm" data-v="prev" aria-label="Previous page">&lsaquo;</button>'+
    '<span class="pl-count"></span><button class="btn sm" data-v="next" aria-label="Next page">&rsaquo;</button>'+
    '<span class="grow"></span><button class="btn sm" data-v="out" aria-label="Zoom out">&minus;</button>'+
    '<button class="btn sm" data-v="in" aria-label="Zoom in">+</button><button class="btn sm" data-v="close">Close</button></div>'+
    '<div class="pl-scroll"><img alt=""></div>';
  const img=s.querySelector("img"), box=s.querySelector(".pl-scroll");
  const show=()=>{ const p=list[i]; img.src=planUrls[p.photo_path]||""; img.alt=name(p);
    img.style.width=(zoom*100)+"%"; img.style.maxWidth=zoom===1?"100%":"none";
    s.querySelector(".pl-count").textContent=name(p)+" · "+(i+1)+" of "+list.length;
    s.querySelector('[data-v="prev"]').disabled=i===0; s.querySelector('[data-v="next"]').disabled=i===list.length-1; };
  const go=n=>{ if(n>=0 && n<list.length){ i=n; zoom=1; box.scrollTo(0,0); show(); } };
  const setZoom=z=>{ zoom=Math.max(1,Math.min(4,z)); show(); };
  s.querySelector('[data-v="prev"]').onclick=()=>go(i-1);
  s.querySelector('[data-v="next"]').onclick=()=>go(i+1);
  s.querySelector('[data-v="in"]').onclick=()=>setZoom(zoom+1);
  s.querySelector('[data-v="out"]').onclick=()=>setZoom(zoom-1);
  img.onclick=()=>setZoom(zoom===1?2:1);
  const close=()=>{ s.remove(); document.removeEventListener("keydown",key); };
  s.querySelector('[data-v="close"]').onclick=close;
  const key=e=>{ if(e.key==="Escape") close(); else if(e.key==="ArrowLeft") go(i-1); else if(e.key==="ArrowRight") go(i+1); };
  document.addEventListener("keydown",key);
  document.body.appendChild(s); show();
}
