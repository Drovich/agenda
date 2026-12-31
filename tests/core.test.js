const C=require('../core.js'),a=require('assert'),t=require('node:test');
const ev=(o)=>({id:'x',kind:'event',title:'SECRET',cover:'Facade',tag:'deux',notes:'COMMUN',note:'NOTEPERSO',busy:true,date:'2027-01-04',time:'10:00',endDate:'2027-01-04',endTime:'11:00',vis:'partage',...o});
const dates=(e,f,to)=>C.occurrences(e,f,to).map(o=>o.date);
t('split ne fuit rien',()=>{
 for(const vis of ['masque','occupe','invisible','???',undefined]){const s=JSON.stringify(C.split(ev({vis}),'A',5).shared);a(!/SECRET|NOTEPERSO/.test(s),vis+s);a(!s.includes('masque'));}
 for(const vis of ['occupe','invisible']){const s=JSON.stringify(C.split(ev({vis}),'A',5).shared);a(!/Facade|COMMUN|deux/.test(s),s);}
 a(!/10:00/.test(JSON.stringify(C.split(ev({vis:'invisible'}),'A',5).shared)));
 a(!/NOTEPERSO/.test(JSON.stringify(C.split(ev({}),'A',5).shared)));
 a(!/COMMUN/.test(JSON.stringify(C.split(ev({vis:'masque'}),'A',5).shared)));
 // une façade a les mêmes clés qu'un événement partagé
 a.deepEqual(Object.keys(C.split(ev({vis:'masque'}),'A',5).shared),Object.keys(C.split(ev({}),'A',5).shared));
});
t('lieu et categorie commune',()=>{
 const S=(vis,o)=>C.split(ev({vis,place:'LIEU',cat:'CAT',catPub:true,...o}),'A',5);
 a.equal(S('partage').shared.place,'LIEU');a.equal(S('partage').shared.cat,'CAT');a.equal(S('partage',{catPub:false}).shared.cat,undefined);
 a.equal(S('masque').shared.place,'LIEU');a.equal(S('masque').shared.cat,undefined);
 for(const v of ['occupe','invisible'])a(!/LIEU|CAT/.test(JSON.stringify(S(v).shared)));
 for(const v of ['partage','masque','occupe','invisible']){const p=S(v),m=C.join({events:{x:p.shared}},{notes:{x:p.note},events:{x:p.hidden}},'A')[0];a.equal(m.place,'LIEU',v);a.equal(m.cat,'CAT',v);}
});
t('join aller-retour',()=>{for(const vis of ['partage','masque','occupe','invisible']){const p=C.split(ev({vis}),'A',5);
 const S={people:{},events:{x:p.shared}},P={notes:{x:p.note},events:{x:p.hidden},settings:{}};
 const m=C.join(S,P,'A');a.equal(m.length,1);a.equal(m[0].vis,vis);a.equal(m[0].title,'SECRET');a.equal(m[0].note,'NOTEPERSO');
 const o=C.join(S,C.emptyPerso(),'B');a.equal(o.length,vis==='invisible'?0:1);if(o[0])a.equal(o[0].title,{partage:'SECRET',masque:'Facade',occupe:'Occupé'}[vis]);}});
t('recurrences',()=>{
 a.deepEqual(dates(ev({rec:{freq:'week',days:[0,2]},ex:['2027-01-06']}),'2027-01-01','2027-01-14'),['2027-01-04','2027-01-11','2027-01-13']);
 a.deepEqual(dates(ev({rec:{freq:'week',every:2}}),'2027-01-10','2027-02-05'),['2027-01-18','2027-02-01']);
 a.deepEqual(dates(ev({rec:{freq:'week',days:[0],until:'2027-01-11'}}),'2027-01-01','2027-03-01'),['2027-01-04','2027-01-11']);
 a.deepEqual(dates(ev({date:'2027-01-31',endDate:'2027-01-31',rec:{freq:'month'}}),'2027-01-01','2027-05-31'),['2027-01-31','2027-03-31','2027-05-31']);
 a.deepEqual(dates(ev({date:'2024-02-29',endDate:'2024-02-29',rec:{freq:'year'}}),'2025-01-01','2029-01-01'),['2028-02-29']);
 a.deepEqual(dates(ev({rec:{freq:'day',every:3}}),'2027-03-25','2027-04-02').map(d=>C.diffDays('2027-01-04',d)%3),[0,0,0]);
 a.deepEqual(dates(ev({endDate:'2027-01-06'}),'2027-01-06','2027-01-08'),['2027-01-04']);
 a.deepEqual(dates(ev({date:'2027-01-05',endDate:'2027-01-06',rec:{freq:'week',days:[6]}}),'2027-01-18','2027-01-18'),['2027-01-17']);
 // comparaison avec une énumération naïve
 for(let k=0;k<300;k++){const every=1+k%4,days=[k%7,(k*3)%7],from=C.addDays('2027-01-01',k),to=C.addDays(from,20),e=ev({date:'2027-01-07',endDate:'2027-01-07',rec:{freq:'week',every,days}});
  const n=[];for(let d='2027-01-07';d<=to;d=C.addDays(d,1))if(d>=from&&days.includes(C.weekday(d))&&(C.diffDays(C.monday('2027-01-07'),C.monday(d))/7)%every===0)n.push(d);
  a.deepEqual([...new Set(dates(e,from,to))],n);}
});
t('creneaux',()=>{const oc=C.expand([ev({}),ev({id:'y',time:'10:30',endTime:'12:00'}),ev({id:'z',busy:false,time:'15:00',endTime:'16:00'})],'2027-01-04','2027-01-04');
 a.deepEqual(C.freeSlots(oc,'2027-01-04',480,1380,60),[[480,600],[720,1380]]);
 const n=C.expand([ev({time:'22:00',endDate:'2027-01-05',endTime:'09:00'})],'2027-01-04','2027-01-05');a.deepEqual(C.freeSlots(n,'2027-01-05',480,1380,60),[[540,1380]]);
 const b=C.expand([ev({kind:'dispo',by:'A',time:'18:00',endTime:'22:00'}),ev({kind:'envie',by:'B',time:'20:00',endTime:'23:00'})],'2027-01-04','2027-01-04');a.deepEqual(C.bothOpen(b,'2027-01-04',['A','B']),[[1200,1320]]);
 const l=C.lanes([{seg:[0,60]},{seg:[30,90]},{seg:[60,120]},{seg:[200,220]}]);a.deepEqual(l.map(x=>[x.lane,x.lanes]),[[0,2],[1,2],[0,2],[0,1]]);});
t('fusion commutative',()=>{const x={events:{a:{updatedAt:1,t:'x'}}},y={events:{a:{updatedAt:1,t:'y'}}};a.equal(C.stable(C.merge(C.emptyShared(),x,y)),C.stable(C.merge(C.emptyShared(),y,x)));});
t('chiffrement',async()=>{const s=C.newSalt(),k=await C.derive('une phrase été ',s),k2=await C.derive('une phrase e\u0301te\u0301',s),f=JSON.parse(await C.seal('commun.json',k,{m:'SECRET'}));
 a(!JSON.stringify(f).includes('SECRET'));a.equal((await C.open('commun.json',k2,f)).m,'SECRET');
 await a.rejects(C.open('perso-a.json',k,f));await a.rejects(C.open('commun.json',await C.derive('autre',s),f));await a.rejects(C.derive('x',s,1000));
 const big={m:'é'.repeat(2e6)};a.equal((await C.open('c',k,JSON.parse(await C.seal('c',k,big)))).m.length,2e6);});
t('reponses',()=>{const e=ev({tag:'bienvenue',by:'A'}),o={ev:e,date:'2027-01-04'},R={x:{by:'B',a:'oui',at:'2027-01-04 10:00'}};
 a.deepEqual(C.replyOf(R,o),{by:'B',a:'oui',moved:false});a.equal(C.replyOf({},o),null);a.equal(C.replyOf(R,{ev:{...e,tag:'perso'},date:o.date}),null);
 a.deepEqual(C.replyOf(R,{ev:{...e,time:'11:00'},date:o.date}),{by:'B',a:'peut',moved:true});
 const s={...e,rec:{freq:'week'}},S={'x|2027-01-11':{by:'B',a:'peut',at:'2027-01-11 10:00'}};a.equal(C.replyOf(S,{ev:s,date:'2027-01-04'}),null);a.equal(C.replyOf(S,{ev:s,date:'2027-01-11'}).a,'peut');
 a.deepEqual(C.freeSlots([{ev:{...e,busy:false},date:o.date,endDate:o.date,reply:{a:'oui'}}],o.date,540,720,30),[[540,600],[660,720]]);});
