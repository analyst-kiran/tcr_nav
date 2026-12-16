// ═══ LIVE NAV ════════════════════════════════════════════════════════════════
// Daily AMFI data published by the tcr_nav GitHub job:
//   nav_data.js  (window.TCR_NAV)   latest NAV + returns per Regular-Growth scheme
//   bench_px.js  (window.TCR_BENCH) daily NAVs of ETFs that track each benchmark
// Before each run, matched fund rows get the latest NAV, NAV date, trailing and calendar returns.
// Benchmark rows are anchored at the exact levels implied by the uploaded vendor file and rolled
// to the same date with their tracker ETF (or composite), so funds and benchmarks share one date.
// Risk ratios, corpus, ratings and categories still come from the uploaded monthly files.
const LIVE_URLS=['__LIVE_URL__','nav_data.js'];
const LIVE_BENCH_URLS=LIVE_URLS.map(u=>u.replace('nav_data.js','bench_px.js'));
let LIVE_ON=(()=>{try{return localStorage.getItem('tcr_live')!=='0'}catch(e){return true}})();
let LIVE_INFO={tr:0,cy:0,funds:0,unmatched:[],bench:0,benchStale:[]};
function liveLoad(urls,flag){
  return new Promise(res=>{
    let i=0;const next=()=>{
      if(window[flag])return res(true);
      if(i>=urls.length)return res(false);
      const s=document.createElement('script');
      s.src=urls[i++]+'?h='+new Date().toISOString().slice(0,13); // fresh copy each hour
      s.onload=()=>window[flag]?res(true):next();s.onerror=next;
      document.head.appendChild(s);
    };next();
  });
}
const LIVE_READY=Promise.race([
  Promise.all([liveLoad(LIVE_URLS,'TCR_NAV'),liveLoad(LIVE_BENCH_URLS,'TCR_BENCH')]),
  new Promise(r=>setTimeout(r,12000))
]).then(()=>{liveBadge();return!!window.TCR_NAV;});

// ── helpers ──
function liveNorm(n){
  return String(n||'').toLowerCase()
    .replace(/\([^)]*\)/g,' ').replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ')
    .replace(/\bsl\b/g,'sun life').replace(/\bpru\b/g,'prudential').replace(/\bmf\b/g,' ')
    .replace(/\b(reg|regular|plan|growth|option|fund|funds|the|scheme|formerly|known|as|erstwhile|g)\b/g,' ')
    .replace(/\s+/g,' ').trim();
}
function liveDice(a,b){
  const A=new Set(a.split(' ').filter(Boolean)),B=new Set(b.split(' ').filter(Boolean));
  if(!A.size||!B.size)return 0;let n=0;for(const t of A)if(B.has(t))n++;return 2*n/(A.size+B.size);
}
function liveKey(d){if(!(d instanceof Date)||isNaN(d))return null;return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function liveDMY(iso){const[y,m,d]=iso.split('-');return d+'/'+m+'/'+y;}
// Day numbers (days since 1970-01-01, UTC) keep date arithmetic exact
const LDAY=(y,m,d)=>Math.round(Date.UTC(y,m,d)/864e5);
function lday(iso){const[y,m,d]=iso.split('-').map(Number);return LDAY(y,m-1,d);}
function ldate(n){const d=new Date(n*864e5);return{y:d.getUTCFullYear(),m:d.getUTCMonth(),d:d.getUTCDate()};}
function lback(n,off){ // n minus {days|months|years}; month ends clamp like pandas DateOffset
  if(off.days)return n-off.days;
  const t=ldate(n),mm=t.m-(off.months||0)-12*(off.years||0);
  const y=t.y+Math.floor(mm/12),m=((mm%12)+12)%12,last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
  return LDAY(y,m,Math.min(t.d,last));
}
function liveISO(n){const t=ldate(n);return t.y+'-'+String(t.m+1).padStart(2,'0')+'-'+String(t.d).padStart(2,'0');}

// ── fund matching (vendor scheme name → AMFI code) ──
let LIVE_MAP=null,LIVE_IDX=null;
function liveIndex(){
  if(LIVE_IDX)return LIVE_IDX;
  const S=window.TCR_NAV.schemes,byPt={},norm={};
  for(const[c,f]of Object.entries(S)){
    norm[c]=liveNorm(f.name);
    for(const[k,v]of Object.entries(f.pt||{}))if(v)(byPt[k]=byPt[k]||[]).push([v,c]);
  }
  for(const k in byPt)byPt[k].sort((a,b)=>a[0]-b[0]);
  return LIVE_IDX={byPt,norm};
}
// Match on the NAV the vendor printed for its NAV date (to 0.06%), confirmed by fund house and
// name; then a strict name-only fallback.
function liveMatch(row){
  const nm=row['SCHEME NAME'];if(!nm)return null;
  if(LIVE_MAP.has(nm))return LIVE_MAP.get(nm);
  const{byPt,norm}=liveIndex();
  const vn=liveNorm(nm),first=vn.split(' ')[0];
  const nav=toN(row['NAV']),key=liveKey(parseDMY(row['NAV DATE']));
  let best=null,bs=0;
  const arr=key&&byPt[key];
  if(arr&&fin(nav)&&nav>0){
    const tol=Math.max(nav*0.0006,0.00015);
    let lo=0,hi=arr.length;while(lo<hi){const m=(lo+hi)>>1;if(arr[m][0]<nav-tol)lo=m+1;else hi=m;}
    for(let i=lo;i<arr.length&&arr[i][0]<=nav+tol;i++){
      const c=arr[i][1];if(norm[c].split(' ')[0]!==first)continue;
      const s=liveDice(vn,norm[c]);if(s>bs){bs=s;best=c;}
    }
    if(best&&bs<0.35)best=null;
  }
  if(!best&&first){
    let second=0;
    for(const[c,n]of Object.entries(norm)){if(n.split(' ')[0]!==first)continue;const s=liveDice(vn,n);if(s>bs){second=bs;bs=s;best=c;}else if(s>second)second=s;}
    if(!(bs>=0.85&&bs-second>=0.1))best=null;
  }
  LIVE_MAP.set(nm,best);return best;
}

// ── benchmarks: vendor anchors + tracker roll ──
const LIVE_TRP=[['30 DAYS',{days:30},0],['3 MONTHS',{months:3},0],['6 MONTHS',{months:6},0],['1 YEAR',{years:1},0],
  ['2 YEARS',{years:2},0],['3 YEARS',{years:3},1],['4 YEARS',{years:4},1],['5 YEARS',{years:5},1],['7 YEARS',{years:7},1],['10 YEARS',{years:10},1]];
let LIVE_SER=null,LIVE_BRES=null,LIVE_BKEY=null;
function liveSeries(code){
  if(!LIVE_SER){LIVE_SER={};}
  if(LIVE_SER[code])return LIVE_SER[code];
  const r=window.TCR_BENCH.series[code];if(!r)return null;
  const e=lday(window.TCR_BENCH.epoch),days=new Int32Array(r.d.length);let acc=e;
  for(let i=0;i<r.d.length;i++){acc+=r.d[i];days[i]=acc;}
  return LIVE_SER[code]={days,vals:Float64Array.from(r.v)};
}
function lon(s,n){ // value on/before day n
  const a=s.days;if(!a.length||n<a[0])return NaN;
  let lo=0,hi=a.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(a[m]<=n)lo=m;else hi=m-1;}
  return s.vals[lo];
}
// Splice older trackers of the same index in front of the main one (scaled at the joining day),
// so the series reaches back as far as any tracker does.
function liveSplice(main,olds){
  let cur=main;
  for(const c of[...(olds||[])].reverse()){
    const o=liveSeries(String(c));if(!o||!cur||o.days[0]>=cur.days[0])continue;
    const j=cur.days[0],ov=lon(o,j);if(!fin(ov)||ov<=0)continue;
    const k=cur.vals[0]/ov,n=lidx0(o,j);
    const days=new Int32Array(n+cur.days.length),vals=new Float64Array(n+cur.days.length);
    for(let i=0;i<n;i++){days[i]=o.days[i];vals[i]=o.vals[i]*k;}
    days.set(cur.days,n);vals.set(cur.vals,n);cur={days,vals};
  }
  return cur;
}
function lidx0(s,n){let c=0;while(c<s.days.length&&s.days[c]<n)c++;return c;} // count of days before n
function liveRecipe(recipe,history){ // daily-rebalanced blend of trackers
  const legs=recipe.map(([w,c])=>[w,liveSeries(String(c))]);
  if(legs.some(([,s])=>!s))return null;
  if(legs.length===1)return history&&history.length?liveSplice(legs[0][1],history):legs[0][1];
  const start=Math.max(...legs.map(([,s])=>s.days[0]));
  const all=[...new Set(legs.flatMap(([,s])=>Array.from(s.days)))].filter(d=>d>=start).sort((a,b)=>a-b);
  const vals=new Float64Array(all.length);let lvl=1,prev=legs.map(([,s])=>lon(s,start));
  for(let i=0;i<all.length;i++){
    const cur=legs.map(([,s])=>lon(s,all[i]));
    if(i>0){let r=0;legs.forEach(([w],j)=>{r+=w*(cur[j]/prev[j]-1);});lvl*=1+r;}
    vals[i]=lvl;prev=cur;
  }
  return{days:Int32Array.from(all),vals};
}
function liveVendorDay(row){
  const d=parseDMY(row['NAV DATE']);if(!d)return null;
  const n=LDAY(d.getFullYear(),d.getMonth(),d.getDate());
  return d.getDate()===1?n-1:n; // "01/11" exports are as of the month-end before
}
function liveAnchors(trRow,cyRow,P){
  const M=liveVendorDay(trRow),L0=toN(trRow['NAV']);if(M==null||!fin(L0)||L0<=0)return null;
  const pts=new Map([[M,L0]]);
  for(const[k,off,long]of LIVE_TRP){
    const r=toN(trRow[k]);if(!fin(r))continue;
    const st=lback(M,off)+(long?1:0);
    pts.set(st,long?L0/Math.pow(1+r/100,(M-st+1)/365):L0/(1+r/100));
  }
  if(cyRow){
    // Calendar year y = level on/before 1 Jan y → level on/before 31 Dec y. Between 31 Dec and the
    // next 1 Jan (a trading day in some years) the tracker's one-day move bridges the gap.
    const y0=ldate(M).y;let r=toN(cyRow[String(y0)]);
    if(fin(r)){
      let x=L0/(1+r/100);pts.set(LDAY(y0,0,1),x);
      for(let y=y0-1;y>y0-12;y--){
        r=toN(cyRow[String(y)]);if(!fin(r))break;
        const j=LDAY(y+1,0,1),d=LDAY(y,11,31);
        const pj=P?lon(P,j):NaN,pd=P?lon(P,d):NaN;
        const dec=fin(pj)&&fin(pd)&&pj>0?x*pd/pj:x;
        pts.set(d,dec);
        x=dec/(1+r/100);pts.set(LDAY(y,0,1),x);
      }
    }
  }
  const a=[...pts.entries()].sort((p,q)=>p[0]-q[0]);
  return{M,days:a.map(p=>p[0]),lv:a.map(p=>p[1])};
}
// Index level on day n: exact at anchors; between anchors the tracker path, with its small
// residual spread evenly; after the last anchor the tracker plus last year's residual drift.
function liveLevel(A,P,n){
  const D=A.days,V=A.lv,k=D.length;
  const pr=(a,b)=>{const pa=P?lon(P,a):NaN,pb=P?lon(P,b):NaN;return fin(pa)&&fin(pb)&&pa>0?pb/pa:NaN;};
  if(n<=D[0]){const r=pr(D[0],n);return fin(r)?V[0]*r:NaN;}
  if(n>=D[k-1]){
    const r=pr(D[k-1],n);if(!fin(r))return n===D[k-1]?V[k-1]:NaN;
    let drift=0;const j=D.findIndex(d=>d>=D[k-1]-370);
    if(j>=0&&j<k-1){const rr=pr(D[j],D[k-1]);if(fin(rr))drift=Math.log(V[k-1]/(V[j]*rr))/(D[k-1]-D[j]);}
    return V[k-1]*r*Math.exp(drift*(n-D[k-1]));
  }
  let i=0;while(D[i+1]<n)i++;
  const f=(n-D[i])/(D[i+1]-D[i]),r=pr(D[i],n),rr=pr(D[i],D[i+1]);
  if(fin(r)&&fin(rr))return V[i]*r*Math.pow(V[i+1]/(V[i]*rr),f);
  return V[i]*Math.pow(V[i+1]/V[i],f); // no tracker data here: geometric interpolation
}
// full=true (calendar mode): also index rows without a tracker (geometric between the vendor's
// exact levels), and calendar years for the 10 years up to T.
function liveBenchAll(T,full){
  const B=window.TCR_BENCH;if(!B||!trRaw)return{};
  const key=T+'|'+(full?1:0)+'|'+trRaw.length+'|'+(cyRaw?cyRaw.length:0);
  if(LIVE_BKEY===key)return LIVE_BRES;
  const cyBy={};for(const r of cyRaw||[])if(r['SCHEME NAME'])cyBy[r['SCHEME NAME']]=r;
  const res={},stale=[];
  for(const r of trRaw){
    const nm=r['SCHEME NAME'];if(!nm||fin(toN(r['CORPUS']))||res[nm])continue;
    const m=B.map[nm];if(!m){if(isBenchmarkRow(r))stale.push(nm);if(!full)continue;}
    const P=m?liveRecipe(m.recipe,m.history):null;const A=liveAnchors(r,cyBy[nm],P);
    if(!A||(!P&&!full)||(!full&&T<=A.M)){continue;}
    const LT=liveLevel(A,P,T);if(!fin(LT))continue;
    const tr={},cy={};
    for(const[k,off,long]of LIVE_TRP){
      if(!fin(toN(r[k])))continue;
      const st=lback(T,off)+(long?1:0),Ls=liveLevel(A,P,st);if(!fin(Ls)||Ls<=0)continue;
      const yrs=off.years||0;
      tr[k]=+(((long?Math.pow(LT/Ls,365/(T-st+1)):yrs?Math.pow(LT/Ls,1/yrs):LT/Ls)-1)*100).toFixed(2);
    }
    const yT=ldate(T).y,yM=full?yT-9:ldate(A.M).y;
    for(let y=yM;y<=yT;y++){
      const a=liveLevel(A,P,LDAY(y,0,1)),b=y===yT?LT:liveLevel(A,P,LDAY(y,11,31));
      if(fin(a)&&fin(b)&&a>0)cy[String(y)]=+((b/a-1)*100).toFixed(2);
    }
    res[nm]={level:+LT.toFixed(2),tr,cy,proxy:m?m.proxy:null,err:m?m.err:null,approx:!m};
  }
  if(!full){LIVE_INFO.bench=Object.keys(res).length;LIVE_INFO.benchStale=stale;}
  LIVE_BKEY=key;return LIVE_BRES=res;
}

function liveApply(raw,kind){
  if(!LIVE_ON||!window.TCR_NAV||!raw||!raw.length)return raw;
  if(!LIVE_MAP)LIVE_MAP=new Map();
  if(kind==='tr')LIVE_INFO.riskFilled=0;
  if(typeof LIVE_T!=='undefined'&&LIVE_T!=null&&LIVE_HIST_READY)return liveRowsAt(raw,kind,LIVE_T);
  const S=window.TCR_NAV.schemes,iso=window.TCR_NAV.latest_nav_date,T=lday(iso);
  const BR=liveBenchAll(T);
  let n=0;const miss=[],seen=[];
  const out=raw.map(r=>{
    const nm=r['SCHEME NAME'];if(!nm)return r;
    if(!fin(toN(r['CORPUS']))){ // benchmark / index rows
      const b=BR[nm];if(!b)return r;
      const o={...r,'NAV':b.level,'NAV DATE':liveDMY(iso)};
      for(const[k,v]of Object.entries(kind==='tr'?b.tr:b.cy))if(v!=null&&k in r)o[k]=v;
      return o;
    }
    const c=liveMatch(r);if(!c){miss.push(nm);return r;}
    const f=S[c],o={...r,'NAV':f.nav,'NAV DATE':liveDMY(f.nav_date)};
    for(const[k,v]of Object.entries(kind==='tr'?f.tr:f.cy))if(v!=null&&k in r)o[k]=v;
    o.__live=c;n++;seen.push([c,r]);return liveFillRisk(o,c);
  });
  const added=liveNewFunds(raw,kind,seen,miss);
  for(const a of added)out.push(a);
  out.asOn=raw.asOn;LIVE_INFO[kind]=n;
  if(kind==='tr'){LIVE_INFO.unmatched=miss;LIVE_INFO.fundRows=n+miss.length;}
  LIVE_INFO.funds=Math.max(LIVE_INFO.tr,LIVE_INFO.cy);
  if(kind==='tr')liveWarn();
  return out;
}
// Funds launched after the vendor files were made exist only in the AMFI feed. Add them as rows
// shaped like the vendor's (NAV, trailing & calendar returns from NAV; corpus, manager, rating and
// portfolio ratios unknown) so they appear in their category. Category and benchmark are learnt from
// how the file's own funds map: AMFI category → vendor CATEGORY needs ≥3 matched funds and ≥80% agreement.
// Only funds whose first NAV is after the file's NAV date are added, so a file fund that merely failed
// to match is never duplicated. Once a new Top Schemes / returns file lists the fund, its row matches
// and this one is no longer added.
// The Top Schemes file currently loaded: normalised name → {name, cat}. A new fund listed there takes the
// file's own name (so TCR joins its AUM / manager / launch like any fund) and its category.
let LIVE_TSCUR=null;
function liveTSIndex(rows){
  const h=(rows||[]).findIndex(r=>(r||[]).some(v=>/^(SCHEMES?|SCHEME NAME)$/.test(String(v||'').trim().toUpperCase())));if(h<0)return;
  const H=rows[h].map(v=>String(v||'').trim().toUpperCase()),n=H.findIndex(v=>/^(SCHEMES?|SCHEME NAME)$/.test(v)),c=H.indexOf('CATEGORY'),map={};
  for(let i=h+1;i<rows.length;i++){const r=rows[i];if(!r||!r[n])continue;const nm=String(r[n]).trim();map[liveNorm(nm)]={name:nm,cat:c>=0&&r[c]?String(r[c]).trim():''};}
  LIVE_TSCUR=map;
}
function liveNewFunds(raw,kind,seen,miss){
  const S=window.TCR_NAV.schemes;if(kind==='tr')LIVE_INFO.newFunds=[];
  let fileDay=null;
  for(const r of raw)if(fin(toN(r['CORPUS']))){const d=liveVendorDay(r);if(d!=null&&(fileDay==null||d>fileDay))fileDay=d;}
  if(fileDay==null)return[];
  const cat={},bench={},have=new Set(seen.map(x=>x[0]));
  for(const[c,r]of seen){
    const ac=S[c].category,vc=r['CATEGORY'];if(!ac||!vc)continue;
    (cat[ac]=cat[ac]||{})[vc]=(cat[ac][vc]||0)+1;
    const b=r['SCHEME BENCHMARK'];if(b)(bench[vc]=bench[vc]||{})[b]=(bench[vc][b]||0)+1;
  }
  const top=o=>{let k=null,v=0,t=0;for(const[a,b]of Object.entries(o||{})){t+=b;if(b>v){v=b;k=a;}}return{k,v,t};};
  const fileCats=new Set(raw.map(r=>r['CATEGORY']).filter(Boolean)),fileNames=new Set(raw.map(r=>liveNorm(r['SCHEME NAME'])));
  const missN=miss.map(liveNorm),cols=raw.length?Object.keys(raw.find(r=>fin(toN(r['CORPUS'])))||raw[0]):[];
  const rows=[];
  for(const[c,f]of Object.entries(S)){
    if(have.has(c)||!f.first||lday(f.first)<=fileDay)continue;
    const base=String(f.name||'').split(' - ')[0].replace(/\s+/g,' ').trim();if(!base)continue;
    const vn=liveNorm(base);if(missN.some(x=>liveDice(x,vn)>=0.6))continue; // a file row that failed to match
    let ts=LIVE_TSCUR&&LIVE_TSCUR[vn];
    if(LIVE_TSCUR&&!ts){let bd=0,bk=null;for(const k in LIVE_TSCUR){const d=liveDice(k,vn);if(d>bd){bd=d;bk=k;}}if(bd>=0.85)ts=LIVE_TSCUR[bk];} // small name differences
    if(ts&&ts.cat&&!fileCats.has(ts.cat))continue;   // e.g. debt funds: not in these files
    if(fileNames.has(vn)||(ts&&fileNames.has(liveNorm(ts.name))))continue;   // already a row in the files
    const m=ts&&ts.cat?{k:ts.cat}:top(cat[f.category]);
    if(!ts&&(!m.k||m.v<3||m.v/m.t<0.8))continue;
    const nm=ts?ts.name:base+' Reg (G)',b=top(bench[m.k]);
    const o={};for(const k of cols)o[k]='';
    Object.assign(o,{'SCHEME NAME':nm,'CATEGORY':m.k,'CORPUS':'','NAV':f.nav,'NAV DATE':liveDMY(f.nav_date),
      'SCHEME BENCHMARK':b.k&&b.v/b.t>=0.5?b.k:'','FUND RATING':0,'LAUNCH DATE':liveDMY(f.first)});
    for(const k of Object.keys(o))if(/^SINCE INCEPTION/.test(k))o[k]=f.si??'';
    for(const[k,v]of Object.entries(kind==='tr'?f.tr:f.cy))if(v!=null&&k in o)o[k]=v;
    for(const k of['ALPHA','BETA','MEAN','STANDARD DEV','SHARP RATIO','SORTINO RATIO'])if(k in o)o[k]=0;
    o.__live=c;o.__new=true;rows.push(o);
    if(typeof FUND_LAUNCH!=='undefined'&&!FUND_LAUNCH[nm])FUND_LAUNCH[nm]=liveDMY(f.first);
    if(typeof FUND_AMC!=='undefined'&&!FUND_AMC[nm]&&f.amc)FUND_AMC[nm]=f.amc;
    if(kind==='tr')LIVE_INFO.newFunds.push({name:nm,cat:m.k,first:f.first,si:f.si,amc:f.amc||'',inTS:!!ts});
  }
  return rows;
}
// Loud warning when the live overlay is not doing its job: most funds unmatched (feed format
// changed / names broken) or the feed itself is days old (daily job stopped). Never silent.
function liveWarn(){
  const D=window.TCR_NAV,msgs=[],notes=[];
  if(LIVE_ON&&D){
    const tot=LIVE_INFO.fundRows||0,un=(LIVE_INFO.unmatched||[]).length;
    if(tot>=20&&un/tot>0.2)msgs.push(`${un} of ${tot} funds could not be matched to the live NAV feed, so their returns are still from the uploaded file`+
      (trRaw&&trRaw[0]&&trRaw[0]['NAV DATE']?` (NAV date ${trRaw[0]['NAV DATE']})`:'')+`. The feed's format has probably changed. Don't rely on live returns until it's fixed.`);
    const age=Math.floor((Date.now()-new Date(D.latest_nav_date+'T00:00:00+05:30'))/864e5);
    if(age>4)msgs.push(`The live NAV feed is ${age} days old (last NAV ${D.latest_nav_date}). The daily update has probably stopped; check the GitHub Actions page.`);
  }
  liveNewNote();   // new funds: a notification in the Actions menu, not a bar
  let el=document.getElementById('live-warn');
  if(!msgs.length){if(el)el.remove();return;}
  if(!el){
    el=document.createElement('div');el.id='live-warn';
    document.body.insertBefore(el,document.body.firstChild); // in the page flow: pushes the header down, covers nothing
  }
  const red=msgs.length>0;
  el.style.cssText='position:relative;z-index:50;color:#fff;font:600 13px/1.45 system-ui,sans-serif;padding:8px 44px 8px 14px;box-shadow:0 2px 8px rgba(0,0,0,.35);background:'+(red?'#b91c1c':'#b45309');
  el.innerHTML='⚠ LIVE NAV PROBLEM: '+msgs.join('<br>⚠ ')+
    '<span title="Hide until next run" style="position:absolute;right:14px;top:6px;cursor:pointer;font-size:18px" onclick="this.parentNode.remove()">✕</span>';
  const b=document.getElementById('live-btn');
  if(b&&red){b.style.background='#b91c1c';b.style.color='#fff';b.title='⚠ '+msgs.join('\n⚠ ')+'\n\n'+(b.title||'');}
}
// New funds launched after the uploaded files: one item in the Actions menu ("View" opens the list).
// A dot on Actions marks funds not yet seen; "Mark as seen" clears it until another new fund appears.
const liveSeenGet=()=>{try{return new Set(JSON.parse(localStorage.getItem('tcr_newseen')||'[]'))}catch(e){return new Set()}};
function liveNewNote(){
  const m=document.getElementById('hdr-dd-m'),btn=document.getElementById('hdr-dd-b');if(!m||!btn)return;
  m.querySelector('#mi-newfunds')?.remove();btn.querySelector('.live-dot')?.remove();
  const nf=((LIVE_ON&&LIVE_INFO.newFunds)||[]).filter(f=>!f.inTS);if(!nf.length)return;
  const seen=liveSeenGet(),unseen=nf.filter(f=>!seen.has(f.name)).length;
  m.insertAdjacentHTML('afterbegin',`<button class="mi" role="menuitem" id="mi-newfunds" onclick="hdrMenu();liveNewView()">🔔 ${nf.length} new fund${nf.length>1?'s':''} <span style="color:var(--blue,#2563eb);font-weight:700">View</span><small>Launched after your files · NAV returns only</small></button>`);
  if(unseen)btn.insertAdjacentHTML('beforeend',`<span class="live-dot" title="${unseen} new fund${unseen>1?'s':''}" style="display:inline-block;min-width:16px;height:16px;line-height:16px;margin-left:6px;padding:0 4px;border-radius:8px;background:#f59e0b;color:#111;font-size:.65rem;font-weight:700;text-align:center">${unseen}</span>`);
}
function liveNewView(){
  const nf=(LIVE_INFO.newFunds||[]).filter(f=>!f.inTS),e=x=>String(x??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const d=s=>s?new Date(s+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}):'—';
  const rows=nf.slice().sort((a,b)=>String(b.first).localeCompare(String(a.first))).map(f=>`<tr><td style="padding:5px 8px"><a href="#" onclick="document.getElementById('live-modal').remove();openDrawer(${JSON.stringify(f.name).replace(/"/g,'&quot;')});return false">${e(f.name)}</a></td><td style="padding:5px 8px">${e(f.cat)}</td><td style="padding:5px 8px">${e(f.amc)}</td><td style="padding:5px 8px;white-space:nowrap">${d(f.first)}</td><td style="padding:5px 8px;text-align:right">${f.si!=null?(+f.si).toFixed(2)+'%':'—'}</td></tr>`).join('');
  const box=`<p style="margin:0 0 10px;font-size:.8rem;color:var(--text2)">These funds started after the NAV date of your files, so they come from AMFI NAVs only: returns are live, but there is no AUM, fund manager or rating. They show as <b>new · unrated &lt;1Y</b>. Upload the latest Top Schemes file: it replaces the old one, is kept in this browser, and every fund it lists drops off this list.</p>
  <table style="width:100%;border-collapse:collapse;font-size:.8rem"><tr style="text-align:left;color:var(--muted);border-bottom:1px solid var(--border)"><th style="padding:5px 8px">Scheme</th><th style="padding:5px 8px">Category</th><th style="padding:5px 8px">Fund house</th><th style="padding:5px 8px">First NAV</th><th style="padding:5px 8px;text-align:right">Since launch</th></tr>${rows}</table>
  <div style="margin-top:14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <label class="lp-btn" style="cursor:pointer;display:inline-block;padding:7px 14px;border-radius:6px;background:var(--navy,#1e293b);color:#fff;font-weight:600">⬆ Upload new Top Schemes file<input type="file" accept=".xlsx,.xls" style="display:none" onchange="liveAddTS(this.files)"></label>
    <button onclick="liveNewSeen()" style="padding:7px 14px;border-radius:6px;border:1px solid var(--border);background:var(--card2,transparent);color:var(--text);cursor:pointer">Mark as seen</button>
    <span id="live-ts-msg" style="font-size:.75rem;color:var(--muted)"></span></div>`;
  if(typeof liveModal==='function')liveModal('🔔 New funds launched after your files',box);
}
function liveNewSeen(){try{localStorage.setItem('tcr_newseen',JSON.stringify([...liveSeenGet(),...(LIVE_INFO.newFunds||[]).map(f=>f.name)]))}catch(e){}document.getElementById('live-modal')?.remove();liveNewNote();}
async function liveAddTS(files){
  const f=files&&files[0];if(!f)return;const msg=document.getElementById('live-ts-msg');if(msg)msg.textContent='Loading '+f.name+'…';
  LOADED_FILES=LOADED_FILES.filter(x=>x.type!=='ts');            // replaces the old Top Schemes file
  loadOneFile(f,'ts');
  await new Promise(r=>{let n=0;const t=setInterval(()=>{if(!LOAD_PENDING||++n>300){clearInterval(t);r();}},100);});
  try{await liveIDBput('file:ts',{name:f.name,buf:await f.arrayBuffer(),saved:new Date().toISOString()});}catch(e){console.warn('[live] save TS',e);}
  await runModel(true);if(typeof applyFilters==='function')applyFilters();
  const left=(LIVE_INFO.newFunds||[]).filter(x=>!x.inTS).length;
  if(left)liveNewView();else document.getElementById('live-modal')?.remove();
  if(typeof setStatus==='function')setStatus('✓ '+f.name+' replaced the Top Schemes file and is saved in this browser'+(left?` · ${left} new fund${left>1?'s':''} still not in it`:' · all new funds covered'));
}
// Files uploaded from the notification are kept in this browser and used instead of the copies embedded
// in the html, unless the html was saved after them (Actions → HTML copy).
async function liveSavedFiles(embedSaved){
  const o={};try{const v=await liveIDBget('file:ts');if(v&&v.buf&&(!embedSaved||v.saved>embedSaved))o.ts=v;}catch(e){}return o;
}
function liveBadge(){
  try{liveNewNote();}catch(e){}
  const b=document.getElementById('live-btn');if(!b)return;
  const D=window.TCR_NAV;
  if(!D){b.textContent='NAV ✕';b.title='Live NAV feed not reachable (offline?) — using the uploaded files only';b.dataset.state='off';return;}
  const d=new Date(D.latest_nav_date+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short'});
  if(LIVE_ON&&typeof LIVE_T!=='undefined'&&LIVE_T!=null){
    const pd=new Date(liveISO(LIVE_T)+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'2-digit'});
    b.textContent='As of '+pd;b.dataset.state='past';
    b.title=`Calendar mode — every fund and benchmark rebuilt as of ${liveISO(LIVE_T)} from AMFI NAV history; risk ratios recomputed for that date (vendor method).\nCorpus, ratings, categories, alpha/beta come from the uploaded files. Funds launched later and unmatched funds are left out.\nClick to change.`;
    return;
  }
  b.textContent=(LIVE_ON?'NAV ':'NAV off ')+d;b.dataset.state=LIVE_ON?'on':'paused';
  b.title=LIVE_ON
    ?`Live NAV on — everything rolled to ${D.latest_nav_date} (data refreshed ${D.generated.replace('T',' ').slice(0,16)} IST).\n`+
     (LIVE_INFO.funds?`Funds: ${LIVE_INFO.funds} updated (NAV, trailing & calendar returns)`+(LIVE_INFO.unmatched.length?`, ${LIVE_INFO.unmatched.length} not matched (kept from file).\n`:'.\n'):'')+
     (LIVE_INFO.bench?`Benchmarks: ${LIVE_INFO.bench} rolled forward with their ETFs`+(LIVE_INFO.benchStale.length?`; ${LIVE_INFO.benchStale.length} have no tracker and stay at the file date.\n`:'.\n'):(window.TCR_BENCH?'':'Benchmark trackers not loaded — benchmarks stay at the file date.\n'))+
     (LIVE_INFO.riskFilled?`Risk ratios: ${LIVE_INFO.riskFilled} funds the file leaves blank were filled (vendor method, RF ${liveRF()}%).\n`:'')+
     (typeof LIVE_HIST_READY!=='undefined'&&!LIVE_HIST_READY?'Loading NAV history for rolling returns, ratios and drawdowns…\n':'')+
     `Corpus and ratings are from the uploaded files.\nClick for date, risk-free rate and rolling settings.`
    :'Live NAV off — every number is from the uploaded files. Click to switch on.';
  if(!LIVE_ON){b.style.background='';b.style.color='';const w=document.getElementById('live-warn');if(w)w.remove();}
  else liveWarn();
}
async function toggleLive(){
  if(!window.TCR_NAV){alert('The live NAV feed could not be loaded. Check the internet connection and reload.');return;}
  LIVE_ON=!LIVE_ON;try{localStorage.setItem('tcr_live',LIVE_ON?'1':'0')}catch(e){}
  liveBadge();
  if(cyRaw&&trRaw){await runModel(true);if(typeof buildBenchStrip==='function')buildBenchStrip();if(typeof applyFilters==='function')applyFilters();}
}
// ═══ end LIVE NAV ═══
