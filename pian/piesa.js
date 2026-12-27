/* Transformă un fișier MIDI într-o piesă pentru „Pianul care așteaptă”: melodia o cântă copilul, restul îl cântă aplicația.
   Folosit și în aplicație (Adaugă un fișier MIDI), și la construirea bibliotecii. Timpul se măsoară în pătrimi. */
(function(G){
function citesteMidi(ab){
 const b=new Uint8Array(ab);let p=0;const txt=n=>String.fromCharCode(...b.subarray(p,p+=n)),u=n=>{let v=0;while(n--)v=v*256+b[p++];return v},vl=()=>{let v=0,x;do{x=b[p++];v=v*128+(x&127)}while(x>127);return v};
 if(txt(4)!=='MThd')throw Error('nu e MIDI');const hl=u(4);p+=2;const nt=u(2),div=u(2);p+=hl-6;if(div&0x8000||!div)throw Error('timp SMPTE');
 const note=[],tempo=[],masuri=[],tonuri=[];
 for(let tr=0;tr<nt&&p<b.length-8;tr++){const id=txt(4),len=u(4),sf=p+len;if(id!=='MTrk'){p=sf;continue}
  let t=0,st=0;const on={};
  while(p<sf){t+=vl();if(b[p]>127)st=b[p++];
   if(st===255){const k=b[p++],l=vl(),q=p;if(k===0x51)tempo.push([t/div,60e6/((b[q]<<16)|(b[q+1]<<8)|b[q+2])]);if(k===0x58)masuri.push([t/div,b[q]*4/2**b[q+1]]);if(k===0x59)tonuri.push([t/div,(b[q]<<24)>>24,b[q+1]]);p=q+l}
   else if(st===240||st===247){const l=vl();p+=l}
   else{const c=st>>4,ch=st&15,x=b[p++],y=c===12||c===13?0:b[p++];
    if(c===9&&y){(on[ch*128+x]??=[]).push(t)}
    else if(c===8||c===9){const l=on[ch*128+x];if(l&&l.length){const a=l.shift();if(ch!==9&&t>a)note.push({t:a/div,d:(t-a)/div,m:x,tr,ch})}}}}
  p=sf}
 return{note,tempo,masuri,tonuri}}

/* o: {voce: prima voce e solistul, anacruza: durata măsurii incomplete de la început} */
function dinMidi(M,o={}){
 const gr=new Map(),unu=new Set(M.note.map(n=>n.tr)).size<2;
 for(const n of M.note){const k=unu?n.ch:n.tr;gr.has(k)||gr.set(k,[]);gr.get(k).push(n)}
 let G=[...gr.values()];if(!G.length)throw Error('fără note');
 const at=g=>new Set(g.map(n=>Math.round(n.t*24))).size,mx=Math.max(...G.map(at)),med=g=>{const s=g.map(n=>n.m).sort((a,b)=>a-b);return s[s.length>>1]};
 const sol=o.voce?G[0]:G.filter(g=>at(g)>=mx*.15).sort((a,b)=>med(b)-med(a))[0];
 sol.sort((a,b)=>a.t-b.t||b.m-a.m);
 /* mâinile: solistul e dreapta, grupul cel mai grav e stânga; ce rămâne la mijloc se împarte după înălțime */
 const dr=[],st=[],x=[],alt=G.filter(g=>g!==sol).sort((a,b)=>med(a)-med(b));
 alt.forEach((g,j)=>g.forEach(n=>(j===0?st:o.voce?x:med(g)>=60?dr:st).push(n)));
 /* linia de sus: la fiecare atac nota cea mai înaltă, dacă deasupra ei nu e ținută alta */
 let mel=[],i=0;const lasa=n=>(alt.length||n.m>=60?dr:st).push(n);
 while(i<sol.length){const t=sol[i].t,ac=[];while(i<sol.length&&sol[i].t<t+.03)ac.push(sol[i++]);ac.sort((a,b)=>b.m-a.m);
  const u=mel[mel.length-1],n=ac[0];if(u&&u.m>n.m&&u.t+u.d>t+.06){ac.forEach(lasa);continue}
  mel.push({...n,t});ac.slice(1).forEach(lasa)}
 mel=mel.filter((n,j)=>{const u=mel[j+1],g=(u?u.t:1e9)-n.t;if(g<.1||(n.d<.07&&g<.2)){x.push(n);return false}return true});
 mel.forEach((n,j)=>{const u=mel[j+1];if(u&&n.t+n.d>u.t)n.d=u.t-n.t});
 const t0=Math.min(...M.note.map(n=>n.t)),off=o.anacruza?0:Math.floor(t0/4)*4,Q=x=>Math.round(x*48)/48;
 let S=Math.max(...M.note.map(n=>n.t+n.d))-off;
 const cel=M.tempo.length?M.tempo.map((x,j)=>[x[1],(M.tempo[j+1]?M.tempo[j+1][0]:S+off)-x[0]]).sort((a,b)=>b[1]-a[1])[0][0]:100;
 const ms=M.masuri.length?M.masuri.map(x=>[Math.max(0,x[0]-off),x[1]]):[[0,4]],bare=[0];let t=o.anacruza||0;if(t)bare.push(t);
 for(let g=0;g<4000;g++){let m=4;for(const x of ms)if(x[0]<=t+.01)m=x[1];t+=Math.max(.5,m);if(t>=S-.01)break;bare.push(Q(t))}
 const k=M.tonuri[0]||[0,0,0],lim=k[1]+(k[2]?9:8),bem=[[1,7],[3,9],[6,6],[8,8],[10,10]].filter(x=>x[1]>lim).map(x=>x[0]);
 const cur=l=>{const un=new Set;return l.map(n=>({t:Q(n.t-off),d:Math.min(8,Math.max(1/24,Q(n.d))),m:n.m})).sort((a,b)=>a.t-b.t||a.m-b.m).filter(n=>{const c=n.t+'/'+n.m;return un.has(c)?false:un.add(c)})};
 /* apogiaturile și ornamentele foarte scurte le cântă aplicația, nu copilul */
 const scurt=l=>l.filter(n=>{if(n.d<.07){x.push(n);return false}return true}),D=scurt(dr),L=scurt(st);
 return{note:mel.map(n=>({t:Q(n.t-off),d:Math.max(1/24,Q(n.d)),m:n.m})),dr:cur(D),st:cur(L),x:cur(x),bare,sf:Q(S),bpm:Math.round(Math.min(220,Math.max(30,cel))),bem}}

/* format compact pentru fișierele bibliotecii: întregi (1/48 de pătrime) scriși cu câte un semn */
const AB=[...Array(94).keys()].map(i=>String.fromCharCode(33+i)).filter(c=>!'"\\<&~'.includes(c)).join(''),B=AB.length,poz={};[...AB].forEach((c,i)=>poz[c]=i);
const scrie=v=>v<B?AB[v]:'~'+AB[v/B|0]+AB[v%B];
function citit(s){const r=[];for(let i=0;i<s.length;i++)r.push(s[i]==='~'?poz[s[++i]]*B+poz[s[++i]]:poz[s[i]]);return r}
const cod=l=>{let u=0;return l.map(n=>{const t=Math.round(n.t*48),x=Math.min(B*B-1,t-u);u=t;return scrie(x)+scrie(Math.min(B*B-1,Math.round(n.d*48)))+AB[Math.min(B-1,Math.max(0,n.m-20))]}).join('')};
const dec=s=>{const v=citit(s),r=[];let t=0;for(let i=0;i<v.length;i+=3){t+=v[i];r.push({t:t/48,d:v[i+1]/48,m:v[i+2]+20})}return r};
const impacheteaza=p=>({n:cod(p.note),d:cod(p.dr),l:cod(p.st),x:cod(p.x),b:p.bare.map((x,i,l)=>scrie(Math.round((x-(l[i-1]||0))*48))).join(''),s:p.sf,v:p.bpm,f:p.bem});
const despacheteaza=x=>{let t=0;return{note:dec(x.n),dr:dec(x.d||''),st:dec(x.l||x.a||''),x:dec(x.x||''),bare:citit(x.b).map(v=>(t+=v)/48),sf:x.s,bpm:x.v,bem:x.f}};

/* cât de grea e melodia pentru mâna copilului: 0 foarte ușor … 3 greu */
function greutate(p){const N=p.note,L=N.length,ms=N.map(n=>n.m),q=[...ms].sort((a,b)=>a-b),r=q[Math.floor(L*.98)]-q[Math.floor(L*.02)];
 const neg=ms.filter(m=>[1,3,6,8,10].includes(m%12)).length/L,sar=ms.slice(1).reduce((s,m,i)=>s+Math.min(12,Math.abs(m-ms[i])),0)/L,v=N.slice(1).map((n,i)=>(n.t-N[i].t)*60/p.bpm).sort((a,b)=>a-b),rap=1/Math.max(.08,v[Math.floor(v.length*.3)]||1);
 const s=r/12+neg*3+sar/4+rap/4+Math.log2(Math.max(1,L/60))*.45;return{s,niv:s<2.6?0:s<3.9?1:s<5.4?2:3}}
Object.assign(G,{citesteMidi,dinMidi,impacheteaza,despacheteaza,greutate});
})(typeof module!=='undefined'?module.exports:self);
