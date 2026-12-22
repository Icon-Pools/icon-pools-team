"use strict";
/* ============================================================================
   Receipts.
   Construction > Receipts: crew, Office Staff, Owners and Admins snap a receipt
   (photo required, note optional). Admin > Receipts (Owners and Admins):
     Tonya       - photo, who uploaded it, note: Delete (for good) or Approve
     Spencer     - report month, date, lines (item, cost, expense category, job,
                   job costing category, Materials/Sub Labor), Split, Approve
     Spreadsheet - rows for the EXPENSE LOG of the expense workbook: copy, mark imported
     Archive     - finished receipts, filtered by job and receipt date range
   Owners/Admins can bulk upload backdated receipts straight to the Spencer step.
   Photos are shrunk in the phone before upload and stored privately through the
   receipt-photo server function (supabase/receipt-photo.ts); sql/11_receipts.sql.
   ========================================================================== */

const RECEIPT_ROLES=["Owner","Administrator","Construction Crew","Office Staff"];
function canUploadReceipts(e){ return !!e && (e.roles||[]).some(r=>RECEIPT_ROLES.indexOf(r)>=0); }
const rcpNo=n=>"R-"+String(n).padStart(4,"0");
const money2=n=>"$"+Number(n||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});

/* ---------- photos ---------- */
// shrink a photo in the phone: longest side 1600px, JPEG, under ~600 KB
async function shrinkPhoto(file){
  const url=URL.createObjectURL(file);
  try{
    const img=await new Promise((ok,bad)=>{ const i=new Image(); i.onload=()=>ok(i); i.onerror=()=>bad(new Error("That file isn't a photo.")); i.src=url; });
    const k=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
    const c=document.createElement("canvas");
    c.width=Math.round(img.naturalWidth*k); c.height=Math.round(img.naturalHeight*k);
    const g=c.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height);
    let q=0.75, data;
    do{ data=c.toDataURL("image/jpeg",q); q-=0.1; }while(data.length*0.75>600000 && q>0.3);
    return data.split(",")[1];
  } finally { URL.revokeObjectURL(url); }
}
async function photoCall(body){
  const h={"Content-Type":"application/json","apikey":CFG.supabaseKey};
  if(/^eyJ/.test(CFG.supabaseKey)) h.Authorization="Bearer "+CFG.supabaseKey;
  let r;
  try{ r=await fetch(CFG.supabaseUrl.replace(/\/+$/,"")+"/functions/v1/receipt-photo",
    {method:"POST", headers:h, body:JSON.stringify(Object.assign({token:App.token},body))}); }
  catch(e){ throw new Error("Can't reach the server. Check your connection and try again."); }
  const d=await r.json().catch(()=>({}));
  if(!r.ok){ if(d.error==="SESSION_EXPIRED") signedOut("You were signed out. Please sign in again."); throw new Error(d.error||("Server error ("+r.status+")")); }
  return d;
}
const photoUrls={};          // path -> short-lived link
async function loadPhotoUrls(paths){
  const need=[...new Set(paths)].filter(p=>p && !photoUrls[p]);
  for(let i=0;i<need.length;i+=100){
    const d=await photoCall({action:"urls", paths:need.slice(i,i+100)});
    Object.assign(photoUrls,d.urls||{});
  }
}
function photoTag(path,cls){
  const u=photoUrls[path];
  return u?'<img class="'+(cls||"rc-photo")+'" src="'+esc(u)+'" alt="Receipt photo" data-full="'+esc(u)+'" loading="lazy">'
          :'<div class="'+(cls||"rc-photo")+' rc-nophoto">Photo unavailable</div>';
}
// tap a photo: full screen; tap again to zoom in
function wirePhotos(host){
  host.querySelectorAll("img[data-full]").forEach(img=>{ img.onclick=()=>{
    const s=document.createElement("div"); s.className="scrim rc-viewer";
    s.innerHTML='<button class="btn sm" aria-label="Close">Close</button><div class="rc-scroll"><img src="'+esc(img.dataset.full)+'" alt="Receipt photo"></div>';
    s.querySelector("button").onclick=()=>s.remove();
    const big=s.querySelector(".rc-scroll img"); big.onclick=()=>big.classList.toggle("zoom");
    document.body.appendChild(s);
  }; });
}

/* ============================================================================
   CONSTRUCTION > RECEIPTS: upload
   ========================================================================== */
async function viewReceiptUpload(){
  setView('<div class="card rc-up">'+
    '<label class="btn primary block rc-take">Take photo of receipt<input type="file" accept="image/*" capture="environment" id="rcCam" hidden></label>'+
    '<label class="btn block rc-pick">Choose a photo<input type="file" accept="image/*" id="rcPick" hidden></label>'+
    '<div id="rcPrev"></div>'+
    '<label class="f">Note (optional)<textarea id="rcNote" rows="2" maxlength="1000" placeholder="e.g. Rock for Updike, paid with company card"></textarea></label>'+
    '<div class="notice warn rc-ask"><b>Are the date, job name, total, and items all easily readable in the photo?</b></div>'+
    '<button class="btn primary block big-btn" id="rcSend" disabled>Submit receipt</button></div>');
  let photo=null;
  const show=async f=>{
    if(!f) return;
    $("rcPrev").innerHTML=loading();
    try{ photo=await shrinkPhoto(f); }
    catch(e){ photo=null; $("rcPrev").innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; $("rcSend").disabled=true; return; }
    $("rcPrev").innerHTML='<img class="rc-preview" src="data:image/jpeg;base64,'+photo+'" alt="Receipt photo"><button class="btn ghost sm" id="rcRedo">Retake</button>';
    $("rcRedo").onclick=()=>{ photo=null; $("rcPrev").innerHTML=""; $("rcSend").disabled=true; };
    $("rcSend").disabled=false;
  };
  $("rcCam").onchange=e=>show(e.target.files[0]);
  $("rcPick").onchange=e=>show(e.target.files[0]);
  $("rcSend").onclick=()=>withBusy($("rcSend"),async()=>{
    if(!photo) return alert("Take or choose a photo first.");
    const d=await photoCall({action:"upload", image:photo, note:$("rcNote").value});
    toast("Receipt "+rcpNo(d.number)+" sent. Thanks!");
    viewReceiptUpload();
  });
}

/* ============================================================================
   ADMIN > RECEIPTS
   ========================================================================== */
App.rcView=App.rcView||"tonya";
async function refreshReceiptCount(){
  if(!isAdmin(App.me)) return;
  try{ const d=await rpc("receipt_list",{p_token:App.token, p_stage:"none"});
       App.receiptCount=d.counts.tonya+d.counts.spencer+(d.counts.dupe||0); }catch(e){}
}
async function viewReceiptsAdmin(){
  setView(adminSwitch()+'<div id="rcSeg"></div><div id="rcBody">'+loading()+'</div>');
  wireAdminSwitch();
  const stage=App.rcView;
  let lists=null, d;
  try{
    if(stage==="archive"){ d=await rpc("receipt_list",{p_token:App.token, p_stage:"none"}); }
    else d=await rpc("receipt_list",{p_token:App.token, p_stage:stage});
    if(stage==="spencer"||stage==="archive") lists=await rpc("receipt_lists",{p_token:App.token});
  }catch(e){ if(e.code!=="expired" && $("rcBody")) $("rcBody").innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  if(App.tab!=="admin" || App.adminView!=="receipts" || !$("rcSeg")) return;
  App.receiptCount=d.counts.tonya+d.counts.spencer+(d.counts.dupe||0);
  const c=d.counts;
  // Duplicates only shows while something is waiting there
  const segs=[["tonya","Tonya",c.tonya],["spencer","Spencer",c.spencer]];
  if(c.dupe || stage==="dupe") segs.push(["dupe","Duplicates",c.dupe]);
  segs.push(["export","Spreadsheet",c.export],["archive","Archive",0]);
  $("rcSeg").innerHTML='<div class="seg rc-seg" role="tablist">'+segs.map(([k,l,n])=>
      '<button role="tab" data-rv="'+k+'" aria-selected="'+(stage===k)+'">'+l+(n?' <span class="badge">'+n+'</span>':'')+'</button>').join("")+'</div>';
  $("rcSeg").querySelectorAll("[data-rv]").forEach(b=>{ b.onclick=()=>{ App.rcView=b.dataset.rv; viewReceiptsAdmin(); }; });
  const seg=document.querySelector('[data-av="receipts"]');
  if(seg) seg.innerHTML='Receipts'+(App.receiptCount?' <span class="badge">'+App.receiptCount+'</span>':'');
  if(stage==="tonya") return drawTonya(d.receipts);
  if(stage==="spencer") return drawSpencer(d.receipts,lists);
  if(stage==="export") return drawExport(d.receipts);
  if(stage==="dupe") return drawDupes(d.receipts);
  return drawArchive(lists);
}

/* ---------- Tonya: photo, who, note: Delete or Approve ---------- */
async function drawTonya(list){
  const host=$("rcBody");
  if(!list.length){ host.innerHTML='<p class="muted">No receipts waiting.</p>'; return; }
  host.innerHTML=loading();
  try{ await loadPhotoUrls(list.map(r=>r.photo_path)); }catch(e){ host.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  host.innerHTML=list.map(r=>'<div class="card rc-card" data-id="'+esc(r.id)+'">'+photoTag(r.photo_path)+
    '<div class="rc-info"><div><b>'+rcpNo(r.number)+'</b> · '+esc(r.uploaded_by)+'</div>'+
    '<div class="muted small">'+esc(tWhen(r.uploaded_at))+'</div>'+
    (r.note?'<div class="cwork">'+esc(r.note)+'</div>':'<div class="muted small" style="margin:6px 0">No note</div>')+
    '<div class="row"><button class="btn danger sm" data-a="del">Delete</button><span class="grow"></span>'+
    '<button class="btn primary" data-a="ok">Approve</button></div></div></div>').join("");
  wirePhotos(host);
  host.querySelectorAll(".rc-card").forEach(card=>{
    const id=card.dataset.id, r=list.find(x=>x.id===id);
    card.querySelector('[data-a="ok"]').onclick=e=>withBusy(e.target,async()=>{
      await rpc("receipt_check",{p_token:App.token, p_id:id}); toast(rcpNo(r.number)+" sent to Spencer"); viewReceiptsAdmin(); });
    card.querySelector('[data-a="del"]').onclick=e=>{
      if(!confirm("Delete "+rcpNo(r.number)+" and its photo for good?")) return;
      withBusy(e.target,async()=>{ await photoCall({action:"delete", id}); toast(rcpNo(r.number)+" deleted"); viewReceiptsAdmin(); });
    };
  });
}

/* ---------- Spencer: fill in, split, approve ---------- */
function monthInput(d){ return d?String(d).slice(0,7):""; }
function thisMonth(){ const n=new Date(); return n.getFullYear()+"-"+String(n.getMonth()+1).padStart(2,"0"); }
async function drawSpencer(list,lists){
  const host=$("rcBody");
  let h='<div class="row" style="margin-bottom:10px"><span class="muted small" style="flex:1">Fill in each receipt, then Approve. '+
    'Split a receipt into lines when it covers more than one category or job.</span>'+
    '<label class="btn sm">Bulk upload backdated<input type="file" accept="image/*" multiple id="rcBulk" hidden></label></div><div id="rcBulkMsg"></div>';
  if(!list.length){ host.innerHTML=h+'<p class="muted">No receipts waiting.</p>'; wireBulk(); return; }
  host.innerHTML=h+loading();
  try{ await loadPhotoUrls(list.map(r=>r.photo_path)); }catch(e){ host.innerHTML=h+'<div class="notice err">'+esc(e.message)+'</div>'; wireBulk(); return; }
  const opts=(arr,cur,blank)=>(blank!==undefined?'<option value="">'+esc(blank)+'</option>':'')+
    arr.map(x=>'<option'+(x===cur?' selected':'')+'>'+esc(x)+'</option>').join("")+
    (cur && arr.indexOf(cur)<0?'<option selected>'+esc(cur)+'</option>':'');
  const cats=lists.expense_categories.filter(x=>!x.retired).map(x=>x.name);
  const lineRow=(l)=>'<div class="rc-line">'+
    '<input class="rc-item" placeholder="Item, e.g. Updike Menards" maxlength="200" value="'+esc(l.item||"")+'">'+
    '<input class="rc-cost" inputmode="decimal" placeholder="Cost" value="'+(l.cost!=null?esc(l.cost):"")+'">'+
    '<select class="rc-cat">'+opts(cats,l.expense_category,"Expense category")+'</select>'+
    '<select class="rc-job">'+opts(lists.jobs,l.job,"No job")+'</select>'+
    '<select class="rc-jc">'+opts(lists.job_categories,l.job_category,"Job costing category")+'</select>'+
    '<select class="rc-type">'+opts(["Materials","Sub Labor"],l.cost_type,"Materials or Sub Labor")+'</select>'+
    '<button class="btn ghost sm rc-rm" aria-label="Remove line">&times;</button></div>';
  h+=list.map(r=>'<div class="card rc-card rc-wide" data-id="'+esc(r.id)+'">'+photoTag(r.photo_path)+
    '<div class="rc-info"><div><b>'+rcpNo(r.number)+'</b> · '+esc(r.uploaded_by)+(r.bulk?' <span class="pill">Bulk upload</span>':'')+'</div>'+
    '<div class="muted small">'+esc(tWhen(r.uploaded_at))+(r.checked_by?' · checked by '+esc(r.checked_by):'')+'</div>'+
    (r.note?'<div class="cwork">'+esc(r.note)+'</div>':'')+
    '<div class="row rc-dates"><label class="f">Report month<input type="month" class="rc-month" value="'+esc(monthInput(r.report_month)||thisMonth())+'"></label>'+
    '<label class="f">Receipt date<input type="date" class="rc-date" value="'+esc(r.receipt_date||"")+'"></label></div>'+
    '<div class="rc-lines">'+(r.lines.length?r.lines:[{}]).map(lineRow).join("")+'</div>'+
    '<div class="row"><button class="btn ghost sm rc-split">+ Split into another line</button><span class="grow"></span>'+
    '<b class="rc-total"></b></div>'+
    '<div class="row" style="justify-content:flex-end;margin-top:8px">'+
      (isOwner(App.me)?'<button class="btn danger sm" data-a="del">Delete</button><span class="grow"></span>':'')+
      '<button class="btn sm" data-a="save">Save</button>'+
    '<button class="btn primary" data-a="ok">Approve</button></div></div></div>').join("");
  host.innerHTML=h;
  wirePhotos(host); wireBulk();
  host.querySelectorAll(".rc-card").forEach(card=>{
    const id=card.dataset.id, r=list.find(x=>x.id===id);
    const total=()=>{ const t=[...card.querySelectorAll(".rc-cost")].reduce((s,i)=>s+(parseFloat(i.value)||0),0);
      card.querySelector(".rc-total").textContent="Total "+money2(t); };
    const wireLine=line=>{
      const job=line.querySelector(".rc-job"), jc=line.querySelector(".rc-jc"), ty=line.querySelector(".rc-type");
      const sync=()=>{ jc.disabled=ty.disabled=!job.value; if(!job.value){ jc.value=""; ty.value=""; } else if(!ty.value) ty.value="Materials"; };
      job.onchange=sync; sync();
      line.querySelector(".rc-cost").oninput=total;
      line.querySelector(".rc-rm").onclick=()=>{ if(card.querySelectorAll(".rc-line").length>1){ line.remove(); total(); } };
    };
    card.querySelectorAll(".rc-line").forEach(wireLine); total();
    card.querySelector(".rc-split").onclick=()=>{
      const t=document.createElement("div"); t.innerHTML=lineRow({}); const line=t.firstChild;
      card.querySelector(".rc-lines").appendChild(line); wireLine(line); line.querySelector(".rc-item").focus();
    };
    const gather=()=>({p_token:App.token, p_id:id,
      p_report_month:(card.querySelector(".rc-month").value||"")?card.querySelector(".rc-month").value+"-01":null,
      p_receipt_date:card.querySelector(".rc-date").value||null,
      p_lines:[...card.querySelectorAll(".rc-line")].map(l=>({item:l.querySelector(".rc-item").value,
        cost:l.querySelector(".rc-cost").value.replace(/[$,\s]/g,""), expense_category:l.querySelector(".rc-cat").value,
        job:l.querySelector(".rc-job").value, job_category:l.querySelector(".rc-jc").value, cost_type:l.querySelector(".rc-type").value}))});
    card.querySelector('[data-a="save"]').onclick=e=>withBusy(e.target,async()=>{ await rpc("receipt_save",gather()); toast("Saved"); });
    const del=card.querySelector('[data-a="del"]');   // Owners only
    if(del) del.onclick=()=>ownerDeleteReceipt(r,del);
    card.querySelector('[data-a="ok"]').onclick=e=>withBusy(e.target,async()=>{
      await rpc("receipt_save",gather());
      const res=await rpc("receipt_approve",{p_token:App.token, p_id:id});
      if(res.duplicate){
        toast(rcpNo(r.number)+" has the same total and date as "+res.matches.map(rcpNo).join(", ")+". Sent to Duplicates to compare.");
        App.rcView="dupe";
      } else toast(rcpNo(r.number)+" approved");
      viewReceiptsAdmin(); });
  });
}
function wireBulk(){
  const inp=$("rcBulk"); if(!inp) return;
  inp.onchange=async()=>{
    const files=[...inp.files]; if(!files.length) return;
    const msg=$("rcBulkMsg"); let done=0, failed=[];
    for(const f of files){
      msg.innerHTML='<div class="notice">Uploading '+(done+failed.length+1)+' of '+files.length+'…</div>';
      try{ await photoCall({action:"upload", image:await shrinkPhoto(f), note:"Backdated (bulk upload)", bulk:true}); done++; }
      catch(e){ failed.push(f.name+": "+e.message); }
    }
    toast(done+" receipt"+(done===1?"":"s")+" uploaded");
    if(failed.length) alert("Some didn't upload:\n"+failed.join("\n"));
    viewReceiptsAdmin();
  };
}

/* ---------- Spreadsheet: rows for the expense workbook's EXPENSE LOG ---------- */
function mdy(iso){ if(!iso) return ""; const [y,m,d]=String(iso).slice(0,10).split("-"); return (+m)+"/"+(+d)+"/"+y; }
function drawExport(list){
  const host=$("rcBody");
  if(!list.length){ host.innerHTML='<p class="muted">Nothing new to add to the expense workbook.</p>'; return; }
  // the EXPENSE LOG's columns, in order: Report month, Date, Job, Expense category, Detail, Item, Cost,
  // Job costing category, Materials or Sub Labor, Job costed, Notes, Receipt #, Source
  const rows=[];
  list.forEach(r=>r.lines.forEach(l=>rows.push([mdy(r.report_month),mdy(r.receipt_date),l.job||"",l.expense_category||"","",
    l.item||"",Number(l.cost).toFixed(2),l.job_category||"",l.cost_type||"","",r.note||"",rcpNo(r.number),"App"])));
  const tsv=rows.map(x=>x.map(v=>String(v).replace(/[\t\r\n]+/g," ")).join("\t")).join("\r\n");
  host.innerHTML='<div class="card"><h3>Rows for the EXPENSE LOG</h3>'+
    '<p class="muted small" style="margin:0 0 10px">'+list.length+' receipt'+(list.length===1?'':'s')+', '+rows.length+' row'+(rows.length===1?'':'s')+
    '. In the expense workbook, open EXPENSE LOG, click the first empty cell in column A, and paste (Ctrl + V).</p>'+
    '<div class="tw-scroll"><table class="tbl"><thead><tr><th>Month</th><th>Date</th><th>Job</th><th>Category</th><th>Item</th><th class="n">Cost</th><th>Job costing</th><th>Receipt</th></tr></thead><tbody>'+
    rows.map(x=>'<tr><td>'+esc(x[0])+'</td><td>'+esc(x[1])+'</td><td>'+esc(x[2])+'</td><td>'+esc(x[3])+'</td><td>'+esc(x[5])+
      '</td><td class="n">'+money2(x[6])+'</td><td class="muted small">'+esc([x[7],x[8]].filter(Boolean).join(" · "))+'</td><td>'+esc(x[11])+'</td></tr>').join("")+
    '</tbody></table></div><div class="row" style="margin-top:12px"><button class="btn primary" id="rcCopy">Copy rows</button>'+
    '<span class="grow"></span><button class="btn" id="rcDone">Mark as imported</button></div></div>';
  $("rcCopy").onclick=async()=>{
    try{ await navigator.clipboard.writeText(tsv); toast("Copied "+rows.length+" row"+(rows.length===1?"":"s")+". Paste into EXPENSE LOG."); }
    catch(e){ alert("Couldn't copy here. Try again from a computer."); }
  };
  $("rcDone").onclick=e=>{
    if(!confirm("Mark these "+list.length+" receipts as added to the expense workbook? They'll leave this list but stay in the Archive.")) return;
    withBusy(e.target,async()=>{ await rpc("receipt_mark_exported",{p_token:App.token, p_ids:list.map(r=>r.id), p_exported:true});
      toast("Marked as imported"); viewReceiptsAdmin(); });
  };
}

/* ---------- Archive: by job and receipt date range ---------- */
App.rcFilter=App.rcFilter||{job:"",from:"",to:""};
function drawArchive(lists){
  const host=$("rcBody"), f=App.rcFilter;
  host.innerHTML='<div class="card rc-filter"><div class="row">'+
    '<label class="f">Job<select id="afJob"><option value="">All jobs</option><option'+(f.job==="(No job)"?' selected':'')+'>(No job)</option>'+
      lists.jobs.map(j=>'<option'+(j===f.job?' selected':'')+'>'+esc(j)+'</option>').join("")+'</select></label>'+
    '<label class="f">From<input type="date" id="afFrom" value="'+esc(f.from)+'"></label>'+
    '<label class="f">To<input type="date" id="afTo" value="'+esc(f.to)+'"></label></div>'+
    '<div class="row"><button class="btn primary sm" id="afGo">Show receipts</button><button class="btn ghost sm" id="afClear">Clear</button></div></div>'+
    '<div id="afRes">'+loading()+'</div>';
  const run=async()=>{
    Object.assign(f,{job:$("afJob").value, from:$("afFrom").value, to:$("afTo").value});
    const res=$("afRes"); res.innerHTML=loading();
    let list;
    try{ list=await rpc("receipt_archive",{p_token:App.token, p_job:f.job||null, p_from:f.from||null, p_to:f.to||null});
         await loadPhotoUrls(list.map(r=>r.photo_path)); }
    catch(e){ res.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
    if(!$("afRes")) return;
    const total=list.reduce((s,r)=>s+r.lines.filter(l=>!f.job||(f.job==="(No job)"?!l.job:l.job===f.job)).reduce((t,l)=>t+Number(l.cost||0),0),0);
    res.innerHTML='<p class="muted small" style="margin:4px 0 10px">'+list.length+' receipt'+(list.length===1?'':'s')+
      (f.job?' · '+esc(f.job)+' total '+money2(total):' · total '+money2(total))+(list.length>=300?' (showing the latest 300)':'')+'</p>'+
      (list.length?list.map(r=>'<div class="card rc-card rc-arch" data-id="'+esc(r.id)+'">'+photoTag(r.photo_path,"rc-thumb")+
        '<div class="rc-info"><div class="row"><b>'+rcpNo(r.number)+'</b><span class="muted small">'+esc(mdy(r.receipt_date))+
          ' · report month '+esc(String(r.report_month||"").slice(0,7))+'</span><span class="grow"></span><b>'+money2(r.total)+'</b></div>'+
        r.lines.map(l=>'<div class="small">'+esc(l.item||"")+' · '+esc(l.expense_category||"")+(l.job?' · <b>'+esc(l.job)+'</b> ('+esc(l.job_category||"")+', '+esc(l.cost_type||"")+')':'')+
          ' · '+money2(l.cost)+'</div>').join("")+
        '<div class="muted small">Uploaded by '+esc(r.uploaded_by)+(r.approved_by?' · approved by '+esc(r.approved_by):'')+
          (r.exported_at?' · in the workbook':' · <b>not yet in the workbook</b>')+'</div>'+
        (r.note?'<div class="muted small">Note: '+esc(r.note)+'</div>':'')+
        (isOwner(App.me)?'<button class="btn ghost sm rc-del" data-a="del">Delete</button>':'')+'</div></div>').join("")
       :'<p class="muted">No receipts match.</p>');
    wirePhotos(res);
    res.querySelectorAll(".rc-arch [data-a=\"del\"]").forEach(b=>{   // Owners only
      const r=list.find(x=>x.id===b.closest(".rc-arch").dataset.id);
      b.onclick=()=>ownerDeleteReceipt(r,b,run);
    });
  };
  $("afGo").onclick=run;
  $("afClear").onclick=()=>{ App.rcFilter={job:"",from:"",to:""}; drawArchive(lists); };
  run();
}

/* ---------- Admin > Lists: the owner's expense categories ---------- */
async function expenseCategoriesCard(host){
  let L;
  try{ L=await rpc("receipt_lists",{p_token:App.token}); }catch(e){ return; }
  const draw=L=>{
    const cats=L.expense_categories.filter(c=>App.showRetired||!c.retired);
    host.innerHTML='<div class="card"><div class="row" style="margin-bottom:6px"><h3 style="flex:1;margin:0">Expense categories</h3>'+
      '<button class="btn primary sm" id="ecAdd">+ Add category</button></div>'+
      '<p class="muted small" style="margin:0 0 8px">The owner\'s expense tracking categories, used on receipts. Keep them matching the expense workbook.</p>'+
      '<table class="tbl ltbl"><tbody>'+cats.map((c,i)=>'<tr data-c="'+esc(c.id)+'" class="'+(c.retired?'retired':'')+'"><td>'+esc(c.name)+
        (c.retired?' <span class="pill">Retired</span>':'')+'</td><td class="acts">'+
        '<button class="btn ghost sm" data-mv="-1" '+(i===0?'disabled':'')+' aria-label="Move up">&uarr;</button>'+
        '<button class="btn ghost sm" data-mv="1" '+(i===cats.length-1?'disabled':'')+' aria-label="Move down">&darr;</button>'+
        '<button class="btn ghost sm" data-ed>Edit</button></td></tr>').join("")+'</tbody></table></div>';
    $("ecAdd").onclick=()=>edit(null);
    host.querySelectorAll("tr[data-c]").forEach(tr=>{
      const c=L.expense_categories.find(x=>x.id===tr.dataset.c);
      tr.querySelector("[data-ed]").onclick=()=>edit(c);
      tr.querySelectorAll("[data-mv]").forEach(b=>b.onclick=()=>withBusy(b,async()=>{
        draw(await rpc("expense_category_move",{p_token:App.token, p_id:c.id, p_dir:+b.dataset.mv})); }));
    });
  };
  const edit=c=>{
    openSheet(c?"Edit category":"Add category",
      '<label class="f">Category name (as in the expense workbook)<input id="ecName" maxlength="60" value="'+esc(c?c.name:"")+'"></label>'+
      (c?'<p class="muted small" style="margin:0 0 12px">Renaming also renames it on receipts that already use it.</p>':'')+
      '<div class="row" style="justify-content:space-between">'+
        (c?'<button class="btn '+(c.retired?'':'danger')+'" id="ecRet">'+(c.retired?'Bring back':'Retire')+'</button>':'<span></span>')+
        '<button class="btn primary" id="ecSave">'+(c?'Save':'Add category')+'</button></div>');
    const save=ret=>withBusy($("ecSave"),async()=>{
      const L2=await rpc("expense_category_save",{p_token:App.token, p_id:c?c.id:null, p_name:$("ecName").value, p_retired:ret});
      closeSheet(); toast("Saved"); draw(L2); });
    $("ecSave").onclick=()=>save(c?c.retired:false);
    if($("ecRet")) $("ecRet").onclick=()=>save(!c.retired);
  };
  draw(L);
}

/* ---------- Duplicates: same total and receipt date as another receipt ---------- */
function rcDetails(r){
  return '<div><b>'+rcpNo(r.number)+'</b> · '+esc(mdy(r.receipt_date))+' · <b>'+money2(r.total)+'</b></div>'+
    r.lines.map(l=>'<div class="small">'+esc(l.item||"")+' · '+esc(l.expense_category||"")+(l.job?' · '+esc(l.job):'')+' · '+money2(l.cost)+'</div>').join("")+
    '<div class="muted small">Uploaded by '+esc(r.uploaded_by)+' '+esc(tWhen(r.uploaded_at))+(r.approved_by?' · approved by '+esc(r.approved_by):'')+'</div>'+
    (r.note?'<div class="muted small">Note: '+esc(r.note)+'</div>':'');
}
async function drawDupes(list){
  const host=$("rcBody");
  if(!list.length){ host.innerHTML='<p class="muted">No possible duplicates.</p>'; return; }
  host.innerHTML=loading();
  try{ await loadPhotoUrls(list.flatMap(r=>[r.photo_path].concat((r.matches||[]).map(m=>m.photo_path)))); }
  catch(e){ host.innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  host.innerHTML='<p class="muted small" style="margin:0 0 10px">These have the same total and receipt date as a receipt already approved. '+
    'Compare the photos: keep both if they are different purchases, or delete the new one if it was sent twice.</p>'+
    list.map(r=>'<div class="card rc-dupe" data-id="'+esc(r.id)+'"><div class="rc-cmp">'+
      '<div class="rc-side"><div class="rc-tag">Just approved</div>'+photoTag(r.photo_path)+rcDetails(r)+'</div>'+
      (r.matches||[]).map(m=>'<div class="rc-side"><div class="rc-tag other">Already approved'+(m.exported_at?' · in the workbook':'')+'</div>'+
        photoTag(m.photo_path)+rcDetails(m)+'</div>').join("")+
    '</div><div class="row" style="margin-top:10px"><button class="btn danger" data-a="del">Duplicate, delete '+rcpNo(r.number)+'</button>'+
      '<span class="grow"></span><button class="btn primary" data-a="keep">Not a duplicate, keep both</button></div></div>').join("");
  wirePhotos(host);
  host.querySelectorAll(".rc-dupe").forEach(card=>{
    const id=card.dataset.id, r=list.find(x=>x.id===id);
    card.querySelector('[data-a="keep"]').onclick=e=>withBusy(e.target,async()=>{
      await rpc("receipt_not_duplicate",{p_token:App.token, p_id:id}); toast(rcpNo(r.number)+" kept. It's in the spreadsheet rows."); viewReceiptsAdmin(); });
    card.querySelector('[data-a="del"]').onclick=e=>{
      if(!confirm("Delete "+rcpNo(r.number)+" and its photo for good? The receipt it matches stays.")) return;
      withBusy(e.target,async()=>{ await photoCall({action:"delete", id}); toast(rcpNo(r.number)+" deleted"); viewReceiptsAdmin(); });
    };
  });
}

/* Owners only: delete a receipt from the Spencer step or the Archive, for good */
function ownerDeleteReceipt(r,btn,after){
  const warn=r.exported_at?"\n\nIt's already in the expense workbook: remove its row there too.":"";
  if(!confirm("Delete "+rcpNo(r.number)+" and its photo for good?"+warn)) return;
  withBusy(btn,async()=>{ await photoCall({action:"delete", id:r.id}); toast(rcpNo(r.number)+" deleted");
    if(after) after(); else viewReceiptsAdmin(); });
}
