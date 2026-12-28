{
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const time=m=>`${(m/60|0)%12||12}:${String(m%60).padStart(2,'0')}`;
const ampm=m=>`${time(m)} ${m<720?'am':'pm'}`;
let toastT;const toast=t=>{const e=$('.toast');e.textContent=t;e.classList.add('v');clearTimeout(toastT);toastT=setTimeout(()=>e.classList.remove('v'),3200)};

/* screens */
const screens=[['book','Patient: book','#f5efe3'],['serial','Patient: my serial','#f5efe3'],['report','Patient: report','#f5efe3'],['desk','Front desk','#ffcdd3'],['lab','Lab bench','#ffdf6b'],['owner','Management','#1a2272']];
$('.copies').innerHTML=screens.map(([id,n,c])=>`<button data-go="${id}" style="--c:${c}">${n}</button>`).join('');
const go=id=>{if(!screens.some(s=>s[0]===id))id='book';document.body.dataset.screen=id;$$('.sheet').forEach(s=>s.hidden=s.id!==id);$$('.copies button').forEach(b=>b.setAttribute('aria-current',b.dataset.go===id));$('#ticket').hidden=true;clearInterval(fuse);history.replaceState(null,'','#'+id);scrollTo(0,0);if(id==='desk'){const b=$('#desk .scroll');b.scrollLeft=360}if(id==='owner')drawWait();if(id==='serial')drawLine()};
let fuse;
document.addEventListener('click',e=>{const b=e.target.closest('[data-go]');if(b)go(b.dataset.go)});

/* booking */
const S=540,N=72; // 9 am to 9 pm in ten-minute slots
const docs=[
 {n:'Dr. Farhana Kabir',s:'Cardiology',b:'Dhanmondi',r:4,fee:'1,200',sit:[[0,24],[48,63]],seed:3,full:.72},
 {n:'Dr. Tania Rahman',s:'Medicine',b:'Dhanmondi',r:6,fee:'800',sit:[[0,24]],seed:8,full:.5},
 {n:'Dr. Imran Sattar',s:'Medicine',b:'Dhanmondi',r:5,fee:'900',away:'Wednesday 30 December',sit:[]},
 {n:'Dr. Nabila Chowdhury',s:'Gynaecology',b:'Uttara',r:2,fee:'1,000',sit:[[12,33],[51,66]],seed:5,full:.62},
 {n:'Dr. Arif Mahmud',s:'Orthopaedics',b:'Mirpur',r:3,fee:'1,000',sit:[[42,69]],seed:11,full:.4},
 {n:'Dr. Shaila Noor',s:'Child health',b:'Uttara',r:7,fee:'700',sit:[[6,30],[45,57]],seed:14,full:.55}];
let day=0,branch='All branches';
const rnd=(a,b)=>{const x=Math.sin(a*127.1+b*311.7)*43758.5;return x-Math.floor(x)};
const slot=(d,i)=>{if(!d.sit.some(([a,b])=>i>=a&&i<b))return'x';if(day===0&&i<12)return't';return rnd(d.seed+day*9,i)<d.full?'t':'o'};
$('.days').innerHTML=['Mon 28','Tue 29','Wed 30','Thu 31','Fri 1','Sat 2'].map((x,i)=>{const[a,b]=x.split(' ');return`<button data-d="${i}" aria-pressed="${!i}">${a}<b>${b}</b></button>`}).join('');
$('#branch').innerHTML=['All branches','Dhanmondi','Uttara','Mirpur'].map((b,i)=>`<button aria-pressed="${!i}">${b}</button>`).join('');
const drawDocs=()=>{const q=$('#q').value.trim().toLowerCase();
 const list=docs.filter(d=>(branch==='All branches'||d.b===branch)&&(d.n+' '+d.s).toLowerCase().includes(q));
 $('.docs').innerHTML=list.map(d=>{const open=Array.from({length:N},(_,i)=>i).filter(i=>slot(d,i)==='o'),k=docs.indexOf(d);
  const parts=[['Morning',0,18],['Afternoon',18,48],['Evening',48,N]].map(([n,a,b])=>[n,open.filter(i=>i>=a&&i<b)]).filter(p=>p[1].length);
  const sits=d.sit.map(([a,b])=>`${hr(S+a*10)} to ${hr(S+b*10)}`).join(', ');
  const body=d.away?`<p class="away"><b>Not sitting ${day?'this day':'today'}.</b> Next sitting is ${d.away}.</p>`:`<div class="times">${parts.map(([n,t])=>`<div class="part"><span>${n}</span><div>${t.map((i,x)=>`<button class="time" data-doc="${k}" data-i="${i}" aria-label="Book ${d.n} at ${ampm(S+i*10)}" ${x>5?'hidden':''}>${time(S+i*10)}</button>`).join('')}${t.length>6?`<button class="more">${t.length-6} more</button>`:''}</div></div>`).join('')}</div>`;
  return`<div class="doc"><div><h2>${d.n}</h2><p>${d.s}<br>${d.b}, room ${d.r}${d.away?'':`<br>Sits ${sits}`}</p></div>${body}<div class="fee">৳${d.fee}<small>${d.away?'':`${open.length} times open`}</small></div></div>`}).join('')||'<p class="note">No doctor matches that. Try a specialty, such as Medicine.</p>'};
const hr=m=>`${(m/60|0)%12||12}${m%60?':'+m%60:''} ${m<720?'am':'pm'}`;
const unpick=()=>$$('.time.on').forEach(b=>b.classList.remove('on'));
$('.docs').onclick=e=>{const m=e.target.closest('.more'),b=e.target.closest('.time');if(m){$$('.time',m.parentNode).forEach(x=>x.hidden=false);m.remove()}if(b){unpick();b.classList.add('on');hold(docs[b.dataset.doc],+b.dataset.i)}};
const hold=(d,i)=>{let left=300;const t=$('#ticket');clearInterval(fuse);const sit=d.sit.find(([a,b])=>i>=a&&i<b);
 t.hidden=true;t.innerHTML=`<div class="h"><div>Your serial<div class="n">${i-sit[0]+1}</div></div><p>Held for you<br><b id="left" style="color:#fff">5:00</b></p></div><div class="fuse"><i></i></div><h2>${d.n}, ${ampm(S+i*10)}</h2><p>${d.b}, room ${d.r}. ৳${d.fee}, pay at the desk or online.</p><label>Mobile number<input id="ph" inputmode="tel" value="01700 555 018"></label><div class="row"><button class="btn" id="ok">Confirm serial ${i-sit[0]+1}</button><button class="btn ghost" id="no">Let it go</button></div>`;
 void t.offsetWidth;t.hidden=false;
 fuse=setInterval(()=>{left--;$('#left').textContent=time(left).replace(/^12/,'0');$('.fuse i').style.transform=`scaleX(${left/300})`;if(left<=0){clearInterval(fuse);t.hidden=true;unpick();toast('Your hold ran out, so the time is open to others again.')}},1000);
 $('#no').onclick=()=>{clearInterval(fuse);t.hidden=true;unpick()};
 $('#ok').onclick=()=>{clearInterval(fuse);t.hidden=true;unpick();toast(`Booked. ${d.n} at ${ampm(S+i*10)}.`)}};
$('.days').onclick=e=>{const b=e.target.closest('button');if(!b)return;day=+b.dataset.d;docs[2].away=day===2?null:'Wednesday 30 December';docs[2].sit=day===2?[[0,24]]:[];docs[2].seed=6;docs[2].full=.3;$$('.days button').forEach(x=>x.setAttribute('aria-pressed',x===b));$('.bookhead h1').textContent=day?`Who is sitting on ${['','Tuesday','Wednesday','Thursday','Friday','Saturday'][day]}`:'Who is sitting today';$('#ticket').hidden=true;clearInterval(fuse);drawDocs()};
$('#branch').onclick=e=>{const b=e.target.closest('button');if(!b)return;branch=b.textContent;$$('#branch button').forEach(x=>x.setAttribute('aria-pressed',x===b));drawDocs()};
$('#q').oninput=drawDocs;

/* live serial */
let serving=11,out=false;const ME=14;
$('#nowroll').innerHTML=[0,1].map(()=>`<span>${[...'0123456789'].map(x=>`<b>${x}</b>`).join('')}</span>`).join('');
$('.track').innerHTML=Array.from({length:10},(_,i)=>`<div class="bead" data-n="${i+9}">${i+9}<em></em></div>`).join('');
const drawLine=()=>{const w=$('.line').clientWidth,gap=Math.min(118,(w-90)/6.4),a=ME-serving;
 $$('.bead').forEach(b=>{const n=+b.dataset.n,p=n-serving;b.style.transform=`translateX(${p<0?-60:p===0?10:62+p*gap-24}px)`;b.className='bead'+(p<0?' gone':p===0?' with':'')+(n===ME?' me':'')+(n===ME&&out?' away':'');$('em',b).textContent=n===ME?(a?(out?'You, stepped out':'You'):'You, go in'):''; if(p*gap+90>w)b.classList.add('gone')});
 String(serving).split('').forEach((x,i)=>$$('#nowroll span')[i].style.transform=`translateY(-${x}em)`);
 $('#ahead').textContent=a>1?`${a} people before you`:a===1?'You are next':'Please go in, room 4';
 $('#step').disabled=a<2;$('#advance').textContent=a?'Move the queue on (demo)':'Start again (demo)'};
$('#advance').onclick=()=>{if(serving===ME){serving=11;out=false}else serving++;if(ME-serving===1&&out){out=false;toast('Text sent: you are next, please come back to room 4.')}step();drawLine()};
const step=()=>{$('#step').setAttribute('aria-pressed',out);$('#step').textContent=out?"I'm back":"I'm stepping out";$('#late').textContent=out?'The desk knows you are out. We will text you when two people are left, and your serial stays yours.':'Dr. Kabir started 12 minutes late, so your time moved from 11:10 to 11:22.'};
$('#step').onclick=()=>{out=!out;step();drawLine()};

/* report */
$('.past').innerHTML=[['Lipid profile','28 December'],['Blood count','28 December'],['Lipid profile','12 September'],['Fasting glucose','12 September'],['Thyroid (TSH)','3 May']].map((r,i)=>`<li><button aria-current="${!i}">${r[0]}<small>${r[1]}</small></button></li>`).join('');
$('.past').onclick=e=>{const b=e.target.closest('button');if(b&&b.getAttribute('aria-current')!=='true')toast('In the mockup, only the first report opens.')};
// name, value, previous, scale max, range from, range to
$('.results').innerHTML=[['Total cholesterol',212,238,300,120,200],['LDL',141,168,220,40,130],['HDL',47,44,100,40,80],['Triglycerides',138,171,300,40,150]].map(([n,v,p,m,a,b])=>`<div class="res ${v>b||v<a?'hi':''}"><b>${n}<small>${v>b?`High, should be under ${b}`:v<a?`Low, should be over ${a}`:"In the healthy range"}</small></b><span class="v">${v} <small>mg/dL</small></span><div class="scale"><span class="band" style="left:${a/m*100}%;width:${(b-a)/m*100}%"></span><i class="o" style="left:${p/m*100}%"></i><i class="m" style="left:${v/m*100}%"></i><small style="left:${a/m*100}%">${a}</small><small style="left:${b/m*100}%">${b}</small></div></div>`).join('');
$('#share').onclick=()=>toast('Link made. It opens for one doctor and stops working in 24 hours.');

/* front desk: 9 am to 1 pm, 24 slots, now is 10:52 */
const lanes=[['Dr. Kabir','Cardiology, room 4'],['Dr. Sattar','Medicine, room 5'],['Dr. Rahman','Medicine, room 6'],['Dr. Akter','Skin, room 8']];
const people='Rafiq Hossain,Salma Begum,Jamal Uddin,Ruma Akhter,Kamrul Islam,Shirin Sultana,Habib Molla,Nazma Khatun,Selim Reza,Farida Yasmin,Mahbub Alam,Lipi Das,Anwar Parvez,Mita Roy'.split(',');
const book=[[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,18,19,21],[1,2,3,5,6,7,8,9,11,12,13,14,15,16,17,18,20,21,22,23],[2,3,4,6,7,8,10,11,12,13,14],[4,5,7,8,9,10,12,13,15,16,19,22]];
const withDr=[11,12,11,12];
const chips=book.flatMap((l,i)=>l.map(n=>({lane:i,home:i,n,st:n<withDr[i]?'done':n===withDr[i]?'with':n===14&&i===0?'out':n<=withDr[i]+4&&(n+i)%4?'here':'due',p:people[(n*5+i*3)%people.length]})));
const mine=chips.find(c=>c.lane===0&&c.n===14);mine.p='Rafiq Hossain';chips.filter(c=>c!==mine&&c.p==='Rafiq Hossain').forEach(c=>c.p='Monir Hasan');
const paid=new Set();let moved=false,sel=mine;
$('.ticks').innerHTML=[0,6,12,18].map(i=>`<span style="left:calc(150px + (100% - 150px)*${i/24})">${time(S+i*10)}</span>`).join('');
$('.names').innerHTML=lanes.map((l,i)=>`<div style="top:${56+i*112}px"><b>${l[0]}</b><small>${l[1]}</small></div>`).join('');
$('.nowline').style.left=`calc(150px + (100% - 150px)*${112/240})`;
$('.chips').innerHTML=chips.map((c,i)=>`<button class="chip" data-i="${i}" style="width:calc(${100/24}% - 3px)">${c.n}</button>`).join('');
const label={done:'Seen',with:'With doctor',here:'Waiting',out:'Stepped out',due:'Not arrived'};
const drawDesk=()=>{const q=$('#pq').value.trim().toLowerCase();$$('.chip').forEach((e,i)=>{const c=chips[i],risk=!moved&&c.home===1&&c.n>=16;e.className=`chip ${c.st}${risk?' risk':''}`;e.style.left=(c.n-1)/24*100+'%';e.style.top=48+c.lane*112+'px';e.style.opacity=q&&!(c.p.toLowerCase().includes(q)||String(c.n)===q)?.18:1;e.setAttribute('aria-pressed',c===sel);e.setAttribute('aria-label',`Serial ${c.n}, ${lanes[c.lane][0]}, ${c.p}, ${label[c.st]}`)})};
const deskSlip=()=>{const c=sel,fee=[1200,900,800,1000][c.home],k=chips.indexOf(c),full=paid.has(k)||c.st==='done'||c.st==='with',part=c===mine&&!paid.has(k)?500:0,due=full?0:fee-part,f=x=>'৳'+x.toLocaleString('en-IN');
 const act={due:'Check in',out:'Mark as back',here:'Call to room'}[c.st];
 $('#deskslip').innerHTML=`<div><div class="n">${c.n}</div><h2>${c.p}</h2><p>${lanes[c.lane][0]}, ${ampm(S+(c.n-1)*10)}</p><dl class="kv"><div><dt>Status</dt><dd>${label[c.st]}</dd></div><div><dt>Fee</dt><dd>${f(fee)}</dd></div><div><dt>Paid</dt><dd>${f(fee-due)}</dd></div><div><dt>Owes</dt><dd ${due?'style="color:var(--red)"':''}>${f(due)}</dd></div></dl><div class="row">${act?`<button class="btn" id="act">${act}</button>`:''}${due?`<button class="btn ghost" id="pay">Take ${f(due)}</button>`:''}</div></div>`;
 if(act)$('#act').onclick=()=>{if(c.st==='here')return toast(`Calling serial ${c.n} to the room.`);c.st='here';drawDesk();deskSlip()};
 if(due)$('#pay').onclick=()=>{paid.add(k);deskSlip();toast('Payment saved. Receipt sent by text.')}};
$('.chips').onclick=e=>{const b=e.target.closest('.chip');if(b){sel=chips[b.dataset.i];drawDesk();deskSlip()}};
$('#pq').oninput=drawDesk;$('#walkin').onclick=()=>toast('Next free serial is 14 with Dr. Akter, at 11:10.');
$('#moveall').onclick=()=>{moved=!moved;chips.forEach((c,i)=>{if(c.home===1&&c.n>=16){c.lane=moved?2:1;$$('.chip')[i].style.transitionDelay=(c.n-16)*55+'ms'}});$('#al1').textContent=moved?'All 7 moved to Dr. Rahman.':'Dr. Sattar leaves at 11:30.';$('#al2').textContent=moved?'Their times are the same, and each has a text with the new room.':'7 patients are booked after that. Dr. Rahman, also Medicine, is free at the same times.';$('#moveall').textContent=moved?'Undo':'Move all 7 and text them';drawDesk();deskSlip()};

/* lab */
const caps={EDTA:['#8f6bb3','Blood count'],SST:['#e59a1c','Lipids, thyroid'],Fluoride:['#7f858f','Glucose'],Citrate:['#6fb4e0','Clotting'],Heparin:['#2f8f5b','Electrolytes']};
const stage=['Collected','Testing','To review','Released'],cols=[0,4/14,8/14,11/14],room=[4,4,3,3];
const tubes=[['D-3107','Lipid profile','SST',2,'Rafiq Hossain','Tanvir Alam','Late'],['D-3112','Blood count','EDTA',1,'Lipi Das','Tanvir Alam','Late'],['D-3114','Glucose','Fluoride',1,'Selim Reza','Mou Saha'],['D-3115','Blood count','EDTA',0,'Mita Roy',''],['D-3116','PT / INR','Citrate',0,'Anwar Parvez',''],['D-3110','Electrolytes','Heparin',2,'Habib Molla','Mou Saha'],['D-3117','Thyroid','SST',0,'Nazma Khatun',''],['D-3104','Blood count','EDTA',3,'Jamal Uddin','Mou Saha'],['D-3113','Lipid profile','SST',1,'Ruma Akhter','Mou Saha']].map(([id,t,cap,s,p,by,late],i)=>({id,t,cap,s,p,by,late,f:52+i*7%26}));
let ts=tubes[1];
$('.tubes').innerHTML=tubes.map((t,i)=>`<button class="tube" data-i="${i}" style="--cap:${caps[t.cap][0]};--f:${t.f}%"><span class="cap"></span><span class="glass"><i></i></span><span class="lbl">${t.id}</span></button>`).join('');
$('.caps').innerHTML=Object.values(caps).map(([c,n])=>`<span class="c" style="background:${c}"></span>${n}`).join(' ');
const drawLab=()=>{$('.stages').innerHTML=stage.map((s,i)=>{const n=tubes.filter(t=>t.s===i).length;return`<div>${s}<small>${n} ${n===1?'sample':'samples'}</small></div>`}).join('');
 stage.forEach((_,s)=>tubes.filter(t=>t.s===s).sort((a,b)=>(a.o||0)-(b.o||0)).forEach((t,k)=>{const e=$$('.tube')[tubes.indexOf(t)];e.style.left=`calc(${(cols[s]+k*Math.min(1,room[s]/tubes.filter(x=>x.s===s).length)/14)*100}% + 12px)`;e.classList.toggle('lateT',!!t.late&&s<3);e.setAttribute('aria-pressed',t===ts);e.setAttribute('aria-label',`${t.id}, ${t.t}, ${stage[s]}${t.late&&s<3?', late':''}`)}));
 const l=tubes.filter(t=>t.late&&t.s<3).length;$('#labh').textContent=l?`${l} ${l>1?'samples are':'sample is'} past ${l>1?'their':'its'} promised time`:'Every sample is on time';
 const t=ts,own=t.s===2,act=['Start test','Send for review'][t.s];
 $('#labslip').innerHTML=`<div><div class="n" style="font-size:64px">${t.id}</div><h2>${t.t}</h2><p>${t.p}</p><dl class="kv"><div><dt>Tube</dt><dd>${t.cap}</dd></div><div><dt>Stage</dt><dd>${stage[t.s]}</dd></div><div><dt>Tested by</dt><dd>${t.by||'No one yet'}</dd></div><div><dt>Promised</dt><dd ${t.late&&t.s<3?'style="color:var(--red)"':''}>${t.late?'10:30 am':'1:00 pm'}</dd></div></dl>${act?`<button class="btn" id="next">${act}</button>`:own?`<button class="btn" disabled>Release report</button><p class="block">A technician can't release a report. It is waiting for Dr. Selina Haque, pathologist.</p>`:'<p>The patient has been texted a link.</p>'}</div>`;
 if(act)$('#next').onclick=()=>{t.s++;t.o=Date.now();if(t.s===1)t.by='Tanvir Alam';const e=$$('.tube')[tubes.indexOf(t)];e.classList.add('move');setTimeout(()=>e.classList.remove('move'),1000);drawLab()}};
$('.tubes').onclick=e=>{const b=e.target.closest('.tube');if(b){ts=tubes[b.dataset.i];drawLab()}};

/* management */
const wait={Uttara:[22,29,38,46,40,31,28,34,42,39,33,26],Mirpur:[14,19,24,27,25,20,18,21,26,24,20,16],Dhanmondi:[11,15,19,22,20,16,14,16,21,19,16,12]};
const drawWait=()=>{const v=$('#wait'),W=v.clientWidth,H=330;if(!W)return;const L=30,R=W<600?84:110,x=i=>L+i*(W-L-R)/11,y=n=>H-34-n*(H-60)/50;
 v.innerHTML=[0,20,40].map(n=>`<line x1="${L}" x2="${W-R}" y1="${y(n)}" y2="${y(n)}" stroke="rgba(255,255,255,.18)"/><text x="0" y="${y(n)+5}">${n}</text>`).join('')+[0,3,6,9].map(i=>`<text x="${x(i)}" y="${H-8}" text-anchor="middle">${i===3?'Noon':i<3?9+i+' am':i-3+' pm'}</text>`).join('')+Object.entries(wait).map(([n,d],k)=>`<path pathLength="1" stroke="${k?(k===1?'#8d96e6':'#fff'):'#ffb3bc'}" stroke-width="${k?3:6}" d="M${d.map((q,i)=>`${x(i)} ${y(q)}`).join('L')}"/><text class="nm" x="${x(11)+12}" y="${y(d[11])+5+(k===1?-3:k===2?7:0)}" style="fill:${k?(k===1?'#b9bfee':'#fff'):'#ffb3bc'}">${n}</text>`).join('')+`<text class="nm" x="${x(3)}" y="${y(46)-14}" text-anchor="middle">46 min</text><text class="nm" x="${x(3)}" y="${y(22)+24}" text-anchor="middle">22 min</text>`};
const inr=n=>'৳'+n.toLocaleString('en-IN');
$('.money').innerHTML=[['Dhanmondi',306000,36000,176],['Uttara',198200,40450,122],['Mirpur',180000,16000,114]].map(([n,c,o,p])=>`<div class="m"><p><b>${n}</b><span>${p} patients</span></p><div class="bar2" style="width:${(c+o)/3420}%"><i style="flex:${c}"></i><i style="flex:${o}"></i></div><p><span>${inr(c)} collected</span><span style="color:var(--pink)">${inr(o)} owed</span></p></div>`).join('');
$('.log').innerHTML=[['Nasrin Jahan','discount on bill U-8841','<s>৳0</s> to ৳450','Staff family, approved by the branch manager','7:48 pm'],['Dr. Selina Haque','haemoglobin on report M-2207','<s>10.2</s> to 12.0 g/dL','Typing error found at review, first version kept','4:15 pm'],['Sohel Rana','phone number for KR-18833','<s>…555 014</s> to …555 041','Patient corrected it at the desk','11:06 am']].map(l=>`<li><b>${l[0]}</b> changed the ${l[1]}<br>${l[2]}<p>${l[3]}, ${l[4]}</p></li>`).join('');

const ro=new ResizeObserver(()=>{drawWait();drawLine()});ro.observe($('main'));
drawDocs();drawDesk();deskSlip();drawLab();go(location.hash.slice(1)||'book');
}
