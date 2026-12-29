/* „Urechea” aplicației: ascultă pianul adevărat și spune care dintre notele așteptate s-au auzit.
   Nu ghicește orice acord; verifică doar notele pe care le așteaptă melodia. Nimic nu se înregistrează. */
(function(G){
const N=8192,NS=4096;
function fft(re,im){const n=re.length;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t}}
 for(let l=2;l<=n;l<<=1){const a=-2*Math.PI/l,wr=Math.cos(a),wi=Math.sin(a),h=l>>1;for(let i=0;i<n;i+=l){let cr=1,ci=0;for(let k=0;k<h;k++){const p=i+k,q=p+h,xr=re[q]*cr-im[q]*ci,xi=re[q]*ci+im[q]*cr;re[q]=re[p]-xr;im[q]=im[p]-xi;re[p]+=xr;im[p]+=xi;const t=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=t}}}}
/* înălțimea unei singure note (NSDF, McLeod): [nota MIDI cu zecimale, claritatea] */
function inaltime(x,sr){const n=x.length,L=Math.floor(sr/125),l0=Math.floor(sr/2200),W=n-L,v=new Float32Array(L+1);let e=0,e2=0;for(let i=0;i<W;i++){e+=x[i]*x[i];e2+=x[i+l0]*x[i+l0]}
 for(let k=l0;k<=L;k++){let s=0;for(let i=0;i<W;i++)s+=x[i]*x[i+k];v[k]=2*s/(e+e2+1e-12);if(k<L)e2+=x[W+k]*x[W+k]-x[k]*x[k]}
 let k=l0,mx=0;while(k<L&&v[k]>0)k++;const c=[];while(k<L){while(k<L&&v[k]<=0)k++;let b=k;while(k<L&&v[k]>0){if(v[k]>v[b])b=k;k++}if(b>l0&&b<L&&v[b]>0){c.push(b);mx=Math.max(mx,v[b])}}
 const p=c.find(b=>v[b]>=.9*mx);if(!p)return[0,0];const a=v[p-1],b=v[p],d=v[p+1],q=p+(a-d)/(2*(a-2*b+d)||1);return[69+12*Math.log2(sr/q/440),b]}

class Ureche{
 constructor(sr){this.sr=sr;this.acord=0;this.han=Float32Array.from({length:N},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/N));this.re=new Float32Array(N);this.im=new Float32Array(N);this.M=new Float32Array(N/2);this.vol=[];this.atac=-1e9;this.nou=false;this.cand=0;this.cc=0;this.ult=0;this.tin=new Map();this.ast=[];this.auz=new Set();this.t0=-1e9;this.zis=true;this.tare=.003;this.fond=0;this.tv=0;this.hs=Float32Array.from({length:NS},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/NS));this.urm=new Map();this.g1=230;this.g2=90}
 /* Fiecare aparat dă alt volum (iPad-ul, cam de 30 de ori mai încet decât un telefon). De aceea pragurile nu sunt fixe:
    „tare” = cât de tare s-a auzit pianul de curând, „fond” = zgomotul camerei; toate pragurile sunt părți din ele. */
 masoara(rms,cl,ts){const dt=Math.min(100,Math.max(0,ts-this.tv));this.tv=ts;this.fond=this.ma?Math.max(2e-6,Math.min(rms,this.fond*2**(dt/3e4))):rms;this.ma=1; /* unele telefoane dau liniște perfectă între note: zero nu e zgomotul camerei */
  this.tare=Math.max(this.tare*2**(-dt/15e3),.0004,Math.min(.12,6*this.fond));if(cl>.9&&rms>this.tare)this.tare=rms;this.q=Math.min(1,this.tare/.12)}
 /* pasul următor: ce note se așteaptă acum */
 /* asezat: nota dinainte a fost ținută până la capăt, deci o apăsare nouă se vede imediat; iarasi: același pas de la început */
 asteapta(l,ts,asezat,iarasi){this.asz=!!asezat;this.g1=asezat?40:230;this.g2=asezat?-1:90;if(iarasi){this.nou=false;this.zis=true}this.vechi=new Set(this.ast);this.ast=[...new Set(l)];this.auz=new Set();this.t0=asezat&&!iarasi&&ts-this.atac<170?Math.min(ts,this.atac-20):ts;this.nr={};this.cc=0;for(const m of this.ast)if(!this.tin.has(m))this.tin.set(m,asezat&&!iarasi&&this.vii&&this.vii.get(m)||[]);for(const m of[...this.tin.keys()])if(!this.ast.includes(m))this.tin.delete(m);const u=new Map();for(const m of this.ast)u.set(m,{ist:!iarasi&&this.urm.get(m)?.ist||[],max:0,act:false,r:0,t:0});this.urm=u}
 /* de aici încolo nota trebuie ținută: cadru() spune în „lasate” când s-a ridicat degetul */
 tine(m,ts){const k=this.urm.get(m);if(k){k.act=true;k.t=ts;k.max=Math.max(0,...k.ist.map(v=>v[1]))}}
 putere(x,f){const w=2*Math.PI*f/this.sr,c=2*Math.cos(w),h=this.hs,o=N-NS;let a=0,b=0;for(let i=0;i<NS;i++){const t=x[o+i]*h[i]+c*a-b;b=a;a=t}return Math.sqrt(Math.max(0,a*a+b*b-c*a*b))*4/NS}
 /* clapa ridicată = tonul cade brusc (surdina); clapa ținută = se stinge încet */
 urmareste(x,ts,o){let v=0;for(let i=N-NS;i<N;i++)v+=x[i]*x[i];v=Math.sqrt(v/NS);const H=this.vh||(this.vh=[]);H.push([ts,v]);while(H.length>2&&ts-H[1][0]>=125)H.shift();const cade=v<(this.urm.size<2?.62:.8)*H[0][1]; /* și volumul întreg trebuie să cadă: unele armonice „bat” și fără să se ridice clapa */
  for(const[m,k]of this.urm){const f0=this.f(m);let E=0;for(const h of f0<130?[1,2,3,4,5]:[1,2,3])if(f0*h<this.sr*.4)E+=this.putere(x,this.f(m,h));
   k.ist.push([ts,E]);while(k.ist.length>2&&ts-k.ist[1][0]>=125)k.ist.shift();if(!k.act)continue;k.max=Math.max(k.max,E);const[tv,ev]=k.ist[0],dt=ts-tv;
   const jos=cade&&dt>=95&&m<85&&(E<.36*ev&&ev>(m<72?.03:m<77?.08:.25)*k.max&&ev>.9*this.fond||m<77&&ts-k.t<350&&E<.1*k.max),iar=m<85&&ts-this.atac<70&&this.atac-k.t>170&&dt>=95&&E>1.6*ev&&E>.35*k.max;
   k.r=jos?k.r+1:0;if(k.r>=2||iar){k.act=false;o.lasate.push(m);o.cand[m]=iar?this.atac:ts-100}}}
 f(m,h=1){return 440*2**((m-69)/12+this.acord/1200)*h*Math.sqrt(1+3.5e-4*h*h)}
 varf(f,lo,hi){const k=N/this.sr,a=Math.max(1,Math.floor(f*2**(lo/1200)*k)),b=Math.min(N/2-2,Math.ceil(f*2**(hi/1200)*k));let x=0;for(let i=a;i<=b;i++)if(this.M[i]>x)x=this.M[i];return x}
 /* e un vârf clar în spectru exact la f (toleranță sub jumătate de semiton)? */
 clar(f){const M=this.M,c=f*N/this.sr,r=Math.max(1.6,c*.03);let A=0;
  for(let i=Math.max(2,Math.floor(c-r));i<=Math.min(N/2-3,Math.ceil(c+r));i++){const y=M[i];if(y<M[i-1]||y<M[i+1]||y<=A)continue;
   const a=Math.log(M[i-1]+1e-13),b=Math.log(y+1e-13),d=Math.log(M[i+1]+1e-13),q=i+(a-d)/(2*(a-2*b+d)||-1);if(Math.abs(1200*Math.log2(q/c))<43)A=y}
  if(!A)return[this.varf(f,-20,20)*.3,false];
  const g=Math.max(2.5,c*.045),s=[];for(let d=-Math.round(g*3.2);d<=g*3.2;d++)if(Math.abs(d)>=g){const i=Math.round(c+d);if(i>0&&i<N/2)s.push(M[i])}s.sort((x,y)=>x-y);
  return[A,A>2.6*(s[s.length>>1]||0)+this.prag]}
 cadru(x,ts){const sr=this.sr,o={auzite:[],lasate:[],cand:{},gresit:0,nivel:0,ton:0,clar:0};let s=0;for(let i=N-1024;i<N;i++)s+=x[i]*x[i];const rms=Math.sqrt(s/1024);o.nivel=rms;
  this.vol=this.vol.filter(v=>ts-v[0]<130);const jos=this.vol.length?Math.min(...this.vol.map(v=>v[1])):0;this.vol.push([ts,rms]);
  const[ton,cl]=inaltime(x.subarray(N-2048),sr);this.masoara(rms,cl,ts);const q=this.q;
  if(rms>Math.max(.005*q,Math.min(2*this.fond,this.tare/8))&&rms>1.45*jos&&ts-this.atac>160){this.atac=ts;this.nou=true;this.cc=0;this.zis=false}
  this.urmareste(x,ts,o);
  if(rms<.0025*q){this.ult=0;this.cc=0;for(const l of this.tin.values())l.push([ts,0]);return o}
  const m1=Math.round(ton-this.acord/100),bun=cl>.86&&Math.abs(ton-this.acord/100-m1)<.45;o.ton=ton;o.clar=cl;
  for(let i=0;i<N;i++){this.re[i]=x[i]*this.han[i];this.im[i]=0}fft(this.re,this.im);for(let i=0;i<N/2;i++)this.M[i]=Math.hypot(this.re[i],this.im[i])*4/N;this.prag=4e-4*q;
  if(bun&&m1===this.cand)this.cc++;else{this.cand=bun?m1:0;this.cc=bun?1:0}
  if(this.vii)for(const[m,L]of this.vii){const f0=this.f(m);while(L.length&&ts-L[0][0]>420)L.shift();L.push([ts,this.taria(this.armonice(m,f0),f0)])}
  const unu=this.ast.length===1;
  for(const m of this.ast){if(this.auz.has(m))continue;const f0=this.f(m),L=this.tin.get(m);
   const H=this.armonice(m,f0),E=this.taria(H,f0);
   while(L.length&&ts-L[0][0]>420)L.shift();const mn=L.length?Math.min(...L.map(v=>v[1])):0;L.push([ts,E]);
   const n=this.nr[m]||(this.nr[m]={c:0,r:-1e9});if(this.asz&&this.vechi.has(m)&&this.nou&&this.atac>=this.t0&&ts-this.atac>25)n.r=ts; /* aceeași notă, apăsată din nou după ce a fost ținută */
   const iar=this.vechi.has(m)&&ts-this.t0<this.g1;if(iar){L.length=0;L.push([ts,E])}else if(E>1.55*mn+1.5e-3*q&&ts-this.t0>45&&(!this.vechi.has(m)||this.atac>this.t0+this.g2))n.r=ts;
   const c=k=>H[k][1]?1:0,ok=f0<108?(c(0)||c(1))&&c(1)+c(2)+c(3)+c(4)>=3:c(0)&&(c(1)||c(2)||f0>900)||f0<230&&c(1)&&c(2);
   n.c=ok?n.c+1:0;
   let da=ts-n.r<450&&n.c>=3;
   if(unu){const alt=this.cc>=2&&this.cand!==m;da=(da&&!alt&&n.c>=5)||(this.cc>=3&&this.cand===m&&(this.vechi.has(m)?this.nou&&this.atac>this.t0+this.g2:this.nou||m!==this.ult)&&ts-this.t0>45)}
   if(da){this.auz.add(m);o.auzite.push(m);this.nou=false;this.ult=m;this.zis=true}}
  if(!o.auzite.length&&this.auz.size<this.ast.length&&!this.zis){
   if(unu){if(this.cc>=7&&this.cand!==this.ast[0]&&this.nou&&this.cand!==this.ult){o.gresit=this.cand;this.nou=false;this.ult=this.cand;this.zis=true}}
   else if(ts-this.atac>650&&ts-this.t0>650){o.gresit=-1;this.zis=true}}
  return o}
 /* dictare: scrie ce se cântă, câte o notă; întoarce [['da'|'nu', nota, momentul], ...] */
 dicteaza(x,ts){const sr=this.sr,o={lasate:[],cand:{}},r=[];let s=0;for(let i=N-1024;i<N;i++)s+=x[i]*x[i];const rms=Math.sqrt(s/1024);
  this.vol=this.vol.filter(v=>ts-v[0]<130);const jos=this.vol.length?Math.min(...this.vol.map(v=>v[1])):0;this.vol.push([ts,rms]);
  const[ton,cl]=inaltime(x.subarray(N-2048),sr);this.masoara(rms,cl,ts);const q=this.q;if(rms>Math.max(.005*q,Math.min(2*this.fond,this.tare/8))&&rms>1.45*jos&&ts-this.atac>120){this.atac=ts;this.nou=true;this.cc=0}
  this.urmareste(x,ts,o);const inc=m=>{r.push(['nu',m,ts-60]);this.ic=0};if(this.ic&&(o.lasate.length||rms<.0025*q&&rms<1.5*this.fond))inc(this.ic);
  const m1=Math.round(ton-this.acord/100),bun=cl>.86&&rms>.004*q&&Math.abs(ton-this.acord/100-m1)<.45;if(bun&&m1===this.cand)this.cc++;else{this.cand=bun?m1:0;this.cc=bun?1:0}
  if(this.nou&&m1===this.ic&&this.atac-this.it<210)this.nou=false;
  if(this.cc>=5&&(this.nou||(m1!==this.ic&&this.cc>=8&&this.ic))&&(m1!==this.ic||this.nou)){const t=ts-this.atac<260?this.atac:ts-90;if(this.ic)r.push(['nu',this.ic,t]);this.ic=m1;this.it=t;this.nou=false;r.push(['da',m1,t]);this.asteapta([m1],ts);this.tine(m1,ts)}
  return r}
 armonice(m,f0){return[1,2,3,4,5].map(h=>f0*h<this.sr*.45?this.clar(this.f(m,h)):[0,false])}
 taria(H,f0){return H[0][0]+H[1][0]+.7*H[2][0]+(f0<190?.5*H[3][0]:0)}
 urmeaza(l){const v=this.vii||new Map();this.vii=new Map(l.filter(m=>!this.ast.includes(m)).map(m=>[m,v.get(m)||[]]))}
 gata(){return this.ast.length>0&&this.auz.size===this.ast.length}}
Object.assign(G,{Ureche,inaltime,UN:N});
})(typeof module!=='undefined'?module.exports:self);
