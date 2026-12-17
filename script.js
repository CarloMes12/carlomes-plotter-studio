"use strict";
const $=id=>document.getElementById(id), W=250,H=350,S=2;
const canvas=$("canvas"),ctx=canvas.getContext("2d");
let image=null,layout={x:125,y:175,w:150,angle:0},colors=[],paths=[],box=null,showPaths=false,multi=true,drag=null;
let port=null,reader=null,writer=null,connected=false,ready=false,active=false,paused=false,abort=false,pending=null,heartbeat=null,readTask=null;
let cfg={x:0,y:0,ix:0,iy:0},pos={x:0,y:0,home:false,sx:0,sy:0};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const state=s=>{$("state").textContent=s}, log=s=>{const el=$("log");el.textContent=(el.textContent+s+"\n").slice(-18000);el.scrollTop=el.scrollHeight};
const calibrated=()=>cfg.x>=100&&cfg.y>=100;
function controls(){
  const idle=connected&&ready&&!active&&!pending, canMove=idle&&pos.home&&calibrated();
  for(const id of ["home","readCfg","invX","invY"])$(id).disabled=!idle;
  for(const id of ["up","calMove","calSave","plus","minus"])$(id).disabled=!idle||!pos.home;
  for(const id of ["down","jogUp","jogDown","jogLeft","jogRight"])$(id).disabled=!canMove;
  for(const id of ["start","physical"])$(id).disabled=!idle||!calibrated()||!paths.length||!box;
  $("stop").disabled=!connected||!ready;$("pause").disabled=!active||paused;$("resume").disabled=!active||!paused;
  for(const id of ["file","mode","mono","multi","rotation","cropL","cropR","cropT","cropB","generate"])$(id).disabled=active;
  document.querySelectorAll("#palette input").forEach(e=>e.disabled=active);
  $("disconnect").disabled=!connected;
}
function updateMachine(){
  $("invX").checked=!!cfg.ix;$("invY").checked=!!cfg.iy;
  $("calValues").textContent="X: "+(cfg.x||"non calibrato")+" passi · Y: "+(cfg.y||"non calibrato")+" passi";
  $("calBadge").textContent=calibrated()?"Salvata":"Da fare";
  $("switches").textContent="Finecorsa X: "+(pos.sx?"premuto":"libero")+" · Y: "+(pos.sy?"premuto":"libero");
  $("position").textContent=pos.home?"X "+pos.x+" passi · Y "+pos.y+" passi":"Posizione sconosciuta — HOME";
  estimate();controls();
}
function parse(line){
  log("← "+line);
  let p=line.split(" ");
  if(p[0]==="CFG"&&p.length===5){cfg={x:+p[1],y:+p[2],ix:+p[3],iy:+p[4]};updateMachine()}
  if(p[0]==="POS"&&p.length===6){pos={x:+p[1],y:+p[2],home:p[3]==="1",sx:+p[4],sy:+p[5]};updateMachine()}
  if(pending){pending.lines.push(line);if(line==="ok"||line.startsWith("ERR")){const q=pending;pending=null;clearTimeout(q.timer);line==="ok"?q.resolve(q.lines):q.reject(Error(line));controls()}}
  else if(line.startsWith("ERR")){pos.home=false;abort=true;state(line);controls()}
}
async function raw(s){if(!connected||!writer)throw Error("Arduino scollegato");await writer.write(new TextEncoder().encode(s))}
async function cmd(s,timeout=140000){
  if(!connected||!writer)throw Error("Arduino scollegato");if(pending)throw Error("Comando già in corso");
  return new Promise((resolve,reject)=>{
    const q={resolve,reject,lines:[],timer:null};pending=q;
    q.timer=setTimeout(()=>{if(pending===q){pending=null;abort=true;pos.home=false;raw("!").catch(()=>{});reject(Error("Nessuna risposta: "+s));controls()}},timeout);
    log("→ "+s);controls();
    raw(s+"\n").catch(e=>{if(pending===q){pending=null;clearTimeout(q.timer);reject(e);controls()}});
  });
}
async function readLoop(r){
  let rx="",decoder=new TextDecoder();
  try{while(connected){const {value,done}=await r.read();if(done)break;rx+=decoder.decode(value,{stream:true});let i;while((i=rx.indexOf("\n"))>=0){const line=rx.slice(0,i).trim();rx=rx.slice(i+1);if(line)parse(line)}if(rx.length>5000)rx=""}}
  catch(e){log("Seriale: "+e.message)}
  finally{try{r.releaseLock()}catch(_){}if(connected){connected=false;ready=false;abort=true;pos.home=false;clearInterval(heartbeat);if(pending){const q=pending;pending=null;clearTimeout(q.timer);q.reject(Error("Connessione persa"))}state("Arduino scollegato. Ricollega e ripeti HOME.");$("conn").textContent="Scollegato";$("welcome").hidden=false;$("workspace").inert=true;controls()}}
}
async function closePort(){
  clearInterval(heartbeat);abort=true;ready=false;
  if(connected){try{await raw("!")}catch(_){}}
  connected=false;pos.home=false;
  if(pending){let q=pending;pending=null;clearTimeout(q.timer);q.reject(Error("Connessione chiusa"))}
  try{await reader?.cancel()}catch(_){}try{await readTask}catch(_){}
  try{writer?.releaseLock()}catch(_){}try{await port?.close()}catch(_){}
  port=reader=writer=null;$("conn").textContent="Non connesso";$("welcome").hidden=false;$("workspace").inert=true;controls();
}
$("connect").onclick=async()=>{
  $("connect").disabled=true;$("welcomeError").textContent="";
  try{
    if(!navigator.serial)throw Error("Apri il sito HTTPS con Chrome o Edge su PC.");
    if(port)await closePort();
    port=await navigator.serial.requestPort();await port.open({baudRate:115200});reader=port.readable.getReader();writer=port.writable.getWriter();
    connected=true;abort=false;readTask=readLoop(reader);$("welcomeError").textContent="Verifica firmware…";
    await sleep(1800);
    const lines=await cmd("HELLO",4500);
    if(!lines.includes("CARLOMES_V3"))throw Error("Firmware non aggiornato. Scarica e carica il nuovo Plotter.ino.");
    ready=true;heartbeat=setInterval(()=>{if(connected)raw("~").catch(()=>{})},1000);
    $("welcome").hidden=true;$("workspace").inert=false;$("conn").textContent="USB collegata";
    state(calibrated()?"Arduino collegato. Nessun movimento automatico.":"Arduino collegato. Calibra le corse prima di disegnare.");tone("connect");updateMachine();
  }catch(e){await closePort();$("welcomeError").textContent=e.name==="NotFoundError"?"Selezione annullata.":e.message}
  finally{$("connect").disabled=false}
};
$("disconnect").onclick=closePort;
async function exclusive(fn){if(!ready||active||pending)return;active=true;abort=false;controls();try{await fn()}catch(e){state(e.message);pos.home=false;try{await raw("!")}catch(_){} }finally{active=false;paused=false;updateMachine()}}
function confirmedHome(){return confirm("Avviare HOME? Verifica collegamenti, direzioni e finecorsa. Tieni libera l'area della macchina.")}
async function doHome(){await cmd("HOME",300000);if(!pos.home)throw Error("HOME non confermata");state("HOME completata.");}
$("home").onclick=()=>{if(confirmedHome())exclusive(doHome)};
$("readCfg").onclick=()=>exclusive(async()=>{await cmd("STATUS");state("Configurazione letta.")});
for(const [id,axis] of [["invX","X"],["invY","Y"]])$(id).onchange=()=>{const v=$(id).checked?1:0;exclusive(async()=>{await cmd("DIR "+axis+" "+v);state("Direzione salvata. Esegui HOME e ricalibra l’asse.")})};
function testTarget(delta){let axis=$("calAxis").value,now=axis==="X"?pos.x:pos.y;return clamp(now+delta,0,60000)}
$("calAxis").onchange=()=>{$("calTarget").value=$("calAxis").value==="X"?pos.x:pos.y};
$("plus").onclick=()=>{$("calTarget").value=testTarget(100)};
$("minus").onclick=()=>{$("calTarget").value=testTarget(-100)};
$("calMove").onclick=()=>exclusive(async()=>{
  const axis=$("calAxis").value,n=Number($("calTarget").value),now=axis==="X"?pos.x:pos.y;
  if(!Number.isInteger(n)||n<0||n>60000||Math.abs(n-now)>1000){state("Inserisci una posizione entro 1000 passi dalla posizione attuale.");return}
  if(!confirm("Spostamento di prova: "+axis+" "+n+" passi. Controlla che l’asse abbia spazio libero."))return;
  await cmd("TEST "+axis+" "+n);state("Posizione di prova raggiunta.");
});
$("calSave").onclick=()=>exclusive(async()=>{
  const axis=$("calAxis").value,n=axis==="X"?pos.x:pos.y;
  if(n<100){state("Raggiungi prima la fine utile dell’asse.");return}
  if(!confirm("Salvare "+n+" passi come corsa utile "+axis+"?"))return;
  await cmd("UP");await cmd("CAL "+axis+" "+n);state("Corsa salvata nella memoria Arduino.");
});
$("up").onclick=()=>exclusive(()=>cmd("UP"));$("down").onclick=()=>exclusive(()=>cmd("DOWN"));
function stepPoint(p){return {x:Math.round(clamp(p.x,0,W)/W*cfg.x),y:Math.round((H-clamp(p.y,0,H))/H*cfg.y)}}
async function move(p,speed=0){const q=stepPoint(p);await cmd("MOVE "+q.x+" "+q.y+" "+speed)}
function jog(dx,dy){exclusive(async()=>{const mm=+$("jogStep").value;await cmd("UP");let x=clamp(pos.x+Math.round(dx*mm/W*cfg.x),0,cfg.x),y=clamp(pos.y+Math.round(dy*mm/H*cfg.y),0,cfg.y);await cmd("MOVE "+x+" "+y+" 0");state("Spostamento completato.")})}
for(const [id,x,y] of [["jogUp",0,1],["jogDown",0,-1],["jogLeft",-1,0],["jogRight",1,0]])$(id).onclick=()=>jog(x,y);
$("stop").onclick=async()=>{abort=true;paused=false;pos.home=false;try{await raw("!");state("Arresto richiesto. Nuovo HOME necessario.")}catch(e){state(e.message)}controls()};
$("pause").onclick=()=>{paused=true;state("Pausa dopo il movimento corrente.");controls()};$("resume").onclick=()=>{paused=false;state("Ripresa.");controls()};
async function gate(){while(paused&&!abort)await sleep(100);if(abort||!connected)throw Error("Lavoro interrotto")}
function crop(){let l=+$("cropL").value/100,r=+$("cropR").value/100,t=+$("cropT").value/100,b=+$("cropB").value/100;if(l<0||r<0||t<0||b<0||l+r>.95||t+b>.95)throw Error("Ritaglio non valido");return {x:image.width*l,y:image.height*t,w:image.width*(1-l-r),h:image.height*(1-t-b)}}
function geom(){const c=crop();return {c,w:layout.w,h:layout.w*c.h/c.w,a:layout.angle*Math.PI/180,x:layout.x,y:layout.y}}
function transform(u,v,g){let x=(u-.5)*g.w,y=(v-.5)*g.h;return {x:g.x+x*Math.cos(g.a)-y*Math.sin(g.a),y:g.y+x*Math.sin(g.a)+y*Math.cos(g.a)}}
function draw(){
  ctx.fillStyle="white";ctx.fillRect(0,0,500,700);ctx.strokeStyle="#e9eef4";ctx.lineWidth=1;
  for(let x=0;x<=W;x+=25){ctx.beginPath();ctx.moveTo(x*S,0);ctx.lineTo(x*S,700);ctx.stroke()}
  for(let y=0;y<=H;y+=25){ctx.beginPath();ctx.moveTo(0,y*S);ctx.lineTo(500,y*S);ctx.stroke()}
  if(image&&!showPaths){try{const g=geom();ctx.save();ctx.translate(g.x*S,g.y*S);ctx.rotate(g.a);ctx.drawImage(image,g.c.x,g.c.y,g.c.w,g.c.h,-g.w*S/2,-g.h*S/2,g.w*S,g.h*S);ctx.strokeStyle="#347ae3";ctx.setLineDash([6,4]);ctx.strokeRect(-g.w*S/2,-g.h*S/2,g.w*S,g.h*S);ctx.restore();const q=transform(1,1,g);ctx.fillStyle="#347ae3";ctx.fillRect(q.x*S-7,q.y*S-7,14,14)}catch(_){}}
  if(showPaths){ctx.lineWidth=1.1;ctx.lineJoin="round";ctx.lineCap="round";for(const p of paths){ctx.strokeStyle=colors[p.color];ctx.beginPath();p.points.forEach((q,i)=>i?ctx.lineTo(q.x*S,q.y*S):ctx.moveTo(q.x*S,q.y*S));ctx.stroke()}}
  if(box){ctx.strokeStyle="#19a18d";ctx.lineWidth=1.5;ctx.setLineDash([5,4]);ctx.strokeRect(box.minX*S,box.minY*S,(box.maxX-box.minX)*S,(box.maxY-box.minY)*S);ctx.setLineDash([])}
}
function invalidate(){paths=[];colors=[];box=null;showPaths=false;$("palette").replaceChildren();$("info").textContent=image?"Posiziona e conferma il disegno.":"Carica un'immagine.";estimate();draw();controls()}
$("file").onchange=()=>{const f=$("file").files[0];if(!f)return;const u=URL.createObjectURL(f),im=new Image;im.onload=()=>{image=im;layout={x:125,y:175,w:Math.min(190,270*im.width/im.height),angle:0};$("rotation").value=0;$("rotOut").textContent="0°";for(const id of ["cropL","cropR","cropT","cropB"])$(id).value=0;URL.revokeObjectURL(u);invalidate()};im.onerror=()=>{URL.revokeObjectURL(u);state("Immagine non leggibile")};im.src=u};
function setMulti(v){multi=v;$("mono").classList.toggle("chosen",!v);$("multi").classList.toggle("chosen",v);invalidate()}
$("mono").onclick=()=>setMulti(false);$("multi").onclick=()=>setMulti(true);
for(const id of ["rotation","cropL","cropR","cropT","cropB","mode"])$(id).oninput=()=>{layout.angle=+$("rotation").value;$("rotOut").textContent=layout.angle+"°";invalidate()};
function pointer(e){const r=canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*W/r.width,y:(e.clientY-r.top)*H/r.height}}
canvas.onpointerdown=e=>{if(!image||active)return;try{const p=pointer(e),g=geom(),h=transform(1,1,g);drag={p,layout:{...layout},g,resize:Math.hypot(p.x-h.x,p.y-h.y)<12};canvas.setPointerCapture(e.pointerId)}catch(_){}};
canvas.onpointermove=e=>{if(!drag||active)return;let p=pointer(e);if(drag.resize){let g=drag.g,dx=p.x-g.x,dy=p.y-g.y,localX=dx*Math.cos(g.a)+dy*Math.sin(g.a),localY=-dx*Math.sin(g.a)+dy*Math.cos(g.a);let ratio=(localX*g.w/2+localY*g.h/2)/(g.w*g.w/4+g.h*g.h/4);layout.w=clamp(g.w*ratio,10,250)}else{layout.x=drag.layout.x+p.x-drag.p.x;layout.y=drag.layout.y+p.y-drag.p.y}invalidate()};
canvas.onpointerup=canvas.onpointercancel=()=>{drag=null};
function nearest(p,cc){let best=0,d=Infinity;cc.forEach((c,i)=>{const a=c.reduce((n,v,k)=>n+(v-p[k])**2,0);if(a<d){best=i;d=a}});return best}
const hex=c=>"#"+c.map(v=>clamp(Math.round(v),0,255).toString(16).padStart(2,"0")).join("");
function analyze(){
  if(!image)throw Error("Carica un'immagine.");const g=geom(),N=180,M=clamp(Math.round(N*g.h/g.w),12,280),off=document.createElement("canvas");off.width=N;off.height=M;const c=off.getContext("2d");
  c.fillStyle="white";c.fillRect(0,0,N,M);c.drawImage(image,g.c.x,g.c.y,g.c.w,g.c.h,0,0,N,M);
  const a=c.getImageData(0,0,N,M).data,pix=Array.from({length:N*M},(_,i)=>[a[i*4],a[i*4+1],a[i*4+2]]);
  let ink=pix.filter(p=>Math.min(...p)<225);
  if(!ink.length)throw Error("Nessun segno trovato.");
  // Raggruppamento cromatico automatico: scala di grigi = una penna.
  const grayscale=ink.every(p=>Math.max(...p)-Math.min(...p)<35);
  let centers=[ink[0]];
  if(multi&&!grayscale){while(centers.length<4){let far=null,d=0;for(const p of ink){let q=centers[nearest(p,centers)],dist=Math.hypot(...p.map((v,k)=>v-q[k]));if(dist>d){d=dist;far=p}}if(d<85)break;centers.push(far)}
    for(let i=0;i<7;i++){const sums=centers.map(()=>[0,0,0,0]);for(const p of ink){const s=sums[nearest(p,centers)];s[0]+=p[0];s[1]+=p[1];s[2]+=p[2];s[3]++}centers=centers.map((p,j)=>sums[j][3]?sums[j].slice(0,3).map(v=>v/sums[j][3]):p)}
  }
  colors=centers.map(c=>!multi||grayscale?"#161616":hex(c));
  const ids=pix.map(p=>Math.min(...p)>=225?-1:nearest(p,centers));
  paths=[];box=null;
  function add(color,coords){const points=coords.map(([x,y])=>transform(x/N,y/M,g));if(points.length>1)paths.push({color,points})}
  for(let color=0;color<centers.length;color++){
    // Contorni del raster: collegamento degli spigoli adiacenti.
    const edges=new Map(),key=(x,y)=>y*(N+1)+x,pt=k=>[k%(N+1),Math.floor(k/(N+1))];
    function edge(x,y,xx,yy){const k=key(x,y);if(!edges.has(k))edges.set(k,[]);edges.get(k).push(key(xx,yy))}
    for(let y=0;y<M;y++)for(let x=0;x<N;x++){if(ids[y*N+x]!==color)continue;
      if(y===0||ids[(y-1)*N+x]!==color)edge(x,y,x+1,y);
      if(x===N-1||ids[y*N+x+1]!==color)edge(x+1,y,x+1,y+1);
      if(y===M-1||ids[(y+1)*N+x]!==color)edge(x+1,y+1,x,y+1);
      if(x===0||ids[y*N+x-1]!==color)edge(x,y+1,x,y);
    }
    while(edges.size){let k=edges.keys().next().value,chain=[pt(k)],last=k;do{const a=edges.get(last);if(!a?.length)break;const next=a.pop();if(!a.length)edges.delete(last);chain.push(pt(next));last=next}while(last!==k&&chain.length<150000);
      const simplified=chain.filter((p,i)=>i===0||i===chain.length-1||(p[0]-chain[i-1][0])*(chain[i+1][1]-p[1])!==(p[1]-chain[i-1][1])*(chain[i+1][0]-p[0]));add(color,simplified)}
    if($("mode").value==="hatch"){const stride=Math.max(1,Math.round(1.2*M/g.h));for(let y=0;y<M;y+=stride){let start=-1;for(let x=0;x<=N;x++){const ok=x<N&&ids[y*N+x]===color;if(ok&&start<0)start=x;if(!ok&&start>=0){if(x-start>0)add(color,[[start,y+.5],[x,y+.5]]);start=-1}}}}
  }
  // Nessun tracciato fuori area: non ritagliare silenziosamente.
  if(!paths.length)throw Error("Nessun tracciato.");
  let b={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
  for(const p of paths)for(const q of p.points){b.minX=Math.min(b.minX,q.x);b.maxX=Math.max(b.maxX,q.x);b.minY=Math.min(b.minY,q.y);b.maxY=Math.max(b.maxY,q.y)}
  if(b.minX<0||b.minY<0||b.maxX>W||b.maxY>H){invalidate();throw Error("Disegno fuori area: riduci o sposta l'immagine.")}
  box=b;showPaths=true;
  $("palette").replaceChildren();colors.forEach((v,i)=>{let l=document.createElement("label");l.className="swatch";let el=document.createElement("input");el.type="color";el.value=v;el.oninput=()=>{colors[i]=el.value;draw()};l.append(el," Penna "+(i+1));$("palette").append(l)});
  $("info").textContent=paths.length+" percorsi · "+colors.length+" penne";estimate();draw();controls();state("Disegno pronto.");
}
$("generate").onclick=()=>{try{analyze()}catch(e){state(e.message)}};
$("virtual").onclick=()=>{if(paths.length){showPaths=!showPaths;draw()}};
function estimate(){if(!paths.length||!calibrated()){$("estimate").textContent="Tempo stimato "+(paths.length?"— calibra gli assi":"—");return}let t=0,last={x:0,y:0};for(let k=0;k<colors.length;k++){for(const p of paths.filter(p=>p.color===k)){for(let i=0;i<p.points.length;i++){const q=stepPoint(p.points[i]);t+=Math.max(Math.abs(q.x-last.x),Math.abs(q.y-last.y))*(i?0.00105:0.00075)+.1;last=q}t+=.56}t+=Math.max(last.x,last.y)*.00075;last={x:0,y:0}}$("estimate").textContent="Tempo stimato ~ "+Math.max(1,Math.ceil(t/60))+" min + homing e cambi penna"}
async function penPrompt(k){tone("change");const d=$("penDialog");$("penLabel").textContent="Inserisci la penna "+(k+1)+" di "+colors.length+" ("+colors[k]+")";$("penColor").style.background=colors[k];d.showModal();return new Promise(resolve=>{let timer=setInterval(()=>{if(abort||!connected){d.close("cancel")}},200);d.addEventListener("close",()=>{clearInterval(timer);resolve(d.returnValue==="continue")},{once:true})})}
async function run(drawing){
  if(!box||!calibrated()||!ready)return;if(!confirmedHome())return;
  exclusive(async()=>{
    await doHome();await cmd("UP");await cmd("LED RUN");let n=0,total=paths.length;
    $("progress").value=0;$("progressText").textContent="0%";
    if(!drawing){for(const [x,y] of [[box.minX,box.minY],[box.maxX,box.minY],[box.maxX,box.maxY],[box.minX,box.maxY],[box.minX,box.minY]]){await gate();await move({x,y})}}
    else for(let k=0;k<colors.length;k++){
      let group=paths.filter(p=>p.color===k);if(!group.length)continue;
      await gate();await cmd("UP");await cmd("MOVE 0 0 0");if(!await penPrompt(k))throw Error("Cambio penna annullato");
      for(const p of group){await gate();await move(p.points[0]);await gate();await cmd("DOWN");for(let i=1;i<p.points.length;i++){await gate();await move(p.points[i],1)}await cmd("UP");n++;let percent=Math.round(n/total*100);$("progress").value=percent;$("progressText").textContent=percent+"% · penna "+(k+1)+"/"+colors.length}
    }
    await gate();await cmd("UP");await cmd("MOVE 0 0 0");await cmd(drawing?"LED DONE":"LED IDLE");$("progress").value=100;$("progressText").textContent="100%";state(drawing?"Disegno completato!":"Preview completata.");if(drawing){tone("done");celebrate()}
  });
}
$("start").onclick=()=>run(true);$("physical").onclick=()=>run(false);
// Piccoli effetti di notifica, interamente locali.
let audio=null;document.addEventListener("pointerdown",()=>{try{audio=audio||new AudioContext();audio.resume()}catch(_){}},{passive:true});
function tone(k){if(!audio)return;try{const arr=k==="done"?[523,659,784]:k==="change"?[660,523]:[440,660];arr.forEach((f,i)=>{let o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime+i*.14;o.frequency.value=f;g.gain.setValueAtTime(.055,t);g.gain.exponentialRampToValueAtTime(.0001,t+.22);o.connect(g);g.connect(audio.destination);o.start(t);o.stop(t+.23)})}catch(_){}}
function celebrate(){if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;const c=document.createElement("canvas");c.width=innerWidth;c.height=innerHeight;c.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:30";document.body.append(c);let g=c.getContext("2d"),p=Array.from({length:80},()=>[Math.random()*c.width,-Math.random()*c.height,2+Math.random()*5,Math.random()*360]),t=performance.now();function tick(now){g.clearRect(0,0,c.width,c.height);for(const q of p){q[1]+=q[2]*2;g.fillStyle="hsl("+q[3]+" 80% 60%)";g.fillRect(q[0],q[1],6,9)}if(now-t<2300)requestAnimationFrame(tick);else c.remove()}requestAnimationFrame(tick)}
draw();controls();
