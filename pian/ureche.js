/* „Urechea” aplicației: ascultă pianul adevărat și spune care dintre notele așteptate s-au auzit.
   Nu ghicește orice acord; verifică doar notele pe care le așteaptă melodia. Nimic nu se înregistrează. */
(function(G){
const N=8192;
function fft(re,im){const n=re.length;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t}}
 for(let l=2;l<=n;l<<=1){const a=-2*Math.PI/l,wr=Math.cos(a),wi=Math.sin(a),h=l>>1;for(let i=0;i<n;i+=l){let cr=1,ci=0;for(let k=0;k<h;k++){const p=i+k,q=p+h,xr=re[q]*cr-im[q]*ci,xi=re[q]*ci+im[q]*cr;re[q]=re[p]-xr;im[q]=im[p]-xi;re[p]+=xr;im[p]+=xi;const t=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=t}}}}
/* înălțimea unei singure note (NSDF, McLeod): [nota MIDI cu zecimale, claritatea] */
function inaltime(x,sr){const n=x.length,L=Math.floor(sr/125),l0=Math.floor(sr/2200),W=n-L,v=new Float32Array(L+1);let e=0,e2=0;for(let i=0;i<W;i++){e+=x[i]*x[i];e2+=x[i+l0]*x[i+l0]}
 for(let k=l0;k<=L;k++){let s=0;for(let i=0;i<W;i++)s+=x[i]*x[i+k];v[k]=2*s/(e+e2+1e-12);if(k<L)e2+=x[W+k]*x[W+k]-x[k]*x[k]}
 let k=l0,mx=0;while(k<L&&v[k]>0)k++;const c=[];while(k<L){while(k<L&&v[k]<=0)k++;let b=k;while(k<L&&v[k]>0){if(v[k]>v[b])b=k;k++}if(b>l0&&b<L&&v[b]>0){c.push(b);mx=Math.max(mx,v[b])}}
 const p=c.find(b=>v[b]>=.9*mx);if(!p)return[0,0];const a=v[p-1],b=v[p],d=v[p+1],q=p+(a-d)/(2*(a-2*b+d)||1);return[69+12*Math.log2(sr/q/440),b]}

class Ureche{
 constructor(sr){this.sr=sr;this.acord=0;this.han=Float32Array.from({length:N},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/N));this.re=new Float32Array(N);this.im=new Float32Array(N);this.M=new Float32Array(N/2);this.vol=[];this.atac=-1e9;this.nou=false;this.cand=0;this.cc=0;this.ult=0;this.tin=new Map();this.ast=[];this.auz=new Set();this.t0=-1e9;this.zis=true;this.tare=.003;this.fond=0;this.tv=0}
 /* Fiecare aparat dă alt volum (iPad-ul, cam de 30 de ori mai încet decât un telefon). De aceea pragurile nu sunt fixe:
    „tare” = cât de tare s-a auzit pianul de curând, „fond” = zgomotul camerei; toate pragurile sunt părți din ele. */
 masoara(rms,cl,ts){const dt=Math.min(100,Math.max(0,ts-this.tv));this.tv=ts;this.fond=this.fond?Math.min(rms,this.fond*2**(dt/3e4)):rms;
  this.tare=Math.max(this.tare*2**(-dt/15e3),.0015,Math.min(.12,6*this.fond));if(cl>.9&&rms>this.tare)this.tare=rms;this.q=Math.min(1,this.tare/.12)}
 /* pasul următor: ce note se așteaptă acum */
 asteapta(l,ts){this.vechi=new Set(this.ast);this.ast=[...new Set(l)];this.auz=new Set();this.t0=ts;this.nr={};this.cc=0;for(const m of this.ast)if(!this.tin.has(m))this.tin.set(m,[]);for(const m of[...this.tin.keys()])if(!this.ast.includes(m))this.tin.delete(m)}
 f(m,h=1){return 440*2**((m-69)/12+this.acord/1200)*h*Math.sqrt(1+3.5e-4*h*h)}
 varf(f,lo,hi){const k=N/this.sr,a=Math.max(1,Math.floor(f*2**(lo/1200)*k)),b=Math.min(N/2-2,Math.ceil(f*2**(hi/1200)*k));let x=0;for(let i=a;i<=b;i++)if(this.M[i]>x)x=this.M[i];return x}
 /* e un vârf clar în spectru exact la f (toleranță sub jumătate de semiton)? */
 clar(f){const M=this.M,c=f*N/this.sr,r=Math.max(1.6,c*.03);let A=0;
  for(let i=Math.max(2,Math.floor(c-r));i<=Math.min(N/2-3,Math.ceil(c+r));i++){const y=M[i];if(y<M[i-1]||y<M[i+1]||y<=A)continue;
   const a=Math.log(M[i-1]+1e-13),b=Math.log(y+1e-13),d=Math.log(M[i+1]+1e-13),q=i+(a-d)/(2*(a-2*b+d)||-1);if(Math.abs(1200*Math.log2(q/c))<43)A=y}
  if(!A)return[this.varf(f,-20,20)*.3,false];
  const g=Math.max(2.5,c*.045),s=[];for(let d=-Math.round(g*3.2);d<=g*3.2;d++)if(Math.abs(d)>=g){const i=Math.round(c+d);if(i>0&&i<N/2)s.push(M[i])}s.sort((x,y)=>x-y);
  return[A,A>2.6*(s[s.length>>1]||0)+this.prag]}
 cadru(x,ts){const sr=this.sr,o={auzite:[],gresit:0,nivel:0,ton:0,clar:0};let s=0;for(let i=N-1024;i<N;i++)s+=x[i]*x[i];const rms=Math.sqrt(s/1024);o.nivel=rms;
  this.vol=this.vol.filter(v=>ts-v[0]<130);const jos=this.vol.length?Math.min(...this.vol.map(v=>v[1])):0;this.vol.push([ts,rms]);
  const[ton,cl]=inaltime(x.subarray(N-2048),sr);this.masoara(rms,cl,ts);const q=this.q;
  if(rms>Math.max(.005*q,Math.min(2*this.fond,this.tare/8))&&rms>1.45*jos&&ts-this.atac>160){this.atac=ts;this.nou=true;this.cc=0;this.zis=false}
  if(rms<.0025*q){this.ult=0;this.cc=0;for(const l of this.tin.values())l.push([ts,0]);return o}
  const m1=Math.round(ton-this.acord/100),bun=cl>.86&&Math.abs(ton-this.acord/100-m1)<.45;o.ton=ton;o.clar=cl;
  for(let i=0;i<N;i++){this.re[i]=x[i]*this.han[i];this.im[i]=0}fft(this.re,this.im);for(let i=0;i<N/2;i++)this.M[i]=Math.hypot(this.re[i],this.im[i])*4/N;this.prag=4e-4*q;
  if(bun&&m1===this.cand)this.cc++;else{this.cand=bun?m1:0;this.cc=bun?1:0}
  const unu=this.ast.length===1;
  for(const m of this.ast){if(this.auz.has(m))continue;const f0=this.f(m),L=this.tin.get(m);
   const H=[1,2,3,4,5].map(h=>f0*h<sr*.45?this.clar(this.f(m,h)):[0,false]);const E=H[0][0]+H[1][0]+.7*H[2][0]+(f0<190?.5*H[3][0]:0);
   while(L.length&&ts-L[0][0]>420)L.shift();const mn=L.length?Math.min(...L.map(v=>v[1])):0;L.push([ts,E]);
   const n=this.nr[m]||(this.nr[m]={c:0,r:-1e9});const iar=this.vechi.has(m)&&ts-this.t0<230;if(iar){L.length=0;L.push([ts,E])}else if(E>1.55*mn+1.5e-3*q&&ts-this.t0>45&&(!this.vechi.has(m)||this.atac>this.t0+90))n.r=ts;
   const c=k=>H[k][1]?1:0,ok=f0<108?(c(0)||c(1))&&c(1)+c(2)+c(3)+c(4)>=3:c(0)&&(c(1)||c(2)||f0>900)||f0<230&&c(1)&&c(2);
   n.c=ok?n.c+1:0;
   let da=ts-n.r<450&&n.c>=3;
   if(unu){const alt=this.cc>=2&&this.cand!==m;da=(da&&!alt&&n.c>=5)||(this.cc>=3&&this.cand===m&&(this.vechi.has(m)?this.nou&&this.atac>this.t0+90:this.nou||m!==this.ult)&&ts-this.t0>45)}
   if(da){this.auz.add(m);o.auzite.push(m);this.nou=false;this.ult=m;this.zis=true}}
  if(!o.auzite.length&&this.auz.size<this.ast.length&&!this.zis){
   if(unu){if(this.cc>=7&&this.cand!==this.ast[0]&&this.nou&&this.cand!==this.ult){o.gresit=this.cand;this.nou=false;this.ult=this.cand;this.zis=true}}
   else if(ts-this.atac>650&&ts-this.t0>650){o.gresit=-1;this.zis=true}}
  return o}
 gata(){return this.ast.length>0&&this.auz.size===this.ast.length}}
Object.assign(G,{Ureche,inaltime,UN:N});
})(typeof module!=='undefined'?module.exports:self);
