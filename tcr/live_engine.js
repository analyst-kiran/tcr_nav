// ═══ LIVE ENGINE ═══════════════════════════════════════════════════════════════
// Uses the daily NAV history (hist/<year>.js) for: rankings as of any date (calendar), risk
// ratios the vendor leaves blank, rolling returns (feeds TCR's own rolling engine), and
// correction & recovery cycles (fund drawer). All conventions match the vendor exports.
const LIVE_HIST_BASE=LIVE_URLS[0].replace('nav_data.js','hist/');
let LIVE_T=null;                 // null = latest; otherwise the day number picked in the calendar
let LIVE_HIST_READY=false,LIVE_FS={},LIVE_RR_OURS=false;
const LIVE_HIST_P={};
const lsGet=(k,d)=>{try{const v=localStorage.getItem(k);return v==null?d:v}catch(e){return d}};
const lsSet=(k,v)=>{try{v==null?localStorage.removeItem(k):localStorage.setItem(k,v)}catch(e){}};
let LIVE_RF_USER=(()=>{const v=parseFloat(lsGet('tcr_rf',''));return isFinite(v)?v:null})();
let LIVE_RR_LB=+lsGet('tcr_rr_lb',5)||5;   // rolling-return observation window, years

function liveLoadYear(y){
  if(LIVE_HIST_P[y])return LIVE_HIST_P[y];
  const cur=new Date().getFullYear(),bust=y>=cur-1?'?h='+new Date().toISOString().slice(0,13):'';
  const urls=[LIVE_HIST_BASE+y+'.js'+bust,'hist/'+y+'.js'];
  return LIVE_HIST_P[y]=new Promise(res=>{
    let i=0;const next=()=>{
      if(window.TCR_HIST&&TCR_HIST[y])return res(true);
      if(i>=urls.length)return res(false);
      const s=document.createElement('script');s.src=urls[i++];
      s.onload=()=>(window.TCR_HIST&&TCR_HIST[y])?res(true):next();s.onerror=next;document.head.appendChild(s);
    };next();
  });
}
async function liveLoadHistory(){
  const ps=[];for(let y=2006;y<=new Date().getFullYear();y++)ps.push(liveLoadYear(y));
  const ok=await Promise.all(ps);LIVE_FS={};
  LIVE_HIST_READY=ok.some(Boolean);return LIVE_HIST_READY;
}
function liveFund(code){
  if(code in LIVE_FS)return LIVE_FS[code];
  const H=window.TCR_HIST||{},e=lday('2000-01-01'),days=[],vals=[];
  for(const y of Object.keys(H).map(Number).sort((a,b)=>a-b)){
    const r=H[y][code];if(!r)continue;let acc=e;
    for(let i=0;i<r[0].length;i++){acc+=r[0][i];days.push(acc);vals.push(r[1][i]);}
  }
  return LIVE_FS[code]=days.length?{days:Int32Array.from(days),vals:Float64Array.from(vals)}:null;
}
function lidx(s,n){const a=s.days;if(!a.length||n<a[0])return -1;let lo=0,hi=a.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(a[m]<=n)lo=m;else hi=m-1;}return lo;}
const lfwd=(n,yrs)=>lback(n,{years:-yrs});
const r2=x=>fin(x)?+x.toFixed(2):null;

// Trailing + calendar returns at day T (same rules as scripts/compute.py)
function liveFundAt(s,T,yearsBack){
  const i=lidx(s,T);if(i<0||T-s.days[i]>10)return null;
  const end=s.vals[i],first=s.days[0],tr={},cy={};
  for(const[k,off,long]of LIVE_TRP){
    const st=lback(T,off)+(long?1:0);if(st<first){tr[k]=null;continue;}
    const v=lon(s,st),y=off.years||0;
    tr[k]=r2(((long?Math.pow(end/v,365/(T-st+1)):y?Math.pow(end/v,1/y):end/v)-1)*100);
  }
  const yT=ldate(T).y;
  for(let y=yT-yearsBack;y<=yT;y++){
    const j1=LDAY(y,0,1);if(j1<first){cy[String(y)]=null;continue;}
    const a=lon(s,j1),b=y===yT?end:lon(s,LDAY(y,11,31));cy[String(y)]=r2((b/a-1)*100);
  }
  return{nav:end,navDay:s.days[i],tr,cy};
}
// Vendor risk method: 36 month-end returns ending the month-end before E's month.
function liveRatios(s,E,rf){
  const t=ldate(E),p=[];
  for(let k=37;k>=1;k--){const mm=t.m-k+1,y=t.y+Math.floor(mm/12),m=((mm%12)+12)%12,d=LDAY(y,m,0);p.push(d>=s.days[0]?lon(s,d):NaN);}
  const r=[];for(let i=1;i<p.length;i++)if(fin(p[i])&&fin(p[i-1]))r.push(p[i]/p[i-1]-1);
  if(r.length<12)return null;
  const n=r.length,mu=r.reduce((a,b)=>a+b,0)/n,sd=Math.sqrt(r.reduce((a,b)=>a+(b-mu)**2,0)/(n-1));
  const lo=r.filter(x=>x<mu),ml=lo.reduce((a,b)=>a+b,0)/lo.length;
  const dd=lo.length>1?Math.sqrt(lo.reduce((a,b)=>a+(b-ml)**2,0)/(lo.length-1)):NaN;
  const SD=sd*Math.sqrt(12)*100,MEAN=mu*1200,DD=dd*Math.sqrt(12)*100;
  return{n,'STANDARD DEV':r2(SD),'MEAN':r2(MEAN),'SHARP RATIO':SD>0?r2((MEAN-rf)/SD):null,'SORTINO RATIO':DD>0?r2((MEAN-rf)/DD):null};
}
// Risk-free rate the vendor used: Sharpe = (Mean − RF)/SD for every fund, so RF = Mean − Sharpe×SD.
function liveRFfromFile(){
  const v=[];for(const r of trRaw||[]){const sd=toN(r['STANDARD DEV']),sh=toN(r['SHARP RATIO']),mu=toN(r['MEAN']);if(sd>0&&fin(sh)&&sh!==0&&fin(mu))v.push(mu-sh*sd);}
  if(!v.length)return NaN;v.sort((a,b)=>a-b);return+v[v.length>>1].toFixed(2);
}
const liveRF=()=>LIVE_RF_USER!=null?LIVE_RF_USER:(fin(liveRFfromFile())?liveRFfromFile():6.5);
const liveRiskMissing=r=>{const sd=toN(r['STANDARD DEV']);return!(sd>0);};
function liveFileDay(){for(const r of trRaw||[]){const d=liveVendorDay(r);if(d!=null)return d;}return null;}

// Rolling returns at T for one fund: daily start dates over the last LB years
const LIVE_RRP=[1,2,3,5,7,10];
function liveRolling(s,T,P,LB){
  const lastStart=lfwd(T,-P),firstStart=Math.max(s.days[0],lback(lastStart,{years:LB}));
  if(lastStart<=firstStart)return null;
  const out=[];let i=lidx(s,firstStart);if(i<0)i=0;if(s.days[i]<firstStart)i++;
  for(;i<s.days.length&&s.days[i]<=lastStart;i++){
    const e=lon(s,lfwd(s.days[i],P));if(!fin(e))continue;
    out.push((P===1?e/s.vals[i]-1:Math.pow(e/s.vals[i],1/P)-1)*100);
  }
  if(out.length<20)return null;
  const so=[...out].sort((a,b)=>a-b),n=out.length,pc=f=>+(out.filter(f).length/n*100).toFixed(1);
  return{avg:+(out.reduce((a,b)=>a+b,0)/n).toFixed(2),median:+so[n>>1].toFixed(2),max:+so[n-1].toFixed(2),min:+so[0].toFixed(2),
    negPct:pc(x=>x<0),r0_8:pc(x=>x>=0&&x<8),r8_12:pc(x=>x>=8&&x<12),r12_15:pc(x=>x>=12&&x<15),r15_20:pc(x=>x>=15&&x<20),rGt20:pc(x=>x>=20),obs:n};
}
// Correction & recovery cycles on a daily series up to T (falls of at least minFall %)
function liveCycles(s,T,minFall=10){
  const end=lidx(s,T);if(end<0)return null;
  const cyc=[];let pk=0,tr=0,inFall=false;
  for(let i=1;i<=end;i++){
    const v=s.vals[i];
    if(v>=s.vals[pk]){
      if(inFall){const f=(s.vals[tr]/s.vals[pk]-1)*100;if(f<=-minFall)cyc.push({peak:s.days[pk],trough:s.days[tr],fall:f,recovered:s.days[i]});inFall=false;}
      pk=i;tr=i;
    }else{if(!inFall){inFall=true;tr=i;}if(v<s.vals[tr])tr=i;}
  }
  let open=null;
  if(inFall){const f=(s.vals[tr]/s.vals[pk]-1)*100;open={peak:s.days[pk],trough:s.days[tr],fall:f,recovered:null};if(f<=-minFall)cyc.push(open);}
  const maxIn=from=>{let p=-1,mx=0;for(let i=lidx(s,from)<0?0:lidx(s,from);i<=end;i++){if(p<0||s.vals[i]>s.vals[p])p=i;const d=(s.vals[i]/s.vals[p]-1)*100;if(d<mx)mx=d;}return mx;};
  let ath=0;for(let i=0;i<=end;i++)if(s.vals[i]>s.vals[ath])ath=i;
  return{cycles:cyc,current:(s.vals[end]/s.vals[ath]-1)*100,athDay:s.days[ath],
    max3:maxIn(lback(T,{years:3})),max5:maxIn(lback(T,{years:5})),maxAll:maxIn(s.days[0]),since:s.days[0],
    fromLow:open?(s.vals[end]/s.vals[lidx(s,open.trough)]-1)*100:0};
}
function liveBenchSeries(nm,T){ // daily benchmark levels (vendor anchors + tracker) for drawdowns
  const B=window.TCR_BENCH;if(!B||!trRaw)return null;
  const row=trRaw.find(r=>r['SCHEME NAME']===nm);if(!row)return null;
  const m=B.map[nm],P=m?liveRecipe(m.recipe,m.history):null;if(!P)return null;
  const cyRow=(cyRaw||[]).find(r=>r['SCHEME NAME']===nm),A=liveAnchors(row,cyRow,P);if(!A)return null;
  const days=[],vals=[];for(const d of P.days){if(d>T)break;if(d<A.days[0])continue;const v=liveLevel(A,P,d);if(fin(v)){days.push(d);vals.push(v);}}
  return days.length?{days:Int32Array.from(days),vals:Float64Array.from(vals)}:null;
}

// ── rows as of a past date (calendar mode) ──
function liveRowsAt(raw,kind,T){
  const S=window.TCR_NAV.schemes,iso=liveISO(T),rf=liveRF(),E=T,BR=liveBenchAll(T,true);
  const out=[];
  for(const r of raw){
    const nm=r['SCHEME NAME'];if(!nm){out.push(r);continue;}
    if(!fin(toN(r['CORPUS']))){
      const b=BR[nm];
      if(!b)continue; // rows that can't be rebuilt for that date are left out
      const o={...r,'NAV':b.level,'NAV DATE':liveDMY(iso)};
      for(const k of LIVE_TRP.map(x=>x[0]))if(k in r)o[k]=b.tr[k]??null;
      if(kind==='cy')for(const k of Object.keys(r))if(periodInfo(k)?.gran==='Y')o[k]=b.cy[k]??null;
      if(kind==='cy')for(const[k,v]of Object.entries(b.cy))o[k]=v;
      out.push(o);continue;
    }
    const c=liveMatch(r);if(!c)continue;              // unmatched: can't be rebuilt for a past date
    const s=liveFund(c);if(!s)continue;
    const m=liveFundAt(s,T,9);if(!m)continue;         // fund did not exist (or was not publishing) then
    const o={...r,'NAV':m.nav,'NAV DATE':liveDMY(liveISO(m.navDay))};
    for(const k of LIVE_TRP.map(x=>x[0]))if(k in r)o[k]=m.tr[k];
    if(kind==='cy'){for(const k of Object.keys(r))if(periodInfo(k)?.gran==='Y')o[k]=null;Object.assign(o,m.cy);}
    const rk=liveRatios(s,E,rf);                       // ratios recomputed for that date, vendor method
    for(const k of['STANDARD DEV','MEAN','SHARP RATIO','SORTINO RATIO'])if(k in r)o[k]=rk&&rk.n>=36?rk[k]:null;
    o.__live=c;out.push(o);
  }
  out.asOn=null;return out;
}

// ── fill blank ratios (latest mode; computed for the uploaded file's own window) ──
function liveFillRisk(o,c){
  if(!LIVE_HIST_READY||!liveRiskMissing(o))return o;
  const s=liveFund(c),M=liveFileDay();if(!s||M==null)return o;
  const rk=liveRatios(s,M,liveRF());if(!rk)return o;
  for(const k of['STANDARD DEV','MEAN','SHARP RATIO','SORTINO RATIO'])if(k in o&&rk[k]!=null)o[k]=rk[k];
  o.__estRisk=rk.n;LIVE_INFO.riskFilled=(LIVE_INFO.riskFilled||0)+1;return o;
}

// ── rolling returns → TCR's rolling engine ──
function liveFeedRolling(){
  if(!LIVE_HIST_READY||!LIVE_ON||!SLOTS.ts.loaded)return;
  if(SLOTS.rr.loaded&&!LIVE_RR_OURS)return;  // an uploaded rolling-returns file wins
  const T=LIVE_T??lday(window.TCR_NAV.latest_nav_date);
  const raw={};const seen=new Set();
  for(const r of trRaw||[]){
    const nm=r['SCHEME NAME'];if(!nm||seen.has(nm)||!fin(toN(r['CORPUS'])))continue;seen.add(nm);
    const c=liveMatch(r);const s=c&&liveFund(c);if(!s)continue;
    for(const P of LIVE_RRP){const x=liveRolling(s,T,P,LIVE_RR_LB);if(x)(raw[P+'Y']=raw[P+'Y']||[]).push({name:nm,...x});}
  }
  RR_RAW={};for(const k of Object.keys(raw))RR_RAW[k]=raw[k];
  RR_PERIODS=Object.keys(RR_RAW).sort((a,b)=>parseInt(a)-parseInt(b));
  SLOTS.rr={loaded:true,name:`AMFI NAV history · rolling, ${LIVE_RR_LB}y window to ${liveISO(T)}`};LIVE_RR_OURS=true;
  computeRollingRatings();
}

// ── fund drawer: corrections & recoveries ──
function liveDrawerSection(name){
  if(!LIVE_HIST_READY||!LIVE_MAP)return'';
  const c=LIVE_MAP.get(name);const s=c&&liveFund(c);if(!s)return'';
  const T=LIVE_T??lday(window.TCR_NAV.latest_nav_date),f=liveCycles(s,T);if(!f)return'';
  const res=RES[name],bn=res?fundBench(name,res.cat):null,bs=bn?liveBenchSeries(benchKeyOf(bn)||bn,T):null,b=bs?liveCycles(bs,T):null;
  const pc=v=>fin(v)?v.toFixed(1)+'%':'—',col=v=>fin(v)&&v<0?'var(--red)':'var(--green)';
  const mon=(a,z)=>z==null?'not yet':Math.max(0,Math.round((z-a)/30.44))+' mo';
  const dt=n=>{const t=ldate(n);return MON3[t.m].charAt(0)+MON3[t.m].slice(1).toLowerCase()+'-'+String(t.y).slice(2);};
  const grid='<div class="d-mini-grid">'
    +dMini('Fall from peak',pc(f.current),col(f.current))+dMini('Peak',dt(f.athDay))
    +dMini('Max fall 3Y',pc(f.max3),col(f.max3))+dMini('Max fall 5Y',pc(f.max5),col(f.max5))
    +(b?dMini('Bench max 3Y',pc(b.max3),col(b.max3))+dMini('Bench max 5Y',pc(b.max5),col(b.max5)):'')
    +'</div>';
  const rows=f.cycles.slice(-6).reverse().map(x=>`<tr><td>${dt(x.peak)}</td><td>${dt(x.trough)}</td><td style="color:var(--red)">${x.fall.toFixed(1)}%</td><td>${mon(x.peak,x.trough)}</td><td>${mon(x.trough,x.recovered)}</td></tr>`).join('');
  const tbl=rows?`<table style="width:100%;font-size:.66rem;margin-top:8px;border-collapse:collapse"><tr style="color:var(--muted);text-align:left"><th>Peak</th><th>Bottom</th><th>Fall</th><th>Falling</th><th>Recovery</th></tr>${rows}</table>`:'<div style="font-size:.66rem;color:var(--muted);margin-top:6px">No fall of 10% or more in the data.</div>';
  return`<div class="drw-sec"><div class="drw-sec-lbl">📉 Corrections &amp; recoveries <span style="font-weight:400;color:var(--muted)">(NAV to ${liveISO(T)}${bn?' · vs '+eh(bn):''})</span></div>${grid}${liveProtection(name)}${tbl}</div>`;
}

// ── settings panel (opens from the NAV button) ──
function livePanel(){
  let p=document.getElementById('live-panel');
  if(p){p.remove();return;}
  const D=window.TCR_NAV;if(!D){alert('The live NAV feed could not be loaded. Check the internet connection and reload.');return;}
  const latest=D.latest_nav_date,cur=LIVE_T==null?latest:liveISO(LIVE_T),rfFile=liveRFfromFile();
  p=document.createElement('div');p.id='live-panel';
  p.innerHTML=`<div class="lp-h">Live data</div>
  <label class="lp-row"><span>Live NAV</span><input type="checkbox" id="lp-on" ${LIVE_ON?'checked':''}></label>
  <div class="lp-row"><span>As of</span><input type="date" id="lp-date" min="2010-01-01" max="${latest}" value="${cur}"><button id="lp-latest" class="lp-btn">Latest</button></div>
  <div class="lp-row"><span>Risk-free %</span><input type="number" step="0.01" id="lp-rf" placeholder="${fin(rfFile)?rfFile+' (from file)':'auto'}" value="${LIVE_RF_USER??''}"></div>
  <div class="lp-row"><span>Calendar periods</span><select id="lp-gran">${[['Y','Yearly'],['H','Half-yearly'],['Q','Quarterly'],['M','Monthly']].map(([v,l])=>`<option value="${v}" ${v===LIVE_GRAN?'selected':''}>${l}</option>`).join('')}</select></div>
  <div class="lp-row"><span>Capture source</span><select id="lp-cap"><option value="file" ${LIVE_CAP==='file'?'selected':''}>Investwell (Top Schemes)</option><option value="nav" ${LIVE_CAP==='nav'?'selected':''}>NAV · TCR formula, all funds</option></select></div>
  <div class="lp-row"><span>Rolling window</span><select id="lp-lb">${[3,5,7,10].map(y=>`<option value="${y}" ${y===LIVE_RR_LB?'selected':''}>last ${y} years</option>`).join('')}</select></div>
  <div class="lp-note" id="lp-note">${LIVE_HIST_READY?'History loaded.':'Loading NAV history…'} Latest NAV ${latest}.</div>
  <button id="lp-apply" class="lp-btn lp-go">Apply</button>
  <div class="lp-row" style="margin-top:8px"><button class="lp-btn" style="flex:1" onclick="document.getElementById('live-panel').remove();liveModal('📋 Signal check',liveSignalCheck())">📋 Signal check</button><button class="lp-btn" style="flex:1" onclick="document.getElementById('live-panel').remove();liveModal('Benchmark sources',liveBenchSources())">Benchmark sources</button></div>`;
  document.body.appendChild(p);
  const r=document.getElementById('live-btn').getBoundingClientRect();p.style.top=(r.bottom+6)+'px';p.style.right=Math.max(8,innerWidth-r.right)+'px';
  document.getElementById('lp-latest').onclick=()=>{document.getElementById('lp-date').value=latest;};
  document.getElementById('lp-apply').onclick=liveApplyPanel;
}
async function liveApplyPanel(){
  const on=document.getElementById('lp-on').checked,dv=document.getElementById('lp-date').value,rfv=document.getElementById('lp-rf').value,lb=+document.getElementById('lp-lb').value;
  const note=document.getElementById('lp-note');
  LIVE_ON=on;lsSet('tcr_live',on?'1':'0');
  LIVE_RF_USER=rfv===''?null:parseFloat(rfv);lsSet('tcr_rf',LIVE_RF_USER==null?null:String(LIVE_RF_USER));
  LIVE_RR_LB=lb;lsSet('tcr_rr_lb',String(lb));
  LIVE_GRAN=document.getElementById('lp-gran').value;lsSet('tcr_gran',LIVE_GRAN);
  LIVE_CAP=document.getElementById('lp-cap').value;lsSet('tcr_cap',LIVE_CAP);
  if((LIVE_GRAN!=='Y'||LIVE_CAP==='nav')&&!LIVE_HIST_READY){note.textContent='Loading NAV history…';await liveLoadHistory();}
  const latest=window.TCR_NAV.latest_nav_date;
  LIVE_T=(!on||!dv||dv>=latest)?null:lday(dv);
  if(LIVE_T!=null&&!LIVE_HIST_READY){note.textContent='Loading NAV history (first time ~10 MB)…';await liveLoadHistory();}
  document.getElementById('live-panel')?.remove();
  if(!on&&LIVE_RR_OURS){SLOTS.rr={loaded:false,name:null};RR_RAW={};RR_PERIODS=[];RR_RESULTS={};LIVE_RR_OURS=false;}
  if(cyRaw&&trRaw){await runModel(true);if(typeof buildBenchStrip==='function')buildBenchStrip();if(typeof applyFilters==='function')applyFilters();}
  liveBadge();
}

// ── period returns (calendar granularity + monthly feed for captures) ──
let LIVE_GRAN=lsGet('tcr_gran','Y');          // Y | H | Q | M  (Calendar tab periods)
let LIVE_CAP=lsGet('tcr_cap','file');         // file = Investwell Top Schemes; nav = TCR formula on NAVs
const LIVE_GRAN_N={Y:9,H:10,Q:12,M:36};       // complete periods kept (plus the running one)
function livePeriods(T,gran,n){                // [{key,a,b}] oldest first; last one runs to T
  const t=ldate(T),out=[];
  const step={Y:12,H:6,Q:3,M:1}[gran];
  const curStartM=Math.floor(t.m/step)*step;
  for(let k=n;k>=0;k--){
    const sm=curStartM-k*step,y=t.y+Math.floor(sm/12),m=((sm%12)+12)%12;
    const a=LDAY(y,m,1),b=k===0?T:LDAY(y,m+step,0);
    const key=gran==='Y'?String(y):gran==='H'?y+'-H'+(m<6?1:2):gran==='Q'?y+'-Q'+(Math.floor(m/3)+1):y+'-'+String(m+1).padStart(2,'0');
    out.push({key,a,b});
  }
  return out;
}
function livePeriodVals(s,per){
  const o={};if(!s)return o;
  for(const p of per){if(p.a<s.days[0]){o[p.key]=null;continue;}const x=lon(s,p.a),z=lon(s,p.b);o[p.key]=fin(x)&&fin(z)&&x>0?r2((z/x-1)*100):null;}
  return o;
}
function liveRegran(rows,T){
  const per=livePeriods(T,LIVE_GRAN,LIVE_GRAN_N[LIVE_GRAN]),bs={};
  const out=rows.map(r=>{
    const nm=r['SCHEME NAME'];if(!nm)return r;
    const o={};for(const[k,v]of Object.entries(r))if(!periodInfo(k))o[k]=v;
    let s=null;
    if(fin(toN(r['CORPUS']))){const c=r.__live||LIVE_MAP.get(nm);s=c?liveFund(c):null;}
    else s=bs[nm]=bs[nm]||liveBenchSeries(nm,T);
    return Object.assign(o,livePeriodVals(s,per));
  });
  out.asOn=rows.asOn;return out;
}
function liveMonthlyRows(T){                  // fund + benchmark monthly returns for TCR's capture code
  const per=livePeriods(T,'M',37),rows=[],seen=new Set();
  for(const r of trRaw||[]){
    const nm=r['SCHEME NAME'];if(!nm||seen.has(nm))continue;seen.add(nm);
    const base={'SCHEME NAME':nm,'CATEGORY':r['CATEGORY'],'CORPUS':r['CORPUS'],'SCHEME BENCHMARK':r['SCHEME BENCHMARK'],'NAV DATE':liveDMY(liveISO(T))};
    let s=null;
    if(fin(toN(r['CORPUS']))){const c=LIVE_MAP.get(nm)||liveMatch(r);s=c?liveFund(c):null;}
    else if(window.TCR_BENCH&&TCR_BENCH.map[nm])s=liveBenchSeries(nm,T);
    if(s)rows.push(Object.assign(base,livePeriodVals(s,per)));
  }
  return rows;
}
const _liveApplyBase=liveApply;
liveApply=function(raw,kind){
  let out=_liveApplyBase(raw,kind);
  if(kind==='cy'&&LIVE_ON&&LIVE_HIST_READY&&LIVE_GRAN!=='Y'&&window.TCR_NAV&&out&&out.length)
    out=liveRegran(out,LIVE_T??lday(window.TCR_NAV.latest_nav_date));
  return out;
};


// ── score history: TCR re-scored at past month-ends (quiet runs, saved in the browser) ──
let LIVE_SILENT=false,LIVE_SH=null,LIVE_SH_BUSY=false;
const LIVE_W={t:W_TR,c:W_CY,r:W_RK,k:W_CONS};      // TCR's own pillar weights
const _liveShowLoad=showLoad,_liveSetMsg=setLoadMsg;
showLoad=function(m){if(!LIVE_SILENT)_liveShowLoad(m);};
setLoadMsg=function(m){if(!LIVE_SILENT)_liveSetMsg(m);};
function liveIDB(){return new Promise((res,rej)=>{const q=indexedDB.open('tcr_live',1);q.onupgradeneeded=()=>q.result.createObjectStore('sh');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});}
async function liveIDBget(k){try{const db=await liveIDB();return await new Promise(r=>{const g=db.transaction('sh').objectStore('sh').get(k);g.onsuccess=()=>r(g.result||null);g.onerror=()=>r(null);});}catch(e){return null;}}
async function liveIDBput(k,v){try{const db=await liveIDB();await new Promise(r=>{const t=db.transaction('sh','readwrite');t.objectStore('sh').put(v,k);t.oncomplete=r;t.onerror=r;});}catch(e){}}
function liveSHSig(){ // what the scores depend on: the uploaded files and the live settings
  const f=(LOADED_FILES||[]).map(x=>x.file.name+':'+x.file.size).sort().join('|');
  return['v3',LIVE_RISKV,f,trRaw?trRaw.length:0,cyRaw?cyRaw.length:0,LIVE_GRAN,LIVE_CAP,LIVE_RF_USER??'',INCLUDE_PASSIVE?1:0,INCLUDE_FOF?1:0].join('#');
}
function liveSHDates(){
  const L=lday(window.TCR_NAV.latest_nav_date),t=ldate(L),out=[];
  for(let k=60;k>=1;k--){const mm=t.m-k+1,y=t.y+Math.floor(mm/12),m=((mm%12)+12)%12;out.push(LDAY(y,m,0));}  // last 60 month-ends
  const first=out[0];
  for(let y=2015;;y++){let done=false;for(const m of[3,6,9,12]){const d=LDAY(y,m,0);if(d>=first){done=true;break;}out.push(d);}if(done)break;}
  out.push(L);return[...new Set(out)].sort((a,b)=>a-b);
}
function liveSnapshot(){
  const o={},byCat={};
  for(const r of allResults)if(fin(r.composite))(byCat[r.cat]=byCat[r.cat]||[]).push(r);
  for(const rs of Object.values(byCat)){rs.sort((a,b)=>b.composite-a.composite);
    rs.forEach((r,i)=>{o[r.name]=[r.composite,r.trailing,r.calendar,r.risk,r.consistency,i+1,rs.length].map(v=>fin(v)?+(+v).toFixed(1):null);});}
  return o;
}
async function liveBuildScoreHistory(){
  if(LIVE_SH_BUSY||!LIVE_HIST_READY||!trRaw)return;
  LIVE_SH_BUSY=true;const sig=liveSHSig(),dates=liveSHDates(),latest=dates[dates.length-1];
  const keep={T:LIVE_T},H={};let todo=[];
  for(const d of dates){const v=d===latest?null:await liveIDBget(sig+'@'+d);if(v)H[d]=v;else todo.push(d);}
  try{
    if(todo.length){_liveShowLoad('Building score history…');await tick();}
    let i=0;
    for(const d of todo){
      i++;_liveSetMsg(`Score history: ${liveISO(d)} (${i}/${todo.length})`);await tick();
      LIVE_T=d===latest?null:d;LIVE_SILENT=true;
      try{await runModel(true);}finally{LIVE_SILENT=false;}
      H[d]=liveSnapshot();if(d!==latest)await liveIDBput(sig+'@'+d,H[d]);
    }
  }finally{
    LIVE_T=keep.T;LIVE_SH_BUSY=false;
    if(todo.length){await runModel(true);if(typeof applyFilters==='function')applyFilters();}
    hideLoad();
  }
  LIVE_SH={sig,dates:Object.keys(H).map(Number).sort((a,b)=>a-b),H};
  liveBadge();return LIVE_SH;
}
function liveFundHistory(name){
  if(!LIVE_SH)return null;
  const pts=LIVE_SH.dates.map(d=>({d,v:LIVE_SH.H[d][name]})).filter(x=>x.v&&fin(x.v[0]));
  return pts.length?pts:null;
}
function liveScoreSection(name){
  if(!window.TCR_NAV||!LIVE_HIST_READY)return'';
  const btn='<button class="lp-btn" style="padding:3px 9px;border:1px solid var(--border);border-radius:5px;background:var(--card2);color:var(--text);cursor:pointer" '
    +'onclick="liveBuildScoreHistory().then(()=>openDrawer('+JSON.stringify(name).replace(/"/g,'&quot;')+'))">';
  if(!LIVE_SH||LIVE_SH.sig!==liveSHSig())
    return`<div class="drw-sec"><div class="drw-sec-lbl">📈 Score history</div><div style="font-size:.68rem;color:var(--muted);margin-bottom:6px">Re-scores TCR at every month-end for 5 years and every quarter-end since 2015 (about 85 runs, a few minutes the first time; saved in this browser).</div>${btn}Build score history</button></div>`;
  const pts=liveFundHistory(name);if(!pts||pts.length<3)return'<div class="drw-sec"><div class="drw-sec-lbl">📈 Score history</div><div style="font-size:.68rem;color:var(--muted)">Not enough history for this fund.</div></div>';
  const now=pts[pts.length-1],L=now.d,avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
  const yr=pts.filter(p=>p.d>=lback(L,{years:1})),all=pts;
  const sc=a=>a.map(p=>p.v[0]);
  const aAll=avg(sc(all)),a1=avg(sc(yr)),sd=Math.sqrt(avg(sc(all).map(v=>(v-aAll)**2)));
  const z=sd>0?(now.v[0]-aAll)/sd:0;
  // why: pillar changes vs the 1-year average, weighted like TCR's final score
  const pil=[['Trailing',1,LIVE_W.t],['Calendar',2,LIVE_W.c],['Risk',3,LIVE_W.r],['Consistency',4,LIVE_W.k]];
  const parts=pil.map(([lbl,i,w])=>{const h=yr.map(p=>p.v[i]).filter(fin);const v=now.v[i];return fin(v)&&h.length?{lbl,w,d:v-avg(h)}:null;}).filter(Boolean);
  const wsum=parts.reduce((a,p)=>a+p.w,0)||1;parts.forEach(p=>p.c=p.d*p.w/wsum);
  parts.sort((a,b)=>Math.abs(b.c)-Math.abs(a.c));
  const col=v=>v>=0?'var(--green)':'var(--red)',sgn=v=>(v>=0?'+':'')+v.toFixed(1);
  const why=parts.map(p=>`<span style="margin-right:10px">${p.lbl} <b style="color:${col(p.c)}">${sgn(p.c)}</b> <span style="color:var(--muted)">(pillar ${sgn(p.d)})</span></span>`).join('');
  const rk=now.v[5]?`#${now.v[5]} of ${now.v[6]}`:'—',rk1=yr[0]&&yr[0].v[5]?`#${yr[0].v[5]} of ${yr[0].v[6]}`:'—';
  // sparkline (hover a point for its date, score and rank)
  const dtl=n=>{const t=ldate(n);return t.d+' '+MON3[t.m].charAt(0)+MON3[t.m].slice(1).toLowerCase()+' '+t.y;};
  const W=330,Hh=60,xs=pts.map(p=>p.d),x0=xs[0],x1=xs[xs.length-1]||x0+1;
  const vs=pts.map(p=>p.v[0]),lo=Math.max(0,Math.min(...vs)-5),hi=Math.min(100,Math.max(...vs)+5);
  const X=d=>(d-x0)/(x1-x0||1)*W,Y=v=>Hh-4-((v-lo)/((hi-lo)||1))*(Hh-8);
  const path=pts.map((p,i)=>(i?'L':'M')+X(p.d).toFixed(1)+' '+Y(p.v[0]).toFixed(1)).join(' ');
  const svg=`<svg viewBox="0 0 ${W} ${Hh}" width="100%" height="${Hh}" style="margin-top:6px"><line x1="0" x2="${W}" y1="${Y(aAll)}" y2="${Y(aAll)}" stroke="var(--muted2)" stroke-dasharray="3 3" stroke-width="1"/><path d="${path}" fill="none" stroke="var(--blue)" stroke-width="1.6"/><circle cx="${X(L)}" cy="${Y(now.v[0])}" r="3" fill="var(--blue)"/>${pts.map(p=>`<circle cx="${X(p.d).toFixed(1)}" cy="${Y(p.v[0]).toFixed(1)}" r="6" fill="transparent" style="cursor:crosshair"><title>${dtl(p.d)} · score ${p.v[0].toFixed(1)}${p.v[5]?' · rank #'+p.v[5]+' of '+p.v[6]:''}</title></circle>`).join('')}<text x="2" y="10" font-size="9" fill="var(--muted)">${hi.toFixed(0)}</text><text x="2" y="${Hh-2}" font-size="9" fill="var(--muted)">${lo.toFixed(0)}</text><text x="${W-2}" y="${Y(aAll)-3}" font-size="9" fill="var(--muted)" text-anchor="end">all-time avg</text></svg>`;
  const dt=n=>{const t=ldate(n);return MON3[t.m].charAt(0)+MON3[t.m].slice(1).toLowerCase()+'-'+String(t.y).slice(2);};
  return`<div class="drw-sec"><div class="drw-sec-lbl">📈 Score history <span style="font-weight:400;color:var(--muted)">(${dt(all[0].d)} → ${dt(L)}, ${all.length} points)</span></div>
  <div class="d-mini-grid">${dMini('Score now',now.v[0].toFixed(1))}${dMini('1Y average',a1.toFixed(1))}${dMini('All-time avg',aAll.toFixed(1))}
  ${dMini('Deviation',sgn(now.v[0]-aAll)+' pts',col(now.v[0]-aAll))}${dMini('vs own history',(z>=0?'+':'')+z.toFixed(1)+'σ',col(z))}${dMini('Rank now / 1Y ago',rk+' · '+rk1)}</div>
  <div style="font-size:.68rem;margin-top:6px"><span style="color:var(--muted)">Why it moved vs its 1Y average:</span> ${why||'—'}</div>${svg}</div>`;
}


// ── pop-up views: benchmark sources ──
function liveModal(title,html){
  document.getElementById('live-modal')?.remove();
  const m=document.createElement('div');m.id='live-modal';
  m.innerHTML=`<div class="lm-box"><div class="lm-h"><b>${title}</b><button onclick="document.getElementById('live-modal').remove()">✕</button></div><div class="lm-b">${html}</div></div>`;
  m.onclick=e=>{if(e.target===m)m.remove();};document.body.appendChild(m);
}
const lnk=n=>`<a href="#" onclick="document.getElementById('live-modal').remove();openDrawer(${JSON.stringify(n).replace(/"/g,'&quot;')});return false">${eh(sn?sn(n):n)}</a>`;
const lf=(v,d=1)=>fin(v)?(+v).toFixed(d):'—';
function liveBenchSources(){
  const T=lday(window.TCR_NAV.latest_nav_date),BR=liveBenchAll(T),B=window.TCR_BENCH||{map:{}};
  const used={};for(const r of allResults||[]){const b=fundBench(r.name,r.cat);if(b)(used[b]=used[b]||new Set()).add(r.catLbl||r.cat);}
  const rows=[];const seen=new Set();
  for(const r of trRaw||[]){
    const nm=r['SCHEME NAME'];if(!nm||seen.has(nm)||fin(toN(r['CORPUS']))||!isBenchmarkRow(r))continue;seen.add(nm);
    const m=B.map[nm],b=BR[nm],u=used[nm]?[...used[nm]]:[];
    rows.push({nm,u,method:m?(m.recipe.length>1?'Composite':'Tracker'):'File only',proxy:m?m.proxy:'—',err:m?m.err:null,f1:toN(r['1 YEAR']),l1:b?b.tr['1 YEAR']:null,live:!!b});
  }
  rows.sort((a,b)=>(b.u.length-a.u.length)||(a.method==='File only')-(b.method==='File only')||a.nm.localeCompare(b.nm));
  const fd=liveFileDay();
  return`<p class="lm-p"><b>How benchmarks flow.</b> Benchmark rows live in your Trailing and Calendar files, and TCR's benchmark list shows every one of them.
  Before each run the live layer rewrites a benchmark row's level, trailing and calendar returns: anchored to the exact levels implied by the file (as of ${fd!=null?liveISO(fd):'—'}),
  rolled to ${window.TCR_NAV.latest_nav_date} with the tracker below. Whichever benchmark you pick in TCR then uses the live row. Rows marked <i>file only</i> have no tracker and keep the file's values
  (in calendar mode they are interpolated between the file's exact levels). Benchmark 2-year returns are annualised like funds' (the file gives benchmarks' 2Y as an absolute return).</p>
  <table class="lm-t"><tr><th>Benchmark</th><th>Default for</th><th>Source</th><th>Tracker</th><th>Test error / 30d</th><th>1Y file</th><th>1Y live</th></tr>
  ${rows.map(r=>`<tr class="${r.live?'':'lm-dim'}"><td>${eh(r.nm)}</td><td style="max-width:220px;white-space:normal">${eh(r.u.join(', '))||'—'}</td><td>${r.method}</td><td>${eh(r.proxy)}</td><td>${r.err!=null?r.err.toFixed(3)+'%':'—'}</td><td>${lf(r.f1,2)}</td><td>${lf(r.l1,2)}</td></tr>`).join('')}</table>`;
}
// percentile of v in arr (0 worst … 1 best)
const lpct=(v,arr)=>{const a=arr.filter(fin);if(!fin(v)||a.length<2)return NaN;return a.filter(x=>x<v).length/(a.length-1);};
// ── as-of correctness: fund age is measured at the date being shown (no look-ahead) ──
const _liveAge=fundAgeMonths;
fundAgeMonths=function(name){
  if(!LIVE_ON||LIVE_T==null)return _liveAge(name);
  const d=getLaunchDate(name);if(!d)return null;const t=ldate(LIVE_T);
  let m=(t.y-d.getFullYear())*12+(t.m-d.getMonth());if(t.d<d.getDate())m--;return Math.max(0,m);
};

// ── Top Schemes snapshots (one per monthly file, kept in this browser) ──
let LIVE_TS={};                                   // {iso date: {fund: [manager, L, M, S, aum, er, uc, dc]}}
function liveIDB2(){return new Promise((res,rej)=>{const q=indexedDB.open('tcr_live_ts',1);q.onupgradeneeded=()=>q.result.createObjectStore('ts');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});}
async function liveTSLoadAll(){try{const db=await liveIDB2();await new Promise(r=>{const st=db.transaction('ts').objectStore('ts'),q=st.openCursor();q.onsuccess=()=>{const c=q.result;if(c){LIVE_TS[c.key]=c.value;c.continue();}else r();};q.onerror=r;});}catch(e){}}
async function liveTSSave(k,v){LIVE_TS[k]=v;delete LIVE_TSNK[k];try{const db=await liveIDB2();await new Promise(r=>{const t=db.transaction('ts','readwrite');t.objectStore('ts').put(v,k);t.oncomplete=r;t.onerror=r;});}catch(e){}}
function liveTSSnap(rows){
  const h=(rows||[]).findIndex(r=>(r||[]).some(v=>String(v||'').trim().toUpperCase()==='SCHEMES'));if(h<0)return;
  const H=rows[h].map(v=>String(v||'').trim().toUpperCase()),col=n=>H.indexOf(n);
  const c={n:col('SCHEMES'),m:col('FUND MANAGER'),l:col('LARGE CAP'),md:col('MID CAP'),s:col('SMALL CAP'),a:col('A U M')>=0?col('A U M'):col('AUM(CR)'),e:col('EXPENSE RATIO'),u:col('UP CAPTURE'),d:col('DOWN CAPTURE'),dt:col('NAV DATE')};
  if(c.m<0)return; // only the full export (with FUND MANAGER) is kept as a snapshot
  const snap={},dates={};
  for(let i=h+1;i<rows.length;i++){const r=rows[i];if(!r||!r[c.n])continue;
    snap[String(r[c.n]).trim()]=[String(r[c.m]||'').trim(),toN(r[c.l]),toN(r[c.md]),toN(r[c.s]),toN(r[c.a]),toN(r[c.e]),toN(r[c.u]),toN(r[c.d])].map(v=>typeof v==='number'&&!fin(v)?null:v);
    const d=parseDMY(r[c.dt]);if(d){const k=liveKey(d);dates[k]=(dates[k]||0)+1;}}
  const key=Object.entries(dates).sort((a,b)=>b[1]-a[1])[0]?.[0];if(key&&Object.keys(snap).length>100)liveTSSave(key,snap);
}
const _liveParseTS=parseTSFile;
parseTSFile=function(rows){const out=_liveParseTS(rows);try{liveTSSnap(rows);}catch(e){console.warn('[live] TS snapshot',e);}try{liveTSIndex(rows);}catch(e){}return out;};
const liveMgrSet=s=>String(s||'').toLowerCase().split(/[,&/]| and /).map(x=>x.trim()).filter(Boolean).sort().join(', ');
const LIVE_TSNK={};
function liveTSHistory(name){ // oldest → newest; exact name, else normalised name
  const nk=normKey(name);
  return Object.keys(LIVE_TS).sort().map(k=>{
    if(!LIVE_TSNK[k]){LIVE_TSNK[k]={};for(const n of Object.keys(LIVE_TS[k]))LIVE_TSNK[k][normKey(n)]=n;}
    return{k,v:LIVE_TS[k][name]||LIVE_TS[k][LIVE_TSNK[k][nk]]};
  }).filter(x=>x.v);
}
function liveMgrChange(name){
  const h=liveTSHistory(name);if(h.length<2)return null;
  for(let i=h.length-1;i>0;i--)if(liveMgrSet(h[i].v[0])!==liveMgrSet(h[i-1].v[0]))return{when:h[i].k,from:h[i-1].v[0],to:h[i].v[0]};
  return{none:true,months:h.length};
}
// SEBI minimums for the size categories (reported portfolio, latest snapshot)
const LIVE_MANDATE={'Equity: Large Cap':[1,80,'large'],'Equity: Mid Cap':[2,65,'mid'],'Equity: Small Cap':[3,65,'small'],'Equity: Large & Mid Cap':[[1,35],[2,35]],'Equity: Multi Cap':[[1,25],[2,25],[3,25]]};

// ── fund diagnostics from daily NAVs ──
function liveMonthEnds(T,n){const t=ldate(T),o=[];for(let k=n;k>=1;k--){const mm=t.m-k+1,y=t.y+Math.floor(mm/12),m=((mm%12)+12)%12;o.push(LDAY(y,m,0));}return o;} // n month-ends before T's month
function liveRollDist(s,bs,T,P,LB){ // monthly observation dates (independent-ish entry points)
  const ends=liveMonthEnds(T,LB*12+1).filter(d=>lfwd(d,0)<=T),o=[],beat=[];
  for(const st of ends){const en=lfwd(st,P);if(en>T||st<s.days[0])continue;const a=lon(s,st),z=lon(s,en);if(!fin(a)||!fin(z))continue;
    const r=(P===1?z/a-1:Math.pow(z/a,1/P)-1)*100;o.push(r);
    if(bs){const ba=lon(bs,st),bz=lon(bs,en);if(fin(ba)&&fin(bz)&&st>=bs.days[0]){const br=(P===1?bz/ba-1:Math.pow(bz/ba,1/P)-1)*100;beat.push(r>br);}}}
  if(o.length<6)return null;const q=[...o].sort((a,b)=>a-b),pq=p=>q[Math.min(q.length-1,Math.floor(p*(q.length-1)))];
  return{n:o.length,med:pq(.5),p25:pq(.25),p75:pq(.75),worst:q[0],avg:o.reduce((a,b)=>a+b,0)/o.length,pos:o.filter(x=>x>0).length/o.length*100,beat:beat.length?beat.filter(Boolean).length/beat.length*100:null};
}
function livePain(s,T,yrs=3){ // average fall below the running high, and share of days below it
  const a=lidx(s,lback(T,{years:yrs})),z=lidx(s,T);if(a<0||z-a<100)return null;
  let pk=s.vals[a],sum=0,under=0,n=0;for(let i=a;i<=z;i++){pk=Math.max(pk,s.vals[i]);const dd=s.vals[i]/pk-1;sum+=dd;if(dd<-0.02)under++;n++;}
  return{pain:-sum/n*100,under:under/n*100};
}
function liveDownside(s,bs,T,n=36){ // months the benchmark fell
  if(!s||!bs)return null;const e=[...liveMonthEnds(T,n+1)];let down=0,less=0,pos=0,rel=0;
  for(let i=1;i<e.length;i++){const f0=lon(s,e[i-1]),f1=lon(s,e[i]),b0=lon(bs,e[i-1]),b1=lon(bs,e[i]);if(![f0,f1,b0,b1].every(fin)||e[i-1]<s.days[0])continue;
    const fr=f1/f0-1,br=b1/b0-1;if(br<0){down++;if(fr>br)less++;if(fr>0)pos++;rel+=(fr-br)*100;}}
  return down>=4?{down,less,pos,relAvg:rel/down,share:less/down*100}:null;
}
function liveIntel(name){ // what the drawer readings need, at the date shown
  const c=LIVE_MAP&&LIVE_MAP.get(name),s=c&&liveFund(c);if(!s)return null;
  const T=LIVE_T??lday(window.TCR_NAV.latest_nav_date),res=RES[name];
  const bn=res?benchKeyOf(fundBench(name,res.cat))||fundBench(name,res.cat):null,bs=bn?liveBenchSeries(bn,T):null;
  const cy=liveCycles(s,T),bcy=bs?liveCycles(bs,T):null;
  return{T,bn,r1:liveRollDist(s,bs,T,1,LIVE_RR_LB),r3:liveRollDist(s,bs,T,3,Math.max(LIVE_RR_LB,5)),pain:livePain(s,T),bpain:bs?livePain(bs,T):null,
    down:liveDownside(s,bs,T),cy,bcy,mgr:liveMgrChange(name)};
}
// ── backtest: score levels, score changes, market conditions ──
function liveBacktest(){
  const D=LIVE_SH.dates,L=D[D.length-1],H=LIVE_SH.H,cat={};for(const r of allResults)cat[r.name]=r.catLbl||r.cat;
  const fwd=(n,d,m)=>{const c=LIVE_MAP.get(n),s=c&&liveFund(c);if(!s)return NaN;const e=lback(d,{months:-m});if(e>L)return NaN;const a=lon(s,d),z=lon(s,e);return fin(a)&&fin(z)&&a>0?(z/a-1)*100:NaN;};
  const mkt=liveBenchSeries('NSE Nifty 500 TRI',L),regime=d=>{if(!mkt)return'—';const a=lon(mkt,lback(d,{months:6})),z=lon(mkt,d);return fin(a)&&fin(z)?(z>a?'rising':'falling'):'—';};
  const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:NaN,pct=a=>a.length?Math.round(a.filter(Boolean).length/a.length*100):NaN;
  const lvl=[],byReg={rising:[],falling:[]},byYear={},byCat={},chg=[];
  for(const d of D){
    const snap=H[d];if(!snap||lback(d,{months:-12})>L)continue;
    const groups={};for(const[n,v]of Object.entries(snap)){if(!fin(v[0])||!cat[n])continue;const r=fwd(n,d,12);if(fin(r))(groups[cat[n]]=groups[cat[n]]||[]).push({n,s:v[0],r});}
    for(const[c,g]of Object.entries(groups)){
      if(g.length<8)continue;const m=avg(g.map(x=>x.r)),q=Math.max(2,Math.floor(g.length/4));
      const byS=[...g].sort((a,b)=>b.s-a.s),byR=[...g].sort((a,b)=>b.r-a.r),futTop=new Set(byR.slice(0,q).map(x=>x.n)),futHalf=new Set(byR.slice(0,Math.ceil(g.length/2)).map(x=>x.n));
      const top=byS.slice(0,q),bot=byS.slice(-q),o={d,c,top:avg(top.map(x=>x.r))-m,bot:avg(bot.map(x=>x.r))-m,prec:top.filter(x=>futTop.has(x.n)).length/q,half:top.filter(x=>futHalf.has(x.n)).length/q};
      lvl.push(o);const rg=regime(d);if(byReg[rg])byReg[rg].push(o);(byYear[ldate(d).y]=byYear[ldate(d).y]||[]).push(o);(byCat[c]=byCat[c]||[]).push(o);
    }
  }
  // score change over the previous 3 months → next 3/6/12-month return vs category average
  for(let i=0;i<D.length;i++){const d=D[i],p=D.find(x=>x>=lback(d,{months:3})&&x<d);if(p==null||!H[d]||!H[p])continue;
    const groups={};for(const[n,v]of Object.entries(H[d])){const pv=H[p][n];if(!pv||!fin(v[0])||!fin(pv[0])||!cat[n])continue;(groups[cat[n]]=groups[cat[n]]||[]).push({n,ds:v[0]-pv[0]});}
    for(const g of Object.values(groups)){if(g.length<8)continue;
      for(const h of[3,6,12]){const rs=g.map(x=>({...x,r:fwd(x.n,d,h)})).filter(x=>fin(x.r));if(rs.length<8)continue;const m=avg(rs.map(x=>x.r));for(const x of rs)chg.push({h,ds:x.ds,ex:x.r-m});}}}
  if(!lvl.length)return'<p class="lm-p">Not enough history yet.</p>';
  const s=v=>fin(v)?(v>=0?'+':'')+v.toFixed(2):'—',c=v=>v>=0?'lm-up':'lm-dn',sum=a=>({top:avg(a.map(x=>x.top)),bot:avg(a.map(x=>x.bot)),hit:pct(a.map(x=>x.top>0)),prec:avg(a.map(x=>x.prec))*100,half:avg(a.map(x=>x.half))*100,n:a.length});
  const A=sum(lvl),row=(lbl,x)=>`<tr><td>${lbl}</td><td>${x.n}</td><td class="${c(x.top)}">${s(x.top)}</td><td>${x.hit}%</td><td>${x.prec.toFixed(0)}%</td><td>${x.half.toFixed(0)}%</td><td class="${c(x.bot)}">${s(x.bot)}</td></tr>`;
  const th='<tr><th></th><th>Cases</th><th>Top quarter vs cat. avg (pts, next 12M)</th><th>Beat avg</th><th>Ended in future top quarter (random 25%)</th><th>Ended in top half (random 50%)</th><th>Bottom quarter vs avg</th></tr>';
  const buckets=[['score fell ≥10',-1e9,-10],['fell 5–10',-10,-5],['roughly flat (±5)',-5,5],['rose 5–10',5,10],['rose ≥10',10,1e9]];
  const ct=buckets.map(([l,a,b])=>{const cells=[3,6,12].map(h=>{const x=chg.filter(o=>o.h===h&&o.ds>=a&&o.ds<b);return x.length?`<td class="${c(avg(x.map(o=>o.ex)))}">${s(avg(x.map(o=>o.ex)))}</td>`:'<td>—</td>';}).join('');const n=chg.filter(o=>o.h===12&&o.ds>=a&&o.ds<b).length;return`<tr><td>${l}</td><td>${n}</td>${cells}</tr>`;}).join('');
  const cats=Object.entries(byCat).filter(([,v])=>v.length>=6).map(([k,v])=>[k,sum(v)]).sort((a,b)=>b[1].top-a[1].top);
  return`<p class="lm-p">Every past month-end with 12 months of future data, within each category of 8+ funds. <b>Top quarter by TCR score beat the category average by ${s(A.top)} pts over the next 12 months, in ${A.hit}% of cases</b>; ${A.prec.toFixed(0)}% of TCR's top quarter ended in the future top quarter (random: 25%) and ${A.half.toFixed(0)}% in the top half (random: 50%).
  <span class="lm-s">Caveats: only funds alive today are in the data (closed funds missing, which flatters the bottom of each category); past scores use today's file for corpus, ratings and categories; fund age, returns, benchmarks and risk ratios are as of each date.</span></p>
  <table class="lm-t">${th}${row('All',A)}${['rising','falling'].map(k=>byReg[k].length?row('Nifty 500 '+k+' over prior 6M',sum(byReg[k])):'').join('')}${Object.keys(byYear).sort().map(y=>row(y,sum(byYear[y]))).join('')}</table>
  <h4>Does a changing score lead returns? <span class="lm-s">score change over the previous 3 months → return vs category average afterwards (pts)</span></h4>
  <table class="lm-t"><tr><th>Score change (3M)</th><th>Cases</th><th>Next 3M</th><th>Next 6M</th><th>Next 12M</th></tr>${ct}</table>
  <h4>By category</h4><table class="lm-t">${th}${cats.map(([k,x])=>row(eh(k),x)).join('')}</table>`;
}


// ── ⚖ Score version (Actions menu). Default: Risk = volatility (Std Dev of 36 monthly returns,
// percentile within category, lower = better). "Original" = TCR's Sortino/capture Risk, unchanged.
// Only the Risk pillar differs; weights, other pillars and ratings work as built.
let LIVE_RISKV=lsGet('tcr_riskv','sd')==='orig'?'orig':'sd';
function liveSDRisk(){return LIVE_RISKV==='sd';}
const LIVE_RISK_TXT='Risk Score = volatility: Std Dev of the last 36 monthly returns, percentile vs category peers (lower volatility = higher score). Imputed funds capped at 60.';
let LIVE_RKA=null;                        // the lookups of the rkScores call in progress
function liveRiskSD(n){const A=LIVE_RKA;if(!A)return NaN;const cy=toN(A.cyL[n]?.['STANDARD DEV']);if(!missingSD(cy))return cy;const tr=toN(A.trL?.[n]?.['STANDARD DEV']);return missingSD(tr)?NaN:tr;}
const _liveRkScores=rkScores,_liveRkScoresWith=rkScoresWith,_liveCapCtx=capCtx,_liveRiskComposite=riskComposite;
rkScores=function(catFunds,cyL,trL){const k=LIVE_RKA;LIVE_RKA={cyL,trL};try{return _liveRkScores.apply(this,arguments);}finally{LIVE_RKA=k;}};
rkScoresWith=function(catFunds,cyL,trL){const k=LIVE_RKA;LIVE_RKA={cyL,trL};try{return _liveRkScoresWith.apply(this,arguments);}finally{LIVE_RKA=k;}};
// peers' Std Devs travel in the capture context; capture scoring is off in this version, so a missing
// Std Dev is imputed with the category median (capped at 60) exactly as TCR does without captures
// (fewer than 3 peers with a Std Dev → all funds, as TCR does for its own peer pools)
const LIVE_SDALL=new WeakMap();
function liveSDAll(){const A=LIVE_RKA;if(!A||!A.cyL)return[];let v=LIVE_SDALL.get(A.cyL);if(!v){v=[...new Set([...Object.keys(A.cyL),...Object.keys(A.trL||{})])].map(liveRiskSD).filter(x=>x>0);LIVE_SDALL.set(A.cyL,v);}return v;}
capCtx=function(p){const c=_liveCapCtx(p);if(liveSDRisk()){c.on=false;c._sdPeers=(p||[]).map(liveRiskSD).filter(v=>v>0);if(c._sdPeers.length<3)c._sdPeers=liveSDAll();}return c;};
riskComposite=function(d,ctx){
  if(!liveSDRisk())return _liveRiskComposite(d,ctx);
  const sd=toN(d['STANDARD DEV']),peers=ctx&&ctx._sdPeers||[];
  d['_sdPct']=missingSD(sd)||!peers.length?NaN:percentileRank(sd,peers,false);return d['_sdPct'];
};
function liveRescore(){} // hook kept for older patched files (score mixes were removed)
function liveVersionDialog(){
  const opt=(k,l,d)=>`<label style="display:block;margin:10px 0;cursor:pointer"><input type="radio" name="lrv" value="${k}" ${LIVE_RISKV===k?'checked':''}> <b>${l}</b><div class="lm-s" style="margin-left:22px">${d}</div></label>`;
  liveModal('⚖ Score version',`<p class="lm-p">Only the Risk pillar differs. Weights stay Trailing 20 · Calendar 40 · Risk 20 · Consistency 20.</p>
  ${opt('sd','Current: Risk = volatility','Std Dev of the last 36 monthly returns, percentile within the category (lower = higher score). In the backtest it predicted smaller future falls better than the original Risk, at the same future return, and it does not repeat past returns (Sortino has past return inside it).')}
  ${opt('orig','Classic (original)','Sortino 50% + downside capture 30% + upside capture 20% (Sortino 75% + Std Dev quartile 25% where captures are missing). TCR exactly as built.')}
  <div style="margin-top:12px"><button class="lp-btn" onclick="liveVersionApply()">Apply</button></div>`);
}
async function liveVersionApply(){
  const v=document.querySelector('input[name=lrv]:checked')?.value==='orig'?'orig':'sd';
  document.getElementById('live-modal')?.remove();if(v===LIVE_RISKV)return;
  LIVE_RISKV=v;lsSet('tcr_riskv',v);LIVE_DIRC.clear();LIVE_SIGST=null;liveVersionClass();
  if(cyRaw&&trRaw){await runModel(true);if(typeof applyFilters==='function')applyFilters();}
}
function liveVersionClass(){document.documentElement.classList.toggle('lsd',liveSDRisk());}
function liveVersionBadge(){
  liveVersionClass();const h=document.getElementById('hdr-meta');if(!h)return;h.querySelector('.live-mix')?.remove();
  if(!liveSDRisk())h.insertAdjacentHTML('beforeend','<span class="hdr-n live-mix" title="Score version: Classic (original) Risk = Sortino + captures" style="background:rgba(230,150,40,.35)">Classic (original)</span>');
}
function liveMonthVal(s,y,m){ // NAV at month-end, only if the fund published in that month
  const d=LDAY(y,m+1,0),i=lidx(s,d);return i>=0&&s.days[i]>=LDAY(y,m,1)?s.vals[i]:NaN;}

// ── Review layer: never changes the score ──
// Direction = recent relative return (3M, 6M vs category) + change in upside capture vs the category
// median (36M now minus 36M a year earlier), each a percentile within the category, averaged, re-ranked.
const LIVE_MV=new Map();
function liveMV(code){ // month-end NAVs by month index y*12+m
  if(LIVE_MV.has(code))return LIVE_MV.get(code);const s=liveFund(code);let o=null;
  if(s&&s.days.length){const a=ldate(s.days[0]),z=ldate(s.days[s.days.length-1]);o={first:a.y*12+a.m,v:[],s};
    for(let k=o.first;k<=z.y*12+z.m;k++)o.v.push(liveMonthVal(s,Math.floor(k/12),k%12));}
  LIVE_MV.set(code,o);return o;
}
const lmv=(o,k)=>o&&k>=o.first&&k-o.first<o.v.length?o.v[k-o.first]:NaN;
const lmed=a=>{const b=a.filter(fin).sort((x,y)=>x-y),n=b.length;return n?(n%2?b[n>>1]:(b[n/2-1]+b[n/2])/2):NaN;};
function lrp(a,hi=true){ // percentile rank within the array (average ties, 1/n … 1), NaN kept
  const o=a.map(()=>NaN),x=a.map((v,i)=>[v,i]).filter(p=>fin(p[0])),n=x.length;if(!n)return o;
  x.sort((p,q)=>hi?p[0]-q[0]:q[0]-p[0]);
  for(let i=0;i<n;){let j=i;while(j+1<n&&x[j+1][0]===x[i][0])j++;const r=((i+j)/2+1)/n;for(let k=i;k<=j;k++)o[x[k][1]]=r;i=j+1;}
  return o;
}
const liveBaseMonth=T=>{const t=ldate(T);return LDAY(t.y,t.m+1,0)<=T?t.y*12+t.m:t.y*12+t.m-1;}; // last month-end on/before T
const LIVE_DIRC=new Map();
function liveActiveByCat(){const o={};for(const r of allResults||[])if(r.kind==='active'&&LIVE_MAP&&LIVE_MAP.get(r.name))(o[r.cat]=o[r.cat]||[]).push(r.name);return o;}
function liveDirAt(T){
  const b=liveBaseMonth(T),key=b+'|'+(allResults||[]).length;if(LIVE_DIRC.has(key))return LIVE_DIRC.get(key);
  const out={};
  for(const ns of Object.values(liveActiveByCat())){
    const F=ns.map(n=>({n,o:liveMV(LIVE_MAP.get(n))})).filter(f=>f.o&&fin(lmv(f.o,b)));if(F.length<2)continue;
    const mon=F.map(f=>{const a=[];for(let j=0;j<48;j++){const x=lmv(f.o,b-j),y=lmv(f.o,b-j-1);a.push(fin(x)&&fin(y)&&y>0?x/y-1:NaN);}return a;});
    const pm=[];for(let j=0;j<48;j++)pm.push(lmed(mon.map(a=>a[j])));
    const ret=(f,l)=>{const x=lmv(f.o,b),y=lmv(f.o,b-l);return fin(x)&&fin(y)&&y>0?x/y-1:NaN;};
    const capt=(a,j0)=>{let n=0,up=0,sf=0,sb=0;for(let j=j0;j<j0+36;j++){const x=a[j],y=pm[j];if(!fin(x)||!fin(y))continue;n++;if(y>0){up++;sf+=Math.log1p(x);sb+=Math.log1p(y);}}
      if(n<33||up<3)return NaN;return(Math.exp(sf/up*12)-1)/(Math.exp(sb/up*12)-1);};
    const sd=a=>{const x=a.slice(0,36).filter(fin);if(x.length<33)return NaN;const m=x.reduce((p,q)=>p+q,0)/x.length;return Math.sqrt(x.reduce((p,q)=>p+(q-m)**2,0)/(x.length-1)*12)*100;};
    const r3=F.map(f=>ret(f,3)),r6=F.map(f=>ret(f,6)),uc=mon.map(a=>capt(a,0)),ucp=mon.map(a=>capt(a,12)),duc=uc.map((v,i)=>v-ucp[i]),s36=mon.map(sd);
    const m3=lmed(r3),m6=lmed(r6),p3=lrp(r3),p6=lrp(r6),pd=lrp(duc);
    const avg=F.map((_,i)=>{const v=[p3[i],p6[i],pd[i]].filter(fin);return v.length?v.reduce((p,q)=>p+q,0)/v.length:NaN;}),dir=lrp(avg),vp=lrp(s36,false),msd=lmed(s36);
    F.forEach((f,i)=>{out[f.n]={dir:dir[i],rel3:fin(r3[i])?(r3[i]-m3)*100:NaN,rel6:fin(r6[i])?(r6[i]-m6)*100:NaN,uc:uc[i],duc:duc[i],sd:s36[i],sdMed:msd,volp:vp[i],noCap:!fin(duc[i])};});
  }
  LIVE_DIRC.set(key,out);return out;
}
const LIVE_LOWREL=/^Equity: Large Cap$|Balanced Advantage|BAF|Multi Asset|MAAF|Healthcare|Pharma/;
const liveArrow=d=>!fin(d)?'':d>=2/3?'▲':d<1/3?'▼':'—';
function liveReview(r,T){ // review facts for one fund at T
  const X=liveDirAt(T)[r.name]||null,st=LIVE_SIGST&&LIVE_SIGST.sig===liveSHSig()?LIVE_SIGST.st:null;
  const dirOn=!st||st.dir!=='Broken',slipOn=!st||st.slip!=='Broken';
  const slip=slipOn&&X&&fin(r.pct)&&r.pct>=60&&fin(X.dir)&&X.dir<1/3;
  const mgr=liveMgrChange(r.name),mgrNew=mgr&&!mgr.none&&lday(mgr.when)>=lback(T,{years:1})&&lday(mgr.when)<=T;
  const h=liveTSHistory(r.name),rep=h.length?h[h.length-1].v:null,m=LIVE_MANDATE[r.homeCat||r.cat];let sebi=null;
  if(rep&&m){const chk=Array.isArray(m[0])?m:[m];const bad=chk.filter(([i,min])=>fin(rep[i])&&rep[i]<min);sebi={ok:!bad.length,txt:bad.length?'below SEBI minimum: '+bad.map(([i,min])=>['','large','mid','small'][i]+' cap '+rep[i].toFixed(1)+'% (min '+min+'%)').join(', '):'within SEBI minimums',rep};}
  return{X,dirOn,slipOn,st,slip,mgr,mgrNew,sebi,low:LIVE_LOWREL.test(r.cat||''),need:slip||mgrNew||(sebi&&!sebi.ok)};
}

// ── 📋 Signal check: is each signal still doing its job? (from the score history + NAV) ──
// Evidence = the last 36 monthly start dates whose 12-month outcome is complete. Working: the 90% range
// (12-month block bootstrap, all 27 combinations of 3 blocks) is above zero. Broken: the recent mean is ≤ 0
// and the range's top is below the signal's own earlier record (needs ≥24 earlier points). Otherwise Weak.
let LIVE_SIGST=(()=>{try{return JSON.parse(lsGet('tcr_sigst','null'))}catch(e){return null}})();
const LIVE_SIGS=[
  {k:'score',l:'Score → next-12M return',d:'Do higher-scored funds return more over the next 12 months than lower-scored funds in their category? (rank correlation)',u:'',on:'Informational: the score is shown either way.'},
  {k:'dir',l:'Direction → next-12M return beyond the score',d:'Does Direction add return information that the score does not already have? (partial rank correlation)',u:'',on:'Direction ▲ ▼ and Slipping'},
  {k:'slip',l:'Slipping → drop-outs',d:'Among top-40% funds, how much more often does a Slipping fund drop to the bottom 40% within 12 months? (percentage points)',u:' pts',m:100,on:'⚠ Slipping flag'},
  {k:'vol',l:'Low volatility → smaller next-12M fall beyond the score',d:'Do lower-volatility funds have shallower worst falls over the next 12 months, beyond what the score already says? (partial rank correlation)',u:'',on:'Informational: Risk in the current version.'},
];
function liveCorr(x,y){const n=x.length;if(n<3)return NaN;const mx=x.reduce((a,b)=>a+b,0)/n,my=y.reduce((a,b)=>a+b,0)/n;let sxy=0,sxx=0,syy=0;for(let i=0;i<n;i++){sxy+=(x[i]-mx)*(y[i]-my);sxx+=(x[i]-mx)**2;syy+=(y[i]-my)**2;}return sxx>0&&syy>0?sxy/Math.sqrt(sxx*syy):NaN;}
function liveResid(x,c){const n=x.length,mc=c.reduce((a,b)=>a+b,0)/n,mx=x.reduce((a,b)=>a+b,0)/n;let cv=0,vc=0;for(let i=0;i<n;i++){cv+=(c[i]-mc)*(x[i]-mx);vc+=(c[i]-mc)**2;}const b=vc>0?cv/vc:0;return x.map((v,i)=>v-mx-b*(c[i]-mc));}
function liveNW(x,L){const n=x.length,m=x.reduce((a,b)=>a+b,0)/n,e=x.map(v=>v-m);let s=e.reduce((a,v)=>a+v*v,0)/n;
  for(let l=1;l<=Math.min(L,n-1);l++){let g=0;for(let t=l;t<n;t++)g+=e[t]*e[t-l];s+=2*(1-l/(L+1))*g/n;}return{m,t:s>0?m/Math.sqrt(s/n):NaN};}
function liveSigSeries(){
  const D=LIVE_SH.dates,H=LIVE_SH.H,L=D[D.length-1],lastB=liveBaseMonth(L),cat={},act={};
  for(const r of allResults)if(r.kind==='active'){cat[r.name]=r.cat;act[r.name]=1;}
  const byMonth={};for(const d of D)if(d!==L&&LDAY(ldate(d).y,ldate(d).m+1,0)===d)byMonth[liveBaseMonth(d)]=d;
  const S={score:[],dir:[],slip:[],vol:[]};
  for(const d of D){
    const b=liveBaseMonth(d);if(d===L||d<LDAY(2016,0,1)||b+12>lastB||byMonth[b]!==d)continue;
    const snap=H[d],snap12=H[byMonth[b+12]],X=liveDirAt(d),end=LDAY(Math.floor((b+12)/12),(b+12)%12+1,0);
    const g={};
    for(const[n,v]of Object.entries(snap||{})){if(!act[n]||!fin(v[0]))continue;const o=liveMV(LIVE_MAP.get(n));if(!o)continue;
      const a=lmv(o,b),z=lmv(o,b+12),i0=lidx(o.s,d);let dd=NaN;
      if(i0>=0&&ldate(o.s.days[i0]).y*12+ldate(o.s.days[i0]).m===b){let pk=o.s.vals[i0];dd=0;for(let i=i0;i<o.s.days.length&&o.s.days[i]<=d+365;i++){pk=Math.max(pk,o.s.vals[i]);dd=Math.min(dd,o.s.vals[i]/pk-1);}}
      (g[cat[n]]=g[cat[n]]||[]).push({n,s:v[0],s12:snap12&&snap12[n]&&fin(snap12[n][0])?snap12[n][0]:NaN,f:fin(a)&&fin(z)&&a>0?z/a-1:NaN,dd,x:X[n]||{}});}
    const rows=[];
    for(const G of Object.values(g)){
      const cp=lrp(G.map(x=>x.s)),c12=lrp(G.map(x=>x.s12)),fp=lrp(G.map(x=>x.f)),ddp=lrp(G.map(x=>x.dd));
      G.forEach((x,i)=>rows.push({cp:cp[i],c12:c12[i],fp:fp[i],ddp:ddp[i],dir:x.x.dir,vp:x.x.volp}));}
    const pick=f=>rows.filter(f);
    let q=pick(r=>fin(r.cp)&&fin(r.fp));if(q.length>=30)S.score.push([d,liveCorr(q.map(r=>r.cp),q.map(r=>r.fp))]);
    q=pick(r=>fin(r.cp)&&fin(r.fp)&&fin(r.dir));if(q.length>=30)S.dir.push([d,liveCorr(liveResid(q.map(r=>r.dir),q.map(r=>r.cp)),q.map(r=>r.fp))]);
    q=pick(r=>fin(r.cp)&&fin(r.ddp)&&fin(r.vp));if(q.length>=30)S.vol.push([d,liveCorr(liveResid(q.map(r=>r.vp),q.map(r=>r.cp)),q.map(r=>r.ddp))]);
    const top=rows.filter(r=>r.cp>=.6&&fin(r.c12)),sl=top.filter(r=>fin(r.dir)&&r.dir<1/3),ot=top.filter(r=>!(fin(r.dir)&&r.dir<1/3));
    if(sl.length>=3&&ot.length){const dr=a=>a.filter(r=>r.c12<.4).length/a.length;S.slip.push([d,dr(sl)-dr(ot)]);}
  }
  return S;
}
function liveClassify(ser){
  const v=ser.filter(p=>fin(p[1]));if(v.length<36)return{state:'Not enough history',n:v.length};
  const win=v.slice(-36).map(p=>p[1]),hist=v.slice(0,-36).map(p=>p[1]),nw=liveNW(win,12);
  const bl=[0,12,24].map(i=>win.slice(i,i+12).reduce((a,b)=>a+b,0)/12),B=[];
  for(const a of bl)for(const b of bl)for(const c of bl)B.push((a+b+c)/3);B.sort((a,b)=>a-b);
  const q=p=>{const h=(B.length-1)*p,i=Math.floor(h);return B[i]+(B[Math.min(i+1,B.length-1)]-B[i])*(h-i);},lo=q(.05),hi=q(.95);
  const lr=hist.length>=24?hist.reduce((a,b)=>a+b,0)/hist.length:NaN;
  const state=lo>0?'Working':nw.m<=0&&fin(lr)&&hi<lr?'Broken':'Weak';
  return{state,m:nw.m,t:nw.t,lo,hi,lr,from:v[v.length-36][0],to:v[v.length-1][0],nh:hist.length};
}
function liveSignalCheck(){
  if(!LIVE_SH||LIVE_SH.sig!==liveSHSig())
    return`<p class="lm-p">The Signal check needs the score history (TCR re-scored at past month-ends, saved in this browser).</p><button class="lp-btn" onclick="liveBuildScoreHistory().then(()=>liveModal('📋 Signal check',liveSignalCheck()))">Build score history</button>`;
  const S=liveSigSeries(),R={};for(const g of LIVE_SIGS)R[g.k]=liveClassify(S[g.k]);
  LIVE_SIGST={sig:liveSHSig(),st:Object.fromEntries(Object.entries(R).map(([k,v])=>[k,v.state]))};lsSet('tcr_sigst',JSON.stringify(LIVE_SIGST));
  const mo=n=>{const t=ldate(n);return MON3[t.m].charAt(0)+MON3[t.m].slice(1).toLowerCase()+'-'+String(t.y).slice(2);};
  const col={Working:'var(--green)',Weak:'var(--orange)',Broken:'var(--red)'};
  const f=(v,g)=>fin(v)?((v>=0?'+':'')+(v*(g.m||1)).toFixed(g.m?1:3)+g.u):'—';
  const eff=(g,x)=>x.state==='Broken'&&(g.k==='dir'||g.k==='slip')?'hidden in Review':x.state==='Weak'&&(g.k==='dir'||g.k==='slip')?'shown with a "weak lately" note':x.state==='Working'&&(g.k==='dir'||g.k==='slip')?'shown':'—';
  const rows=LIVE_SIGS.map(g=>{const x=R[g.k];return`<tr><td style="white-space:normal;max-width:260px"><b>${g.l}</b><div class="lm-s">${g.d}</div></td>
    <td><b style="color:${col[x.state]||'var(--muted)'}">${x.state}</b></td><td>${f(x.m,g)}</td><td>${fin(x.lo)?f(x.lo,g)+' … '+f(x.hi,g):'—'}</td><td>${f(x.lr,g)}</td><td>${fin(x.t)?x.t.toFixed(1):'—'}</td>
    <td>${x.from?mo(x.from)+' → '+mo(x.to):(x.n||0)+' points'}</td><td style="white-space:normal;max-width:180px">${g.on}${eff(g,x)!=='—'?'<div class="lm-s">'+eff(g,x)+'</div>':''}</td></tr>`;}).join('');
  return`<p class="lm-p">Each signal is re-tested on the funds' actual next 12 months, starting from every month-end in the score history. <b>Recent</b> = average over the last 36 start months whose 12 months have finished.
  <b>Working</b> = the 90% range is above zero. <b>Broken</b> = recent average ≤ 0 and the whole range is below the signal's own earlier record (needs 24+ earlier points). Otherwise <b>Weak</b>.
  Neighbouring start months share most of their 12-month outcome, so the range comes from three 12-month blocks, not 36 separate tests; the Newey–West t uses lag 12 for the same reason.</p>
  <table class="lm-t"><tr><th>Signal</th><th>State</th><th>Recent</th><th>90% range</th><th>Earlier record</th><th>NW t</th><th>Start months</th><th>What it controls</th></tr>${rows}</table>
  <p class="lm-p lm-s">Only funds alive today are in the data; past scores use today's categories and benchmarks. Figures change as each new month finishes.</p>
  <h4>🧪 Does the score pick winners?</h4>${liveBacktest()}`;
}

let LIVE_RR_KEY=null;
const _liveRunModel=runModel;
runModel=async function(keepView){
  // TCR decides which calendar year is still running from CY_ASON (the file title's date);
  // with live data on, the date being shown is the as-of date.
  const savedAsOn=CY_ASON,savedMo=SLOTS.mo,savedCap=[TS_CAPTURE,TS_CAPTURE_NK];
  if(LIVE_ON&&window.TCR_NAV){
    const iso=LIVE_T!=null?liveISO(LIVE_T):window.TCR_NAV.latest_nav_date;const[y,m,d]=iso.split('-').map(Number);CY_ASON=new Date(y,m-1,d);
    // Captures: past dates always, and latest when chosen, use TCR's own formula on NAV monthly returns
    if(LIVE_HIST_READY&&(LIVE_CAP==='nav'||LIVE_T!=null)){
      if(!LIVE_MAP)LIVE_MAP=new Map();
      SLOTS.mo={data:liveMonthlyRows(lday(iso)),name:'AMFI NAV monthly returns',count:1,asOn:new Date(y,m-1,d)};
      TS_CAPTURE={};TS_CAPTURE_NK={};
    }
  }
  try{await _liveRunModel(keepView);}finally{CY_ASON=savedAsOn;SLOTS.mo=savedMo;TS_CAPTURE=savedCap[0];TS_CAPTURE_NK=savedCap[1];}
  if(LIVE_SILENT)return;
  LIVE_INTEL_C={};
  try{liveVersionBadge();}catch(e){}
  try{
    const T=LIVE_T??(window.TCR_NAV?lday(window.TCR_NAV.latest_nav_date):0);
    const key=[LIVE_ON,T,LIVE_RR_LB,LIVE_HIST_READY,trRaw?trRaw.length:0].join('|');
    if(LIVE_HIST_READY&&LIVE_ON&&key!==LIVE_RR_KEY){
      LIVE_RR_KEY=key;liveFeedRolling();
      LIVE_INTEL_C={};if(document.getElementById('dashboard').style.display!=='none'){rebuildTabs();renderCurrentTab();}
    }
  }catch(e){console.warn('[live] rolling',e);}
  liveBadge();
};

// ── drawer helpers: plain-English readings, shown only where they add something ──
let LIVE_INTEL_C={};
function liveIntelC(name){const T=LIVE_T??lday(window.TCR_NAV.latest_nav_date),k=name+'|'+T+'|'+LIVE_RR_LB;if(!(k in LIVE_INTEL_C))LIVE_INTEL_C[k]=liveIntel(name);return LIVE_INTEL_C[k];}
function liveRollingExtra(name){
  if(!LIVE_HIST_READY||!window.TCR_NAV)return'';const I=liveIntelC(name);if(!I||!I.r1)return'';
  const p=v=>fin(v)?v.toFixed(1)+'%':'—',c=v=>fin(v)&&v<0?'var(--red)':'var(--green)';
  const row=(lbl,x)=>x?`<tr><td>${lbl}</td><td style="color:${c(x.med)}">${p(x.med)}</td><td style="color:${c(x.worst)}">${p(x.worst)}</td><td>${x.pos.toFixed(0)}%</td><td>${x.beat!=null?x.beat.toFixed(0)+'%':'—'}</td></tr>`:'';
  const r1=I.r1,r3=I.r3;
  let read=`Bought at any month-end in the last ${LIVE_RR_LB} years and held 1 year: ${p(r1.med)} typical return, ${r1.pos.toFixed(0)}% of entry points made money`+(r1.beat!=null?`, ${r1.beat.toFixed(0)}% beat the benchmark`:'')+'.';
  if(r3)read+=r3.worst>0?` Held 3 years, no entry point lost money (worst ${p(r3.worst)} a year).`:` Held 3 years, the worst entry point returned ${p(r3.worst)} a year.`;
  return`<table style="width:100%;font-size:.68rem;margin-top:8px;border-collapse:collapse"><tr style="color:var(--muted);text-align:left"><th>Holding</th><th>Median</th><th>Worst</th><th>Positive</th><th>Beat bench</th></tr>${row('1 year',r1)}${row('3 years',r3)}</table>
  <div style="font-size:.68rem;color:var(--text2);margin-top:6px;line-height:1.5">${read}</div>`;
}
function liveProtection(name){
  const I=liveIntelC(name);if(!I)return'';const out=[];
  if(I.pain&&I.bpain){const b=I.pain.pain<I.bpain.pain;out.push(`<b>Pain index ${I.pain.pain.toFixed(1)}%</b> (benchmark ${I.bpain.pain.toFixed(1)}%): over 3 years the fund sat on average ${I.pain.pain.toFixed(1)}% below its previous high: ${b?'a smoother ride than':'a rougher ride than'} its benchmark.`);}
  if(I.down)out.push(`Fell less than its benchmark in <b>${I.down.less} of ${I.down.down}</b> down months (last 3 years)${I.down.pos?`, and rose in ${I.down.pos} of them`:''}.`);
  return out.length?`<div style="font-size:.68rem;color:var(--text2);margin-top:8px;line-height:1.55">${out.map(x=>'<div style="margin-bottom:3px">'+x+'</div>').join('')}</div>`:'';
}
// ── drawer: 🔎 Review (never changes the score) ──
function liveBelowHigh(code,T){const s=liveFund(code);if(!s)return NaN;const z=lidx(s,T),a=lidx(s,lback(T,{years:1}));if(z<0||a<0)return NaN;let pk=0;for(let i=a;i<=z;i++)pk=Math.max(pk,s.vals[i]);return(s.vals[z]/pk-1)*100;}
function liveReviewSection(name){
  if(!LIVE_HIST_READY||!window.TCR_NAV||!LIVE_ON)return'';const r=RES[name];if(!r||r.kind!=='active')return'';
  const T=LIVE_T??lday(window.TCR_NAV.latest_nav_date),V=liveReview(r,T),X=V.X,out=[];
  const pc=v=>fin(v)?(v>=0?'+':'')+v.toFixed(1)+'%':'—',st=V.st;
  if(V.slip)out.push(`<div style="color:var(--orange);font-weight:700">⚠ Slipping: rated in the top 40% of its category, but its Direction is in the bottom third. Worth a look before adding money.${st&&st.slip==='Weak'?' <span style="font-weight:400;color:var(--muted)">(Signal check: weak lately)</span>':''}</div>`);
  if(X&&V.dirOn&&fin(X.dir)){const a=liveArrow(X.dir),c=a==='▲'?'var(--green)':a==='▼'?'var(--red)':'var(--text2)';
    out.push(`<div><b style="color:${c}">Direction ${a==='—'?'— middle third':a==='▲'?'▲ top third':'▼ bottom third'}</b> <span style="color:var(--muted)">(${Math.round(X.dir*100)}th percentile in category)</span>: last 3 months ${pc(X.rel3)} and 6 months ${pc(X.rel6)} vs category median${X.noCap?'; upside capture change needs 4 years of history':`; upside capture vs category ${fin(X.uc)?(X.uc*100).toFixed(0):'—'}, ${fin(X.duc)?(X.duc>=0?'up ':'down ')+Math.abs(X.duc*100).toFixed(0)+' pts on a year ago':'—'}`}.${st&&st.dir==='Weak'?' <span style="color:var(--muted)">Signal check: weak lately.</span>':''}</div>`);}
  else if(X&&!V.dirOn)out.push('<div style="color:var(--muted)">Direction hidden: the Signal check marks it Broken right now.</div>');
  if(V.mgr&&!V.mgr.none)out.push(`<div${V.mgrNew?' style="color:var(--orange)"':''}>👤 Fund manager changed ${V.mgr.when}: ${eh(V.mgr.from)} → ${eh(V.mgr.to)}.${V.mgrNew?' Past record may not carry over.':''}</div>`);
  else if(V.mgr&&V.mgr.none)out.push(`<div style="color:var(--muted)">Fund manager: no change in ${V.mgr.months} monthly files.</div>`);
  if(V.sebi)out.push(`<div style="color:${V.sebi.ok?'var(--muted)':'var(--red)'}">Reported portfolio (large/mid/small) ${[1,2,3].map(i=>fin(V.sebi.rep[i])?V.sebi.rep[i].toFixed(0):'—').join('/')}: ${V.sebi.txt}.</div>`);
  // facts
  const c=LIVE_MAP.get(name),s=c&&liveFund(c),f=[];
  if(X&&fin(X.sd))f.push(`Volatility ${X.sd.toFixed(1)}% a year vs category median ${fin(X.sdMed)?X.sdMed.toFixed(1)+'%':'—'}`);
  const bh=c?liveBelowHigh(c,T):NaN;if(fin(bh)){const peers=(liveActiveByCat()[r.cat]||[]).map(n=>liveBelowHigh(LIVE_MAP.get(n),T));f.push(`${bh.toFixed(1)}% from its 1-year high (category median ${fin(lmed(peers))?lmed(peers).toFixed(1)+'%':'—'})`);}
  const cy=s?liveCycles(s,T):null,last=cy&&cy.cycles.length?cy.cycles[cy.cycles.length-1]:null;
  if(last)f.push(`last fall of 10%+: ${last.fall.toFixed(1)}% from ${liveISO(last.peak)}, ${last.recovered?'recovered in '+Math.round(last.recovered-last.trough)+' days from the bottom':'not yet recovered'}`);
  if(f.length)out.push(`<div style="color:var(--text2)">${f.join(' · ')}.</div>`);
  if(V.low)out.push('<div style="color:var(--muted)">Low reliability here: in this category the score and Direction have had little link to later results.</div>');
  if(!out.length)return'';
  return`<div class="drw-sec"${V.need?' style="border-left:3px solid var(--orange);padding-left:10px"':''}><div class="drw-sec-lbl">🔎 Review <span style="font-weight:400;color:var(--muted)">(does not change the score · as of month-end ${liveISO((b=>LDAY(Math.floor(b/12),b%12+1,0))(liveBaseMonth(T)))})</span></div><div style="font-size:.7rem;line-height:1.6">${out.join('')}</div></div>`;
}

// ── 🔎 Review tab: funds in the categories selected on the left ──
let LIVE_RVF=lsGet('tcr_rvf','all');
function liveReviewFilter(v){LIVE_RVF=v;lsSet('tcr_rvf',v);renderCurrentTab();}
function liveRenderReview(){
  document.getElementById('tbl-title').textContent='Review';
  const T=LIVE_T??lday(window.TCR_NAV.latest_nav_date),RSC=typeof RS!=='undefined'?RS:{};
  const all=(typeof filtered!=='undefined'?filtered:allResults).filter(r=>r.kind==='active').map(r=>({r,V:liveReview(r,T)}));
  const pass=({V})=>LIVE_RVF==='need'?V.need:LIVE_RVF==='up'?V.dirOn&&V.X&&V.X.dir>=2/3:LIVE_RVF==='down'?V.dirOn&&V.X&&V.X.dir<1/3:true;
  const rows=all.filter(pass).sort((a,b)=>(b.V.need-a.V.need)||((b.r.composite||0)-(a.r.composite||0)));
  const n=k=>all.filter(x=>k==='need'?x.V.need:k==='up'?x.V.dirOn&&x.V.X&&x.V.X.dir>=2/3:k==='down'?x.V.dirOn&&x.V.X&&x.V.X.dir<1/3:true).length;
  const chip=(k,l)=>`<button onclick="liveReviewFilter('${k}')" style="margin:2px 4px 2px 0;padding:3px 10px;border-radius:12px;border:1px solid var(--border);background:${LIVE_RVF===k?'var(--bluelt)':'var(--card2)'};color:${LIVE_RVF===k?'var(--blue)':'var(--text2)'};font:600 .7rem var(--sans);cursor:pointer">${l} (${n(k)})</button>`;
  const st=LIVE_SIGST&&LIVE_SIGST.sig===liveSHSig()?LIVE_SIGST.st:null;
  const sigTxt=st?`Signal check: Direction <b>${st.dir}</b>, Slipping <b>${st.slip}</b>.`:'Signal check not run yet (Actions → 📋 Signal check).';
  const pc=v=>fin(v)?(v>=0?'+':'')+v.toFixed(1):'—',cc=v=>fin(v)?(v>=0?'var(--green)':'var(--red)'):'inherit';
  document.getElementById('tbl-head').innerHTML=`<tr><th colspan="10" style="text-align:left;font-weight:400;white-space:normal;padding:8px 10px;background:var(--card)">
    <div style="font-size:.7rem;color:var(--muted);margin-bottom:4px">The review layer never changes the score. Categories follow your selection on the left. ${sigTxt}</div>
    ${chip('all','All')}${chip('need','⚠ Needs review')}${chip('up','Direction ▲')}${chip('down','Direction ▼')}</th></tr>
    <tr><th>Fund</th><th>Category</th><th>Rating</th><th>Score</th><th>Direction</th><th>3M vs cat.</th><th>6M vs cat.</th><th>Upside capture change</th><th>Flags</th><th>Volatility (cat. median)</th></tr>`;
  document.getElementById('tbl-body').innerHTML=rows.map(({r,V})=>{
    const X=V.X||{},rs=RSC[r.rating]||{},a=V.dirOn?liveArrow(X.dir):'',ac=a==='▲'?'var(--green)':a==='▼'?'var(--red)':'var(--text2)';
    const flags=[V.slip?'<span style="color:var(--orange);font-weight:700" title="Top 40% of category, Direction in the bottom third">⚠ Slipping</span>':'',
      V.mgrNew?`<span title="${eh(V.mgr.from)} → ${eh(V.mgr.to)}">👤 Manager ${V.mgr.when}</span>`:'',V.sebi&&!V.sebi.ok?`<span style="color:var(--red)" title="${eh(V.sebi.txt)}">SEBI min</span>`:'',
      V.low?'<span style="color:var(--muted)" title="Score and Direction have had little link to later results in this category">low reliability</span>':''].filter(Boolean).join(' · ');
    return`<tr><td class="fund-cell" style="cursor:pointer" onclick="openDrawer(${JSON.stringify(r.name).replace(/"/g,'&quot;')})">${eh(sn?sn(r.name):r.name)}</td><td>${eh(r.catLbl||r.cat)}</td>
      <td><span class="rbadge" style="color:${rs.fg||'inherit'};background:${rs.bg||'transparent'}">${r.rating}</span></td><td>${fin(r.composite)?r.composite.toFixed(1):'—'}</td>
      <td style="color:${ac};font-weight:700">${a}${a&&fin(X.dir)?` <span style="font-weight:400;color:var(--muted)">${Math.round(X.dir*100)}</span>`:''}</td>
      <td style="color:${cc(X.rel3)}">${pc(X.rel3)}</td><td style="color:${cc(X.rel6)}">${pc(X.rel6)}</td><td style="color:${cc(X.duc)}">${fin(X.duc)?pc(X.duc*100)+' pts':'—'}</td>
      <td style="white-space:normal;max-width:240px">${flags}</td><td>${fin(X.sd)?X.sd.toFixed(1)+'%':'—'}${fin(X.sdMed)?` <span style="color:var(--muted)">(${X.sdMed.toFixed(1)})</span>`:''}</td></tr>`;
  }).join('')||'<tr><td colspan="10" style="padding:16px;color:var(--muted)">No funds match in the selected categories.</td></tr>';
  document.getElementById('tbl-footer').innerHTML=`<div style="font-size:.67rem;color:var(--text2);line-height:1.6;width:100%">${rows.length} funds · as of the month-end on or before ${liveISO(T)}.
   <b>Direction</b>: 3-month and 6-month return vs the category median, plus the change in upside capture vs the category median (last 36 months vs the 36 months to a year earlier); each ranked within the category, averaged, re-ranked. ▲ top third, ▼ bottom third (funds under 4 years: returns only).
   <b>⚠ Slipping</b>: rated in the top 40% of its category but Direction in the bottom third. <b>👤 Manager</b>: change in the last 12 months (Top Schemes files). <b>Low reliability</b>: Large Cap, Balanced Advantage, Multi Asset and Healthcare, where the backtest found little link between score/Direction and later results.</div>`;
}

const _liveRebuildTabs=rebuildTabs;
rebuildTabs=function(){
  const was=currentTab;_liveRebuildTabs();
  if(!(LIVE_ON&&LIVE_HIST_READY&&window.TCR_NAV))return;
  const c=document.getElementById('vtab-list');if(!c)return;
  if(was==='review')currentTab='review';
  c.insertAdjacentHTML('beforeend',`<button class="vtab${currentTab==='review'?' active':''}" data-tab="review" onclick="switchTab('review')">🔎 Review</button>`);
  if(currentTab==='review')c.querySelectorAll('.vtab').forEach(t=>t.classList.toggle('active',t.dataset.tab==='review'));
};
const _liveRenderTab=renderCurrentTab;
renderCurrentTab=function(){
  if(currentTab!=='review')return _liveRenderTab();
  try{liveRenderReview();}catch(e){console.warn('[live] review',e);}
  const t=document.querySelector('.tbl-scroll table');if(t){t.classList.add('main-tbl');t.classList.remove('freeze-name-only','freeze-score');}
  try{fitFrozenCols();updateDock();}catch(e){}
};

const _liveOpenDrawer=openDrawer;
openDrawer=function(name){
  _liveOpenDrawer(name);
  try{
    const body=document.getElementById('drw-body'),h1=liveReviewSection(name)+liveScoreSection(name),h2=liveDrawerSection(name);
    const rr=[...body.querySelectorAll('.drw-sec')].find(el=>/rolling return/i.test(el.textContent||''));
    const rx=liveRollingExtra(name);if(rx){if(rr)rr.insertAdjacentHTML('beforeend',rx);else body.insertAdjacentHTML('beforeend','<div class="drw-sec"><div class="drw-sec-lbl">🔄 Rolling returns</div>'+rx+'</div>');}
    // score history right after TCR's pillar block; corrections at the end
    const pil=[...body.children].find(el=>/pillar scores/i.test(el.textContent||''));
    if(h1){if(pil)pil.insertAdjacentHTML('afterend',h1);else body.insertAdjacentHTML('beforeend',h1);}
    if(h2)body.insertAdjacentHTML('beforeend',h2);
  }catch(e){console.warn('[live] drawer',e);}
};
// After the feed loads, fetch the NAV history in the background, then re-run once so rolling
// returns, blank ratios and drawdowns appear.
LIVE_READY.then(async ok=>{
  if(!ok)return;await liveTSLoadAll();await liveLoadHistory();liveBadge();
  const wait=()=>new Promise(r=>{let n=0;const t=setInterval(()=>{n++;if((!LOAD_PENDING&&typeof allResults!=='undefined'&&allResults.length)||n>600){clearInterval(t);r();}},200);});
  await wait();
  if(LIVE_ON&&cyRaw&&trRaw&&document.getElementById('dashboard').style.display!=='none'){await runModel(true);if(typeof applyFilters==='function')applyFilters();}
});
// ═══ end LIVE ENGINE ═══
