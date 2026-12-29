/* Radar: the view of a radar file (docs: ../SKILL.md). The backend is the only writer of the file; this page
   draws what it returns, posts every change to it, and follows the agent's hand over a stream. The New lens is
   the feed: what the agent did on its own, one sentence each, newest first, cleared by the user as they read. */
(function(){
'use strict';
const A=window.aimeros;
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const pd=s=>{const a=String(s).slice(0,10).split('-').map(Number);return new Date(a[0],a[1]-1,a[2]);};
let NOW=new Date(); const DAY=864e5;
const daysTo=s=>Math.round((pd(s)-NOW)/DAY);
const WD=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], MO=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmtDate=s=>{const d=pd(s);return MO[d.getMonth()]+' '+d.getDate();};
const TAU=Math.PI*2, DEG=Math.PI/180;

/* ───── model ───── */
/* the file, as the backend gives it: areas (each a colour), slices (each in an area), items */
let items=[], byId=new Map(), themes=[], areas=[], AGENT='the agent', TS=1, FILE=null;
let feed=[], noted=new Set();   /* the notifications not cleared yet, newest first; the items they are about */
const live=()=>items;
const areaOf=k=>areas.find(a=>a.key===k);
const areaName=k=>(areaOf(k)||{name:k}).name;
const hueOf=k=>{const a=areaOf(k);return a?'color-mix(in oklab,'+a.color+' 72%,var(--fg))':'var(--fg-3)';};
const TAKEN='ajkdxysozetcr';
const areaKey=a=>{const c=a.key[0];return TAKEN.indexOf(c)<0&&areas.find(x=>x.key[0]===c)===a?c:'';};
function setData(d){
  NOW=pd(d.today); AGENT=d.agent||'the agent'; HEAD.new='New from '+AGENT; TO=d.to||null;
  areas=d.areas||[];
  themes=(d.slices||[]).map(s=>({key:s.area+'/'+s.name,area:s.area,name:s.name,emoji:s.emoji||''}));
  items=(d.items||[]).map(o=>Object.assign({},o,{urgency:o.ring,theme:o.slice,origin:o.new?'new':'radar',body:o.body||'',actions:o.actions||[],people:o.people||[],
    source:Object.assign({type:'you',ref:'',when:d.today},o.source||{})}));
  items.forEach(i=>{if(!i.source.when) i.source.when=d.today;});
  byId=new Map(items.map(i=>[i.id,i]));
  feed=(d.feed||[]).filter(n=>n&&!n.cleared);
  noted=new Set(feed.map(n=>n.item).filter(id=>byId.has(id)));
}
let TO=null;
const themeOf=k=>themes.find(t=>t.key===k);
const FLOOR=5*DEG;
const BAND={now:[0,.18],today:[.18,.5],week:[.5,.74],later:[.74,.89],orbit:[.89,1]};
const bandOf=u=>(u==='waiting'||u==='watch')?'orbit':u;
const K=[0,.048,.062,.076,.09,.108];
const GAP=.013, PAD=.009, TOPGAP=18*DEG;
const RINGS=['now','today','week','later'];
const SRC={radar:'Radar',github:'GitHub',whatsapp:'WhatsApp',brain:'Brain',email:'Email',slack:'Slack',calendar:'Calendar',schedule:'Schedule',you:'You'};
const key=i=>i.area+'/'+i.theme;
const overdue=i=>i.due&&daysTo(i.due)<0;
const waitDays=i=>Math.max(0,-daysTo(i.source.when));
function score(i){
  const base={now:5,today:4,week:3,waiting:2,watch:2,later:1}[i.urgency]*100;
  let s=base+i.weight*10;
  if(i.due){const d=daysTo(i.due); s+= d<0?5:Math.max(0,4-d);}
  if(i.stale) s-=6;
  return s;
}
function when(i){
  if(i.urgency==='now') return ['Now',true];
  if(i.urgency==='waiting'){const w=waitDays(i);return [w?'Waiting '+w+'d':'Waiting',false];}
  if(i.urgency==='watch') return ['Watching',false];
  if(i.due){const d=daysTo(i.due);
    if(d<0) return [(-d)+'d overdue',true];
    if(d===0) return ['Due today',true];
    if(d===1) return ['Tomorrow',false];
    if(d<7){const x=pd(i.due);return [WD[x.getDay()]+' '+x.getDate(),false];}
    return [fmtDate(i.due),false];}
  return [{today:'Today',week:'This week',later:'Later'}[i.urgency],false];
}
function refLabel(src){
  const r=src.ref||''; let m;
  if((m=r.match(/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)/))) return m[2]+'#'+m[3];
  if(/slack\.com/.test(r)) return 'thread';
  if(/mail\.google/.test(r)) return 'message';
  if(/^https?:/.test(r)) return r.replace(/^https?:\/\//,'').slice(0,40);
  if(r.indexOf('/')>=0&&!/\s/.test(r)) return r.split('/').slice(-1)[0];
  return r;
}

/* ───── state ───── */
const S={scope:'all',theme:null,lens:'today',sel:null,prevLens:'today',edit:null,tall:false,split:null,sent:[],draft:null,sheetH:0};
/* what the pane shows is kept in this browser, and told to the backend so the agent can ask "where" */
let repT=0, lastSeen='';
function writeHash(){
  clearTimeout(repT); repT=setTimeout(()=>{
    if(!FILE) return;
    try{A.store.set('view:'+FILE,{scope:S.scope,theme:S.theme,lens:S.lens,prevLens:S.prevLens});}catch(e){}
    const st={scope:S.scope,slice:S.theme,lens:S.lens,sel:S.sel,top:ranked().slice(0,6).map(i=>i.id)}, j=JSON.stringify(st);
    if(j!==lastSeen){lastSeen=j;A.post('/seen',{file:FILE,pane:A.pane.id,state:st}).catch(()=>{});}
  },250);
}
const inScope=i=>S.theme?key(i)===S.theme:(S.scope==='all'||i.area===S.scope);
const inLens=(i,l)=>{l=l||S.lens;
  return l==='all'||(l==='today'&&(i.urgency==='now'||i.urgency==='today'))||(l==='week'&&i.urgency==='week')||(l==='later'&&i.urgency==='later')
    ||(l==='waiting'&&bandOf(i.urgency)==='orbit')||(l==='new'&&noted.has(i.id));};
const lit=i=>inScope(i)&&inLens(i);
function dimLevel(i){
  if(!inScope(i)) return 2; if(inLens(i)) return 0;
  const lx={today:0,week:1,later:2}[S.lens], b=bandOf(i.urgency);
  if(lx==null||b==='orbit') return 2;
  return Math.abs({now:0,today:0,week:1,later:2}[b]-lx)===1?1:2;
}
/* the feed. A notification is in view where its item is (or was); one about no item shows when everything does */
const noteItem=n=>(n.item&&byId.get(n.item))||null;
const noteIn=n=>{const i=noteItem(n), w=n.was;
  if(i) return inScope(i);
  if(w) return S.theme?w.area+'/'+w.slice===S.theme:(S.scope==='all'||w.area===S.scope);
  return !S.theme&&S.scope==='all';};
const notes=()=>feed.filter(noteIn);
const notesOf=(id,kind)=>feed.filter(n=>n.item===id&&(!kind||n.kind===kind)).map(n=>n.id);
const clearOps=ns=>ns.map(n=>({op:'clear',n})), unclearOps=ns=>ns.map(n=>({op:'unclear',n}));
/* the list in order: by weight of the matter, or in the feed by what came last (each item once) */
const ranked=()=>{
  if(S.lens==='new'){const seen=new Set(), out=[]; for(const n of notes()){const i=noteItem(n); if(i&&!seen.has(i.id)){seen.add(i.id);out.push(i);}} return out;}
  return live().filter(lit).sort((a,b)=>score(b)-score(a)||a.title.localeCompare(b.title));};

/* ───── layout: every length is a fraction of the disc radius ───── */
function packCell(ds,theta,r0,r1){
  const lo=r0+PAD, hi=r1-PAD, step=(hi-lo)/26;
  for(let rs=lo;rs<=hi+1e-9;rs+=step){
    let r=rs,i=0,ok=true;const rows=[];
    while(i<ds.length){
      const d0=ds[i],rc=r+d0/2;
      if(rc+d0/2>hi+1e-9){ok=false;break;}
      const arc=theta*rc-GAP; let used=0;const row=[];
      while(i<ds.length){const need=(row.length?GAP:0)+ds[i]; if(used+need<=arc+1e-9){used+=need;row.push(i);i++;}else break;}
      if(!row.length){ok=false;break;}
      rows.push({rc,row,used}); r=rc+d0/2+GAP;
    }
    if(ok) return rows;
  }
  return null;
}
function buildSectors(){
  const m=new Map();
  for(const t of themes) m.set(t.key,{key:t.key,area:t.area,theme:t.name,emoji:t.emoji||'',cells:{},now:[],count:0});
  for(const i of live()){
    const k=key(i); let s=m.get(k);
    if(!s){s={key:k,area:i.area,theme:i.theme,emoji:'',cells:{},now:[],count:0};m.set(k,s);}
    s.count++;
    const b=bandOf(i.urgency);
    if(b==='now') s.now.push(i); else (s.cells[b]=s.cells[b]||[]).push(i);
  }
  for(const s of m.values()) for(const b in s.cells) s.cells[b].sort((a,c)=>c.weight-a.weight||score(c)-score(a));
  return areas.map(a=>[...m.values()].filter(s=>s.area===a.key)).filter(g=>g.length);
}
const diam=(i,b)=>b==='orbit'?Math.min(K[i.weight],K[3]):K[i.weight];
function fits(sec,s,theta){
  for(const b in sec.cells){ if(!packCell(sec.cells[b].map(i=>diam(i,b)*s),theta,BAND[b][0],BAND[b][1])) return false; }
  return true;
}
function thetaMin(sec,s,cache){
  const ck=sec.key+'@'+s; if(cache.has(ck)) return cache.get(ck);
  let v;
  if(!fits(sec,s,TAU)) v=Infinity;
  else{let lo=0,hi=TAU;for(let n=0;n<20;n++){const m=(lo+hi)/2;fits(sec,s,m)?hi=m:lo=m;} v=hi*1.004;}
  cache.set(ck,v);return v;
}
function solveGroup(secs,budget,smax,floor,cache,fixed){
  if(!secs.length) return smax;
  const fl=typeof floor==='function'?floor:()=>floor;
  const need=s=>secs.reduce((t,sc)=>t+Math.max(fl(sc),thetaMin(sc,s,cache)),0);
  let s=smax;
  if(fixed!=null) s=fixed;
  else if(need(smax)>budget){let lo=.03,hi=smax;for(let n=0;n<16;n++){const m=(lo+hi)/2;need(m)<=budget?lo=m:hi=m;} s=lo;}
  let th=secs.map(sc=>Math.max(fl(sc),thetaMin(sc,s,cache)));
  if(th.some(v=>!isFinite(v))) th=secs.map(()=>budget/secs.length);
  const tot=th.reduce((a,b)=>a+b,0);
  if(tot>budget) th=th.map(v=>v*budget/tot);
  else{const extra=budget-tot;const ws=secs.map((sc,n)=>th[n]+.35*Math.sqrt(sc.count)*budget/secs.length/3);const wt=ws.reduce((a,b)=>a+b,0);th=th.map((v,n)=>v+extra*ws[n]/wt);}
  secs.forEach((sc,n)=>{sc.theta=th[n];sc.s=s;});
  return s;
}
function computeLayout(){
  const groups=buildSectors(), cache=new Map(), T=TAU-TOPGAP;
  const all=[].concat(...groups);
  all.forEach(s=>{s.focus=false;s.inScope=S.theme?s.key===S.theme:(S.scope==='all'||s.area===S.scope);});
  if(S.theme&&all.some(s=>s.key===S.theme)){
    const f=all.find(s=>s.key===S.theme); f.focus=true;
    const sib=all.filter(s=>s.area===f.area&&s!==f), oth=all.filter(s=>s.area!==f.area);
    const B={f:198*DEG,sib:94*DEG,oth:50*DEG};
    if(!oth.length) B.sib+=B.oth;
    if(!sib.length) B.f+=B.sib;
    solveGroup([f],B.f,1.5,0,cache); solveGroup(sib,B.sib,1,FLOOR,cache); solveGroup(oth,B.oth,1,FLOOR,cache);
  }else if(S.scope!=='all'&&all.some(s=>s.area===S.scope)){
    const a=all.filter(s=>s.area===S.scope), b=all.filter(s=>s.area!==S.scope);
    if(b.length){solveGroup(a,284*DEG,1.22,FLOOR,cache); solveGroup(b,58*DEG,1,FLOOR,cache);}
    else solveGroup(a,T,1.22,FLOOR,cache);
  }else if(groups.length){
    /* each area gets a share of the dial by how much it holds, never a sliver; every slice gets room for
       its name on the rim as far as that share allows, the busiest first */
    const W=groups.map(g=>g.length+g.reduce((t,s)=>t+s.count,0)/4), Wt=W.reduce((x,y)=>x+y,0)||1;
    const bud=groups.map((g,n)=>T*(.6/groups.length+.4*W[n]/Wt)), fmap=new Map();
    groups.forEach((grp,n)=>{let used=0;
      grp.forEach(sc=>{fmap.set(sc.key,Math.max(FLOOR,rimNeed(sc,false)));used+=fmap.get(sc.key);});
      grp.slice().sort((x,y)=>y.count-x.count).forEach(sc=>{const full=rimNeed(sc,true), add=full-fmap.get(sc.key); if(add>0&&used+add<=bud[n]*.66){fmap.set(sc.key,full);used+=add;}});});
    const f=sc=>fmap.get(sc.key);
    const s=Math.min(...groups.map((g,n)=>solveGroup(g,bud[n],1,f,cache)));
    groups.forEach((g,n)=>solveGroup(g,bud[n],1,f,cache,s));
  }
  let phi=TOPGAP/2; const pos=new Map();
  for(const sec of all){
    sec.a0=phi; sec.a1=phi+sec.theta; phi=sec.a1;
    for(const b in sec.cells){
      const its=sec.cells[b], ds=its.map(i=>diam(i,b)*sec.s);
      let rows=packCell(ds,sec.theta*1.0005,BAND[b][0],BAND[b][1]);
      if(!rows){const rc=(BAND[b][0]+BAND[b][1])/2;rows=[{rc,row:its.map((_,n)=>n),used:0,even:true}];}
      for(const row of rows){
        const n=row.row.length, arc=sec.theta*row.rc;
        let cum=(arc-row.used)/2;
        row.row.forEach((ix,kk)=>{
          const d=ds[ix]; let a;
          if(row.even||sec.focus) a=sec.a0+sec.theta*(kk+.5)/n;
          else{a=sec.a0+(cum+d/2)/row.rc; cum+=d+GAP;}
          pos.set(its[ix].id,{r:row.rc,phi:a,d,sec});
        });
      }
    }
  }
  /* the core: items that bite now, as near their own sector as they can sit */
  const nows=[]; all.forEach(sec=>sec.now.forEach(i=>nows.push({i,sec,t:(sec.a0+sec.a1)/2,d:K[i.weight]*Math.min(1,sec.s)})));
  if(nows.length===1){const n=nows[0];pos.set(n.i.id,{r:0,phi:n.t,d:n.d,sec:n.sec});}
  else if(nows.length){
    nows.sort((a,b)=>a.t-b.t);
    const dmax=Math.max(...nows.map(n=>n.d)); let rc=Math.max(.105,dmax/2+.036);
    const sep=n=>2*Math.asin(Math.min(1,(n+GAP)/(2*rc)));
    let tot=nows.reduce((t,n)=>t+sep(n.d),0);
    if(tot>TAU){const f=TAU/tot*.98;nows.forEach(n=>n.d*=f);}
    for(let it=0;it<80;it++){
      for(let a=0;a<nows.length;a++){
        const b=(a+1)%nows.length, A=nows[a], Bn=nows[b];
        let diff=Bn.t-A.t; if(b===0) diff+=TAU;
        const min=(sep(A.d)+sep(Bn.d))/2;
        if(diff<min){const push=(min-diff)/2;A.t-=push;Bn.t+=push;}
      }
    }
    nows.forEach(n=>pos.set(n.i.id,{r:rc,phi:n.t,d:n.d,sec:n.sec}));
  }
  return {sectors:all,pos};
}

/* ───── stage geometry ───── */
const scopeEl=$('#scope'), svg=$('#svg'), blipsEl=$('#blips'), labsEl=$('#labs'), tagEl=$('#tag');
let G={w:0,h:0,cx:0,cy:0,R:0}, L=null, cur=new Map(), anim=0;
function measure(){
  applySplit();
  const w=scopeEl.clientWidth, h=scopeEl.clientHeight, m=w<520?24:27;
  let top=w<520?46:0, R=Math.max(60,Math.min((w-2*m)/2,(h-2*m)/2));
  if(!top&&(w-2*R)/2<170&&(h-2*R)/2<52) top=50;
  if(top) R=Math.max(60,Math.min((w-2*m)/2,(h-top-2*m)/2));
  G={w,h,cx:w/2,cy:top+(h-top)/2,R};
  scopeEl.classList.toggle('noleg',Math.hypot(G.cx-166,(h-98)-G.cy)<R+26);
  scopeEl.classList.toggle('nohint',Math.hypot((w-212)-G.cx,(h-36)-G.cy)<R+26); scopeEl.style.setProperty('--u',Math.max(.72,Math.min(1,R/385)).toFixed(3));
  svg.setAttribute('viewBox','0 0 '+w+' '+h); $('#sweep').setAttribute('viewBox','0 0 '+w+' '+h);
}
const X=(r,a)=>G.cx+r*G.R*Math.sin(a), Y=(r,a)=>G.cy-r*G.R*Math.cos(a);
const P=(r,a)=>X(r,a).toFixed(1)+' '+Y(r,a).toFixed(1);
function wedge(a0,a1,r0,r1){
  const big=(a1-a0)>Math.PI?1:0, R1=(r1*G.R).toFixed(1), R0=(r0*G.R).toFixed(1);
  return 'M'+P(r0,a0)+'L'+P(r1,a0)+'A'+R1+' '+R1+' 0 '+big+' 1 '+P(r1,a1)+'L'+P(r0,a1)+'A'+R0+' '+R0+' 0 '+big+' 0 '+P(r0,a0)+'Z';
}
function arc(a0,a1,r){const big=(a1-a0)>Math.PI?1:0,RR=(r*G.R).toFixed(1);return 'M'+P(r,a0)+'A'+RR+' '+RR+' 0 '+big+' 1 '+P(r,a1);}
function drawScope(ang){
  const {cx,cy,R}=G; let h='';
  const c=(r,cls)=>'<circle class="'+cls+'" cx="'+cx+'" cy="'+cy+'" r="'+(r*R).toFixed(1)+'"/>';
  h+=c(1,'s-disc')+c(.74,'s-band')+c(.5,'s-band')+c(.18,'s-disc')+c(.18,'s-core');
  const secs=L.sectors;
  for(const s of secs){const a=ang.get(s.key); if(!a) continue;
    h+='<path class="s-wedge'+(s.inScope&&(S.theme||S.scope!=='all')?' on':'')+'" data-key="'+esc(s.key)+'" style="--hue:'+hueOf(s.area)+'" d="'+wedge(a[0],a[1],.18,1)+'"/>';}
  const litRing={today:.5,week:.74,later:.89}[S.lens];
  h+=c(.18,'s-ring')+c(.5,'s-ring'+(S.lens==='today'?' lit':''))+c(.74,'s-ring'+(S.lens==='week'?' lit':''))+c(.89,'s-ring dash');
  if(S.lens==='week') h+=c(.5,'s-ring lit'); if(S.lens==='later') h+=c(.74,'s-ring lit');
  for(let n=0;n<secs.length;n++){
    const s=secs[n], a=ang.get(s.key); if(!a) continue;
    const prev=secs[n-1], edge=!prev||prev.area!==s.area;
    h+='<line class="s-spoke'+(edge?' area':'')+'" x1="'+X(.18,a[0]).toFixed(1)+'" y1="'+Y(.18,a[0]).toFixed(1)+'" x2="'+X(edge?1.03:1,a[0]).toFixed(1)+'" y2="'+Y(edge?1.03:1,a[0]).toFixed(1)+'"/>';
    if(n===secs.length-1) h+='<line class="s-spoke area" x1="'+X(.18,a[1]).toFixed(1)+'" y1="'+Y(.18,a[1]).toFixed(1)+'" x2="'+X(1.03,a[1]).toFixed(1)+'" y2="'+Y(1.03,a[1]).toFixed(1)+'"/>';
  }
  for(const area of areas.map(x=>x.key)){
    const ss=secs.filter(s=>s.area===area&&ang.get(s.key)); if(!ss.length) continue;
    const a0=ang.get(ss[0].key)[0]+.012, a1=ang.get(ss[ss.length-1].key)[1]-.012;
    h+='<path class="s-arc" style="stroke:'+hueOf(area)+'" d="'+arc(a0,a1,1)+'"/>';
  }
  secs.forEach((s,n)=>{const a=ang.get(s.key); if(a) h+=rimLabel(s,a,n);});
  h+='<circle class="s-hub" data-hub="1" cx="'+cx+'" cy="'+cy+'" r="'+(.18*R).toFixed(1)+'"/>';
  svg.innerHTML=h;
}
/* rim labels: the slice's emoji and name written along its own arc, so it never leaves the map */
let meas=null; const twc=new Map();
const FAM=getComputedStyle(document.body).fontFamily;
function textW(t,font){const k=font+'|'+t; let v=twc.get(k); if(v==null){meas=meas||document.createElement('canvas').getContext('2d');meas.font=font.replace('sans-serif',FAM);v=meas.measureText(t).width;twc.set(k,v);} return v;}
const rimFs=s=>(G.R<200?(s.focus?12:10.5):(s.focus?13.5:12))*TS;
const rimFont=s=>(s.focus?'720 ':'560 ')+rimFs(s)+'px sans-serif';
/* the angle a slice needs to carry its name (or only its emoji) on the rim */
function rimNeed(s,full){const fs=rimFs(s); return ((full?textW(s.theme,rimFont(s))+(s.emoji?fs*1.55:0):fs*1.25)+12)/(G.R+12);}
function rimLabel(s,a,n){
  const th=a[1]-a[0], mid=(a[0]+a[1])/2, fs=rimFs(s), font=rimFont(s), avail=th*(G.R+12)-4;
  const ew=s.emoji?fs*1.55:0, nw=textW(s.theme,font), cnt=' '+s.count, cw=textW(cnt,font);
  let name=true, withC=false;
  if(ew+nw+cw+6<=avail) withC=true;
  else if(ew+nw+4>avail){ if(avail<fs*.9) return ''; name=false; }
  const up=Math.cos(mid)>=0, dir=up?1:-1, hue=''+hueOf(s.area)+'';
  const cls=(s.focus?' on':'')+(s.inScope?'':' faint'), ttl='<title>'+esc((areaName(s.area))+' · '+s.theme+' · '+s.count)+'</title>';
  const re=G.R+7+fs*.52, at=(r,x)=>[(G.cx+r*Math.sin(x)).toFixed(1),(G.cy-r*Math.cos(x)).toFixed(1)];
  if(!name){
    const [x,y]=at(re,mid);
    return '<text class="s-rim'+cls+'" data-key="'+esc(s.key)+'" x="'+x+'" y="'+y+'" text-anchor="middle" dominant-baseline="central" style="font-size:'+(s.emoji?fs*1.08:fs)+'px;--hue:'+hue+'">'+ttl+esc(s.emoji||s.theme.slice(0,1).toUpperCase())+'</text>';
  }
  const tw=nw+(withC?cw:0), tot=ew+tw, r=G.R+(up?7:7+fs*.76), rr=r.toFixed(1);
  const tc=mid+dir*(ew/2)/r, d=(tw/2+5)/r, pt=x=>at(r,x).join(' ');
  const path=up?'M'+pt(tc-d)+'A'+rr+' '+rr+' 0 0 1 '+pt(tc+d):'M'+pt(tc+d)+'A'+rr+' '+rr+' 0 0 0 '+pt(tc-d);
  let h='<path id="rp'+n+'" class="s-rimpath" d="'+path+'"/><g class="s-rim'+cls+'" data-key="'+esc(s.key)+'" style="font-size:'+fs+'px;--hue:'+hue+'">'+ttl;
  if(s.emoji){const [x,y]=at(re,mid-dir*(tot/2-ew/2+1)/re); h+='<text x="'+x+'" y="'+y+'" text-anchor="middle" dominant-baseline="central" style="font-size:'+(fs*1.08).toFixed(1)+'px">'+esc(s.emoji)+'</text>';}
  return h+'<text><textPath href="#rp'+n+'" startOffset="50%" text-anchor="middle">'+esc(s.theme)+(withC?'<tspan class="c">'+cnt+'</tspan>':'')+'</textPath></text></g>';
}
/* the open slice in words, with the way back and the neighbours */
function renderCrumb(){
  const lv=live(), el=$('#crumb'); let h;
  if(S.theme){
    const t=themeOf(S.theme)||{name:S.theme.split('/')[1],emoji:'',area:S.theme.split('/')[0]};
    h='<div style="--hue:'+hueOf(t.area)+';min-width:0"><span class="path"><button data-scope="all">All</button> › <button data-scope="'+t.area+'">'+(areaName(t.area))+'</button> ›</span>'
      +'<div class="nm"><span class="em">'+esc(t.emoji)+'</span><span>'+esc(t.name)+'</span><small class="num">'+lv.filter(i=>key(i)===S.theme).length+'</small></div></div>';
  }else{
    h='<div style="min-width:0"><span class="path">'+(S.scope==='all'?'Pick a slice to open it':'<button data-scope="all">All</button> ›')+'</span>'
      +'<div class="nm"><span>'+(S.scope==='all'?'Everything':areaName(S.scope))+'</span><small class="num">'+lv.filter(inScope).length+'</small></div></div>';
  }
  /* the arrows come first and never move, whatever the name's length: they are tapped in a row */
  h='<div class="nav"><button data-nav="-1" title="Previous slice ([)">‹</button><button data-nav="1" title="Next slice (])">›</button><button data-nav="0" title="Close the slice (Esc)"'+(S.theme?'':' style="visibility:hidden" tabindex="-1"')+'>×</button></div>'+h;
  el.innerHTML=h;
}
/* the splitter: Tony decides how much room the map gets */
const stageEl=document.querySelector('.stage'), splitEl=$('#split');
const sideBySide=()=>innerWidth>=860;
function applySplit(){
  if(!sideBySide()){stageEl.style.removeProperty('--mapw');return;}
  const w=stageEl.clientWidth, h=stageEl.clientHeight;
  let v=S.split!=null?S.split*w:Math.min(h+12,w*.5);
  v=Math.max(250,Math.min(w-340,v));
  stageEl.style.setProperty('--mapw',v.toFixed(0)+'px');
}

const ringEls={};
function syncRings(){
  const defs=[['today','Today',.455],['week','This week',.70],['later','Later',.815],['waiting','Waiting',.945]];
  for(const [k,t,r] of defs){
    let el=ringEls[k]; if(!el){el=ringEls[k]=document.createElement('button');el.className='ringlab';el.dataset.lens=k;el.textContent=t;labsEl.appendChild(el);}
    el.style.transform='translate('+G.cx+'px,'+(G.cy-r*G.R).toFixed(1)+'px) translate(-50%,-50%)';
    el.classList.toggle('on',S.lens===k);
    el.style.display=(G.R<200&&k==='waiting')?'none':'';
    el.style.fontSize=G.R<230?'8.5px':'';
  }
  let n=ringEls.now; if(!n){n=ringEls.now=document.createElement('span');n.className='ringlab nowl';n.textContent='Now';labsEl.appendChild(n);}
  const nowCount=live().filter(i=>i.urgency==='now').length;
  n.style.transform='translate('+G.cx+'px,'+G.cy+'px) translate(-50%,-50%)';
  n.style.display=(nowCount===1||G.R<300)?'none':'';
}
/* blips */
const blipEls=new Map();
function syncBlips(rankOf){
  const seen=new Set();
  for(const i of live()){
    const p=L.pos.get(i.id); if(!p) continue; seen.add(i.id);
    let el=blipEls.get(i.id);
    if(!el){
      el=document.createElement('button'); el.dataset.id=i.id;
      el.innerHTML='<span class="pulse"></span><span class="disc"><span class="e">'+esc(i.icon)+'</span></span><i class="nw"></i><i class="rk"></i><i class="age num"></i>';
      blipsEl.appendChild(el); blipEls.set(i.id,el);
    }
    const d=Math.max(5,p.d*G.R), x=X(p.r,p.phi), y=Y(p.r,p.phi), [wl]=when(i);
    el.style.transform='translate('+x.toFixed(1)+'px,'+y.toFixed(1)+'px)';
    el.style.setProperty('--d',d.toFixed(1)+'px');
    el.style.setProperty('--pd',Math.round(((p.r?p.phi:0)/TAU)*2600)+'ms');
    const rk=rankOf.get(i.id);
    el.style.setProperty('--hue',hueOf(i.area));
    el.className='blip w'+i.weight+(i.urgency==='now'?' now':'')+(overdue(i)?' over':'')+(i.stale?' stale':'')
      +(bandOf(i.urgency)==='orbit'?' orbit':'')+(i.origin==='new'?' new':'')+(d<13.5?' dot':'')+(lit(i)?'':' dim dim'+dimLevel(i))+(S.sel===i.id?' sel':'');
    el.querySelector('.nw').style.display=i.origin==='new'?'':'none';
    const ag=el.querySelector('.age'), wd=bandOf(i.urgency)==='orbit'?waitDays(i):0; ag.textContent=wd?wd+'d':''; ag.style.display=(wd&&d>=17)?'':'none';
    if(wd){el.style.setProperty('--ax',(-Math.sin(p.phi)*(d/2+12)).toFixed(1)+'px');el.style.setProperty('--ay',(Math.cos(p.phi)*(d/2+10)).toFixed(1)+'px');}
    const rkEl=el.querySelector('.rk'); rkEl.style.display=rk?'':'none'; rkEl.textContent=rk||'';
    el.setAttribute('aria-label',i.title+', '+i.theme+', '+wl);
    p.x=x;p.y=y;p.px=d;
  }
  for(const [id,el] of blipEls) if(!seen.has(id)){el.classList.add('gone');blipEls.delete(id);setTimeout(()=>el.remove(),400);}
}
/* on-map titles for the focused theme: placed greedily where nothing is in the way */
let mapLabs=[]; const labelled=new Set();
function syncMapLabels(){
  mapLabs.forEach(e=>e.remove()); mapLabs=[]; labelled.clear();
  if(!S.theme||G.R<230) return;
  const font='550 '+(11.5*TS).toFixed(2)+'px sans-serif', maxW=Math.min(150*TS,G.R*.39);
  const obst=[];
  for(const i of live()){const p=L.pos.get(i.id); if(p) obst.push([p.x-p.px/2-2,p.y-p.px/2-2,p.x+p.px/2+2,p.y+p.px/2+2]);}
  for(const k in ringEls){const r={today:.455,week:.70,later:.815,waiting:.945}[k]; if(r) obst.push([G.cx-34,G.cy-r*G.R-9,G.cx+34,G.cy-r*G.R+9]);}
  const cr=$('#crumb').getBoundingClientRect(), sr=scopeEl.getBoundingClientRect(); obst.push([cr.left-sr.left-4,cr.top-sr.top-4,cr.right-sr.left+4,cr.bottom-sr.top+4]);
  if(ringEls.now&&ringEls.now.style.display!=='none') obst.push([G.cx-16,G.cy-8,G.cx+16,G.cy+8]);
  const hit=b=>obst.some(o=>b[0]<o[2]&&b[2]>o[0]&&b[1]<o[3]&&b[3]>o[1]);
  const inside=b=>{for(const [x,y] of [[b[0],b[1]],[b[2],b[1]],[b[0],b[3]],[b[2],b[3]]]){if(Math.hypot(x-G.cx,y-G.cy)>G.R-5) return false;} return true;};
  const list=live().filter(i=>key(i)===S.theme).sort((a,b)=>score(b)-score(a));
  const wrap=(title,mw,maxLines)=>{
    const words=title.split(/\s+/), lines=['']; let cut=false;
    for(const w of words){
      const t2=lines[lines.length-1]?lines[lines.length-1]+' '+w:w;
      if(textW(t2,font)<=mw) lines[lines.length-1]=t2;
      else if(lines.length<maxLines&&lines[0]) lines.push(w);
      else{cut=true;break;}
    }
    if(cut){let t2=lines[lines.length-1];while(t2.length>3&&textW(t2+'…',font)>mw) t2=t2.slice(0,-1);lines[lines.length-1]=t2.replace(/[\s,:(]+$/,'')+'…';}
    return {lines,w:Math.max(...lines.map(l=>textW(l,font)))+9,h:lines.length*14*TS+3,len:lines.join(' ').length,cut};
  };
  for(const i of list){
    const p=L.pos.get(i.id); if(!p||p.px<14) continue;
    const r=p.px/2+4, wide=wrap(i.title,maxW,2), slim=wrap(i.title,maxW*.74,3);
    const at=(o,side,sh)=>{sh=sh||0;
      if(side==='R') return [p.x+r,p.y-o.h/2+sh*(o.h/2-7),o,'left'];
      if(side==='L') return [p.x-r-o.w,p.y-o.h/2+sh*(o.h/2-7),o,'right'];
      const x=sh>0?p.x-12:sh<0?p.x-o.w+12:p.x-o.w/2, al=sh>0?'left':sh<0?'right':'center';
      return side==='B'?[x,p.y+r-1,o,al]:[x,p.y-r-o.h+1,o,al];};
    const out=p.x>=G.cx?'R':'L', inn=out==='R'?'L':'R';
    const cand=[at(wide,out),at(slim,out),at(wide,out,1),at(wide,out,-1),at(slim,out,1),at(slim,out,-1),
      at(wide,inn),at(slim,inn),at(wide,'B'),at(wide,'A'),at(slim,'B'),at(slim,'A'),
      at(wide,inn,1),at(wide,inn,-1),at(slim,inn,1),at(slim,inn,-1),at(wide,'B',1),at(wide,'B',-1),at(wide,'A',1),at(wide,'A',-1)];
    for(const [x,y,o,al] of cand){
      if(o.cut&&o.len<Math.min(16,i.title.length)) continue;
      const bx=[x,y,x+o.w,y+o.h];
      if(hit(bx)||!inside(bx)) continue;
      obst.push(bx);
      const el=document.createElement('div'); el.className='maplab'+(lit(i)?'':' dim');
      el.innerHTML=o.lines.map(esc).join('<br>'); el.style.transform='translate('+x.toFixed(1)+'px,'+y.toFixed(1)+'px)';
      el.style.textAlign=al; el.style.width=o.w.toFixed(1)+'px';
      labsEl.appendChild(el); mapLabs.push(el); labelled.add(i.id); break;
    }
  }
  requestAnimationFrame(()=>mapLabs.forEach(e=>e.classList.add('on')));
}
/* hover and selection tag */
let hoverId=null;
function showTag(){
  const id=hoverId, i=id&&byId.get(id), p=i&&!i.done&&L.pos.get(id);
  if(!p){tagEl.classList.remove('on');return;}
  tagEl.innerHTML='<b>'+esc(i.title)+'</b>'+(i.next?'<span>→ '+esc(i.next)+'</span>':'');
  const w=tagEl.offsetWidth, h=tagEl.offsetHeight, r=p.px/2+8;
  let x,y;
  if(p.x>=G.cx&&p.x+r+w<=G.w-8){x=p.x+r;y=p.y-h/2;}
  else if(p.x<G.cx&&p.x-r-w>=8){x=p.x-r-w;y=p.y-h/2;}
  else{x=Math.max(8,Math.min(G.w-w-8,p.x-w/2)); y=p.y-r-h; if(y<6) y=p.y+r;}
  y=Math.max(6,Math.min(G.h-h-6,y));
  tagEl.style.transform='translate('+x.toFixed(0)+'px,'+y.toFixed(0)+'px)';
  tagEl.classList.add('on');
}

/* ───── panel ───── */
const LENSES=[['today','Today','1'],['week','Week','2'],['later','Later','3'],['waiting','Waiting','4'],['new','New','5'],['all','All','0']];
const HEAD={today:'Breaks today',week:'Coming this week',later:'Later',waiting:'Waiting on others',new:'New',all:'Top of the radar'};
function scopeName(){return S.theme?S.theme.split('/')[1]:(S.scope==='all'?'':S.scope);}
function renderHeader(){
  const lv=live();
  $('#today').textContent=WD[NOW.getDay()]+', '+MO[NOW.getMonth()]+' '+NOW.getDate();
  $('#seg').innerHTML='<button data-scope="all" aria-pressed="'+(S.scope==='all')+'">All<span class="c num">'+lv.length+'</span><kbd>a</kbd></button>'
    +areas.map(a=>'<button data-scope="'+esc(a.key)+'" aria-pressed="'+(S.scope===a.key)+'" style="--hue:'+hueOf(a.key)+'"><i></i>'+esc(a.name)+'<span class="c num">'+lv.filter(i=>i.area===a.key).length+'</span>'+(areaKey(a)?'<kbd>'+areaKey(a)+'</kbd>':'')+'</button>').join('');
  const nn=feed.length, sb=$('#selma');
  sb.innerHTML=nn?'<i></i><b class="num">'+nn+' new</b>&nbsp;from '+esc(AGENT):''; sb.style.display=nn?'':'none';
}
function renderPanel(){
  const lv=live().filter(inScope), isFeed=S.lens==='new', fn=notes().length;
  $('#lens').innerHTML=LENSES.map(([k,t,kb])=>'<button role="tab" data-lens="'+k+'" aria-selected="'+(S.lens===k)+'" title="'+t+' ('+kb+')">'
    +(k==='new'&&fn?'<i class="nd"></i>':'')+t+'<span class="c num">'+(k==='new'?fn:lv.filter(i=>inLens(i,k)).length)+'</span></button>').join('');
  const plist=$('#plist'), pw=document.querySelector('.panel').clientWidth, two=sideBySide()&&pw>=760;
  plist.classList.toggle('compact',!!S.sel&&!two);
  const N=innerWidth<520?4:(two?Math.max(6,Math.min(14,Math.floor((plist.clientHeight-112)/56))):6);
  const list=isFeed?notes():ranked(), top=list.slice(0,N), rest=list.slice(N);
  const sn=scopeName();
  $('#h2').textContent=HEAD[S.lens]+(sn?' · '+sn:'');
  const heavy=isFeed?0:list.filter(i=>i.weight>=4).length;
  $('#hp').textContent=!list.length?'':isFeed?list.length+(list.length===1?' update':' updates'):(list.length+(list.length===1?' item':' items')+(heavy&&S.lens!=='waiting'?', '+heavy+' heavy':''));
  $('#hclear').hidden=!(isFeed&&list.length);
  /* one row, for both lists: n is its place in the whole ranking */
  const row=(i,n)=>{const [w,al]=when(i);
    return '<button class="strip'+(S.sel===i.id?' sel':'')+'" data-id="'+esc(i.id)+'" title="'+esc(i.title)+'" style="--hue:'+hueOf(i.area)+'">'
      +'<span class="n num">'+(n+1)+'</span><span class="em">'+esc(i.icon)+'</span>'
      +'<span class="tx"><b>'+esc(i.title)+'</b><span>'+esc(i.next||i.sub)+'</span></span>'
      +'<span class="mt"><span class="wh'+(al?' alert':'')+'">'+esc(w)+'</span><span class="ef">'+esc(i.effort||'')+(i.origin==='new'?'<i class="nwd"></i>':'')+'</span></span></button>';};
  /* a row of the feed: the sentence is the row, whole; under it the item it is about, when, and what kind of
     change. A tap opens the item. One with no item on the radar is read and cleared, and opens nothing. */
  const frow=n=>{const i=noteItem(n), w=i||n.was, url=/^https?:\/\//i.test(n.ref||''), isNew=n.kind==='new'&&i&&i.origin==='new';
    const tx='<b>'+esc(n.text)+'</b><span class="fm">'
      +(w?'<span class="it" title="'+esc(w.title)+'"><span>'+esc(w.icon)+'</span><span>'+esc(w.title)+'</span></span>':'')
      +'<span class="num">'+esc(feedTime(n.at))+'</span><span>'+esc(kindWords(n))+(isNew?'<i class="nwd"></i>':'')+'</span>'
      +(n.item&&!i&&n.kind!=='closed'?'<span>off the radar now</span>':'')+'</span>';
    return '<div class="strip fd'+(i&&S.sel===i.id?' sel':'')+(i?'':' off')+(url?' lk':'')+'" data-n="'+esc(n.id)+'"'+(i?' data-id="'+esc(i.id)+'"':'')+' style="--hue:'+(w?hueOf(w.area):'var(--ink3)')+'">'
      +(i?'<button class="fo">'+tx+'</button>':'<div class="fo">'+tx+'</div>')
      +'<span class="fx">'+(url?'<button class="d-x" data-ref="'+esc(n.ref)+'" title="Open the source">↗</button>':'')
      +'<button class="d-x" data-clear="'+esc(n.id)+'" title="Clear this notification" aria-label="Clear this notification">×</button></span>'
      +(isNew?'<span class="fa"><button class="mini pri" data-act="keep" data-for="'+esc(i.id)+'">Keep</button><button class="mini" data-act="dismiss" data-for="'+esc(i.id)+'">Dismiss</button></span>':'')
      +'</div>';};
  const strips=$('#strips'); strips.classList.toggle('feed',isFeed);
  strips.innerHTML=top.length?top.map(isFeed?n=>frow(n):row).join('')
    :'<div class="empty">'+(!themes.length?'This radar has no slices yet. Ask '+esc(AGENT)+' to set it up.':isFeed?'Nothing new.':'Nothing here. Clear sky.')+'</div>';
  /* what did not fit the top is listed under it, the same rows; with nothing left the section is not there */
  $('#dock').innerHTML=rest.length?'<span class="lb num">'+(isFeed?'Earlier':'Lighter')+' · '+rest.length+'</span><div class="strips'+(isFeed?' feed':'')+'">'+rest.map(isFeed?n=>frow(n):(i,n)=>row(i,N+n)).join('')+'</div>':'';
  const dock=$('#dock'), shown=S.scope+'|'+S.theme+'|'+S.lens;
  dock.style.setProperty('--rows',Math.min(1.6,rest.length));
  if(shown!==dock.dataset.shown){dock.dataset.shown=shown;dock.scrollTop=0;}   /* another list: from its top */
  /* a scrollbar that takes room is given it beside the rows, so they stay as wide as the rows of the top list */
  dock.style.setProperty('--sb',(dock.offsetWidth-dock.clientWidth)+'px');
  renderDetail();
  revealRow();
  const rk=new Map(); if(!isFeed) top.forEach((i,n)=>rk.set(i.id,n+1)); return rk;
}
/* a notification's time (today as the hour, before that as the day) and its kind in words */
const RINGN={now:'Now',today:'Today',week:'This week',later:'Later',waiting:'Waiting',watch:'Watching'};
const KINDW={new:'new',up:'moved up',changed:'changed',closed:'closed itself',waiting:'wait ran out'};
const kindWords=n=>n.kind==='up'&&RINGN[n.ring]?'moved to '+RINGN[n.ring]:(KINDW[n.kind]||'changed');
function feedTime(at){
  const d=new Date(at), t=new Date(), p=x=>String(x).padStart(2,'0'); if(isNaN(d)) return '';
  return d.toDateString()===t.toDateString()?p(d.getHours())+':'+p(d.getMinutes()):MO[d.getMonth()]+' '+d.getDate();
}
/* where the lighter list scrolls in a box of its own, the open item's row is brought into it: once, as it opens,
   and never by moving the page */
let shownSel=null;
function revealRow(){
  if(S.sel===shownSel) return; shownSel=S.sel;
  const box=$('#dock'), r=S.sel&&box.querySelector('.strip.sel'); if(!r||box.scrollHeight<=box.clientHeight+1) return;
  const a=r.getBoundingClientRect(), b=box.getBoundingClientRect(), top=b.top+box.querySelector('.lb').offsetHeight+6;
  if(a.top<top) box.scrollTop-=top-a.top; else if(a.bottom>b.bottom-6) box.scrollTop+=a.bottom-b.bottom+6;
}
/* a small markdown: headings, lists, tasks, quotes, tables, links, bold, italic, code */
/* a picture in a note: ![what it is](a path beside the note). Only files of the radar's or the space's folder.
   The path is written as an address is: no space in it, %20 where the file's name has one; a (1) in it is fine. */
/* a file a note attaches: [what it is](a path beside the note), the same kind of path. It is a button with the
   file's kind on it: a tap opens the file in a pane (openAtt), and the backend works out and checks the path.
   A link to an address is an <a> only when it is http(s); any other scheme stays as the text it was written. */
let PICID='';   /* the item whose note is being drawn */
const unpct=s=>{try{return decodeURIComponent(s);}catch(e){return s;}};
const unesc=s=>s.replace(/&(amp|lt|gt|quot);/g,(m,c)=>({amp:'&',lt:'<',gt:'>',quot:'"'}[c]));
const attBad=new Map(), attKey=(id,href)=>id+'\n'+href;   /* why an attached file did not open, said under it */
function mdInline(t){
  let x=esc(t);
  /* code is kept aside: what is written in it is shown, not drawn */
  const codes=[];
  x=x.replace(/`([^`]+)`/g,(m,c)=>'\u0001'+(codes.push(c)-1)+'\u0001');
  x=x.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,(m,alt,src)=>/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src)?alt:'<img class="pic" loading="lazy" alt="'+alt+'" src="'+esc(A.url('/pic?file='+encodeURIComponent(FILE)+'&space='+encodeURIComponent(A.space.id||'')+'&id='+encodeURIComponent(PICID)+'&src='+encodeURIComponent(unesc(src))))+'">');
  x=x.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,'<a href="$2" target="_blank" rel="noopener">$1</a>');
  x=x.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,(m,label,href)=>{
    if(/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(href)) return m;
    const name=unpct(unesc(href)).split('/').pop(), kind=(name.match(/\.([a-z0-9]{1,5})$/i)||[])[1]||'file', why=attBad.get(attKey(PICID,unesc(href)));
    return '<button class="att'+(why?' bad':'')+'" data-att="'+href+'" title="Open '+esc(name)+' in a pane"><i>'+esc(kind)+'</i><span>'+label+'</span></button>'+(why?'<span class="attwhy">'+esc(why)+'</span>':'');});
  x=x.replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*]*)\*/g,'$1<i>$2</i>');
  return x.replace(/\u0001(\d+)\u0001/g,(m,n)=>'<code>'+codes[+n]+'</code>');
}
/* a tap on an attached file: the backend opens it beside the radar, or says why it will not */
async function openAtt(b){
  const i=byId.get(S.sel), href=b.dataset.att; if(!i||b.disabled) return;
  b.disabled=true;
  try{await A.post('/open',{file:FILE,space:A.space.id,id:i.id,href}); attBad.delete(attKey(i.id,href));}
  catch(e){attBad.set(attKey(i.id,href),e&&e.message?e.message:'That file did not open');}
  renderDetail();
}
const LI=/^\s*([-*]|\d+[.)])\s+/;
function md(src,ctx){
  ctx=ctx||{task:0};
  const Ls=String(src).replace(/\r/g,'').split('\n'); let h='',i=0,m;
  const block=l=>/^(#{1,4}\s|>|\|)/.test(l)||LI.test(l);
  while(i<Ls.length){
    const l=Ls[i];
    if(!l.trim()){i++;continue;}
    if((m=l.match(/^#{1,4}\s+(.*)$/))){h+='<h4>'+mdInline(m[1])+'</h4>';i++;continue;}
    if(/^>/.test(l)){const q=[];while(i<Ls.length&&/^>/.test(Ls[i])){q.push(Ls[i].replace(/^>\s?/,''));i++;}
      h+='<blockquote><button class="qc" data-act="copyq" title="Copy this text">⧉</button>'+md(q.join('\n'),ctx)+'</blockquote>';continue;}
    if(/^\|/.test(l)){const rows=[];while(i<Ls.length&&/^\|/.test(Ls[i])){rows.push(Ls[i]);i++;}
      const cells=r=>r.replace(/^\||\|\s*$/g,'').split('|').map(c=>c.trim());
      const hd=rows.length>1&&/^\|[\s:|-]+$/.test(rows[1]);
      h+='<table>'+(hd?'<thead><tr>'+cells(rows[0]).map(c=>'<th>'+mdInline(c)+'</th>').join('')+'</tr></thead>':'')+'<tbody>'
        +rows.slice(hd?2:0).map(r=>'<tr>'+cells(r).map(c=>'<td>'+mdInline(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';continue;}
    if(LI.test(l)){
      /* a list, with the lists inside it: a deeper indent is a sub-list of the item above */
      const rows=[];
      while(i<Ls.length&&LI.test(Ls[i])){rows.push({ind:Ls[i].match(/^\s*/)[0].replace(/\t/g,'    ').length,ord:/^\s*\d/.test(Ls[i]),t:Ls[i].replace(LI,'')});i++;}
      let k=0;
      const build=ind=>{const ord=rows[k].ord; let out='';
        while(k<rows.length&&rows[k].ind>=ind){
          if(rows[k].ind>ind){const sub=build(rows[k].ind); out=out?out.replace(/<\/li>$/,'')+sub+'</li>':'<li>'+sub+'</li>'; continue;}
          const t=rows[k++].t, tk=t.match(/^\[( |x|X)\]\s+(.*)$/);
          if(tk){const n=ctx.task++, on=tk[1]!==' ';out+='<li class="task'+(on?' done':'')+'"><input type="checkbox" data-task="'+n+'"'+(on?' checked':'')+'><span>'+mdInline(tk[2])+'</span></li>';}
          else out+='<li>'+mdInline(t)+'</li>';
        }
        return (ord?'<ol>':'<ul>')+out+(ord?'</ol>':'</ul>');};
      while(k<rows.length) h+=build(rows[k].ind);
      continue;}
    const para=[l];i++;
    while(i<Ls.length&&Ls[i].trim()&&!block(Ls[i])){para.push(Ls[i]);i++;}
    h+='<p>'+mdInline(para.join(' '))+'</p>';
  }
  return h;
}
function toggleTask(i,n){let k=-1;i.body=i.body.replace(/^(\s*(?:>\s?)*\s*(?:[-*]|\d+[.)])\s+)\[( |x|X)\]/gm,(m,a,b)=>(++k===n)?a+(b===' '?'[x]':'[ ]'):m);}
let softRender=false;
function renderDetail(){
  const el=$('#detail'), i=S.sel&&byId.get(S.sel);
  if(!i||i.done){el.className='detail';el.dataset.item='';el.innerHTML=sweepCard();S.edit=null;return;}
  if(S.edit&&S.edit!==i.id) S.edit=null;
  const same=el.dataset.item===i.id, ae=document.activeElement;
  if(softRender&&same&&ae&&el.contains(ae)&&/^(INPUT|TEXTAREA)$/.test(ae.tagName)) return;
  const keep=same&&el.querySelector('.body')?el.querySelector('.body').scrollTop:0;
  el.className='detail item'+(S.tall?' tall':''); el.dataset.item=i.id;
  const [w,al]=when(i), hue=''+hueOf(i.area)+'';
  const src=i.source, isUrl=/^https?:/.test(src.ref||''), ago=-daysTo(src.when);
  const agoT=ago<=0?(ago===0?'today':fmtDate(src.when)):(ago===1?'yesterday':ago+' days ago');
  const ref=refLabel(src);
  const ring=RINGS.indexOf(i.urgency);
  const refH=ref?(isUrl?' <a href="'+esc(src.ref)+'" target="_blank" rel="noopener">'+esc(ref)+' ↗</a>':' '+esc(ref)):'';
  const srcT='<b>'+esc(SRC[src.type]||src.type)+'</b>'+refH+' <span>· '+agoT+'</span>';
  const isNew=i.origin==='new', editing=S.edit===i.id;
  const note='<section class="d-note">'+(editing
      ?'<header><span class="lbl">Note · markdown</span><button class="mini" data-act="cancelnote">Cancel</button><button class="mini pri" data-act="savenote">Save <kbd>⌘↵</kbd></button></header><textarea id="notein" spellcheck="false" placeholder="Write the text you will send, a checklist, anything. '+esc(AGENT)+' can write here too.">'+esc(i.body||'')+'</textarea>'
      :(i.body?'<header><span class="lbl">Note</span><button class="mini" data-act="copynote" title="Copy the whole note">Copy</button><button class="mini" data-act="editnote" title="Edit the note (e)">Edit <kbd>e</kbd></button></header><div class="md">'+(PICID=i.id,md(i.body))+'</div>'
              :'<button class="add" data-act="editnote">+ Add a note. Markdown works, and '+esc(AGENT)+' can write here too.</button>'))+'</section>';
  const sent=S.sent.filter(x=>x.id===i.id), acts=i.actions||[];
  if(S.draft&&S.draft.id!==i.id) S.draft=null;
  const dr=S.draft;
  /* beside the map the box sits right under the chips; on a narrow screen it stays by the thumb */
  const inl=sideBySide();
  const ask='<form class="ask'+(dr&&dr.text.trim()?' ready':'')+'" id="askform"><textarea id="askin" rows="1" placeholder="Tell '+esc(AGENT)+' what to do with this…" autocomplete="off" enterkeyhint="send">'+esc(dr?dr.text:'')+'</textarea><button title="Send to the chat (Enter)">↑</button></form>';
  const sug=(acts.length||sent.length||inl)?'<section class="d-sug">'+(acts.length?'<span class="lbl"><i></i>'+esc(AGENT)+' can · tap to see the message, then send</span><div class="sug">'+acts.map((a,n)=>'<button data-sug="'+n+'" class="'+(sent.some(x=>x.n===n)?'sent':'')+(dr&&dr.n===n?' armed':'')+'" title="'+esc(a.prompt)+'">'+esc(a.label)+'</button>').join('')+'</div>':'')
    +(inl?ask:'')
    +(sent.length?'<div class="d-log">'+sent.slice(-2).map(x=>'<div><span>'+esc(x.text)+'</span></div>').join('')+'</div>':'')+'</section>':'';
  el.innerHTML='<button class="grab" aria-label="Drag to resize the sheet. Tap to make it taller or shorter."></button><div class="body" style="--hue:'+hue+'">'
    +'<div class="d-top"><div class="d-ico">'+esc(i.icon)+'</div><div><h3>'+esc(i.title)+'</h3>'
    +'<div class="d-meta"><span class="th">'+esc(areaName(i.area))+' · '+esc(i.theme)+'</span><span class="wh'+(al?' alert':'')+'">'+esc(w)+'</span>'
    +(i.effort?'<span>'+esc(i.effort)+'</span>':'')+(i.stale?'<span>stale</span>':'')
    +(i.people&&i.people.length?'<span>with '+esc(i.people.join(', '))+'</span>':'')+'</div></div>'
    +'<button class="d-x" data-act="close" title="Close (Esc)">×</button></div>'
    +(i.next?'<div class="d-next"><label>Next</label><p>'+esc(i.next)+'</p></div>':'')
    +sug
    +(i.sub?'<p class="d-sub">'+esc(i.sub)+'</p>':'')
    +note
    +(isNew?'<div class="d-new"><i></i><span>'+esc(AGENT)+' found this in '+srcT+'. Not on your radar yet.</span></div>'
           :'<div class="d-src">On your radar, from '+srcT+'</div>')
    +'</div>'+(inl?'':'<div class="d-foot">'+ask+'</div>')+'<div class="d-act">'
    +(isNew?'<button class="btn pri" data-act="keep">Keep <kbd>y</kbd></button><button class="btn" data-act="dismiss">Dismiss <kbd>x</kbd></button><span class="sep"></span>':'')
    +'<button class="btn'+(isNew?'':' pri')+'" data-act="done">Done <kbd>d</kbd></button>'
    +(ring>=0&&ring<3?'<button class="btn" data-act="later">Later <kbd>s</kbd></button>':'')
    +(ring>0||ring<0?'<button class="btn" data-act="sooner">Sooner <kbd>S</kbd></button>':'')
    +'</div>';
  const body=el.querySelector('.body'); if(keep) body.scrollTop=keep;
  growAsk(); applySheet();
  if(S.focusAsk){S.focusAsk=false;const a=$('#askin');a.focus();a.setSelectionRange(a.value.length,a.value.length);}
  if(editing&&S.focusNote){S.focusNote=false;const ta=$('#notein');ta.style.height=Math.min(420,Math.max(150,ta.scrollHeight+4))+'px';ta.focus();ta.setSelectionRange(ta.value.length,ta.value.length);}
}
function growAsk(){const a=$('#askin'); if(!a) return; a.style.height='auto'; a.style.height=Math.min(132,a.scrollHeight+2)+'px';}
/* the sheet on a narrow screen: as tall as Tony dragged it */
function applySheet(){
  const el=$('#detail'), on=!sideBySide()&&el.classList.contains('item')&&S.sheetH;
  el.style.height=on?S.sheetH+'px':''; el.style.maxHeight=on?'none':'';
}
/* every custom action is a message to the agent's conversation, with the item as context: the backend types it */
let echoT=0;
async function sendToChat(text,i,n){
  text=String(text||'').trim(); if(!text||!i) return;
  const ctx=i.icon+' '+i.title, rec={id:i.id,n:n==null?-1:n,text};
  S.sent.push(rec); S.draft=null; render(false);
  const e=$('#echo'), show=(lbl,bad)=>{e.innerHTML='<span class="lbl'+(bad?' bad':'')+'">'+esc(lbl)+'</span><div class="ctx">'+esc(ctx)+'</div><p>'+esc(text)+'</p>';
    e.classList.add('on'); clearTimeout(echoT); echoT=setTimeout(()=>e.classList.remove('on'),bad?9000:5200);};
  show('↗ Sending to the chat…');
  try{
    const r=await A.post('/tell',{file:FILE,pane:A.pane.id,terminal:A.conv&&A.conv.terminal,space:A.space.id,id:i.id,text});
    const t=await A.get('/told',{n:r.n});
    if(t.state!=='sent') throw new Error(t.error||'the message did not go');
    show('↗ Sent to '+(r.agent||AGENT));
  }catch(err){
    S.sent.splice(S.sent.indexOf(rec),1); if(S.sel===i.id) S.draft={id:i.id,n:rec.n,text};
    show('Not sent: '+(err&&err.message||'no agent to tell'),true);
  }
  render(false);
}
function copyText(t,msg){
  const ok=()=>toast(msg||'Copied');
  const old=()=>{const ta=document.createElement('textarea');ta.value=t;ta.style.cssText='position:fixed;left:0;top:0;opacity:0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');}catch(e){}ta.remove();ok();};
  if(navigator.clipboard&&window.isSecureContext) navigator.clipboard.writeText(t).then(ok,old); else old();
}
function sweepCard(){

  const lv=live().filter(inScope), nw=lv.filter(i=>i.origin==='new'), wt=lv.filter(i=>bandOf(i.urgency)==='orbit').sort((a,b)=>waitDays(b)-waitDays(a));
  const by={}; nw.forEach(i=>by[i.source.type]=(by[i.source.type]||0)+1);
  const srcs=Object.entries(by).sort((a,b)=>b[1]-a[1]), mx=srcs.length?srcs[0][1]:1;
  const sn=scopeName();
  let h='<div class="body sw" style="display:block;overflow:auto">';
  h+='<span class="lbl">Found for you, and waiting'+(sn?' · '+esc(sn):'')+'</span>';
  if(nw.length){
    h+='<h4><span class="num">'+nw.length+' not kept yet</span><small>found for you, not on the radar yet</small></h4>';
    h+='<div class="srcs">'+srcs.map(([k,n])=>'<div class="src"><span>'+esc(SRC[k]||k)+'</span><u><i style="width:'+Math.round(n/mx*100)+'%"></i></u><span class="num">'+n+'</span></div>').join('')+'</div>';
  }else h+='<h4>All kept<small>everything here is already yours</small></h4><div style="height:10px"></div>';
  h+='<span class="lbl">Waiting on others</span>';
  h+=wt.length?'<div class="wt">'+wt.map(i=>{const w=waitDays(i);return '<button data-id="'+esc(i.id)+'"><span class="em">'+esc(i.icon)+'</span><span>'+esc(i.title)+'</span><em class="num">'+(i.urgency==='watch'?'watching':(w?w+' days':(daysTo(i.source.when)>0?'check '+fmtDate(i.source.when):'since today')))+'</em></button>';}).join('')+'</div>'
    :'<p style="margin:0;color:var(--ink3);font-size:12.5px">Nobody owes you anything here.</p>';
  h+='</div>';
  if(nw.length) h+='<div class="d-act"><button class="btn" data-act="review">Review them</button><button class="btn" data-act="keepall">Keep all '+nw.length+'</button><span class="sp"></span></div>';
  return h;
}

/* ───── render and tween ───── */
function render(animate){
  if(S.theme&&!themeOf(S.theme)){S.theme=null;S.lens=S.prevLens;}
  if(S.scope!=='all'&&!areaOf(S.scope)) S.scope='all';
  if(S.sel){const i=byId.get(S.sel); if(!i||!inScope(i)){S.sel=null;S.tall=false;}}
  measure();
  L=computeLayout();
  const target=new Map(L.sectors.map(s=>[s.key,[s.a0,s.a1]]));
  renderHeader();
  const rk=renderPanel();
  renderCrumb(); syncRings(); syncBlips(rk);
  cancelAnimationFrame(anim);
  const from=new Map(cur), can=animate&&from.size&&!matchMedia('(prefers-reduced-motion:reduce)').matches;
  if(!can){cur=target;drawScope(cur);syncMapLabels();}
  else{
    mapLabs.forEach(e=>e.remove()); mapLabs=[]; labelled.clear();
    const t0=performance.now(), D=500;
    const tick=t=>{
      let k=Math.min(1,(t-t0)/D); const e=1-Math.pow(1-k,3.2);
      const m=new Map();
      for(const [key2,b] of target){const a=from.get(key2)||b;m.set(key2,[a[0]+(b[0]-a[0])*e,a[1]+(b[1]-a[1])*e]);}
      cur=m;drawScope(m);
      if(k<1) anim=requestAnimationFrame(tick); else{syncMapLabels();showTag();}
    };
    anim=requestAnimationFrame(tick);
  }
  showTag(); writeHash();
}
function sweep(){
  if(S.still) return;
  const {cx,cy,R}=G, a=26*DEG;
  $('#sweep').innerHTML='<g id="sweepg" style="transform-origin:'+cx+'px '+cy+'px"><path class="sweeptrail" d="M'+cx+' '+cy+'L'+(cx-R*Math.sin(a)).toFixed(1)+' '+(cy-R*Math.cos(a)).toFixed(1)+'A'+R+' '+R+' 0 0 1 '+cx+' '+(cy-R)+'Z"/><line class="sweepline" x1="'+cx+'" y1="'+cy+'" x2="'+cx+'" y2="'+(cy-R)+'"/></g>';
  scopeEl.classList.remove('sweeping'); void scopeEl.offsetWidth; scopeEl.classList.add('sweeping');
}

/* ───── actions ───── */
const undo=[]; let toastT=0;
function toast(msg,canUndo){
  const t=$('#toast'); t.innerHTML='<span>'+esc(msg)+'</span>'+(canUndo?'<button data-act="undo">Undo <kbd style="background:none;color:inherit;border-color:currentColor;opacity:.7">z</kbd></button>':'');
  t.classList.add('on'); clearTimeout(toastT); toastT=setTimeout(()=>t.classList.remove('on'),4200);
}
function setScope(sc){S.scope=sc; if(S.theme){S.theme=null;S.lens=S.prevLens;} render(true);}
function setTheme(k){
  if(!k||S.theme===k){ if(S.theme){S.theme=null;S.lens=S.prevLens;} }
  else{ if(!S.theme) S.prevLens=S.lens; S.theme=k; S.scope=k.split('/')[0]; S.lens='all'; }
  render(true);
}
function setLens(l){S.lens=l;render(false);}
function select(id){S.sel=(id&&S.sel===id)?null:id; hoverId=null; render(false);}
function step(d){
  const list=ranked(); if(!list.length) return;
  let n=list.findIndex(i=>i.id===S.sel);
  n=n<0?(d>0?0:list.length-1):(n+d+list.length)%list.length;
  S.sel=list[n].id; render(false);
}
function cycleTheme(d){
  /* always clockwise round the whole dial, through every slice, whatever its colour */
  const pool=L.sectors;
  let n=pool.findIndex(s=>s.key===S.theme);
  if(n<0){const own=pool.map((s,x)=>s.area===S.scope?x:-1).filter(x=>x>=0); n=own.length?(d>0?own[0]:own[own.length-1]):(d>0?0:pool.length-1);}
  else n=(n+d+pool.length)%pool.length;
  const k=pool[n].key; if(!S.theme) S.prevLens=S.lens; S.theme=k; S.scope=k.split('/')[0]; S.lens='all'; render(true);
}
function nextAfter(id){const list=ranked(), n=list.findIndex(i=>i.id===id); return list.length>1&&n>=0?list[(n+1)%list.length].id:null;}
/* every change goes to the backend, the only writer of the file; what comes back is the file as it is now */
async function send(ops){
  try{const d=await A.post('/op',{file:FILE,space:A.space.id,pane:A.pane.id,terminal:A.conv&&A.conv.terminal,ops}); setData(d); return d;}
  catch(e){toast(e&&e.message?e.message:'That did not work'); try{await reload();}catch(x){} render(false); return null;}
}
function change(ops,back,msg,animate,after){
  return send(ops).then(d=>{ if(!d) return; if(back) undo.push(back); if(after) after(d); render(!!animate); if(msg) toast(msg,!!back); });
}
function act(a,id){
  const i=byId.get(id||S.sel);
  if(a==='undo'){const u=undo.pop(); if(u) send(u.ops).then(d=>{ if(!d) return; if(u.sel&&byId.has(u.sel)) S.sel=u.sel; render(true); toast('Undone'); }); return;}
  /* the items not kept yet: in the feed where it tells of them, else the first of them is opened */
  if(a==='review'){ if(notes().length){setLens('new');return;}
    const f=live().filter(x=>inScope(x)&&x.origin==='new').sort((x,y)=>score(y)-score(x))[0]; if(f){ if(!inLens(f)) S.lens='all'; S.sel=f.id; render(false); } return;}
  if(a==='keepall'){const nw=live().filter(x=>inScope(x)&&x.origin==='new'); if(!nw.length) return;
    const ns=[].concat(...nw.map(x=>notesOf(x.id,'new')));
    change(nw.map(x=>({op:'keep',id:x.id})).concat(clearOps(ns)),{ops:nw.map(x=>({op:'set',id:x.id,patch:{new:true}})).concat(unclearOps(ns))},'Kept '+nw.length+' on the radar',false); return;}
  if(a==='clearall'){clearNotes(notes().map(n=>n.id));return;}
  if(a==='close'){S.sel=null;S.tall=false;S.sheetH=0;render(false);return;}
  if(a==='sheet'){S.tall=!S.tall;S.sheetH=0;render(false);return;}
  if(!i) return;
  if(a==='editnote'){S.edit=i.id;S.focusNote=true;S.tall=true;S.sheetH=0;render(false);return;}
  if(a==='cancelnote'){S.edit=null;render(false);return;}
  if(a==='savenote'){const ta=$('#notein'); if(!ta){S.edit=null;render(false);return;}
    const was=i.body, text=ta.value.replace(/\s+$/,''); S.edit=null;
    change([{op:'note',id:i.id,text}],{ops:[{op:'note',id:i.id,text:was}],sel:i.id},'Note saved',false); return;}
  if(a==='copynote'){copyText(i.body,'Note copied');return;}
  const short=i.title.slice(0,46)+(i.title.length>46?'…':'');
  /* what the user settles on an item settles what the feed said of it: its notifications are cleared with it.
     From a row of the feed (the item is not the open one) the open item stays as it is. */
  const here=i.id===S.sel;
  if(a==='done'||a==='dismiss'){
    const nx=nextAfter(i.id), ns=notesOf(i.id);
    change([{op:a,id:i.id}].concat(clearOps(ns)),{ops:[{op:'restore',id:i.id}].concat(unclearOps(ns)),sel:here?i.id:null},(a==='done'?'Done: ':'Dismissed: ')+short,true,()=>{if(here) S.sel=nx;});
  }else if(a==='keep'){
    if(i.origin!=='new') return; const nx=S.lens==='new'?nextAfter(i.id):i.id, ns=notesOf(i.id,'new');
    change([{op:'keep',id:i.id}].concat(clearOps(ns)),{ops:[{op:'set',id:i.id,patch:{new:true}}].concat(unclearOps(ns)),sel:here?i.id:null},'Kept on the radar',false,()=>{if(here) S.sel=nx;});
  }else if(a==='later'||a==='sooner'){
    const was=i.urgency, n=RINGS.indexOf(was); let to;
    if(a==='later') to=n>=0&&n<3?RINGS[n+1]:null; else to=n>0?RINGS[n-1]:(n<0?'week':null);
    if(!to) return;
    change([{op:'set',id:i.id,patch:{ring:to}}],{ops:[{op:'set',id:i.id,patch:{ring:was}}],sel:i.id},(a==='later'?'Pushed to ':'Pulled to ')+{now:'now',today:'today',week:'this week',later:'later'}[to],true);
  }else if(a==='open') openUrl(i.source.ref||'');
}
function openUrl(u){ if(/^https?:/.test(u)) Promise.resolve(A.openLink(u)).then(ok=>{if(!ok) window.open(u,'_blank','noopener');},()=>window.open(u,'_blank','noopener'));}
/* clearing is reading: the notification leaves the list, its item is as it was */
function clearNotes(ns){ if(ns.length) change(clearOps(ns),{ops:unclearOps(ns)},ns.length===1?'Cleared':'Cleared '+ns.length+' updates',false);}
/* the agent's hand on the pane: `aimeros radar focus | select | lens | scope` arrive here */
function run(cmd,quiet){
  const m=String(cmd).trim().match(/^(\S+)\s*([\s\S]*)$/); if(!m) return false;
  const v=m[1].toLowerCase(), a=m[2].trim(), an=!quiet;
  if(v==='scope'&&(a==='all'||areaOf(a))){S.scope=a; if(S.theme){S.theme=null;S.lens=S.prevLens;} render(an);}
  else if(v==='focus'){const t=themeOf(a);
    if(t){ if(S.theme!==t.key){ if(!S.theme) S.prevLens=S.lens; S.theme=t.key;S.scope=t.area;S.lens='all'; } }
    else if(S.theme){S.theme=null;S.lens=S.prevLens;}
    render(an);}
  else if(v==='lens'&&LENSES.some(l=>l[0]===a)){S.lens=a;render(false);}
  else if(v==='select'){const i=byId.get(a);
    if(i){ if(S.theme&&key(i)!==S.theme){S.theme=null;S.lens=S.prevLens;} if(S.scope!=='all'&&i.area!==S.scope) S.scope='all'; if(!inLens(i)) S.lens='all'; S.sel=i.id; }
    else S.sel=null;
    render(an);}
  else return false;
  return true;
}
window.radar={run,state:()=>({scope:S.scope,theme:S.theme,lens:S.lens,sel:S.sel,slices:themes.map(t=>t.key),items:items.length,feed:feed.length})};
function addItem(title){
  title=title.trim(); if(!title) return;
  const t=addTarget();
  if(!t){toast('This radar has no slice yet');return;}
  send([{op:'add',fields:{title,slice:t.key,ring:'today'}}]).then(d=>{ if(!d) return; const id=d.ids[0];
    undo.push({ops:[{op:'remove',id}]}); S.sel=id; const it=byId.get(id); if(it&&!lit(it)){S.lens='today';} render(true); toast('Added to today · '+t.name,true);});
}
const addTarget=()=>S.theme?themeOf(S.theme):(themes.find(t=>S.scope==='all'||t.area===S.scope)||themes[0]);
function openAdd(on){
  const b=$('#addbox'); b.classList.toggle('on',on);
  if(on){const t=addTarget(); $('#addhint').textContent=t?'Lands in today, '+areaName(t.area)+' · '+t.name+'. Enter to add.':'Add a slice first.'; $('#addin').value=''; $('#addin').focus();}
}

/* ───── events ───── */
blipsEl.addEventListener('click',e=>{const b=e.target.closest('.blip'); if(!b) return;
  const i=byId.get(b.dataset.id), p=L.pos.get(b.dataset.id);
  /* on a phone a dot is too small to hit: the tap opens its slice, where it grows */
  if(i&&p&&p.px<22&&key(i)!==S.theme&&(innerWidth<520||matchMedia('(pointer:coarse)').matches)){setTheme(key(i));return;}
  select(b.dataset.id);});
blipsEl.addEventListener('mouseover',e=>{const b=e.target.closest('.blip'); if(b){hoverId=b.dataset.id;showTag();hot(hoverId,true);}});
blipsEl.addEventListener('mouseout',e=>{const b=e.target.closest('.blip'); if(b){hot(hoverId,false);hoverId=null;showTag();}});
function hot(id,on){
  const b=blipEls.get(id); if(b) b.classList.toggle('hot',on);
  document.querySelectorAll('.dock button').forEach(x=>x.classList.toggle('hot',on&&x.dataset.id===id));
}
svg.addEventListener('click',e=>{
  const w=e.target.closest('[data-key]'); if(w){setTheme(w.dataset.key);return;}
  if(e.target.closest('[data-hub]')){ if(S.theme||S.scope!=='all'){S.theme=null;S.scope='all';S.lens=S.prevLens||'today';render(true);} }
});
$('#crumb').addEventListener('click',e=>{
  const n=e.target.closest('[data-nav]'); if(n){const d=+n.dataset.nav; d?cycleTheme(d):setTheme(null); return;}
  const b=e.target.closest('[data-scope]'); if(b) setScope(b.dataset.scope);
});
labsEl.addEventListener('click',e=>{
  const g=e.target.closest('.ringlab'); if(g&&g.dataset.lens) setLens(S.lens===g.dataset.lens?'all':g.dataset.lens);
});
$('#seg').addEventListener('click',e=>{const b=e.target.closest('[data-scope]'); if(b) setScope(b.dataset.scope);});
(function(){
  let drag=false;
  const set=x=>{const r=stageEl.getBoundingClientRect();S.split=Math.max(.12,Math.min(.88,(x-r.left)/r.width));render(false);};
  splitEl.addEventListener('pointerdown',e=>{drag=true;splitEl.setPointerCapture(e.pointerId);splitEl.classList.add('drag');document.body.classList.add('dragging');e.preventDefault();});
  splitEl.addEventListener('pointermove',e=>{if(drag) set(e.clientX);});
  const end=()=>{if(!drag) return;drag=false;splitEl.classList.remove('drag');document.body.classList.remove('dragging');try{A.store.set('split',S.split);}catch(e){}};
  splitEl.addEventListener('pointerup',end); splitEl.addEventListener('pointercancel',end);
  splitEl.addEventListener('dblclick',()=>{S.split=null;try{A.store.set('split',null);}catch(e){} render(false);});
  splitEl.addEventListener('keydown',e=>{if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight') return; const r=stageEl.getBoundingClientRect(), now=scopeEl.clientWidth+(e.key==='ArrowLeft'?-32:32); set(r.left+now); try{A.store.set('split',S.split);}catch(x){} e.preventDefault();e.stopPropagation();});
})();
$('#lens').addEventListener('click',e=>{const b=e.target.closest('[data-lens]'); if(b) setLens(b.dataset.lens);});
$('#selma').addEventListener('click',()=>{ if(!notes().length&&feed.length){S.theme=null;S.scope='all';} S.lens='new'; render(true); });
const panel=document.querySelector('.panel');
panel.addEventListener('click',e=>{
  const sg=e.target.closest('[data-sug]'); if(sg){const i=byId.get(S.sel), n=+sg.dataset.sug; if(!i||!i.actions[n]) return;
    /* first tap shows the message in the box, where it can be changed; the arrow sends it */
    if(S.draft&&S.draft.n===n) S.draft=null; else{S.draft={id:i.id,n,text:i.actions[n].prompt}; S.focusAsk=!matchMedia('(pointer:coarse)').matches;}
    render(false); return;}
  const at=e.target.closest('[data-att]'); if(at){openAtt(at);return;}
  const fc=e.target.closest('[data-clear]'); if(fc){clearNotes([fc.dataset.clear]);return;}
  const fr=e.target.closest('[data-ref]'); if(fr){openUrl(fr.dataset.ref);return;}
  const a=e.target.closest('[data-act]');
  if(a&&a.dataset.act==='copyq'){const q=a.closest('blockquote').cloneNode(true);q.querySelectorAll('.qc').forEach(x=>x.remove());const holder=document.createElement('div');holder.style.cssText='position:fixed;left:-9999px;top:0;white-space:pre-wrap';holder.appendChild(q);document.body.appendChild(holder);const t=q.innerText.trim();holder.remove();copyText(t,'Text copied');return;}
  if(a){act(a.dataset.act,a.dataset.for);return;}
  if(e.target.closest('#detail')) return;
  const b=e.target.closest('[data-id]'); if(b) select(b.dataset.id);
});
(function(){
  let g=null; const det=$('#detail');
  det.addEventListener('pointerdown',e=>{const gr=e.target.closest('.grab'); if(!gr) return;
    g={y:e.clientY,h:det.offsetHeight,moved:false,id:e.pointerId}; try{gr.setPointerCapture(e.pointerId);}catch(x){} det.style.transition='none'; e.preventDefault();});
  det.addEventListener('pointermove',e=>{ if(!g||e.pointerId!==g.id) return;
    const dy=g.y-e.clientY; if(Math.abs(dy)>5) g.moved=true; if(!g.moved) return;
    S.sheetH=Math.round(Math.max(96,Math.min(innerHeight-56,g.h+dy))); applySheet();});
  const end=e=>{ if(!g||e.pointerId!==g.id) return; const moved=g.moved; g=null; det.style.transition='';
    if(!moved){act('sheet');return;}
    if(S.sheetH<innerHeight*.2){act('close');return;}
    S.tall=false; applySheet();};
  det.addEventListener('pointerup',end); det.addEventListener('pointercancel',end);
})();
panel.addEventListener('change',e=>{const c=e.target.closest('[data-task]'), i=byId.get(S.sel); if(c&&i){toggleTask(i,+c.dataset.task);render(false);send([{op:'note',id:i.id,text:i.body}]).then(d=>{if(d) render(false);});}});
panel.addEventListener('submit',e=>{e.preventDefault();const inp=$('#askin'), i=byId.get(S.sel); if(inp&&inp.value.trim()){const v=inp.value, n=S.draft?S.draft.n:null;inp.value='';inp.blur();sendToChat(v,i,n);}});
panel.addEventListener('input',e=>{ if(e.target.id!=='askin') return; const i=byId.get(S.sel); if(!i) return;
  S.draft=e.target.value?{id:i.id,n:S.draft?S.draft.n:-1,text:e.target.value}:null;
  $('#askform').classList.toggle('ready',!!e.target.value.trim()); if(!S.draft) document.querySelectorAll('.sug .armed').forEach(x=>x.classList.remove('armed')); growAsk(); });
panel.addEventListener('keydown',e=>{
  if(e.target.id==='notein'){ if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){act('savenote');e.preventDefault();} else if(e.key==='Escape'){act('cancelnote');e.preventDefault();e.stopPropagation();} }
  else if(e.target.id==='askin'){
    if(e.key==='Escape'){ if(S.draft){S.draft=null;render(false);} else e.target.blur(); e.stopPropagation(); }
    else if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('#askform').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}
  }
});
panel.addEventListener('mouseover',e=>{const b=e.target.closest('[data-id]'); if(b){const el=blipEls.get(b.dataset.id); if(el) el.classList.add('hot');}});
panel.addEventListener('mouseout',e=>{const b=e.target.closest('[data-id]'); if(b){const el=blipEls.get(b.dataset.id); if(el) el.classList.remove('hot');}});
$('#toast').addEventListener('click',e=>{if(e.target.closest('[data-act]')) act('undo');});
$('#addbtn').addEventListener('click',()=>openAdd(!$('#addbox').classList.contains('on')));
$('#addin').addEventListener('keydown',e=>{e.stopPropagation(); if(e.key==='Enter'){addItem(e.target.value);openAdd(false);} if(e.key==='Escape') openAdd(false);});
$('#helpbtn').addEventListener('click',()=>$('#help').classList.toggle('on'));
$('#help').addEventListener('click',e=>{if(e.target===e.currentTarget) e.currentTarget.classList.remove('on');});
document.addEventListener('keydown',e=>{
  if(e.metaKey||e.ctrlKey||e.altKey) return;
  if(/^(INPUT|TEXTAREA)$/.test((e.target.tagName||''))) return;
  const k=e.key, help=$('#help');
  if(help.classList.contains('on')){ if(k==='Escape'||k==='?') help.classList.remove('on'); return; }
  const lens={'1':'today','2':'week','3':'later','4':'waiting','5':'new','0':'all'}[k];
  if(lens){setLens(lens);}
  else if(k==='a') setScope('all');
  else if(areas.some(x=>areaKey(x)===k)) setScope(areas.find(x=>areaKey(x)===k).key);
  else if(k===']') cycleTheme(1);
  else if(k==='[') cycleTheme(-1);
  else if(k==='j'||k==='ArrowDown') step(1);
  else if(k==='k'||k==='ArrowUp') step(-1);
  else if(k==='d') act('done');
  else if(k==='x') act('dismiss');
  else if(k==='y') act('keep');
  else if(k==='s') act('later');
  else if(k==='S') act('sooner');
  else if(k==='o'||k==='Enter'){ if(document.activeElement&&document.activeElement.tagName==='BUTTON'&&k==='Enter') return; act('open'); }
  else if(k==='z') act('undo');
  else if(k==='e'){ if(S.sel) act('editnote'); }
  else if(k==='t'){ const inp=$('#askin'); if(inp) inp.focus(); }
  else if(k==='c'||k==='+') openAdd(true);
  else if(k==='r') sweep();
  else if(k==='?') help.classList.add('on');
  else if(k==='Escape'){
    if($('#addbox').classList.contains('on')) openAdd(false);
    else if(S.sel){S.sel=null;render(false);}
    else if(S.theme) setTheme(null);
    else if(S.scope!=='all') setScope('all');
    else if(S.lens!=='today') setLens('today');
  }else return;
  e.preventDefault();
});
let rz=0; addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(()=>{softRender=true;render(false);softRender=false;},60);});

/* ───── boot: the file, then what the backend says as it happens ───── */
async function reload(){
  setData(await A.get('/radar',{file:FILE,space:A.space.id,pane:A.pane.id,terminal:A.conv&&A.conv.terminal}));
}
let refT=0;
function refresh(){clearTimeout(refT);refT=setTimeout(async()=>{try{await reload();}catch(e){return;} softRender=true;render(true);softRender=false;},90);}
/* the agent's commands come down a stream; where the stream does not open (a phone over plain HTTP has few
   connections to spare) the pane asks every few seconds instead. Each command has a number, heard once. */
let liveS=null, liveT=0, liveOk=false, lastN=-1, lastSig='', pollT=0;
function hear(c){ if(!c||c.n<=lastN) return; lastN=c.n; run(c.cmd); }
function openLive(){
  if(liveS||!A.visible) return;
  const s=liveS=A.stream('/live',{file:FILE,pane:A.pane.id,since:lastN},m=>{
    if(!m) return;
    if(m.t==='hello') liveOk=true;
    else if(m.t==='cmd') hear(m);
    else if(m.t==='changed') refresh();
  });
  s.done.then(()=>{ if(liveS===s){liveS=null;liveOk=false;} clearTimeout(liveT); if(A.visible) liveT=setTimeout(openLive,4000); });
}
function closeLive(){clearTimeout(liveT); const s=liveS; liveS=null; liveOk=false; if(s) s.close();}
async function poll(){
  clearTimeout(pollT);
  if(A.visible&&!liveOk){
    try{const r=await A.get('/poll',{file:FILE,since:lastN});
      (r.cmds||[]).forEach(hear); if(lastN<0) lastN=r.seq;
      if(lastSig&&r.sig!==lastSig) refresh(); lastSig=r.sig;
    }catch(e){}
  }
  pollT=setTimeout(poll,liveOk?6000:2200);
}
(async()=>{
  try{
    await A.ready; FILE=A.pane.file; TS=A.textScale||1;
    if(!FILE) throw new Error('This pane has no radar file. Open one with: aimeros radar open');
    try{const v=await A.store.get('split'); if(v>0&&v<1) S.split=v;}catch(e){}
    try{const st=await A.store.get('view:'+FILE); if(st&&typeof st==='object'){ if(st.scope) S.scope=st.scope; if(st.theme) S.theme=st.theme; if(st.lens) S.lens=st.lens; if(st.prevLens) S.prevLens=st.prevLens; }}catch(e){}
    await reload();
  }catch(e){
    const f=document.createElement('div'); f.className='fatal'; f.innerHTML='<div><b>The radar could not open</b>'+esc(e&&e.message||e)+'</div>'; document.body.appendChild(f); return;
  }
  render(false);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{document.body.classList.add('ready');sweep();}));
  A.on('file',refresh);
  A.on('conv',refresh);
  A.on('visible',v=>{ if(v){openLive();refresh();} else closeLive(); });
  A.on('textScale',v=>{TS=v||1;twc.clear();render(false);});
  A.on('theme',()=>render(false));
  openLive(); pollT=setTimeout(poll,2500);
  /* what a thing in the pane is, when the user points at it for the agent */
  A.refFor=el=>{
    if(!el||!el.closest) return null;
    const b=el.closest('[data-id]'), det=el.closest('#detail'), id=b?b.dataset.id:(det?S.sel:null), i=id&&byId.get(id);
    if(i) return {el:b||det,kind:'radar item',label:'Radar · '+areaName(i.area)+' · '+i.theme+' · '+i.title+' ['+i.id+']',text:i.next||i.sub||i.title};
    const k=el.closest('[data-key]'); if(k) return {el:k,kind:'radar slice',label:'Radar · slice '+k.dataset.key};
    return null;
  };
})();
})();
