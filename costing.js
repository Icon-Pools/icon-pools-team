"use strict";
/* ============================================================================
   Hours > Print sheet, and Hours > Import to job costing (Owners only).
   The import turns a week of check-ins into rows for the ENTRY LOG tab of the
   "Icon Pools Hours Tracking and Job Costing" workbook: Week, Job, Task, Hours.
   Each check-in (one person, one day, one pool) gets a task; matching Job + Task
   lines are then added together across the crew, with Employee left blank.
   Uses sql/09_job_costing.sql. Loaded after construction.js and uses its helpers.
   ========================================================================== */

// The workbook's task and job lists live in Admin > Job costing lists (sql/10_hours_todo_costing.sql).
const MONTH_FULL=["January","February","March","April","May","June","July","August","September","October","November","December"];
// the workbook's week label for the week starting this Monday, e.g. "November 30-December 4"
function costWeekLabel(mon){
  const fri=new Date(mon); fri.setDate(mon.getDate()+4);
  return MONTH_FULL[mon.getMonth()]+" "+mon.getDate()+"-"+
    (fri.getMonth()===mon.getMonth()?"":MONTH_FULL[fri.getMonth()]+" ")+fri.getDate();
}
// active tasks for a pool type ("Poly"/"Gunite"; null = all); a retired task already picked stays listed
function costTasksFor(lists,poolType,current){
  const out=lists.tasks.filter(x=>!x.retired && (!poolType || x.applies_to==="Both" || x.applies_to===poolType)).map(x=>x.name);
  if(current && out.indexOf(current)<0) out.push(current);
  return out;
}
// the workbook job for an app pool: the one linked to it, else an active one with the same name
function costJobFor(lists,poolId,poolName){
  return lists.jobs.find(j=>j.app_job_id===poolId) ||
    lists.jobs.find(j=>!j.retired && !j.app_job_id && j.name.trim().toLowerCase()===String(poolName||"").trim().toLowerCase()) || null;
}
const round2=n=>Math.round(n*100)/100;

/* ---------- Print sheet: the week as worked, for review ---------- */
function printHours(entries,from){
  const ents=entries.filter(t=>!t.voided);
  const days=[]; for(let i=0;i<7;i++){ const d=new Date(from); d.setDate(from.getDate()+i); days.push(d); }
  const used=days.filter((d,i)=>i<5 || ents.some(t=>new Date(t.check_in).toDateString()===d.toDateString()));
  const people=[...new Set(ents.map(t=>t.employee))].sort();
  const cell=(p,d)=>ents.filter(t=>t.employee===p && new Date(t.check_in).toDateString()===d.toDateString());
  const hrs=t=>hoursBetween(t.check_in,t.check_out);
  let rows=people.map(p=>{
    let tot=0;
    const tds=used.map(d=>{ const list=cell(p,d); return '<td>'+list.map(t=>{ tot+=hrs(t);
      return '<div class="e"><b>'+esc(t.job)+'</b><span>'+esc(tClock(t.check_in))+' – '+(t.check_out?esc(tClock(t.check_out)):'still in')+
        ' · '+decH(hrs(t))+' h</span>'+(t.work?'<i>'+esc(t.work)+'</i>':'')+'</div>'; }).join("")+'</td>'; }).join("");
    return '<tr><th>'+esc(p)+'</th>'+tds+'<td class="n">'+decH(tot)+'</td></tr>';
  }).join("");
  const dayTot=used.map(d=>'<td class="n">'+decH(ents.filter(t=>new Date(t.check_in).toDateString()===d.toDateString()).reduce((s,t)=>s+hrs(t),0))+'</td>').join("");
  const all=ents.reduce((s,t)=>s+hrs(t),0);
  const html='<!doctype html><html><head><meta charset="utf-8"><title>Crew hours '+esc(costWeekLabel(from))+'</title><style>'+
    '@page{size:landscape;margin:.4in} body{font:11px/1.35 Arial,sans-serif;color:#000;margin:0}'+
    'h1{font-size:17px;margin:0 0 8px} table{width:100%;border-collapse:collapse;table-layout:fixed}'+
    'th,td{border:1px solid #888;padding:4px 5px;vertical-align:top;text-align:left} thead th{background:#eee}'+
    'tbody th{width:90px} .n{text-align:right;width:50px;font-weight:bold} .e{margin-bottom:5px}'+
    '.e b{display:block} .e span{display:block} .e i{display:block;color:#333;font-size:10px}'+
    '</style></head><body><h1>Icon Pools crew hours · '+esc(costWeekLabel(from))+'</h1><table><thead><tr><th>Crew</th>'+
    used.map(d=>'<th>'+DAYS[d.getDay()]+' '+(d.getMonth()+1)+'/'+d.getDate()+'</th>').join("")+'<th class="n">Total</th></tr></thead><tbody>'+
    (rows||'<tr><td colspan="'+(used.length+2)+'">No check-ins this week.</td></tr>')+
    '<tr><th>Day total</th>'+dayTot+'<td class="n">'+decH(all)+'</td></tr></tbody></table></body></html>';
  const f=document.createElement("iframe"); f.style.cssText="position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  setTimeout(()=>{ f.contentWindow.focus(); f.contentWindow.print(); setTimeout(()=>f.remove(),60000); },250);
}

/* ---------- Import to job costing (Owners only) ---------- */
async function viewCosting(){
  // the workbook week is Mon-Fri; Saturday counts with it, and Sunday counts with the NEXT week,
  // so this import covers the Sunday before Monday through Saturday
  const mon=new Date(App.hoursFrom);
  const from=new Date(mon); from.setDate(mon.getDate()-1);
  const to=new Date(mon); to.setDate(mon.getDate()+6);
  const sat=new Date(mon); sat.setDate(mon.getDate()+5);
  const week=costWeekLabel(mon);
  const p=n=>String(n).padStart(2,"0");
  const weekKey=mon.getFullYear()+"-"+p(mon.getMonth()+1)+"-"+p(mon.getDate());
  setView('<button class="btn ghost sm" id="cBack">&lsaquo; Hours</button>'+
    '<h2 style="margin-top:6px">Import to job costing</h2>'+
    '<div class="row" style="margin-bottom:4px"><b style="font-size:17px">'+esc(week)+'</b><span id="cStatus"></span></div>'+
    '<p class="muted small" style="margin:0 0 12px">Includes Sunday '+(from.getMonth()+1)+'/'+from.getDate()+' through Saturday '+
      (sat.getMonth()+1)+'/'+sat.getDate()+'. Sunday hours count with the next week.</p>'+
    '<div id="cost">'+loading()+'</div>');
  $("cBack").onclick=viewHours;
  let data, lists;
  try{ [data,lists]=await Promise.all([
    rpc("cost_week",{p_token:App.token, p_from:from.toISOString(), p_to:to.toISOString(), p_week:weekKey}),
    rpc("cost_lists",{p_token:App.token})]); }
  catch(e){ if(e.code!=="expired" && $("cost")) $("cost").innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  if(!stillOn("hours") || !$("cost")) return;
  const ents=data.entries;
  ents.forEach(t=>{ const j=costJobFor(lists,t.job_id,t.job); t.wbJob=j?j.name:null; t.wbType=j?j.pool_type:
    (t.job_type==="vinyl"?"Poly":t.job_type==="gunite"?"Gunite":null); });
  const open=ents.filter(t=>!t.check_out), done=ents.filter(t=>t.check_out);
  const unlinked=[...new Set(done.filter(t=>!t.wbJob).map(t=>t.job))];
  const draw=()=>{
    $("cStatus").innerHTML=data.imported_at?'<span class="pill ok">Imported '+esc(tWhen(data.imported_at))+' by '+esc(data.imported_by||"")+'</span>':'<span class="pill">Not imported yet</span>';
    let h='';
    if(open.length) h+='<div class="notice warn">'+open.length+' check-in'+(open.length===1?' is':'s are')+' still open ('+
      open.map(t=>esc(t.employee+" at "+t.job)).join(", ")+'). Check '+(open.length===1?'it':'them')+' out in Hours first; '+
      (open.length===1?'it isn\'t':'they aren\'t')+' included below.</div>';
    if(unlinked.length) h+='<div class="notice warn">No workbook job is linked to '+unlinked.map(esc).join(", ")+
      '. Link '+(unlinked.length===1?'it':'them')+' in Admin &gt; Job costing lists; until then '+(unlinked.length===1?'its':'their')+
      ' check-ins aren\'t in the rows below.</div>';
    if(!done.length){ $("cost").innerHTML=h+'<p class="muted">No finished check-ins this week.</p>'; return; }
    const left=done.filter(t=>!t.task).length;
    h+='<p class="muted small" style="margin:0 0 10px">Pick the task for each check-in. <b>'+(done.length-left)+' of '+done.length+'</b> picked.</p>';
    // by day, then pool
    let day="";
    done.forEach(t=>{
      const d=tDay(t.check_in);
      if(d!==day){ if(day) h+='</div>'; day=d; h+='<h3 class="cday">'+esc(d)+'</h3><div class="card clist">'; }
      h+='<div class="crow'+(t.task?'':' todo')+'" data-id="'+esc(t.id)+'">'+
        '<div class="chead"><b>'+esc(t.employee)+'</b> · '+esc(t.job)+
          (t.wbJob && t.wbJob!==t.job?'<span class="muted small"> (workbook: '+esc(t.wbJob)+')</span>':'')+
          '<span class="muted small"> '+esc(tClock(t.check_in))+' – '+esc(tClock(t.check_out))+'</span>'+
          '<span class="chrs">'+decH(hoursBetween(t.check_in,t.check_out))+' h</span></div>'+
        (t.work?'<div class="cwork">'+esc(t.work)+'</div>':'<div class="cwork none">No description entered</div>')+
        '<select class="pick ctask" aria-label="Task"><option value="">Pick a task…</option>'+
          costTasksFor(lists,t.wbType,t.task).map(x=>'<option'+(x===t.task?' selected':'')+'>'+esc(x)+
            (lists.tasks.some(y=>y.name===x && y.retired)?' (retired)':'')+'</option>').join("")+'</select>'+
        '<span class="csame"></span></div>';
    });
    if(day) h+='</div>';
    // the rows for ENTRY LOG: matching Job + Task added together, Employee left blank
    const sum={};
    done.filter(t=>t.task && t.wbJob).forEach(t=>{ const k=t.wbJob+"\u0001"+t.task; sum[k]=(sum[k]||0)+hoursBetween(t.check_in,t.check_out); });
    const order=lists.tasks.map(x=>x.name);
    const rows=Object.keys(sum).map(k=>{ const [job,task]=k.split("\u0001"); return [week,job,task,round2(sum[k])]; })
      .sort((a,b)=>a[1].localeCompare(b[1])||order.indexOf(a[2])-order.indexOf(b[2]));
    h+='<div class="card"><h3>Rows for the ENTRY LOG</h3>';
    if(left) h+='<div class="notice warn" style="margin-bottom:10px">'+left+' check-in'+(left===1?' has':'s have')+' no task yet and '+(left===1?'isn\'t':'aren\'t')+' in these rows.</div>';
    if(!rows.length) h+='<p class="muted" style="margin:0">Pick tasks above and the rows appear here.</p>';
    else{
      h+='<table class="tbl"><thead><tr><th>Week</th><th>Job</th><th>Task</th><th class="n">Hours</th></tr></thead><tbody>'+
        rows.map(r=>'<tr><td>'+esc(r[0])+'</td><td>'+esc(r[1])+'</td><td>'+esc(r[2])+'</td><td class="n">'+r[3]+'</td></tr>').join("")+
        '</tbody></table>'+
        '<div class="row" style="margin-top:12px"><button class="btn primary" id="cCopy">Copy rows</button>'+
        '<button class="btn" id="cCsv">Download .csv</button><span class="grow"></span>'+
        '<button class="btn '+(data.imported_at?'ghost':'')+'" id="cMark">'+(data.imported_at?'Undo "imported"':'Mark week as imported')+'</button></div>'+
        '<p class="muted small" style="margin:10px 0 0">In the workbook, open <b>ENTRY LOG</b>, press Ctrl + down arrow, '+
        'click the empty cell in column A just below, and paste (Ctrl + V). Job names must match the LISTS tab.</p>';
    }
    h+='</div>';
    $("cost").innerHTML=h;
    // picking a task saves it right away
    $("cost").querySelectorAll(".crow").forEach(row=>{
      const t=done.find(x=>x.id===row.dataset.id), sel=row.querySelector("select");
      sel.onchange=async()=>{
        const v=sel.value||null; sel.disabled=true;
        try{ await rpc("cost_set",{p_token:App.token, p_id:t.id, p_task:v}); t.task=v; }
        catch(e){ failMsg(e); sel.value=t.task||""; sel.disabled=false; return; }
        // offer the same task for the rest of the crew at that pool that day
        const sibs=done.filter(x=>x!==t && !x.task && x.job_id===t.job_id && tDay(x.check_in)===tDay(t.check_in));
        draw();
        if(v && sibs.length){
          const slot=$("cost").querySelector('.crow[data-id="'+t.id+'"] .csame');
          if(slot){ slot.innerHTML='<button class="btn ghost sm">Use '+esc(v)+' for the other '+sibs.length+' at '+esc(t.job)+' that day</button>';
            slot.firstChild.onclick=async()=>{ slot.firstChild.disabled=true;
              for(const x of sibs){ try{ await rpc("cost_set",{p_token:App.token, p_id:x.id, p_task:v}); x.task=v; }catch(e){ failMsg(e); break; } }
              draw(); }; }
        }
      };
    });
    const tsv=rows.map(r=>r.join("\t")).join("\r\n");
    if($("cCopy")) $("cCopy").onclick=async()=>{
      try{ await navigator.clipboard.writeText(tsv); toast("Copied "+rows.length+" row"+(rows.length===1?"":"s")+". Paste into ENTRY LOG."); }
      catch(e){ alert("Couldn't copy here. Use Download .csv instead."); }
    };
    if($("cCsv")) $("cCsv").onclick=()=>{
      const q=v=>{ v=String(v); return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; };
      const csv="﻿"+["Week,Job,Task,Hours"].concat(rows.map(r=>r.map(q).join(","))).join("\r\n");
      const url=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));
      const a=document.createElement("a"); a.href=url; a.download="job-costing-"+weekKey+".csv";
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),5000);
    };
    if($("cMark")) $("cMark").onclick=()=>withBusy($("cMark"),async()=>{
      const on=!data.imported_at;
      if(on && left && !confirm(left+" check-in"+(left===1?" has":"s have")+" no task and won't be in the workbook. Mark the week as imported anyway?")) return;
      await rpc("cost_mark",{p_token:App.token, p_week:weekKey, p_imported:on});
      data.imported_at=on?new Date().toISOString():null; data.imported_by=on?App.me.name:null;
      toast(on?"Week marked as imported":"Marked as not imported"); draw();
    });
  };
  draw();
}

/* ---------- Admin > Job costing lists (Owners and Administrators) ----------
   The workbook's TASK LIST and job names, so they can be kept matching the LISTS
   tab without a code change. Retired items leave the dropdowns but stay on
   check-ins that already used them. Each job can be linked to a pool in the app. */
async function viewCostLists(){
  setView(adminSwitch()+'<div id="ecHost"></div><div id="cl">'+loading()+'</div>');
  if(typeof expenseCategoriesCard==="function") expenseCategoriesCard($("ecHost"));   // receipts.js
  wireAdminSwitch();
  let L;
  try{ L=await rpc("cost_lists",{p_token:App.token}); }
  catch(e){ if(e.code!=="expired" && $("cl")) $("cl").innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  drawCostLists(L);
}
function drawCostLists(L){
  const host=$("cl"); if(!host) return;
  const pool=id=>L.pools.find(p=>p.id===id);
  const moveBtns=(kind,i,n)=>'<button class="btn ghost sm" data-mv="-1" '+(i===0?'disabled':'')+' aria-label="Move up">&uarr;</button>'+
    '<button class="btn ghost sm" data-mv="1" '+(i===n-1?'disabled':'')+' aria-label="Move down">&darr;</button>';
  const showRet=!!App.showRetired;
  const tasks=L.tasks.filter(t=>showRet||!t.retired), jobs=L.jobs.filter(j=>showRet||!j.retired);
  const nRet=L.tasks.filter(t=>t.retired).length+L.jobs.filter(j=>j.retired).length;
  let h='<p class="sub">Keep these matching the LISTS tab of the Hours Tracking and Job Costing workbook. '+
    'Retired items leave the dropdowns but stay on check-ins that already used them.</p>';
  if(nRet) h+='<label class="row small" style="margin-bottom:10px"><input type="checkbox" id="clRet"'+(showRet?' checked':'')+'> Show retired ('+nRet+')</label>';
  h+='<div class="card"><div class="row" style="margin-bottom:6px"><h3 style="flex:1;margin:0">Tasks</h3>'+
     '<button class="btn primary sm" id="clAddT">+ Add task</button></div>'+
     '<table class="tbl ltbl"><thead><tr><th>Task</th><th>For</th><th></th></tr></thead><tbody>'+
     tasks.map((t,i)=>'<tr data-t="'+esc(t.id)+'" class="'+(t.retired?'retired':'')+'"><td>'+esc(t.name)+(t.retired?' <span class="pill">Retired</span>':'')+'</td>'+
       '<td>'+esc(t.applies_to)+'</td><td class="acts">'+moveBtns("task",i,tasks.length)+
       '<button class="btn ghost sm" data-ed>Edit</button></td></tr>').join("")+
     '</tbody></table></div>';
  h+='<div class="card"><div class="row" style="margin-bottom:6px"><h3 style="flex:1;margin:0">Jobs</h3>'+
     '<button class="btn primary sm" id="clAddJ">+ Add job</button></div>'+
     '<table class="tbl ltbl"><thead><tr><th>Workbook job</th><th>Type</th><th>Pool in the app</th><th></th></tr></thead><tbody>'+
     jobs.map((j,i)=>{ const p=pool(j.app_job_id);
       return '<tr data-j="'+esc(j.id)+'" class="'+(j.retired?'retired':'')+'"><td>'+esc(j.name)+(j.retired?' <span class="pill">Retired</span>':'')+'</td>'+
         '<td>'+esc(j.pool_type)+'</td><td>'+(p?esc(p.name):'<span class="muted">Not linked</span>')+'</td>'+
         '<td class="acts">'+moveBtns("job",i,jobs.length)+'<button class="btn ghost sm" data-ed>Edit</button></td></tr>'; }).join("")+
     '</tbody></table></div>';
  host.innerHTML=h;
  const done=L2=>{ drawCostLists(L2); };
  if($("clRet")) $("clRet").onchange=e=>{ App.showRetired=e.target.checked; drawCostLists(L); };
  $("clAddT").onclick=()=>editCostTask(null,L,done);
  $("clAddJ").onclick=()=>editCostJob(null,L,done);
  host.querySelectorAll("tr[data-t]").forEach(tr=>{
    const t=L.tasks.find(x=>x.id===tr.dataset.t);
    tr.querySelector("[data-ed]").onclick=()=>editCostTask(t,L,done);
    tr.querySelectorAll("[data-mv]").forEach(b=>b.onclick=()=>withBusy(b,async()=>{
      // move past any hidden retired neighbours too
      const vis=tasks.map(x=>x.id), i=vis.indexOf(t.id), j=i+(+b.dataset.mv), target=vis[j];
      let L2=L; const steps=Math.abs(L.tasks.findIndex(x=>x.id===target)-L.tasks.findIndex(x=>x.id===t.id));
      for(let k=0;k<steps;k++) L2=await rpc("cost_list_move",{p_token:App.token,p_kind:"task",p_id:t.id,p_dir:+b.dataset.mv});
      done(L2); }));
  });
  host.querySelectorAll("tr[data-j]").forEach(tr=>{
    const jb=L.jobs.find(x=>x.id===tr.dataset.j);
    tr.querySelector("[data-ed]").onclick=()=>editCostJob(jb,L,done);
    tr.querySelectorAll("[data-mv]").forEach(b=>b.onclick=()=>withBusy(b,async()=>{
      const vis=jobs.map(x=>x.id), i=vis.indexOf(jb.id), target=vis[i+(+b.dataset.mv)];
      let L2=L; const steps=Math.abs(L.jobs.findIndex(x=>x.id===target)-L.jobs.findIndex(x=>x.id===jb.id));
      for(let k=0;k<steps;k++) L2=await rpc("cost_list_move",{p_token:App.token,p_kind:"job",p_id:jb.id,p_dir:+b.dataset.mv});
      done(L2); }));
  });
}
function editCostTask(t,L,done){
  const opt=(v,cur)=>'<option'+(v===cur?' selected':'')+'>'+v+'</option>';
  openSheet(t?"Edit task":"Add task",
    '<label class="f">Task name (exactly as on LISTS)<input id="ctName" maxlength="80" value="'+esc(t?t.name:"")+'"></label>'+
    '<label class="f">Used on<select id="ctFor">'+opt("Both",t?t.applies_to:"Both")+opt("Poly",t&&t.applies_to)+opt("Gunite",t&&t.applies_to)+'</select></label>'+
    (t?'<p class="muted small" style="margin:0 0 12px">Renaming also renames it on check-ins that already have this task.</p>':'')+
    '<div class="row" style="justify-content:space-between">'+
      (t?'<button class="btn '+(t.retired?'':'danger')+'" id="ctRet">'+(t.retired?'Bring back':'Retire')+'</button>':'<span></span>')+
      '<button class="btn primary" id="ctSave">'+(t?'Save':'Add task')+'</button></div>');
  if(!t) $("ctName").focus();
  const save=retired=>withBusy($("ctSave"),async()=>{
    const L2=await rpc("cost_task_save",{p_token:App.token, p_id:t?t.id:null, p_name:$("ctName").value,
      p_applies_to:$("ctFor").value, p_retired:retired});
    closeSheet(); toast("Saved"); done(L2);
  });
  $("ctSave").onclick=()=>save(t?t.retired:false);
  if($("ctRet")) $("ctRet").onclick=()=>save(!t.retired);
}
function editCostJob(j,L,done){
  const opt=(v,cur)=>'<option'+(v===cur?' selected':'')+'>'+v+'</option>';
  const linkedTo=id=>L.jobs.find(x=>x.app_job_id===id && (!j || x.id!==j.id));
  openSheet(j?"Edit job":"Add job",
    '<label class="f">Job name (exactly as on LISTS)<input id="cjName" maxlength="80" value="'+esc(j?j.name:"")+'"></label>'+
    '<label class="f">Type<select id="cjType">'+opt("Poly",j?j.pool_type:"Poly")+opt("Gunite",j&&j.pool_type)+'</select></label>'+
    '<label class="f">Pool in the app<select id="cjPool"><option value="">Not linked</option>'+
      L.pools.map(p=>{ const o=linkedTo(p.id);
        return '<option value="'+esc(p.id)+'"'+(j&&j.app_job_id===p.id?' selected':'')+'>'+esc(p.name)+(o?' (now linked to '+esc(o.name)+')':'')+'</option>'; }).join("")+
    '</select></label>'+
    '<div class="row" style="justify-content:space-between">'+
      (j?'<button class="btn '+(j.retired?'':'danger')+'" id="cjRet">'+(j.retired?'Bring back':'Retire')+'</button>':'<span></span>')+
      '<button class="btn primary" id="cjSave">'+(j?'Save':'Add job')+'</button></div>');
  if(!j) $("cjName").focus();
  const save=retired=>withBusy($("cjSave"),async()=>{
    const L2=await rpc("cost_job_save",{p_token:App.token, p_id:j?j.id:null, p_name:$("cjName").value,
      p_pool_type:$("cjType").value, p_app_job_id:$("cjPool").value||null, p_retired:retired});
    closeSheet(); toast("Saved"); done(L2);
  });
  $("cjSave").onclick=()=>save(j?j.retired:false);
  if($("cjRet")) $("cjRet").onclick=()=>save(!j.retired);
}
