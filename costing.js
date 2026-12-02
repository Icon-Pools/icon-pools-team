"use strict";
/* ============================================================================
   Hours > Print sheet, and Hours > Import to job costing (Owners only).
   The import turns a week of check-ins into rows for the ENTRY LOG tab of the
   "Icon Pools Hours Tracking and Job Costing" workbook: Week, Job, Task, Hours.
   Each check-in (one person, one day, one pool) gets a task; matching Job + Task
   lines are then added together across the crew, with Employee left blank.
   Uses sql/09_job_costing.sql. Loaded after construction.js and uses its helpers.
   ========================================================================== */

// The workbook's TASK LIST (LISTS tab, column E) and what each applies to.
// If a task is added or renamed there, change it here too so the names match.
const COST_TASKS=[
  ["Design/Permitting","Both"],["Layout","Both"],["Excavation","Both"],["Pool Kit","Both"],["Walls","Both"],
  ["Plumbing","Both"],["Plumbing Inspection/Pressure Test","Both"],["Backfill","Both"],["Safety/Silt Fencing","Both"],
  ["Bonding","Both"],["Conduit","Both"],["Coping","Both"],["Strip Forms (Coping)","Both"],["Pool Deck","Both"],
  ["Strip Forms (Deck)","Both"],["Concrete Pump","Both"],["Pump","Both"],["Filter","Both"],["Sanitization System","Both"],
  ["Plumb Equipment Pad","Both"],["Water Features","Both"],["Rock/Gravel","Both"],["Rebar","Both"],["Lighting","Both"],
  ["Cover / Auto Cover","Both"],["Pool Heater","Both"],["Gas Supply Line","Both"],["Water Supply","Both"],["Automation","Both"],
  ["Electrician","Both"],["Rental Equipment","Both"],["Equipment Hauling/Transfer","Both"],["Hauling","Both"],
  ["Clean Up","Both"],["Caulk","Both"],["Startup Chemicals","Both"],["Build Gift","Both"],["Miscellaneous","Both"],
  ["Collar","Poly"],["Liner Track","Poly"],["Bottom","Poly"],["Liner","Poly"],
  ["WL Tile/Skimmer Throats","Gunite"],["Grout","Gunite"],["Waterproofing","Gunite"],["Plaster Prep","Gunite"],["Plaster","Gunite"],
  ["Punch List / Warranty","Both"],["Shop / Lot","Both"],["Weather / Standby","Both"],["Service / Repair","Both"],["Other","Both"]
];
const MONTH_FULL=["January","February","March","April","May","June","July","August","September","October","November","December"];
// the workbook's week label for the week starting this Monday, e.g. "November 30-December 4"
function costWeekLabel(mon){
  const fri=new Date(mon); fri.setDate(mon.getDate()+4);
  return MONTH_FULL[mon.getMonth()]+" "+mon.getDate()+"-"+
    (fri.getMonth()===mon.getMonth()?"":MONTH_FULL[fri.getMonth()]+" ")+fri.getDate();
}
function costTasksFor(type){
  const t=type==="vinyl"?"Poly":type==="gunite"?"Gunite":null;
  return COST_TASKS.filter(x=>!t || x[1]==="Both" || x[1]===t).map(x=>x[0]);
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
  const from=new Date(App.hoursFrom), to=new Date(from); to.setDate(from.getDate()+7);
  const week=costWeekLabel(from);
  const p=n=>String(n).padStart(2,"0");
  const weekKey=from.getFullYear()+"-"+p(from.getMonth()+1)+"-"+p(from.getDate());
  setView('<button class="btn ghost sm" id="cBack">&lsaquo; Hours</button>'+
    '<h2 style="margin-top:6px">Import to job costing</h2>'+
    '<div class="row" style="margin-bottom:12px"><b style="font-size:17px">'+esc(week)+'</b><span id="cStatus"></span></div>'+
    '<div id="cost">'+loading()+'</div>');
  $("cBack").onclick=viewHours;
  let data;
  try{ data=await rpc("cost_week",{p_token:App.token, p_from:from.toISOString(), p_to:to.toISOString(), p_week:weekKey}); }
  catch(e){ if(e.code!=="expired" && $("cost")) $("cost").innerHTML='<div class="notice err">'+esc(e.message)+'</div>'; return; }
  if(!stillOn("hours") || !$("cost")) return;
  const ents=data.entries;
  const open=ents.filter(t=>!t.check_out), done=ents.filter(t=>t.check_out);
  const draw=()=>{
    $("cStatus").innerHTML=data.imported_at?'<span class="pill ok">Imported '+esc(tWhen(data.imported_at))+' by '+esc(data.imported_by||"")+'</span>':'<span class="pill">Not imported yet</span>';
    let h='';
    if(open.length) h+='<div class="notice warn">'+open.length+' check-in'+(open.length===1?' is':'s are')+' still open ('+
      open.map(t=>esc(t.employee+" at "+t.job)).join(", ")+'). Check '+(open.length===1?'it':'them')+' out in Hours first; '+
      (open.length===1?'it isn\'t':'they aren\'t')+' included below.</div>';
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
          '<span class="muted small"> '+esc(tClock(t.check_in))+' – '+esc(tClock(t.check_out))+'</span>'+
          '<span class="chrs">'+decH(hoursBetween(t.check_in,t.check_out))+' h</span></div>'+
        (t.work?'<div class="cwork">'+esc(t.work)+'</div>':'<div class="cwork none">No description entered</div>')+
        '<select class="pick ctask" aria-label="Task"><option value="">Pick a task…</option>'+
          costTasksFor(t.job_type).map(x=>'<option'+(x===t.task?' selected':'')+'>'+esc(x)+'</option>').join("")+'</select>'+
        '<span class="csame"></span></div>';
    });
    if(day) h+='</div>';
    // the rows for ENTRY LOG: matching Job + Task added together, Employee left blank
    const sum={};
    done.filter(t=>t.task).forEach(t=>{ const k=t.job+"\u0001"+t.task; sum[k]=(sum[k]||0)+hoursBetween(t.check_in,t.check_out); });
    const order=COST_TASKS.map(x=>x[0]);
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
